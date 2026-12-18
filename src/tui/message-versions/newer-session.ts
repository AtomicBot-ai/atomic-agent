import type { SessionState } from "../../session/session-state.js";

/**
 * ATO-3924: the copy of the open chat the switchers read. The orchestrator
 * takes a turn's result into memory only after `runTurn` returns, but the
 * TUI goes idle (and asks for the versions) when `turn_finished` lands,
 * which is earlier; the store already holds the finished turn by then.
 * So the later of the two copies wins, and memory wins a tie (it may carry
 * fields the store strips). A copy of another chat is never taken.
 */
export function pickNewerSession(
  memory: SessionState,
  stored: SessionState | null,
): SessionState {
  if (stored === null || stored.id !== memory.id) return memory;
  return stored.updatedAt > memory.updatedAt ? stored : memory;
}
