/**
 * Error codes that mean "the disk would not take the write", shared by
 * the local engine's failure words (`core-errors.ts`) and the session
 * save (ATO-2821) so the two cannot drift.
 */

/** Errno codes the local engine reports as a disk problem (full, over quota, read-only). */
export const DISK_ERRNO: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT", "EROFS"]);

/**
 * Codes that mean the disk is full: `ENOSPC` / `EDQUOT` from Node's fs,
 * `SQLITE_FULL` ("database or disk is full") from better-sqlite3. Not
 * `EROFS`: a read-only disk is a different fix than freeing space.
 */
const DISK_FULL_CODES: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT", "SQLITE_FULL"]);

/** The first string `code` on the error or its `cause` chain (four levels). */
export function errnoOf(err: unknown): string | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string") return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

/** `true` when a write failed because the disk (or the user's quota) is full. */
export function isDiskFullError(err: unknown): boolean {
  const code = errnoOf(err);
  return code !== null && DISK_FULL_CODES.has(code);
}
