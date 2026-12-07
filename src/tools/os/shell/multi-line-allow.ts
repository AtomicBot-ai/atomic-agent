import type { GuardVerdict } from "../shell-command-guard/guard-types.js";

/**
 * Line breaks a subshell reads as the end of a command: `sh -c` runs
 * each line as its own command, and cmd.exe stops reading at the first
 * one. The guard sees the line split on whitespace, so a break vanishes
 * between two words and `wmic cpu get\nmake` or `echo hi\nmake` reads
 * as one harmless command while `make` runs too.
 */
const COMMAND_BREAK = /[\n\r]/;

/**
 * An `allow` from the guard never covers a subshell line with a line
 * break in it: the safe-allow shapes describe one command, and the
 * guard cannot see where the line was cut. Such a line goes to the
 * approval gate like any command the guard has no rule for. Every
 * other verdict, and every direct-exec call (no subshell reads the
 * break there), is returned as is.
 */
export function withoutMultiLineAllow(
  verdict: GuardVerdict,
  useShell: boolean,
  commandLine: string,
): GuardVerdict {
  if (!useShell || verdict.action !== "allow" || !COMMAND_BREAK.test(commandLine)) {
    return verdict;
  }
  return {
    action: "approval_required",
    rule: "subshell.multi_line",
    reason: `the line holds more than one command (a line break after ${verdict.rule}); approval required`,
  };
}
