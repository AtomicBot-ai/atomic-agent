/** Each call has a width. All calls in the engine share a single local lane. */
export interface WorkerRoute {
  pool: string;
  limit: number;
}

export interface WorkerPermit {
  start(): void;
  release(): void;
}

export const LOCAL_WORKER_LIMIT = 1;
export const LOCAL_ROUTE: WorkerRoute = { pool: "local", limit: LOCAL_WORKER_LIMIT };

export function workerWidth(requested: number, routes: WorkerRoute[]): number {
  const capacity = new Map<string, number>();
  for (const { pool, limit } of routes) {
    const cap = pool === "local" ? LOCAL_WORKER_LIMIT : limit;
    capacity.set(pool, Math.min(cap, (capacity.get(pool) ?? 0) + 1));
  }
  const total = [...capacity.values()].reduce((a, b) => a + b, 0);
  return Math.max(1, Math.min(requested, total));
}

interface Waiting {
  gate: WorkerGate;
  route: WorkerRoute;
  grant: (permit: WorkerPermit) => void;
  detach: () => void;
}

export class WorkerGate {
  // Reserve the per-call budget and the engine lane atomically. Waiting on
  // either one consumes no capacity in the other. FIFO among eligible jobs.
  private static readonly pending = new Set<Waiting>();
  private static localBusy = false;
  static get hasLocalWorker(): boolean { return WorkerGate.localBusy; }
  private static shared = new Map<string, number>();
  private static builds = 0;
  private readonly used = new Map<string, number>();
  private readonly active = new Map<string, number>();
  private readonly peaks = new Map<string, number>();
  private reserved = 0;
  private running = 0;
  peakWorkers = 0;

  constructor(readonly width: number, readonly processCap?: number) {
    if (!Number.isSafeInteger(width) || width < 1) throw Error("Invalid worker limit");
  }

  peakFor(pool: string): number {
    return this.peaks.get(pool) ?? 0;
  }

  enter(route: WorkerRoute, signal: AbortSignal): Promise<WorkerPermit | undefined>;
  enter(route: WorkerRoute): Promise<WorkerPermit>;
  enter(route: WorkerRoute, signal?: AbortSignal): Promise<WorkerPermit | undefined> {
    if (!Number.isSafeInteger(route.limit) || route.limit < 1) throw Error("Invalid pool limit");
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise((grant) => {
      const request: Waiting = {
        gate: this, route, grant,
        detach: () => signal?.removeEventListener("abort", cancel),
      };
      const cancel = () => {
        if (WorkerGate.pending.delete(request)) grant(undefined);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      WorkerGate.pending.add(request);
      WorkerGate.drain();
    });
  }

  private static drain(): void {
    for (const request of WorkerGate.pending) {
      const { gate, route: { pool, limit } } = request;
      const shared = WorkerGate.shared.get(pool) ?? 0;
      if ((gate.processCap !== undefined && WorkerGate.builds >= gate.processCap) ||
          ((gate.processCap !== undefined || pool.startsWith("review:")) && shared >= limit)) continue;
      if (gate.reserved >= gate.width || (gate.used.get(pool) ?? 0) >= limit ||
          (pool === "local" && WorkerGate.localBusy)) continue;
      WorkerGate.pending.delete(request);
      request.detach();
      if (pool === "local") WorkerGate.localBusy = true;
      request.grant(gate.reserve(pool));
    }
  }

  private reserve(pool: string): WorkerPermit {
    if (!pool.startsWith("review:")) WorkerGate.builds++;
    WorkerGate.shared.set(pool, (WorkerGate.shared.get(pool) ?? 0) + 1);
    this.reserved++;
    this.used.set(pool, (this.used.get(pool) ?? 0) + 1);
    let started = false;
    let released = false;
    return {
      start: () => {
        if (started || released) throw Error("Invalid worker admission");
        started = true;
        const live = (this.active.get(pool) ?? 0) + 1;
        this.active.set(pool, live);
        this.peaks.set(pool, Math.max(live, this.peakFor(pool)));
        this.peakWorkers = Math.max(this.peakWorkers, ++this.running);
      },
      release: () => {
        if (released) return;
        released = true;
        if (started) {
          this.running--;
          this.active.set(pool, this.active.get(pool)! - 1);
        }
        this.used.set(pool, this.used.get(pool)! - 1);
        this.reserved--;
        if (!pool.startsWith("review:")) WorkerGate.builds--;
        const remaining = WorkerGate.shared.get(pool)! - 1;
        if (remaining) WorkerGate.shared.set(pool,remaining);
        else WorkerGate.shared.delete(pool);
        if (pool === "local") WorkerGate.localBusy = false;
        WorkerGate.drain();
      },
    };
  }
}
