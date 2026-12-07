import type { SessionState } from "./session-state.js";
import { countQuestions, isKeepableReply, isRecordFor, withPreviousReply } from "./session-previous-replies.js";
import { LIVE_SESSION_STATUSES } from "./session-retention.js";
import { truncateSessionAt } from "./session-truncate-at.js";

/** Taking back the chat's last turn (ATO-1298); the cut itself is {@link truncateSessionAt}. */

/** Why the last turn cannot be taken back. */
export type LastTurnRollbackRefusal =
  /** No prompt to take back. */
  | "nothing_to_undo"
  /** A turn is running on the chat. */
  | "turn_in_progress"
  /** The turn ran tools: their effects stay, so a redo would not be one. */
  | "turn_has_tools"
  /** A message was folded into the turn while it ran. */
  | "turn_steered"
  /** A compaction checkpoint already summarises the turn. */
  | "turn_compacted"
  /**
   * The person stopped the turn. A stop can land while a tool batch runs,
   * and a local turn does not record the cancelled step, so the stored
   * tail shows no tool even when one ran: a stopped turn is never taken
   * back.
   */
  | "turn_stopped"
  /** The rows after the prompt are not one plain answer. */
  | "turn_unrecognized"
  /**
   * The last question is not the one the caller meant (`expectText`,
   * `expectPriorQuestions`, `expectUnanswered`).
   */
  | "turn_mismatch";

export type LastTurnRollbackPlan =
  | {
      ok: true;
      /** Index of the prompt row; the state keeps `turns[0, start)`. */
      start: number;
      /** What the person typed, to send again. */
      text: string;
      /**
       * The state with `turns[0, start)`. When the turn ended on a real
       * answer, that answer is kept in `previousReplies` (ATO-864) so the
       * person can go back to it if the new try fails or is worse.
       */
      state: SessionState;
      /** Earlier answers the question now has (0 when none was kept). */
      previousReplies: number;
    }
  | { ok: false; code: LastTurnRollbackRefusal };

/** What the caller expects the last turn to be. */
export interface LastTurnRollbackOptions {
  /**
   * The question the caller means to take back. When the stored last
   * question differs (a failed turn the agent never recorded, so its
   * last question is the one before), it refuses with `turn_mismatch`
   * rather than removing a turn the person did not point at. Compared
   * with surrounding whitespace trimmed.
   */
  expectText?: string;
  /**
   * How many questions (user rows that opened a turn, steers not counted)
   * come before the one the caller means. Text alone cannot tell two
   * questions apart ("continue", then a "continue" whose failed turn was
   * never stored); the position can. A different count refuses with
   * `turn_mismatch`.
   */
  expectPriorQuestions?: number;
  /**
   * The caller saw no answer to the question it means (its turn failed
   * on screen). A stored last question that has a reply is then not that
   * question, whatever its text and position say, and it refuses with
   * `turn_mismatch` (ATO-1420). The position is counted by the client
   * from what it shows, and a client whose transcript was cleared, or
   * that counts wrong for any other reason, could otherwise line a failed
   * "continue" up with an earlier "continue" and remove its real answer.
   * Taking back a question that has no answer loses no answer, so the
   * opposite case (a reply on screen, none stored) is not checked.
   */
  expectUnanswered?: boolean;
}

/**
 * Take back the last turn when doing so changes nothing but the
 * transcript: a prompt answered by one reply, or by nothing at all (a
 * provider error). Anything the turn did outside the transcript (tool
 * calls), that the person added to it mid-way (a steer), or a stop
 * (which may have cut a tool batch the transcript does not show) makes
 * it refuse, because sending the prompt again would then not be a fresh
 * try of the same question.
 */

export function planLastTurnRollback(
  state: SessionState,
  options: LastTurnRollbackOptions = {},
): LastTurnRollbackPlan {
  if (LIVE_SESSION_STATUSES.includes(state.status)) {
    return { ok: false, code: "turn_in_progress" };
  }
  const turns = state.turns;
  let start = -1;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.kind === "user") {
      start = i;
      break;
    }
  }
  if (start < 0) return { ok: false, code: "nothing_to_undo" };
  const prompt = turns[start]!;
  if (prompt.kind !== "user") return { ok: false, code: "nothing_to_undo" };
  if (prompt.steered === true) return { ok: false, code: "turn_steered" };
  if (
    options.expectText !== undefined &&
    options.expectText.trim() !== prompt.text.trim()
  ) {
    return { ok: false, code: "turn_mismatch" };
  }
  if (options.expectPriorQuestions !== undefined) {
    const prior = turns
      .slice(0, start)
      .filter((turn) => turn.kind === "user" && turn.steered !== true).length;
    if (prior !== options.expectPriorQuestions) {
      return { ok: false, code: "turn_mismatch" };
    }
  }

  const after = turns.slice(start + 1);
  if (
    options.expectUnanswered === true &&
    after.some(
      (turn) =>
        turn.kind === "assistant_reply" &&
        turn.progressNote !== true &&
        turn.stopped !== true,
    )
  ) {
    return { ok: false, code: "turn_mismatch" };
  }
  if (
    after.some(
      (turn) =>
        turn.kind === "assistant_tool_call" ||
        turn.kind === "tool_result" ||
        (turn.kind === "assistant_reply" && turn.progressNote === true),
    )
  ) {
    return { ok: false, code: "turn_has_tools" };
  }
  if (after.some((turn) => turn.kind === "assistant_reply" && turn.stopped === true)) {
    return { ok: false, code: "turn_stopped" };
  }
  if (after.length > 1) return { ok: false, code: "turn_unrecognized" };
  const reply = after[0];
  if (reply?.kind === "assistant_reply" && (reply.attachments?.length ?? 0) > 0) {
    // Files delivered with a reply were made by a tool.
    return { ok: false, code: "turn_has_tools" };
  }
  if (reply?.kind === "assistant_reply" && reply.toolsRan === true) {
    // A failed turn whose tools ran (ATO-1476): the step that ran them
    // may never have been stored, so the tail shows no tool row, but
    // taking the turn back and sending it again would run them twice.
    return { ok: false, code: "turn_has_tools" };
  }

  const { state: cut, compactionCovered } = truncateSessionAt(state, start);
  if (compactionCovered) return { ok: false, code: "turn_compacted" };
  // Keep the answer being replaced (ATO-864), beside the transcript.
  const priorQuestions = countQuestions(turns.slice(0, start));
  const next = isKeepableReply(reply, state.status)
    ? withPreviousReply(cut, prompt, priorQuestions, reply)
    : cut;
  const record = next.previousReplies;
  return {
    ok: true,
    start,
    text: prompt.text,
    state: next,
    previousReplies: isRecordFor(record, prompt, priorQuestions) ? record.replies.length : 0,
  };
}
