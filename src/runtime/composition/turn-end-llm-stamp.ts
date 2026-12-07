import type { SessionStore } from "../../session/session-store.js";
import { readSessionLlmStamp, type SessionLlmStamp } from "../../session/index.js";

/**
 * Which provider/model stamp a turn's end writes onto the session
 * (ATO-3920).
 *
 * A turn stamps the provider and model it started on. Since a switch no
 * longer waits for the turn to end, `/model` (Telegram, Discord) can
 * stamp the session's new choice while the turn is still running; the
 * turn's end used to write its start stamp over that, so the session
 * reopened on the old provider. The turn's stamp now lands only when
 * the stored stamp is still the one the turn found at its start; a
 * stamp written in between is the newer choice and is kept.
 */
export function pickTurnEndLlmStamp(input: {
  turnStamp: SessionLlmStamp;
  storedAtStart: SessionLlmStamp | null;
  storedAtEnd: SessionLlmStamp | null;
}): SessionLlmStamp {
  const { turnStamp, storedAtStart, storedAtEnd } = input;
  if (storedAtEnd === null) return turnStamp;
  return sameLlmStamp(storedAtEnd, storedAtStart) ? turnStamp : storedAtEnd;
}

/**
 * The stamp the store holds for `sessionId` right now; `fallback`
 * metadata when the row is missing or the store cannot be read (an
 * incognito chat has no row, a closing store throws).
 */
export function readStoredLlmStamp(
  store: Pick<SessionStore, "load">,
  sessionId: string,
  fallback: Record<string, unknown> | undefined,
): SessionLlmStamp | null {
  try {
    const row = store.load(sessionId);
    return readSessionLlmStamp(row ? row.metadata : fallback);
  } catch {
    return readSessionLlmStamp(fallback);
  }
}

function sameLlmStamp(a: SessionLlmStamp, b: SessionLlmStamp | null): boolean {
  return b !== null && a.providerId === b.providerId && a.chatModel === b.chatModel;
}
