import {
  planSwitchVersion,
  type SwitchVersionRefusal,
  type SwitchVersionRequest,
} from "../../session/session-message-versions.js";
import type { SessionState } from "../../session/session-state.js";
import type { SessionStore } from "../../session/session-store.js";

/**
 * ATO-3924: a click on a "‹ 2/3 ›" arrow in the terminal. The same switch
 * `POST /api/sessions/{id}/switch-version` runs for the desktop
 * (`src/http/route-message-versions.ts`): `planSwitchVersion` keeps the
 * conversation on screen from that question on as a version, puts the
 * chosen one in, and only the rows from that question on change. Saved,
 * not only held, so the rail, `/resume` and the desktop read the same chat.
 */

export interface VersionSwitchDeps {
  readonly store: Pick<SessionStore, "save" | "clearTurnProgress">;
  /** Anything that could still write this chat (a turn, a queue, a compaction, a rewind). */
  readonly busy: boolean;
  /** Stop a compaction started on this chat: it would summarise the rows being switched out. */
  readonly cancelCompaction: (sessionId: string) => void;
}

export type VersionSwitchOutcome =
  | { ok: true; state: SessionState }
  | { ok: false; text: string; stale: boolean };

/** The desktop's words for each refusal (message-versions.js, answer-versions.js). */
const REFUSAL_TEXT: Record<SwitchVersionRefusal, string> = {
  no_version: "The chat changed since this was drawn. It is drawn again.",
  point_mismatch: "The chat changed since this was drawn. It is drawn again.",
  point_compacted: "This part of the chat was summarized, so its versions cannot be switched.",
  turn_in_progress: "The agent is still answering. Wait for it to finish, then try again.",
  turn_has_tools: "The answer on screen used tools, so it cannot be swapped for another one.",
  turn_steered: "You added to the answer on screen while it ran, so it cannot be swapped.",
  turn_compacted: "This part of the chat was summarized, so its answer cannot be swapped.",
  turn_stopped: "The answer on screen was stopped, so it cannot be swapped.",
  turn_unrecognized: "The answer on screen is not a single question and answer, so it cannot be swapped.",
};

/** Plain words for a refused switch. */
export function versionSwitchRefusalText(code: SwitchVersionRefusal): string {
  return `Couldn't switch versions. ${REFUSAL_TEXT[code]}`;
}

export function applyVersionSwitch(
  session: SessionState | null,
  request: SwitchVersionRequest,
  deps: VersionSwitchDeps,
): VersionSwitchOutcome {
  if (session === null) return { ok: false, text: versionSwitchRefusalText("no_version"), stale: true };
  const plan = deps.busy
    ? ({ ok: false, code: "turn_in_progress" } as const)
    : planSwitchVersion(session, request);
  if (!plan.ok) {
    return {
      ok: false,
      text: versionSwitchRefusalText(plan.code),
      stale: plan.code === "no_version" || plan.code === "point_mismatch",
    };
  }
  deps.cancelCompaction(session.id);
  deps.store.save(plan.state);
  deps.store.clearTurnProgress(session.id);
  return { ok: true, state: plan.state };
}
