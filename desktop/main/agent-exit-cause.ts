/**
 * ATO-2765 — the cause line on the card shown once the automatic restarts ran
 * out, when the agent's own last lines named nothing.
 *
 * Sentry (CLI-H0, 761 events, 614 on Windows) showed the largest group was a
 * Windows agent exiting with code 1 within seconds and writing no error line
 * at all. ATO-1285's sentence comes from those lines, so for that group the
 * card said only "The agent keeps stopping unexpectedly" and the person had
 * nothing to act on. Node prints a stack before it exits on its own error, so
 * an exit with no line is almost always a process ended from outside: on
 * Windows `taskkill /F` and TerminateProcess give exactly code 1 and no output,
 * which is what antivirus and other "cleaner" tools do.
 *
 * This names what the app does know, from the exit itself: a Windows status
 * code read as words, or the silent exit, and always the exit code, the way
 * VS Code's terminal says "terminated with exit code: N" and Docker shows a
 * container's exit code. It never guesses past that: the words say "usually",
 * and Collect logs sits beside them on the card.
 *
 * Pure: no Electron, no fs. test/agent-exit-cause.test.mjs drives it.
 */

/** What AgentClient's `unexpected-exit` carries that this reads. */
export interface AgentExitFacts {
  exitCode: number | null;
  signal: string | null;
  uptimeMs?: number | null;
}

/** Windows status codes with a plain reading (exit codes are unsigned 32-bit). */
const WINDOWS_STATUS_WORDS: ReadonlyMap<number, string> = new Map([
  [0xc0000142, "Part of the agent could not load when it started (a Windows DLL failed to initialise; often antivirus or a missing Visual C++ runtime)."],
  [0x40010004, "Another program ended the agent."],
  [0xc000013a, "Windows ended the agent (a console close, logoff or Ctrl+C)."],
  [0xc000009a, "Windows ran out of resources for the agent."],
  [0xc0000017, "The computer ran out of memory."],
  [0xc00000fd, "The agent hit an internal error (stack overflow)."],
  [0xc0000005, "The agent hit an internal error (access violation)."],
]);

/** An exit this soon after the start, with no error line at all, reads as ended from outside. */
export const SILENT_EXIT_WINDOW_MS = 60_000;

/** The exit code as people see it: Windows status codes in hex, as Windows shows them. */
export function formatExitCode(code: number): string {
  return code > 0xffff || code < 0 ? `0x${(code >>> 0).toString(16).toUpperCase()}` : String(code);
}

/**
 * The cause line: the agent's own sentence when its lines named one
 * (`fromLines`), otherwise what the exit itself says. Null only when there is
 * no exit to read (the card then shows the bare give-up line, as before).
 */
export function agentExitCauseLine(
  fromLines: string | null,
  exit: AgentExitFacts | null | undefined,
  errorLinesSinceStart: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!exit) return fromLines;
  const tail = exit.exitCode !== null && exit.exitCode !== undefined
    ? `(exit code ${formatExitCode(exit.exitCode)})`
    : exit.signal ? `(signal ${exit.signal})` : null;
  if (fromLines) return tail ? `${fromLines} ${tail}` : fromLines;
  const code = exit.exitCode;
  if (platform === "win32" && typeof code === "number") {
    const words = WINDOWS_STATUS_WORDS.get(code >>> 0);
    if (words) return `${words} ${tail}`;
  }
  const quick = typeof exit.uptimeMs !== "number" || exit.uptimeMs < SILENT_EXIT_WINDOW_MS;
  if (errorLinesSinceStart === 0 && quick && (code === 1 || exit.signal === "SIGKILL")) {
    const who = platform === "win32" ? "another program (often antivirus)" : "another program";
    return `The agent stopped without reporting any error, which usually means ${who} ended it. ${tail}`;
  }
  return tail ? `Its last lines name no cause the app knows; Collect logs has them. ${tail}` : null;
}
