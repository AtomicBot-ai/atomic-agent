import {
  findNewProtected,
  formatNewProtectedWarning,
  snapshotProtected,
  type ProtectedSnapshot,
} from "../../../sandbox/sandbox-new-protected.js";
import type { ProtectedScanLimits } from "../../../sandbox/sandbox-protected-paths.js";

/**
 * The check `os.shell.run` makes around a Safe Mode command on Linux
 * (ATO-3028): the protected paths under the working folders are noted
 * before the command starts, and every result of that command (its
 * exit, a detach, a later `wait` or `kill`) asks what is new since.
 * Each path is reported once, so a job that is waited on several times
 * does not repeat itself. See `sandbox-new-protected.ts` for what
 * counts.
 */

/** What a result says about the paths a command left behind. */
export interface NewProtectedReport {
  /** The text for the model, placed in the command's result. */
  warning: string;
  /** The paths, for `details.newProtectedPaths`. */
  paths: string[];
}

export type NewProtectedCheck = () => NewProtectedReport | null;

export interface WatchNewProtectedOptions {
  platform?: NodeJS.Platform;
  limits?: ProtectedScanLimits;
}

/**
 * Notes the protected paths now and returns the check to run at each
 * result. Undefined off Linux (Seatbelt refuses these writes itself)
 * and when there is no working folder to search. Never throws: a search
 * that fails reports nothing.
 */
export function watchNewProtected(
  roots: readonly string[],
  options: WatchNewProtectedOptions = {},
): NewProtectedCheck | undefined {
  if ((options.platform ?? process.platform) !== "linux" || roots.length === 0) return undefined;
  const limits = options.limits ?? {};
  let before: ProtectedSnapshot;
  try {
    before = snapshotProtected(roots, limits);
  } catch {
    return undefined;
  }
  const reported = new Set<string>();
  return () => {
    try {
      const found = findNewProtected(before, roots, limits).filter((f) => !reported.has(f.path));
      for (const f of found) reported.add(f.path);
      const warning = formatNewProtectedWarning(found);
      return warning === null ? null : { warning, paths: found.map((f) => f.path) };
    } catch {
      return null;
    }
  };
}
