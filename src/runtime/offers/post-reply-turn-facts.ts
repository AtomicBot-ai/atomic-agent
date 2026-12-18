import { isFinalReplyTurn, isStoppedTurnMarker } from "../../session/index.js";
import { isFailedSessionStatus, type SessionState } from "../../session/session-state.js";
import type { PostReplyTurnFacts } from "./post-reply-offer-policy.js";

/** The terminals are not work: a `reply` row is the answer itself. */
const NOT_WORK = new Set(["reply", "finish"]);

/**
 * Read how the last macro-turn went from the saved transcript: did it end
 * on a final reply, how many tool results came back ok or failed, and
 * which request opened it. The transcript is the one record both the
 * terminal and the desktop's agent hold, so both decide from the same
 * facts. A failed turn also ends on a reply row (its failure record), so
 * the session's status decides that one. `stoppedByCeiling` comes from
 * the turn result when the caller has one (the terminal); the desktop's
 * route passes false.
 */
export function readPostReplyTurnFacts(
  session: Pick<SessionState, "turns" | "status">,
  stoppedByCeiling = false,
): PostReplyTurnFacts {
  const turns = session.turns;
  const last = turns[turns.length - 1];
  const facts: PostReplyTurnFacts = {
    replied: isFinalReplyTurn(last) && !isStoppedTurnMarker(last) && !isFailedSessionStatus(session.status),
    stoppedByCeiling,
    okTools: 0,
    failedTools: 0,
    request: "",
  };
  if (!facts.replied) return facts;
  for (let i = turns.length - 2; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn === undefined || isFinalReplyTurn(turn)) break;
    if (turn.kind === "tool_result" && !NOT_WORK.has(turn.tool)) {
      if (turn.status === "ok") facts.okTools += 1;
      else facts.failedTools += 1;
    }
    // The request that opened the turn, not a correction steered into it.
    // The full text: for a slash command that is the rendered template;
    // `namedPathsText` is only the arguments typed after it.
    if (turn.kind === "user" && turn.steered !== true) facts.request = turn.text;
  }
  return facts;
}
