import {estimatedOutputTokens} from "./worker-fit.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { placeTasks, type AutoPlaceTarget, type Placement } from "./auto-place.js";
import type { DelegateTask } from "./delegate-args.js";
import type { TaskLeg } from "./role-models.js";
import type { WorkerPricing } from "./worker-result.js";

/**
 * Wires the "local or cloud" rule (`placeTasks`, ATO-2815) into a
 * fan-out (ATO-2816). Runs once per `fusion.delegate` call, after the
 * legs are resolved and the local speed is read, before the fit check.
 *
 * With `llm.runMode.fusion.autoPlace` off (`autoPlace` absent) it returns
 * at once and touches nothing: the fan-out runs exactly as before.
 *
 * With it on, a task moved to the cloud gets the target's leg in
 * `taskLegs` (`isWorkerLeg: false`), so from here on it is dispatched,
 * priced, width-capped (`cloudWorkers`) and reported like a task a role
 * model takes. Every task the rule judged gets a `local: …` / `cloud: …`
 * line in its leg's `note` (ATO-1591): the worker line shows it when the
 * task starts, the result row when it ends.
 */

export interface AutoPlaceDispatchInput {
  serialWave?: ReadonlyMap<string,number>;
  autoPlace: ResolvedRunMode["autoPlace"];
  tasks: readonly DelegateTask[];
  /** The call's own map, from `resolveTaskLegs`; entries are replaced, never mutated. */
  taskLegs: Map<string, TaskLeg>;
  /** The local leg's measured speed; `null` on a cloud worker leg. */
  tokensPerSecond: number | null;
  /** Local workers that run at once. */
  concurrency: number;
  /** The local time limit a task runs under (the fit check's own). */
  budgetMsFor: (task: DelegateTask) => number;
  /** What is left of the turn's spend cap; `null` = no cap. */
  budgetLeftUsd: number | null;
  localLegStuck: boolean;
  canAsk: boolean;
  pricingFor: (providerId: string, model: string) => WorkerPricing | undefined;
}

export interface AutoPlaceDispatch {
  /** The target's leg when at least one task moved, else `null`. */
  movedTo: TaskLeg | null;
  /** Tasks that run on the target. */
  cloudIds: string[];
  /** Tasks that will not fit and have no target, while a person can be asked. */
  askIds: string[];
  /** Tasks the rule wanted to move but kept local (warned on the row). */
  keptWithWarning: string[];
  /** Appended to the result for the orchestrator; "" when nothing to say. */
  plannerNote: string;
}

const nothing = (): AutoPlaceDispatch => ({ movedTo: null, cloudIds: [], askIds: [], keptWithWarning: [], plannerNote: "" });

function targetLegOf(target: NonNullable<NonNullable<ResolvedRunMode["autoPlace"]>["target"]>): TaskLeg {
  return {
    providerId: target.providerId,
    model: target.model ?? target.providerId,
    ...(target.turnModel === undefined ? {} : { turnModel: target.turnModel }),
    isWorkerLeg: false,
  };
}

/** The `local: …` / `cloud: …` line for the task's row. */
export function placementLine(placement: Placement): string {
  return `${placement.kind === "cloud" ? "cloud" : "local"}: ${placement.reason}`;
}

export function applyAutoPlace(input: AutoPlaceDispatchInput): AutoPlaceDispatch {
  if (input.autoPlace === undefined) return nothing();
  const targetLeg = input.autoPlace.target === null ? null : targetLegOf(input.autoPlace.target);
  const target: AutoPlaceTarget | null =
    targetLeg === null
      ? null
      : {
          leg: targetLeg,
          // No model set: nothing to price, so nothing moves (review round 1).
          pricing:
            input.autoPlace.target!.model === null
              ? undefined
              : input.pricingFor(targetLeg.providerId, targetLeg.model),
        };
  const judged = new Set<string>();
  const placeable = input.tasks.flatMap((task) => {
    const leg = input.taskLegs.get(task.id);
    if (leg === undefined) return [];
    const pinned = task.model !== undefined;
    if (!pinned && leg.isWorkerLeg) judged.add(task.id);
    return [
      {
        id: task.id,
        leg,
        pinned,
        budgetMs: input.budgetMsFor(task),
        briefChars: task.instructions.length + (task.deliverable?.length ?? 0),
        ...(task.outputTokens === undefined ? {} : { outputTokens: task.outputTokens }),
        ...(task.outputLines === undefined ? {} : { outputLines: task.outputLines }),
      },
    ];
  });
  if (input.serialWave) {
    // Match priority within each local lane. Preserve the order of the waves.
    const wave = input.serialWave;
    placeable.sort((a,b) => (wave.get(a.id)??0)-(wave.get(b.id)??0) ||
      (estimatedOutputTokens(b)??0)-(estimatedOutputTokens(a)??0));
  }
  const placements = placeTasks({
    enabled: true,
    tasks: placeable,
    ...(input.serialWave ? {serialWave:input.serialWave} : {}),
    tokensPerSecond: input.tokensPerSecond,
    concurrency: input.concurrency,
    target,
    budgetLeftUsd: input.budgetLeftUsd,
    localLegStuck: input.localLegStuck,
    canAsk: input.canAsk,
  });
  const cloudIds: string[] = [];
  const askIds: string[] = [];
  const keptWithWarning: string[] = [];
  // Review round 1: a target entry with no chat model was priced as
  // `<provider>` and the row read "<provider> has no price"; say what is
  // actually missing. Such a target never moves a task.
  const noModel = input.autoPlace.target !== null && input.autoPlace.target.model === null;
  for (const placement of placements) {
    if (!judged.has(placement.id)) continue;
    const before = input.taskLegs.get(placement.id)!;
    const line = placementLine(
      noModel && targetLeg !== null ? withNoModelReason(placement, targetLeg.providerId) : placement,
    );
    const note = before.note === undefined ? line : `${before.note}; ${line}`;
    if (placement.kind === "cloud") {
      cloudIds.push(placement.id);
      input.taskLegs.set(placement.id, { ...placement.leg, note });
      continue;
    }
    input.taskLegs.set(placement.id, { ...before, note });
    if (placement.kind === "ask") askIds.push(placement.id);
    else if (placement.warn === true) keptWithWarning.push(placement.id);
  }
  return {
    movedTo: cloudIds.length > 0 ? targetLeg : null,
    cloudIds,
    askIds,
    keptWithWarning,
    plannerNote: renderPlannerNote(askIds),
  };
}

/** The row reason for a target with no model set: name that, not a missing price. */
function withNoModelReason(placement: Placement, providerId: string): Placement {
  const priceless = `${providerId} has no price to hold to the cap`;
  if (placement.kind !== "keep" || !placement.reason.includes(priceless)) return placement;
  return {
    ...placement,
    reason: placement.reason.replace(priceless, `${providerId} has no model set (pick one in Manage › LLM)`),
  };
}

/**
 * Decision C (ATO-2813): with no cloud model configured the person is
 * asked, never a model guessed. The tool has no question of its own to
 * put (the answer is a model, not a yes or no), so it hands the question
 * to the orchestrator, the party talking to the person; the tasks still
 * run locally meanwhile, as they did before the rule existed.
 */
function renderPlannerNote(askIds: readonly string[]): string {
  if (askIds.length === 0) return "";
  const list = askIds.map((id) => `[${id}]`).join(", ");
  return (
    `\n\nAuto-place: ${list} will not fit this machine's time limit and no cloud model is set to take such tasks, so they ran locally. ` +
    "Ask the user which cloud model should take them (`llm.runMode.fusion.autoPlaceProvider`, or `/runmode autoplace on <provider>`), " +
    "or whether to keep them local; do not pick a model yourself."
  );
}
