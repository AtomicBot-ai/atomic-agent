/**
 * What the session hooks are told about a turn, a compaction or a session's
 * end (`session-hook-engine.ts`).
 */

/**
 * Why a session ended, ours; `reason` on stdin is Claude Code's word for
 * it (`clear`, `prompt_input_exit`, `other`), `atomic_reason` is this.
 */
export type SessionEndCause = "deleted" | "finished" | "shutdown";

/** A subagent or Fusion worker turn that just ended, for SubagentStop. */
export interface SubagentStopFacts extends TurnStopFacts {
  /** The worker's own session id (Claude's `agent_id`); `sessionId` is the parent's. */
  agentId: string;
  agentType: "subagent" | "fusion-worker";
}

/** Where a turn is about to start. */
export interface TurnStartFacts {
  sessionId: string;
  cwd: string;
  prompt: string;
  /** The session has no earlier turn: SessionStart says `startup`, else `resume`. */
  isNewSession: boolean;
  signal?: AbortSignal;
}

export type TurnStartOutcome =
  | { kind: "blocked"; reason: string }
  | {
      kind: "proceed";
      /** What SessionStart printed for this session; returned on every turn, not only the first. */
      sessionContext?: string;
      /** What UserPromptSubmit printed for this turn only. */
      context?: string;
    };

/** How a turn just ended, for the Stop hooks. */
export interface TurnStopFacts {
  sessionId: string;
  cwd: string;
  /** The reply the agent just gave, when there is one. */
  lastReply?: string;
  /** True when this turn is already a Stop-hook continuation (Claude's `stop_hook_active`). */
  stopHookActive: boolean;
  signal?: AbortSignal;
}

export interface CompactFacts {
  sessionId: string;
  cwd: string;
  trigger: "manual" | "auto";
  instructions?: string;
  signal?: AbortSignal;
}
