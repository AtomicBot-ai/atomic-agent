import type { DelegateTask } from "./delegate-args.js";
import type { WorkerTaskResult } from "./worker-result.js";
import type { TaskLeg } from "./role-models.js";
import { WorkerGate } from "./global-workers.js";

export type SwitchReason = "quota" | "rate-limit";
export type SwitchEvent = {
  id: string; from: string; to: string; cause: SwitchReason; skipped: boolean;
};

// Only the provider failure before the first tool or stream can reach this classifier.
// A 429 caused by a local cost policy or an auth failure is not an hourly quota.
export function quotaReason(error: string | undefined): SwitchReason | undefined {
  if (!error || /daily cloud limit|daily_limit_reached|spend.limit|budget|abort|cancel|timed? out|timeout|unauthori[sz]ed|authentication|not signed in|invalid.*key|(?:^|\s)40[13]\b/i.test(error)) return;
  if (/(?:^429\b|\b(?:http(?:\/[\d.]+)?|status|code|error)\s*[=:]?\s*429\b)|too many requests|rate[-_ ]limit(?:ed| exceeded|_error|\b)/i.test(error)) return "rate-limit";
  if (/insufficient[_ ]quota|quota (?:has been )?(?:reached|exceeded|exhausted)|exceeded (?:your|the) (?:current )?quota|usage[_ ]limit|(?:session|subscription|plan|weekly|hourly|5-hour) limit|(?:hit|reached) (?:your |the )?(?:claude )?limit|out of credits/i.test(error)) return "quota";
}

export function acceptsStandby(task: DelegateTask, protectedRun: boolean): boolean {
  return !protectedRun && task.role === "build" && task.model === undefined &&
    !task.evidenceInputs && !task.repairOnly && !task.requiredOutputs && !task.localDelivery;
}

export const PAUSED = "provider quota reached in this delegation";
export function beforeWork(row: WorkerTaskResult): SwitchReason | undefined {
  const a = row.attempts;
  if (row.status !== "failed" || row.stepCount || row.tools.calls || row.reply ||
      row.recovery || row.usage || a?.length !== 1 || a[0]!.kind !== "worker" ||
      a[0]!.steps || a[0]!.usage || a[0]!.files?.length) return;
  return row.quotaBeforeWork;
}

export async function tryStandby(options: {
  task: DelegateTask; initial: WorkerTaskResult; primary: TaskLeg;
  alternatives: readonly TaskLeg[]; depleted: Map<string, SwitchReason>;
  stop: () => boolean; run: (leg: TaskLeg, remaining: number) => Promise<WorkerTaskResult>;
  notify: (event: SwitchEvent) => void; timeout: number;
}): Promise<WorkerTaskResult> {
  const { task, initial, primary, depleted, stop } = options;
  let row = initial;
  let from = primary.providerId;
  const wasSkipped = (item:WorkerTaskResult) => item.status === "cancelled" &&
    item.error === "not started: " + PAUSED && !item.attempts?.length;
  let skipped = wasSkipped(row);
  let reason = skipped ? depleted.get(from) : beforeWork(row);
  let spent = row.durationMs;
  const attempts = [...(row.attempts ?? [])];
  const deadline = Date.now() + options.timeout - spent;
  for (const leg of options.alternatives) {
    if (!reason || stop() || deadline - Date.now() < 1000) break;
    if (depleted.has(leg.providerId)) continue;
    const event = {id: task.id, from, to: leg.providerId, cause: reason, skipped};
    options.notify(event);
    row = await options.run(leg, deadline - Date.now());
    spent += row.durationMs;
    attempts.push(...(row.attempts ?? []));
    from = leg.providerId;
    skipped = wasSkipped(row);
    reason = skipped ? depleted.get(from) : beforeWork(row);
    if (reason) depleted.set(from, reason);
  }
  return row === initial ? row : { ...row, attempts, durationMs: spent };
}

// Side calls do not occupy another Build permit. A queued call can still be cancelled.
export class ReviewPool {
  private readonly gate: WorkerGate;
  constructor(readonly limit: number, readonly pool: string) {
    this.gate = new WorkerGate(limit);
  }
  get peak(): number { return this.gate.peakWorkers; }
  async use<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const permit = await this.gate.enter({pool:this.pool, limit:this.limit}, signal);
    if (!permit) throw new Error("cancelled");
    try {
      signal.throwIfAborted();
      permit.start();
      return await work();
    } finally { permit.release(); }
  }
}
