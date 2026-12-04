import { clampApprovalLevel, type ApprovalLevel } from "./approval-level.js";

/**
 * Per-chat coding stance (ATO-4205): the approval level and the plan flag a
 * session chose for itself, over the standing values every other session
 * reads.
 *
 * The desktop composer's mode chip (Ask first / Plan / Auto / Bypass) used
 * to move the runtime's one live level and one plan flag, so Bypass picked
 * in one chat ran every chat in Bypass. A permission mode belongs to the
 * session it was picked in (Claude Code: each session has its own mode, a
 * new one starts in the default). An override here is that choice; a
 * session without one follows the standing value, which stays the default
 * for new chats, channels and the scheduler.
 *
 * In memory only, like session grants: a stance is not a setting, and a
 * Bypass that outlived the process would be a surprise, not a memory.
 */
export class SessionOverrides<T> {
  private readonly bySession = new Map<string, T>();

  /** Set `sessionId`'s own value; `null` drops it so the standing value applies again. */
  set(sessionId: string, value: T | null): void {
    if (value === null) this.bySession.delete(sessionId);
    else this.bySession.set(sessionId, value);
  }

  /** The session's own value, or `undefined` when it follows the standing one. */
  get(sessionId: string): T | undefined {
    return this.bySession.get(sessionId);
  }

  /** Drop one session's value, or every session's with no argument. */
  clear(sessionId?: string): void {
    if (sessionId === undefined) this.bySession.clear();
    else this.bySession.delete(sessionId);
  }
}

/** Approval levels chosen per session; values are clamped to the ladder on the way in. */
export class SessionLevels {
  private readonly overrides = new SessionOverrides<ApprovalLevel>();

  set(sessionId: string, level: number | null): void {
    this.overrides.set(sessionId, level === null ? null : clampApprovalLevel(level));
  }

  get(sessionId: string): ApprovalLevel | undefined {
    return this.overrides.get(sessionId);
  }

  clear(sessionId?: string): void {
    this.overrides.clear(sessionId);
  }
}
