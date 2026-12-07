import { runCommand, type CommandResult } from "../sandbox/command-runner.js";
import { buildCommandEnv } from "../sandbox/command-env.js";
import { withSubmodulesUnread } from "../tools/os/git/git-filter-off.js";
import { withRepoFiltersOff } from "../tools/os/git/git-filters-off-exec.js";
import { gitSafePrefix } from "../tools/os/git/git-safe-prefix.js";

/** Runs git; `null` when git could not be started at all. Test seam. */
export type SessionGitExec = (args: string[], cwd: string) => Promise<CommandResult | null>;

/**
 * Git for the per-session worktrees (`session-worktree.ts`): no pager, no
 * prompt, none of the agent's keys, and the safe prefix `runGit` uses
 * (ATO-3976): no hooks (a checkout hook would run code nobody approved),
 * no `core.fsmonitor` program, no index rewrite on a read.
 */
export const defaultSessionGitExec: SessionGitExec = async (args, cwd) => {
  try {
    return await runCommand("git", [...gitSafePrefix(), ...args], {
      cwd,
      env: { ...buildCommandEnv(process.env), GIT_PAGER: "", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      timeoutMs: 60_000,
      maxOutputBytes: 1024 * 1024,
    });
  } catch {
    return null;
  }
};

/**
 * `args` run with the repository's own clean/smudge filters off, the
 * standard Git LFS filter and the user's global filters left as they are
 * (ATO-3976, the tail of ATO-3675): `git status` and `git worktree remove`
 * (whose clean check is a child `git status` that inherits the `-c`
 * pairs) hash every file whose stat changed, and would run the repo's
 * clean program on it. A `status` stays out of submodule working trees.
 * A config that cannot be read whole answers as a failed run (exit
 * `null`, the reason in stderr) instead of running git with the filters on.
 * `configCwd` is where the filters are read (the worktree's own config
 * may add some), when git itself has to run elsewhere.
 */
export async function execWithFiltersOff(
  exec: SessionGitExec,
  cwd: string,
  args: readonly string[],
  configCwd: string = cwd,
): Promise<CommandResult | null> {
  const off = await withRepoFiltersOff(exec, configCwd, withSubmodulesUnread(args));
  if (off.ok) return exec(off.args, cwd);
  return {
    command: "git", args: [...args], exitCode: null, signal: null, stdout: "", stderr: off.reason,
    durationMs: 0, timedOut: false, truncated: false, inputTruncated: false,
  };
}
