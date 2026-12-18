/**
 * Cutting a chat back to an earlier point (ATO-1297), and the two policies
 * built on the cut. The code lives in three files; this module keeps the
 * import path its callers already use.
 */
export { truncateSessionAt } from "./session-truncate-at.js";
export type { TruncateSessionResult } from "./session-truncate-at.js";
export { planLastTurnRollback } from "./session-last-turn-rollback.js";
export type {
  LastTurnRollbackOptions,
  LastTurnRollbackPlan,
  LastTurnRollbackRefusal,
} from "./session-last-turn-rollback.js";
export { listPreviousReplies, planRestorePreviousReply } from "./session-restore-previous-reply.js";
export type {
  RestorePreviousReplyPlan,
  RestorePreviousReplyRefusal,
} from "./session-restore-previous-reply.js";
