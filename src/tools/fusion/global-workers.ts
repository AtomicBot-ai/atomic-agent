/** A single admission budget per delegate, shared by every role and wave. */
export interface WorkerRoute {
  pool: string;
  limit: number;
}

export interface WorkerPermit {
  start(): void;
  release(): void;
}

export function workerWidth(requested: number, routes: WorkerRoute[]): number {
  const capacity = new Map<string, number>();
  for (const { pool, limit } of routes) {
    capacity.set(pool, Math.min(limit, (capacity.get(pool) ?? 0) + 1));
  }
  const total = [...capacity.values()].reduce((a, b) => a + b, 0);
  return Math.max(1, Math.min(requested, total));
}

export class WorkerGate {
  private readonly used = new Map<string, number>();
  private readonly pending: Array<{
    route: WorkerRoute;
    grant: (permit: WorkerPermit) => void;
  }> = [];
  private reserved = 0;
  private running = 0;
  peakWorkers = 0;

  constructor(readonly width: number) {
    if (!Number.isSafeInteger(width) || width < 1) throw Error("Invalid worker limit");
  }

  enter(route: WorkerRoute): Promise<WorkerPermit> {
    if (!Number.isSafeInteger(route.limit) || route.limit < 1) throw Error("Invalid pool limit");
    return new Promise((grant) => {
      this.pending.push({ route, grant });
      this.drain();
    });
  }

  private drain(): void {
    while (this.reserved < this.width) {
      // FIFO among eligible requests. A busy pool cannot block an idle one.
      const i = this.pending.findIndex(
        ({ route }) => (this.used.get(route.pool) ?? 0) < route.limit,
      );
      if (i < 0) return;
      const { route: { pool }, grant } = this.pending.splice(i, 1)[0]!;
      this.reserved++;
      this.used.set(pool, (this.used.get(pool) ?? 0) + 1);
      let started = false;
      let released = false;
      grant({
        // Recheck abort, budget and breaker on admission. Skips never count.
        start: () => {
          if (started || released) throw Error("Invalid worker admission");
          started = true;
          this.peakWorkers = Math.max(this.peakWorkers, ++this.running);
        },
        release: () => {
          if (released) return;
          released = true;
          if (started) this.running--;
          this.used.set(pool, this.used.get(pool)! - 1);
          this.reserved--;
          this.drain();
        },
      });
    }
  }
}
