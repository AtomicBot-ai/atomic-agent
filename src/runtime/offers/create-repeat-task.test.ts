import { describe, expect, it, vi } from "vitest";

import { createEmptySessionState, type SessionState } from "../../session/index.js";
import { TaskValidationError, type TaskRecord } from "../../tasks/index.js";
import { createRepeatTask, type CreateRepeatTaskDeps } from "./create-repeat-task.js";

function deps(create: CreateRepeatTaskDeps["taskRunner"]["create"]) {
  const saved: SessionState[] = [];
  const d = {
    taskRunner: { create: vi.fn(create) },
    createSession: vi.fn(({ metadata }: { metadata: Record<string, unknown> }) => createEmptySessionState({ id: "s-task", workingDir: "/default", metadata })),
    saveSession: vi.fn((s: SessionState) => void saved.push(s)),
    deleteSession: vi.fn(),
  };
  return { d, saved };
}

describe("createRepeatTask (ATO-4569)", () => {
  it("creates a cron task in its own session, in the request's folder, reporting to Telegram", () => {
    const { d, saved } = deps(() => ({ id: "t1" }) as TaskRecord);
    const record = createRepeatTask(d, {
      request: "summarize my inbox",
      cadence: "weekdays",
      workingDir: "/work/project",
      notifyTelegram: true,
      origin: "tui",
    });
    expect(record.id).toBe("t1");
    expect(saved[0]?.workingDir).toBe("/work/project");
    expect(saved[0]?.metadata).toMatchObject({ recurringTask: true, source: "post-reply-offer" });
    expect(d.taskRunner.create).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "s-task",
      userMessage: "summarize my inbox",
      origin: "tui",
      notify: "telegram",
      schedule: { kind: "cron", expression: "0 9 * * 1-5" },
    }));
  });

  it("runs at the hour the person picked, with no time zone so it is local time like tasks.cron", () => {
    const { d } = deps(() => ({ id: "t3" }) as TaskRecord);
    createRepeatTask(d, { request: "x", cadence: "weekly", hour: 18, notifyTelegram: false, origin: "http" });
    const schedule = d.taskRunner.create.mock.calls[0]?.[0].schedule;
    expect(schedule).toEqual({ kind: "cron", expression: "0 18 * * 1" });
    expect(schedule).not.toHaveProperty("tz");
  });

  it("does not ask for a report when Telegram is not paired", () => {
    const { d } = deps(() => ({ id: "t2" }) as TaskRecord);
    createRepeatTask(d, { request: "x", cadence: "daily", notifyTelegram: false, origin: "http" });
    expect(d.taskRunner.create.mock.calls[0]?.[0]).not.toHaveProperty("notify");
  });

  it("deletes the session it opened when the runner refuses the task", () => {
    const { d } = deps(() => {
      throw new TaskValidationError("schedule", "bad");
    });
    expect(() => createRepeatTask(d, { request: "x", cadence: "daily", notifyTelegram: false, origin: "tui" })).toThrow(TaskValidationError);
    expect(d.deleteSession).toHaveBeenCalledWith("s-task");
  });
});
