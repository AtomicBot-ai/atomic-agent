import { classifyEngineExitReason, readEngineExitReason } from "./engine-exit-reason.js";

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
 * the model. Unchanged otherwise, and never twice.
 */
export function withEngineTooOldHint(message: string, logText: string): string {
  if (message.includes(ENGINE_TOO_OLD_SENTENCE)) return message;
  if (classifyEngineExitReason(logText) !== "model_unsupported") return message;
  return `${ENGINE_TOO_OLD_SENTENCE} ${message}`;
}

/**
 * The same, reading the managed engine's log under `dataDir`. For a start
 * that failed on Atomic Core, whose answer may not repeat llama.cpp's line
 * (Core writes its llama-server output to that same log). Never throws.
 */
export function withEngineTooOldHintFor(
  message: string,
  dataDir: string,
  readReason: (dataDir: string) => ReturnType<typeof readEngineExitReason> = readEngineExitReason,
): string {
  if (message.includes(ENGINE_TOO_OLD_SENTENCE)) return message;
  let reason: ReturnType<typeof readEngineExitReason>;
  try {
    reason = readReason(dataDir);
  } catch {
    return message;
  }
  return reason === "model_unsupported" ? `${ENGINE_TOO_OLD_SENTENCE} ${message}` : message;
}
