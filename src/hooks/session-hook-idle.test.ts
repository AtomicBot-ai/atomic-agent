import { describe, expect, it, vi } from "vitest";
import { parseHooksObject } from "./hook-config.js";
import type { HookRunResult } from "./hook-runner.js";
import type { HookCommand } from "./hook-types.js";
import type { IdleClock } from "./idle-prompt-notifier.js";
import { SessionHookEngine } from "./session-hook-engine.js";

const source = { kind: "user" as const, file: "/s/hooks.json" };
const ok: HookRunResult = { exitCode: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
const entry = (command: string, matcher = "") => [{ matcher, hooks: [{ type: "command", command }] }];

function setup(hooks: Record<string, unknown>) {
  const timers = new Map<number, () => void>();
  let next = 1;
  const idleClock: IdleClock = {
    setTimeout: (fn) => {
      const id = next++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
  };
  const inputs: Record<string, Record<string, unknown>> = {};
  const run = vi.fn(async (hook: HookCommand, input: unknown) => {
    inputs[hook.command] = input as Record<string, unknown>;
    return ok;
  });
  const engine = new SessionHookEngine({ stateDir: "/s", load: () => parseHooksObject({ hooks }, source), run, idleClock });
  const elapse = () => {
    for (const [id, fn] of [...timers]) {
      timers.delete(id);
      fn();
    }
  };
  return { engine, run, inputs, timers, elapse };
}

describe("idle_prompt Notification (ATO-2462)", () => {
  it("fires Notification with notification_type idle_prompt a minute after a reply, matched on the type", async () => {
    const { engine, run, inputs, elapse } = setup({ Notification: [...entry("idle", "idle_prompt"), ...entry("perm", "permission_prompt")] });
    engine.turnIdle("s1", "/work");
    expect(run).not.toHaveBeenCalled();
    elapse();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(inputs.idle).toMatchObject({
      hook_event_name: "Notification", session_id: "s1", cwd: "/work", notification_type: "idle_prompt",
    });
    expect(inputs.perm).toBeUndefined();
  });

  it("arms nothing when no Notification hook matches idle_prompt", () => {
    const { engine, timers } = setup({ Notification: entry("perm", "permission_prompt") });
    engine.turnIdle("s1", "/work");
    expect(timers.size).toBe(0);
  });

  it("the next user message, the session's end and shutdown clear the timer", async () => {
    const { engine, run, timers } = setup({ Notification: entry("idle", "idle_prompt") });
    engine.turnIdle("s1", "/work");
    await engine.beforeTurn({ sessionId: "s1", cwd: "/work", prompt: "more", isNewSession: false });
    expect(timers.size).toBe(0);
    engine.turnIdle("s1", "/work");
    await engine.endSession("s1", "deleted");
    expect(timers.size).toBe(0);
    engine.turnIdle("s2", "/other");
    await engine.endAll();
    expect(timers.size).toBe(0);
    expect(run.mock.calls.filter(([, input]) => (input as Record<string, unknown>).notification_type === "idle_prompt")).toHaveLength(0);
  });
});
