import { statSync } from "node:fs";
import { resolveLogFilePath } from "../backend-paths.js";
import { classifyEngineExitReason, ENGINE_EXIT_LOG_BYTES } from "./engine-exit-reason.js";
import { readLogTail } from "./log-tail.js";
import { currentRunLog, LAUNCH_MARKER } from "./server-fault.js";

/**
 * ATO-4601: what a person reads when the model would not load because it is
 * newer than the bundled engine (`model_unsupported`: an unknown
 * architecture, tokenizer or tensor type). Without it the start failed with
 * llama.cpp's own line in a log tail ("unknown pre-tokenizer type: 'qwen4'"),
 * which says nothing about what to do. The words match the desktop's card
 * for the same reason (`desktop/main/engine-failure.ts`): the file is good,
 * so no re-download; the engine comes with the agent, so update the agent.
 */
export const ENGINE_TOO_OLD_SENTENCE =
  "This model is newer than the bundled engine. Update Atomic Agent (atomic-agent update), then start it again.";

/**
 * `message` with the sentence above in front when `logText` (the server log,
 * scoped to the current run by the classifier) says the engine is too old for
 * the model. Unchanged otherwise, and never twice. For a log the caller knows
 * is this launch's own (`waitForOwnDaemon`).
 */
export function withEngineTooOldHint(message: string, logText: string): string {
  if (message.includes(ENGINE_TOO_OLD_SENTENCE)) return message;
  if (classifyEngineExitReason(logText) !== "model_unsupported") return message;
  return `${ENGINE_TOO_OLD_SENTENCE} ${message}`;
}

/** What `withEngineTooOldHintFor` needs to know the log is this attempt's. */
export interface EngineTooOldAttempt {
  /** The model this start tried to load. */
  modelId: string;
  /** `Date.now()` when this start began. */
  startedAt: number;
}

/** The engine log's text and when it was last written, or null when it cannot be read. */
export type EngineLogReader = (dataDir: string) => { text: string; mtimeMs: number } | null;

const readEngineLog: EngineLogReader = (dataDir) => {
  const path = resolveLogFilePath(dataDir);
  const { mtimeMs } = statSync(path);
  return { text: readLogTail(path, ENGINE_EXIT_LOG_BYTES).text, mtimeMs };
};

/**
 * The same, for a start that failed after the caller lost sight of the log:
 * one on Atomic Core, whose answer may not repeat llama.cpp's line (Core
 * writes its llama-server output to that same log), or any error out of a
 * start. Review round 1: a start can fail before it launches anything
 * ("not downloaded", "already running"), and the log's last run is then an
 * earlier start's. So the sentence goes in only when the log's last run is
 * this model's (its `launch: model <id>` marker) and the log was written
 * during this attempt. Never throws.
 */
export function withEngineTooOldHintFor(
  message: string,
  dataDir: string,
  attempt: EngineTooOldAttempt,
  readLog: EngineLogReader = readEngineLog,
): string {
  if (message.includes(ENGINE_TOO_OLD_SENTENCE)) return message;
  let log: ReturnType<EngineLogReader>;
  try {
    log = readLog(dataDir);
  } catch {
    return message;
  }
  if (!log) return message;
  // Whole seconds: some file systems keep a coarse mtime.
  if (log.mtimeMs < Math.floor(attempt.startedAt / 1000) * 1000) return message;
  if (!isRunOfModel(currentRunLog(log.text), attempt.modelId)) return message;
  return withEngineTooOldHint(message, log.text);
}

/** Whether a scoped run starts with this model's launch marker (and not a longer id's). */
function isRunOfModel(run: string, modelId: string): boolean {
  const head = `${LAUNCH_MARKER}${modelId}`;
  if (!run.startsWith(head)) return false;
  const next = run.charAt(head.length);
  return next === "" || next === " " || next === "\n" || next === "\r";
}
