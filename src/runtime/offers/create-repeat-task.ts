import type { SessionState } from "../../session/session-state.js";
import type { TaskRecord, TaskRunner } from "../../tasks/index.js";
import { repeatCadenceCron, type RepeatCadence } from "./repeat-cadence.js";

export interface CreateRepeatTaskDeps {
  taskRunner: Pick<TaskRunner, "create">;
  /** `runtime.createSession`; the task gets a session of its own. */
  createSession(input: { metadata: Record<string, unknown>; persist: false }): SessionState;
  /** `runtime.sessionStore.save`. */
  saveSession(state: SessionState): void;
  /** `runtime.sessionStore.delete`, for a task the runner refused. */
  deleteSession(id: string): void;
}

export interface CreateRepeatTaskInput {
  request: string;
  cadence: RepeatCadence;
  /** The hour of day it runs, 0 to 23 (local time); 9 when absent. */
  hour?: number | undefined;
  /** The folder the request ran in; the repeats run there too. */
  workingDir?: string | undefined;
  /** Report each run to the paired Telegram owner. */
  notifyTelegram: boolean;
  origin: "tui" | "http";
}

/**
 * Accepting "Repeat this?" (ATO-4569): the same scheduled task
 * `tasks.cron` makes, in a session of its own (never the chat the offer
 * came from, so repeats do not pile into it), opened in the folder the
 * request ran in. Throws what `TaskRunner.create` throws; the session
 * opened for a refused task is deleted.
 */
export function createRepeatTask(deps: CreateRepeatTaskDeps, input: CreateRepeatTaskInput): TaskRecord {
  const fresh = deps.createSession({
    metadata: { recurringTask: true, scheduleKind: "cron", source: "post-reply-offer" },
    persist: false,
  });
  deps.saveSession(input.workingDir ? { ...fresh, workingDir: input.workingDir } : fresh);
  try {
    return deps.taskRunner.create({
      sessionId: fresh.id,
      userMessage: input.request,
      origin: input.origin,
      triggerSource: "user",
      maxAttempts: 1,
      maxSteps: null,
      ...(input.notifyTelegram ? { notify: "telegram" as const } : {}),
      schedule: { kind: "cron", expression: repeatCadenceCron(input.cadence, input.hour) },
    });
  } catch (err) {
    deps.deleteSession(fresh.id);
    throw err;
  }
}
