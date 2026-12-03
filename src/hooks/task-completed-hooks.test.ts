import { describe, expect, it, vi } from "vitest";
import type { PlanSnapshot } from "../agent/plan/plan-snapshot.js";
import { planUpdateTool } from "../tools/plan/plan-update.js";
import { ToolRegistry, type ToolContext } from "../tools/tool-registry.js";
import { parseHooksObject } from "./hook-config.js";
import type { HookRunResult } from "./hook-runner.js";
import type { HookCommand } from "./hook-types.js";
import { SessionHookEngine } from "./session-hook-engine.js";
import { installTaskCompletedHooks, newlyCompletedSteps, TaskCompletedHooks, withTaskCompletedHooks } from "./task-completed-hooks.js";

const source = { kind: "user" as const, file: "/s/hooks.json" };
const entry = (command: string) => [{ matcher: "", hooks: [{ type: "command", command }] }];
const ctx = { workingDir: "/work", sessionId: "s1", stepIndex: 0, signal: new AbortController().signal } as ToolContext;
const steps = (...items: Array<[string, "pending" | "in_progress" | "done"]>) => items.map(([step, status]) => ({ step, status }));

function setup(hooks: Record<string, unknown>, answer: Partial<HookRunResult> = {}, stored?: PlanSnapshot) {
  const inputs: Array<Record<string, unknown>> = [];
  const run = vi.fn(async (_hook: HookCommand, input: unknown) => {
    inputs.push(input as Record<string, unknown>);
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1, ...answer };
  });
  const engine = new SessionHookEngine({ stateDir: "/s", load: () => parseHooksObject({ hooks }, source), run });
  const tool = withTaskCompletedHooks(planUpdateTool, new TaskCompletedHooks(engine), () => stored);
  return { tool, run, inputs };
}

describe("TaskCompleted hooks on plan.update (ATO-2462)", () => {
  it("finds the steps newly marked done, by text", () => {
    expect(newlyCompletedSteps(steps(["a", "done"], ["b", "pending"]), steps(["b", "done"], ["a", "done"], ["c", "done"])))
      .toEqual([{ index: 0, step: "b" }, { index: 2, step: "c" }]);
    expect(newlyCompletedSteps([], steps(["a", "in_progress"]))).toEqual([]);
  });

  it("exit 2 refuses the call: the plan is not changed and stderr comes back as the tool error", async () => {
    const { tool, inputs } = setup({ TaskCompleted: entry("gate") }, { exitCode: 2, stderr: "tests are still red" });
    const res = await tool.run({ items: steps(["write code", "done"], ["run tests", "pending"]) }, ctx);
    expect(res.status).toBe("error");
    expect(res.summary).toContain("tests are still red");
    expect((res.details as Record<string, unknown>).planSnapshot).toBeUndefined();
    expect(inputs).toEqual([expect.objectContaining({
      hook_event_name: "TaskCompleted", session_id: "s1", cwd: "/work", task_id: "1", task_subject: "write code",
    })]);
  });

  it("continue: false refuses too", async () => {
    const { tool } = setup({ TaskCompleted: entry("gate") }, { stdout: JSON.stringify({ continue: false, stopReason: "no changelog" }) });
    const res = await tool.run({ items: steps(["ship", "done"]) }, ctx);
    expect(res.status).toBe("error");
    expect(res.summary).toContain("no changelog");
  });

  it("an accepted completion fires once: resending the same done step does not fire again", async () => {
    const { tool, run } = setup({ TaskCompleted: entry("gate") });
    const first = await tool.run({ items: steps(["a", "done"], ["b", "pending"]) }, ctx);
    expect(first.status).toBe("ok");
    expect((first.details as Record<string, unknown>).planSnapshot).toBeDefined();
    await tool.run({ items: steps(["a", "done"], ["b", "in_progress"]) }, ctx);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a step already done in the stored plan is not completed again", async () => {
    const stored: PlanSnapshot = { items: steps(["a", "done"]), updatedAt: 1 };
    const { tool, run } = setup({ TaskCompleted: entry("gate") }, {}, stored);
    await tool.run({ items: steps(["a", "done"], ["b", "pending"]) }, ctx);
    expect(run).not.toHaveBeenCalled();
  });

  it("with no TaskCompleted hook, nothing runs and the result is the tool's own", async () => {
    const { tool, run } = setup({ Stop: entry("x") });
    const res = await tool.run({ items: steps(["a", "done"]) }, ctx);
    expect(res.status).toBe("ok");
    expect(run).not.toHaveBeenCalled();
  });

  it("is installed around the registered plan.update", () => {
    const registry = new ToolRegistry();
    registry.register(planUpdateTool);
    const engine = new SessionHookEngine({ stateDir: "/s", load: () => parseHooksObject({ hooks: {} }, source) });
    installTaskCompletedHooks(registry, engine, () => undefined);
    expect(registry.get("plan.update")).not.toBe(planUpdateTool);
    expect(registry.get("plan.update").name).toBe("plan.update");
  });
});
