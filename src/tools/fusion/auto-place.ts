import { estimateTaskCostUsd, formatEstimateUsd } from "./cost-estimate.js";
import type { TaskLeg } from "./role-models.js";
import { estimatedOutputTokens, formatEstimateMs, type OutputEstimate } from "./worker-fit.js";
import type { WorkerPricing } from "./worker-result.js";

/**
 * The "local or cloud" rule for Fusion tasks (ATO-1589, ATO-2815). Pure:
 * no I/O, no clock, no config read. `fusion.delegate` calls it through
 * `auto-place-dispatch.ts` (ATO-2816).
 *
 * Decisions it follows:
 *  - 18.11 (ATO-1589, variant A): a task on the local worker leg that
 *    will not fit its time limit at the measured speed may go to the
 *    cloud without asking, but only within the turn's spend cap. Off by
 *    default (`llm.runMode.fusion.autoPlace`).
 *  - 03.12 (ATO-2813, variant C): the cloud model is never guessed. Only
 *    the explicitly configured `autoPlaceProvider` may receive the task.
 *    Without one the person is asked; with nobody to ask (a scheduled
 *    task, a channel with no owner online) the task stays local with a
 *    warning.
 *
 * The order, per task:
 *  1. Rule off: unchanged.
 *  2. The planner chose (a `model`, or a `role` with its own model): unchanged.
 *  3. The local leg is marked as not answering: it must move.
 *     Otherwise: no measured speed or no output estimate: unchanged; fits
 *     its limit (shared-GPU time, as `checkWorkerFit` counts it): unchanged;
 *     does not fit: it must move.
 *  4. Must move, no configured target: ask the person, or stay with a warning.
 *  5. Must move, no turn spend cap, or the target cannot be priced: stays,
 *     with the reason. Over what is left of the cap (counting tasks moved
 *     earlier in this call): stays, with the reason.
 *  6. Otherwise: runs on the target.
 */

export interface PlaceTask extends OutputEstimate {
  id: string;
  /** Where `resolveTaskLegs` put it. */
  leg: TaskLeg;
  /** The planner named a `model` (even the worker leg's): never moved. */
  pinned: boolean;
  /** The time limit the task runs under locally, in ms. */
  budgetMs: number;
  /** Instructions + deliverable length, for the price forecast. */
  briefChars: number;
}

export interface AutoPlaceTarget {
  leg: TaskLeg;
  /** `undefined`: no price known, the move cannot be held to the cap. */
  pricing: WorkerPricing | undefined;
}

export interface AutoPlaceInput {
  /** `llm.runMode.fusion.autoPlace`. */
  enabled: boolean;
  serialWave?: ReadonlyMap<string,number>;
  tasks: readonly PlaceTask[];
  /** Measured single-stream speed of the local leg; `null` = not measured. */
  tokensPerSecond: number | null;
  /** Local workers running at once (they share one GPU). */
  concurrency: number;
  /** The configured `autoPlaceProvider`, or `null` (never a guess). */
  target: AutoPlaceTarget | null;
  /** What is left of the turn's spend cap in USD; `null` = no cap set. */
  budgetLeftUsd: number | null;
  /** `LocalLegHealth.isSuspect` for the worker leg. */
  localLegStuck: boolean;
  /** A person can be asked now (an interactive surface is attached). */
  canAsk: boolean;
}

/**
 * - `keep`: runs on `task.leg`, as resolved.
 * - `cloud`: runs on the target's leg.
 * - `ask`: does not fit and no target is configured; ask the person.
 */
export type PlacementKind = "keep" | "cloud" | "ask";

export interface Placement {
  id: string;
  kind: PlacementKind;
  /** Where it runs for `keep` and `cloud`; the resolved leg for `ask`. */
  leg: TaskLeg;
  /** One short line for the task's row (ATO-1591 shows it). */
  reason: string;
  /** A `keep` that the rule would have moved: the row should warn. */
  warn?: true;
  /** The forecast for a `cloud` move, in USD. */
  costUsd?: number;
}

const TARGET_HINT = "set llm.runMode.fusion.autoPlaceProvider to send such tasks to the cloud";

/** A measured speed as the row shows it: whole above 10, one decimal below. */
function formatTps(tps: number): string {
  return tps >= 10 ? String(Math.round(tps)) : String(Math.round(tps * 10) / 10);
}

/** Why the task must leave the local leg, or why it stays. */
function mustMove(task: PlaceTask, input: AutoPlaceInput, delay=0): { why: string } | { stay: string } {
  if (input.localLegStuck) return { why: "the local model is not answering" };
  const tps = input.tokensPerSecond;
  if (tps === null || !Number.isFinite(tps) || tps <= 0) return { stay: "no measured local speed yet" };
  const tokens = estimatedOutputTokens(task);
  if (tokens === null) return { stay: "no output estimate" };
  const width = Math.max(1, Math.floor(input.concurrency));
  const ms = delay + (tokens / tps) * 1000 * width;
  if (ms <= task.budgetMs) {
    return {
      stay: `fits locally (~${formatEstimateMs(ms)} of ${formatEstimateMs(task.budgetMs)} at ${formatTps(tps)} tok/s)`,
    };
  }
  return {
    why: `~${formatEstimateMs(ms)} at ${formatTps(tps)} tok/s locally, over its ${formatEstimateMs(task.budgetMs)} limit`,
  };
}

/** Decide where each task runs. Order of `tasks` is the order the cap is spent in. */
export function placeTasks(input: AutoPlaceInput): Placement[] {
  let left = input.budgetLeftUsd;
  const queued = new Map<number, number>();
  const decide=(task: PlaceTask):Placement => {
    const keep = (reason: string, warn = false): Placement => ({
      id: task.id,
      kind: "keep",
      leg: task.leg,
      reason,
      ...(warn ? { warn: true as const } : {}),
    });
    if (!input.enabled) return keep("auto-place is off");
    if (task.pinned || !task.leg.isWorkerLeg) return keep("the planner chose its model");
    const wave=input.serialWave?.get(task.id);
    const delay=wave===undefined?0:queued.get(wave)??0;
    const verdict = mustMove(task, input, delay);
    if ("stay" in verdict) return keep(verdict.stay);
    const why = delay ? "local queue ~"+Math.ceil(delay)+" ms, "+verdict.why : verdict.why;
    const target = input.target;
    if (target === null) {
      return input.canAsk
        ? { id: task.id, kind: "ask", leg: task.leg, reason: `${why}; no cloud model is set for this, asking you` }
        : keep(`${why}; stays local: no cloud model is set (${TARGET_HINT})`, true);
    }
    if (left === null) return keep(`${why}; stays local: no turn spend cap is set`, true);
    const cost = estimateTaskCostUsd(task, target.pricing);
    if (cost === null) {
      const missing =
        estimatedOutputTokens(task) === null
          ? "no output estimate to price it against the cap"
          : `${target.leg.model} has no price to hold to the cap`;
      return keep(`${why}; stays local: ${missing}`, true);
    }
    if (cost > left) {
      return keep(
        `${why}; stays local: ≈${formatEstimateUsd(cost)} is over the ${formatEstimateUsd(left)} left in this turn`,
        true,
      );
    }
    left -= cost;
    return {
      id: task.id,
      kind: "cloud",
      leg: target.leg,
      reason: `${why}; sent to ${target.leg.model} (≈${formatEstimateUsd(cost)})`,
      costUsd: cost,
    };
  };
  return input.tasks.map(task=>{
    const placement=decide(task);
    const wave=input.serialWave?.get(task.id);
    const speed=input.tokensPerSecond;
    if (wave!==undefined && task.leg.isWorkerLeg && placement.kind!=="cloud" &&
        speed!==null && Number.isFinite(speed) && speed>0) {
      queued.set(wave,(queued.get(wave)??0)+(estimatedOutputTokens(task)??0)*1000/speed);
    }
    return placement;
  });
}
