import type { SessionState } from "./session-state.js";
import { readSessionLlmStamp, SESSION_LLM_METADATA_KEY } from "./session-llm.js";

/**
 * `next` with the provider/model stamp the stored row carries, for a
 * step checkpoint (ATO-3920).
 *
 * A turn's checkpoint writes the loop's copy of the session, read before
 * the turn started. The turn never changes its `llm` stamp while it runs
 * (its end writes it, `pickTurnEndLlmStamp`), so the copy's stamp is the
 * pre-turn one; a stamp `/model` or the TUI saved mid-turn lives only in
 * the row and must survive the checkpoint, or the turn's end reads the
 * pre-turn stamp back and writes its own over the newer choice.
 *
 * `storedLlmJson` is the row's `metadata.llm` as `json_extract` returns
 * it (JSON text). A missing or malformed stored stamp leaves `next` as
 * it is.
 */
export function withStoredLlmStamp(
  next: SessionState,
  storedLlmJson: string | null,
): SessionState {
  if (storedLlmJson === null) return next;
  let parsed: unknown;
  try {
    parsed = JSON.parse(storedLlmJson);
  } catch {
    return next;
  }
  const stamp = readSessionLlmStamp({ [SESSION_LLM_METADATA_KEY]: parsed });
  if (stamp === null) return next;
  return {
    ...next,
    metadata: { ...next.metadata, [SESSION_LLM_METADATA_KEY]: stamp },
  };
}
