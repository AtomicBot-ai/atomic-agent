import { isDiskFullError } from "../error-reporting/disk-errno.js";

/**
 * ATO-2821: a turn whose save hit a full disk ends on one plain sentence
 * instead of `SqliteError: database or disk is full`. Every surface prints
 * a thrown turn's message (TUI, `atag run`, the desktop over `serve`,
 * Telegram), so replacing the message once at the turn's choke point is
 * what makes them all say the same thing. The original error stays as
 * `cause` for logs and traces.
 */
export const DISK_FULL_CHAT_LINE =
  "The disk is full, so this chat and memory could not be saved. Free some space and try again.";

export class DiskFullError extends Error {
  readonly code = "DISK_FULL";

  constructor(cause: unknown) {
    super(DISK_FULL_CHAT_LINE, { cause });
    this.name = "DiskFullError";
  }
}

/**
 * The error a thrown turn should surface: a `DiskFullError` for a full
 * disk (once: one already wrapped is passed through), anything else
 * unchanged.
 */
export function surfaceTurnError(err: unknown): unknown {
  if (err instanceof DiskFullError) return err;
  return isDiskFullError(err) ? new DiskFullError(err) : err;
}
