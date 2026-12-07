import { describe, expect, it, vi } from "vitest";

import type { AgentRuntime } from "../../runtime/bootstrap.js";
import { TasksOrchestrator } from "./tasks-orchestrator.js";

/** ATO-4571: task_created / task_action, the desktop's names, from the Tasks tab. */
function setup(cancelStatus: string | null, ran: boolean) {
  const reportProductEvent = vi.fn();
  const runtime = {
    taskRunner: {
      create: vi.fn(() => ({ id: "t1" })),
      cancel: vi.fn(() => (cancelStatus === null ? null : { status: cancelStatus })),
      runOne: vi.fn(async () => (ran ? { status: "completed" } : null)),
    },
    taskStore: { list: () => [] },
    reportProductEvent,
  } as unknown as AgentRuntime;
  const tasks = new TasksOrchestrator(runtime, { emit: vi.fn() } as never, {
    getCurrentSessionId: () => "chat",
    switchSession: () => undefined,
  });
  return { tasks, reportProductEvent };
}

describe("TasksOrchestrator analytics", () => {
  it("sends task_created with the schedule kind only, never the message", () => {
    const { tasks, reportProductEvent } = setup("cancelled", true);
    tasks.createTask({ schedule: { kind: "interval", everyMs: 60_000 }, message: "email my boss", kind: "interval" } as never);
    expect(reportProductEvent.mock.calls).toEqual([[{ name: "task_created", kind: "interval" }]]);
  });

  it("sends task_action cancel only when the task was cancelled", () => {
    const done = setup("cancelled", true);
    done.tasks.cancelTask("t1");
    expect(done.reportProductEvent.mock.calls).toEqual([[{ name: "task_action", action: "cancel" }]]);
    const finished = setup("completed", true);
    finished.tasks.cancelTask("t1");
    expect(finished.reportProductEvent).not.toHaveBeenCalled();
  });

  it("sends task_action run once a run was claimed", async () => {
    const ran = setup(null, true);
    ran.tasks.runNow("t1");
    await vi.waitFor(() => expect(ran.reportProductEvent).toHaveBeenCalledWith({ name: "task_action", action: "run" }));
    const skipped = setup(null, false);
    skipped.tasks.runNow("t1");
    await new Promise((r) => setTimeout(r, 0));
    expect(skipped.reportProductEvent).not.toHaveBeenCalled();
  });
});
