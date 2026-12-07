import {
  isFinalReplyTurn,
  type ConversationTurn,
} from "../session/conversation-turn.js";

/**
 * How many tool calls the turn that just ended made, for `tool_calls` on
 * `message_sent` (ATO-4571; the desktop's `chat_turn_ui` carries the same
 * name). `step_count` counts inferences, and one inference can run up to
 * sixteen calls, so it says how long the turn ran, not how much it did.
 *
 * Walks back from the end of the transcript: past this turn's own final
 * reply (if it wrote one), then counts `assistant_tool_call` rows until the
 * previous turn's final reply. A steered message mid-turn is a `user` row
 * inside the same turn and does not stop the count; a progress note is not
 * a final reply. A count only: the tools' names and arguments stay here.
 */
export function countTurnToolCalls(turns: readonly ConversationTurn[]): number {
  let i = turns.length - 1;
  while (i >= 0 && isFinalReplyTurn(turns[i])) i -= 1;
  let calls = 0;
  for (; i >= 0; i -= 1) {
    const turn = turns[i];
    if (isFinalReplyTurn(turn)) break;
    if (turn?.kind === "assistant_tool_call") calls += 1;
  }
  return calls;
}
