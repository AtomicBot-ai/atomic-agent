import { describe, expect, it, vi } from "vitest";
import { createRuntimeLifecycle, SESSION_END_HOOKS_GRACE_MS, type RuntimeLifecycleResources } from "./runtime-lifecycle.js";

function fixture(events: string[], schedulerStopped: Promise<void> = Promise.resolve()) {
  const naming = new AbortController();
  naming.signal.addEventListener("abort", () => events.push("naming.abort"));
  const pending = new Set([naming]);
  const close = (name: string) => ({ close: () => { events.push(`${name}.close`); } });
  const resources: RuntimeLifecycleResources = {
    sessionStore: {
      releaseOwnTurns: (_ending, options) => { events.push(options?.keepMarks ? "release.standin" : "release.final"); return 0; },
      ...close("session"),
    },
    logger: { warn: (message) => { events.push(`warn:${message}`); } },
    steeringInbox: { clearAll: () => { events.push("steering.clear"); } },
    shellJobs: { endAll: () => { events.push("shell.endAll"); return []; } },
    reflectionRunner: { abortPending: () => { events.push("reflection.abort"); } },
    pendingSessionNamings: pending,
    turnsInFlight: { settleCancelled: async (grace) => { events.push(`turns.settle:${grace}`); return 0; } },
    browserBackend: { shutdown: async () => { events.push("browser.stop"); } },
    mcpManager: { shutdown: async () => { events.push("mcp.stop"); } },
    profileStore: close("profile"), notesStore: close("notes"),
    lessonStore: close("lesson"), procedureStore: close("procedure"),
    taskStore: close("task"),
    taskRunner: { stop: async (grace) => { events.push(`tasks.stop:${grace}`); return 0; } },
    scheduler: { stop: (grace) => { events.push(`scheduler.stop:${grace}`); return schedulerStopped; } },
    telegramChannelForShutdown: { stop: async () => { events.push("telegram.stop"); } },
    discordChannelForShutdown: { stop: async () => { events.push("discord.stop"); } },
    swarmForShutdown: { stopAll: async () => { events.push("swarm.stop"); } },
    consolidatorJob: { stop: async () => { events.push("consolidator.stop"); } },
    analytics: { shutdown: async () => { events.push("analytics.stop"); } },
    errorReporter: { shutdown: async () => { events.push("reporter.stop"); } },
  };
  return { resources, pending, naming };
}

const order = [
  "release.standin", "tasks.stop:1500", "scheduler.stop:1500", "steering.clear", "shell.endAll",
  "reflection.abort", "naming.abort", "telegram.stop", "discord.stop",
  "swarm.stop", "mcp.stop", "browser.stop", "turns.settle:1500",
  "release.final", "session.close", "profile.close", "lesson.close",
  "procedure.close", "notes.close", "consolidator.stop", "task.close",
  "analytics.stop", "reporter.stop",
];

describe("runtime lifecycle ownership", () => {
  it("preserves ordered teardown and reads resources connected after construction", async () => {
    const events: string[] = [];
    const { resources, naming, pending } = fixture(events);
    let connected = false;
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      get scheduler() { return connected ? resources.scheduler : null; },
      get telegramChannelForShutdown() { return connected ? resources.telegramChannelForShutdown : null; },
      get consolidatorJob() { return connected ? resources.consolidatorJob : null; },
      get analytics() { return connected ? resources.analytics : null; },
      get errorReporter() { return connected ? resources.errorReporter : null; },
    });
    expect(lifecycle.isShutdown()).toBe(false);
    connected = true;
    await lifecycle.shutdown();
    expect(events).toEqual(order);
    expect(naming.signal.aborted).toBe(true);
    expect(pending.size).toBe(0);
    expect(lifecycle.isShutdown()).toBe(true);
    await lifecycle.shutdown();
    expect(events).toEqual(order);
  });

  it("a crashed shutdown (memory guard) stops task runs as crashed, a normal one does not (ATO-1419)", async () => {
    const seen: Array<{ crashed?: boolean } | undefined> = [];
    for (const options of [{ crashed: true }, undefined]) {
      const { resources } = fixture([]);
      const lifecycle = createRuntimeLifecycle({
        ...resources,
        taskRunner: { stop: async (_grace, stopOptions) => { seen.push(stopOptions); return 0; } },
      });
      await lifecycle.shutdown(options);
    }
    expect(seen[0]).toEqual({ crashed: true });
    expect(seen[1]?.crashed).toBeFalsy();
  });

  it("gives a late app_closed one more chance after stopped turns settle, right before the analytics flush (ATO-4755)", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      beforeAnalyticsFlush: () => { events.push("app_closed"); },
    });
    await lifecycle.shutdown();
    const at = (name: string) => events.indexOf(name);
    expect(at("app_closed")).toBeGreaterThan(at("turns.settle:1500"));
    expect(at("app_closed")).toBe(at("analytics.stop") - 1);
  });

  it("a throwing beforeAnalyticsFlush still flushes analytics (ATO-4755)", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      beforeAnalyticsFlush: () => { throw new Error("boom"); },
    });
    await lifecycle.shutdown();
    expect(events).toEqual(order);
  });

  it("aborts an in-flight prompt enhance on shutdown", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    const enhance = new AbortController();
    const pendingPromptEnhances = new Set([enhance]);
    const lifecycle = createRuntimeLifecycle({ ...resources, pendingPromptEnhances });
    await lifecycle.shutdown();
    expect(enhance.signal.aborted).toBe(true);
    expect(pendingPromptEnhances.size).toBe(0);
  });

  it("keeps the existing scheduler drain position and immediate second-shutdown return", async () => {
    const events: string[] = [];
    let release: () => void = () => {};
    const schedulerStopped = new Promise<void>((resolve) => { release = resolve; });
    const { resources } = fixture(events, schedulerStopped);
    let storesClosed: () => void = () => {};
    const closed = new Promise<void>((resolve) => { storesClosed = resolve; });
    const lifecycle = createRuntimeLifecycle({ ...resources, notesStore: { close: () => { resources.notesStore.close(); storesClosed(); } } });
    const first = lifecycle.shutdown();
    await closed;
    expect(events).toEqual(order.slice(0, 19));
    await lifecycle.shutdown();
    expect(events).toEqual(order.slice(0, 19));
    release();
    await first;
    expect(events).toEqual(order);
  });

  it("continues best-effort cleanup after channel/store errors without a borrowed-handle close", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      telegramChannelForShutdown: { stop: async () => { events.push("telegram.stop"); throw new Error("offline"); } },
      profileStore: { close: () => { events.push("profile.close"); throw new Error("closed"); } },
      turnsInFlight: { settleCancelled: async (grace) => { events.push(`turns.settle:${grace}`); return 2; } },
    });
    await lifecycle.shutdown();
    expect(events.filter((event) => !event.startsWith("warn:"))).toEqual(order);
    expect(events.filter((event) => event.startsWith("warn:"))).toEqual([
      "warn:telegram: shutdown failed", "warn:stopped turns still running at shutdown; recorded as interrupted",
    ]);
  });

  it("says it is stopping from beginShutdown on, before the teardown runs (ATO-1688)", async () => {
    const events: string[] = [];
    const lifecycle = createRuntimeLifecycle(fixture(events).resources);
    expect(lifecycle.isStopping()).toBe(false);
    lifecycle.beginShutdown();
    expect(lifecycle.isStopping()).toBe(true);
    expect(lifecycle.isShutdown()).toBe(false);
    expect(events).toEqual([]);
    await lifecycle.shutdown();
    expect(lifecycle.isStopping()).toBe(true);
    expect(lifecycle.isShutdown()).toBe(true);
  });

  it("a shutdown with no beginShutdown before it is not stopping: the host's own stop stands (ATO-1688)", async () => {
    const lifecycle = createRuntimeLifecycle(fixture([]).resources);
    await lifecycle.shutdown();
    expect(lifecycle.isStopping()).toBe(false);
  });

  it("waits for the bounded task stop before closing its store and reports unfinished runs", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    let stopped: (count: number) => void = () => {};
    const taskRunsStopped = new Promise<number>((resolve) => { stopped = resolve; });
    let closed: () => void = () => {};
    const storesClosed = new Promise<void>((resolve) => { closed = resolve; });
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      taskRunner: { stop: (grace) => { events.push(`tasks.stop:${grace}`); return taskRunsStopped; } },
      notesStore: { close: () => { resources.notesStore.close(); closed(); } },
    });
    const shutdown = lifecycle.shutdown();
    await storesClosed;
    expect(events).not.toContain("task.close");
    stopped(2);
    await shutdown;
    expect(events).toContain("warn:task runs still going at shutdown; left for the next boot");
    expect(events.indexOf("task.close")).toBeGreaterThan(events.indexOf("warn:task runs still going at shutdown; left for the next boot"));
  });

  it("warns for rejected task and scheduler stops while completing cleanup", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      taskRunner: { stop: async (grace) => { events.push(`tasks.stop:${grace}`); throw new Error("task stop failed"); } },
      scheduler: { stop: async (grace) => { events.push(`scheduler.stop:${grace}`); throw new Error("scheduler stop failed"); } },
    });
    await lifecycle.shutdown();
    expect(events.filter((event) => !event.startsWith("warn:"))).toEqual(order);
    expect(events.filter((event) => event.startsWith("warn:"))).toEqual([
      "warn:stopping task runs failed", "warn:scheduler stop failed",
    ]);
  });

  it("aborts the embedding backfill with the other memory work and waits for it before closing the notes store", async () => {
    const events: string[] = [];
    const { resources } = fixture(events);
    let settle: () => void = () => {};
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const lifecycle = createRuntimeLifecycle({
      ...resources,
      embeddingBackfill: { stop: async () => { events.push("backfill.stop"); await settled; events.push("backfill.settled"); } },
    });
    const shutdown = lifecycle.shutdown();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events.indexOf("backfill.stop")).toBe(events.indexOf("naming.abort") + 1);
    expect(events).not.toContain("notes.close");
    settle();
    await shutdown;
    expect(events.indexOf("backfill.settled")).toBeLessThan(events.indexOf("notes.close"));
    expect(events.filter((event) => !event.startsWith("backfill."))).toEqual(order);
  });

  it("fires SessionEnd hooks for open sessions before tasks stop, and a slow hook does not hold the quit (ATO-2462)", async () => {
    vi.useFakeTimers();
    try {
      const events: string[] = [];
      const { resources } = fixture(events);
      const lifecycle = createRuntimeLifecycle({
        ...resources,
        sessionHooks: { endAll: () => { events.push("hooks.endAll"); return new Promise<void>(() => undefined); } },
      });
      const shutdown = lifecycle.shutdown();
      await vi.advanceTimersByTimeAsync(SESSION_END_HOOKS_GRACE_MS);
      await shutdown;
      expect(events.indexOf("hooks.endAll")).toBe(events.indexOf("release.standin") + 1);
      expect(events.filter((event) => event !== "hooks.endAll")).toEqual(order);
    } finally {
      vi.useRealTimers();
    }
  });

});
