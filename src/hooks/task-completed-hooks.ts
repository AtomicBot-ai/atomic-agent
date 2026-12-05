import type { PlanItem, PlanSnapshot } from "../agent/plan/plan-snapshot.js";
import { compressToolResult } from "../compressor/result-compressor.js";
import type { ToolDefinition, ToolRegistry } from "../tools/tool-registry.js";
import { sessionHookBase, type SessionHookEngine } from "./session-hook-engine.js";

/** The tool whose checklist steps are this agent's "tasks". */
export const TASK_LIST_TOOL = "plan.update";

/** Sessions whose last accepted plan the wrapper remembers; the oldest is dropped past this. */
const MAX_REMEMBERED_SESSIONS = 256;

/** A checklist step the model just marked done. `index` is 0-based. */
export interface CompletedStep {
  index: number;
  step: string;
}

/**
 * Steps that are done in `next` and were not done before: a step whose
 * text was already done in `previous` is not completed again. Matched by
 * text, since the model resends the whole list and may reorder it.
 */
export function newlyCompletedSteps(previous: readonly PlanItem[], next: readonly PlanItem[]): CompletedStep[] {
  const doneBefore = new Set(previous.filter((item) => item.status === "done").map((item) => item.step));
  const out: CompletedStep[] = [];
  next.forEach((item, index) => {
    if (item.status === "done" && !doneBefore.has(item.step)) out.push({ index, step: item.step });
  });
  return out;
}

/**
 * Claude Code's `TaskCompleted` (ATO-2462). Claude Code fires it when an
 * agent marks an item of its task list completed (`TaskUpdate`); the
 * agent's own task list here is the `plan.update` checklist, so it fires
 * for every step a `plan.update` call moves to done. Exit 2 (or
 * `continue: false`) refuses the call: the plan is not changed and the
 * hook's stderr comes back to the model as the tool error, so it can
 * finish the work and mark the step again. The matcher is ignored, as in
 * Claude Code.
 */
export class TaskCompletedHooks {
  constructor(private readonly engine: Pick<SessionHookEngine, "runEvent" | "matching">) {}

  configured(): boolean {
    return this.engine.matching("TaskCompleted").length > 0;
  }

  /** The refusal reason, or undefined when every step may be marked done. */
  async check(facts: { sessionId: string; cwd: string; steps: readonly CompletedStep[]; signal?: AbortSignal }): Promise<string | undefined> {
    const verdicts = await Promise.all(
      facts.steps.map((step) =>
        this.engine.runEvent(
          "TaskCompleted",
          {
            ...sessionHookBase("TaskCompleted", facts),
            task_id: String(step.index + 1),
            task_subject: step.step,
            atomic_source: TASK_LIST_TOOL,
          },
          { cwd: facts.cwd, ...(facts.signal ? { signal: facts.signal } : {}) },
        ),
      ),
    );
    const reasons = verdicts.map((v, i) => (v.block !== undefined ? `"${facts.steps[i]!.step}": ${v.block}` : undefined));
    const kept = reasons.filter((r): r is string => r !== undefined);
    return kept.length > 0 ? kept.join("\n") : undefined;
  }
}

/**
 * Wrap `plan.update` so a step moved to done first passes the
 * TaskCompleted hooks. The previous plan is the newer of the one this
 * wrapper last accepted for the session and the stored one
 * (`storedPlan`, which also covers a plan seeded from plan mode and a
 * restart). With no TaskCompleted hook configured the call is untouched.
 */
export function withTaskCompletedHooks(
  inner: ToolDefinition,
  hooks: TaskCompletedHooks,
  storedPlan: (sessionId: string) => PlanSnapshot | null | undefined,
): ToolDefinition {
  const accepted = new Map<string, PlanSnapshot>();
  const remember = (sessionId: string, plan: PlanSnapshot): void => {
    accepted.delete(sessionId);
    accepted.set(sessionId, plan);
    if (accepted.size > MAX_REMEMBERED_SESSIONS) accepted.delete(accepted.keys().next().value as string);
  };
  return {
    ...inner,
    async run(args, ctx) {
      const result = await inner.run(args, ctx);
      const plan = (result.details as Record<string, unknown> | undefined)?.planSnapshot as PlanSnapshot | undefined;
      if (result.status !== "ok" || !plan || !Array.isArray(plan.items)) return result;
      if (hooks.configured()) {
        const stored = storedPlan(ctx.sessionId) ?? undefined;
        const mine = accepted.get(ctx.sessionId);
        const previous = mine && (!stored || mine.updatedAt >= stored.updatedAt) ? mine : stored;
        const steps = newlyCompletedSteps(previous?.items ?? [], plan.items);
        if (steps.length > 0) {
          const reason = await hooks.check({ sessionId: ctx.sessionId, cwd: ctx.workingDir, steps, signal: ctx.signal });
          if (reason !== undefined) {
            return compressToolResult({
              tool: inner.name,
              status: "error",
              output: `Blocked by a TaskCompleted hook; the plan was not changed and these steps are not done:\n${reason}`,
              details: { hookBlocked: "TaskCompleted", steps: steps.map((s) => s.step) },
            });
          }
        }
      }
      remember(ctx.sessionId, plan);
      return result;
    },
  };
}

/** Put the TaskCompleted check around the registered `plan.update`. No-op when it is not registered. */
export function installTaskCompletedHooks(
  registry: Pick<ToolRegistry, "has" | "get" | "register">,
  engine: Pick<SessionHookEngine, "runEvent" | "matching">,
  storedPlan: (sessionId: string) => PlanSnapshot | null | undefined,
): void {
  if (!registry.has(TASK_LIST_TOOL)) return;
  registry.register(withTaskCompletedHooks(registry.get(TASK_LIST_TOOL), new TaskCompletedHooks(engine), storedPlan));
}
