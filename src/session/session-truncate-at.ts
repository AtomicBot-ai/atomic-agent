import { compactionBoundaryHash } from "./session-compaction.js";
import type { SessionState } from "./session-state.js";
import { countQuestions } from "./session-previous-replies.js";
import { foldStaleReplies } from "./session-message-branches.js";

/**
 * Cutting a chat back to an earlier point (ATO-1297).
 *
 * The transcript is otherwise append-only, and several fields remember a
 * position in it: the recorded macro-turn boundaries, the packer's held
 * cut, the background summary's watermark, the cloud context's mirror of
 * the transcript, the context gauge of the last turn. Dropping rows
 * without fixing those leaves the next turn reading positions that no
 * longer exist (the cloud context throws on its next extension, the
 * packer holds a start past the end). This module is the one place that
 * knows the whole list.
 *
 * No policy here: {@link truncateSessionAt} cuts anywhere, tools or not,
 * so `/rewind` (ATO-1057) and editing a sent message (ATO-1058) can use
 * it too. What may be undone is decided by {@link planLastTurnRollback}.
 */

export interface TruncateSessionResult {
  state: SessionState;
  /**
   * The compaction checkpoint covers rows that were cut. It is left on
   * the state untouched: its summary speaks for rows that are gone, so
   * the caller decides (refuse, or drop the checkpoint and pay a full
   * re-read).
   */
  compactionCovered: boolean;
}

/**
 * The session as it was with only `turns[0, index)`. `index` is clamped
 * to `[0, turns.length]`; cutting at the end returns the state as is.
 */
export function truncateSessionAt(
  original: SessionState,
  index: number,
): TruncateSessionResult {
  const length = original.turns.length;
  const cut = Math.max(0, Math.min(length, Math.floor(index)));
  if (cut >= length) return { state: original, compactionCovered: false };
  // ATO-2470: answers kept for a question the chat has moved past become
  // versions of that answer before the cut decides what stays.
  const state = foldStaleReplies(original);

  const removed = state.turns.slice(cut);
  const recorded = state.macroTurnStarts;
  // Each recorded value is where a closed turn ended (= the next opens),
  // so the closed turns removed are the values past the cut. A turn whose
  // end was never recorded (the process died before it closed) was never
  // counted either. Sessions written before the field count the prompts
  // that were cut instead: each one opened a turn.
  const closedRemoved =
    recorded !== undefined
      ? recorded.filter((value) => value > cut).length
      : removed.filter((turn) => turn.kind === "user" && turn.steered !== true)
          .length;

  const next: SessionState = {
    ...state,
    turns: state.turns.slice(0, cut),
    turnCount: Math.max(0, state.turnCount - closedRemoved),
    // What a chat waiting for its next message reads (a turn that ended
    // on a reply leaves `pending`; `completed` means `finish` closed the
    // task). The status the cut turn ended on goes with it.
    status: "pending",
    lastError: null,
    updatedAt: Date.now(),
  };
  if (recorded !== undefined) {
    next.macroTurnStarts = recorded.filter((value) => value <= cut);
  }
  if (
    next.conversationPackStart !== undefined &&
    next.conversationPackStart.index >= cut
  ) {
    delete next.conversationPackStart;
  }
  if (
    next.rollingSummary !== undefined &&
    next.rollingSummary.coveredThrough > cut
  ) {
    delete next.rollingSummary;
  }
  // The gauge is the last turn's prompt, and the last turn is gone.
  delete next.contextUsage;
  // Earlier answers (ATO-864) belong to one question. They stay only when
  // that question is the next one the kept rows lead to (the cut is at it,
  // as a regenerate's is); a cut further back leaves them for nothing.
  if (
    next.previousReplies !== undefined &&
    countQuestions(next.turns) !== next.previousReplies.priorQuestions
  ) {
    delete next.previousReplies;
  }
  // Versions of a message (ATO-2470) stay for the questions the kept rows
  // reach and the next one; the ones past it belonged to the rows cut.
  if (next.messageBranches !== undefined) {
    const reach = countQuestions(next.turns);
    const kept = next.messageBranches.filter((branch) => branch.priorQuestions <= reach);
    if (kept.length > 0) next.messageBranches = kept;
    else delete next.messageBranches;
  }
  if (next.cloudContext !== undefined && next.cloudContext.turnsThrough > cut) {
    next.cloudContext = {
      ...next.cloudContext,
      turnsThrough: cut,
      boundaryHash: cut > 0 ? compactionBoundaryHash(next.turns[cut - 1]!) : null,
      entries: next.cloudContext.entries.filter((entry) => entry.through <= cut),
    };
  }
  return {
    state: next,
    compactionCovered:
      state.compaction !== undefined && state.compaction.coveredThrough > cut,
  };
}
