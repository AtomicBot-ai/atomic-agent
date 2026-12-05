import { describe, expect, it, vi } from "vitest";
import { IDLE_PROMPT_DELAY_MS, IdlePromptNotifier, idlePromptInput, type IdleClock } from "./idle-prompt-notifier.js";

/** A clock whose timers run only when the test says so. */
function fakeClock() {
  const timers = new Map<number, { fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }>();
  let next = 1;
  const clock: IdleClock = {
    setTimeout: (fn, ms) => {
      const id = next++;
      const unref = vi.fn();
      timers.set(id, { fn, ms, unref });
      return { id, unref };
    },
    clearTimeout: (handle) => {
      timers.delete((handle as { id: number }).id);
    },
  };
  const runAll = () => {
    for (const [id, t] of [...timers]) {
      timers.delete(id);
      t.fn();
    }
  };
  return { clock, timers, runAll };
}

describe("IdlePromptNotifier (ATO-2462)", () => {
  it("fires once, 60 s after arming, with an unref'd timer", () => {
    const { clock, timers, runAll } = fakeClock();
    const fire = vi.fn();
    const idle = new IdlePromptNotifier(fire, clock);
    idle.arm("s1", "/work");
    expect([...timers.values()].map((t) => t.ms)).toEqual([IDLE_PROMPT_DELAY_MS]);
    expect([...timers.values()][0]!.unref).toHaveBeenCalled();
    expect(fire).not.toHaveBeenCalled();
    runAll();
    expect(fire).toHaveBeenCalledWith("s1", "/work");
  });

  it("one timer per session; after it fires nothing re-arms until the next message cancels", () => {
    const { clock, timers, runAll } = fakeClock();
    const fire = vi.fn();
    const idle = new IdlePromptNotifier(fire, clock);
    idle.arm("s1", "/work");
    idle.arm("s1", "/work");
    expect(timers.size).toBe(1);
    runAll();
    idle.arm("s1", "/work");
    expect(timers.size).toBe(0);
    expect(fire).toHaveBeenCalledTimes(1);
    idle.cancel("s1");
    idle.arm("s1", "/work");
    runAll();
    expect(fire).toHaveBeenCalledTimes(2);
  });

  it("cancel and cancelAll clear pending timers, so nothing fires", () => {
    const { clock, timers, runAll } = fakeClock();
    const fire = vi.fn();
    const idle = new IdlePromptNotifier(fire, clock);
    idle.arm("s1", "/a");
    idle.arm("s2", "/b");
    idle.cancel("s1");
    expect(idle.pending()).toBe(1);
    idle.cancelAll();
    expect(timers.size).toBe(0);
    expect(idle.pending()).toBe(0);
    runAll();
    expect(fire).not.toHaveBeenCalled();
  });

  it("the stdin carries Claude Code's notification_type", () => {
    expect(idlePromptInput({ session_id: "s1" })).toMatchObject({
      session_id: "s1", notification_type: "idle_prompt", message: "Atomic Agent is waiting for your input",
    });
  });
});
