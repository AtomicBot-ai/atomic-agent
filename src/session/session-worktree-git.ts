import { runCommand, type CommandResult } from "../sandbox/command-runner.js";
import { buildCommandEnv } from "../sandbox/command-env.js";

/** Runs git; `null` when git could not be started at all. Test seam. */
export type SessionGitExec = (args: string[], cwd: string) => Promise<CommandResult | null>;

/**
 * Git for the per-session worktrees (`session-worktree.ts`): no pager, no
 * prompt, none of the agent's keys, and no hooks, as for the Fusion
 * worktrees: a checkout hook would run code nobody approved.
 */
export const defaultSessionGitExec: SessionGitExec = async (args, cwd) => {
  try {
    return await runCommand("git", ["--no-pager", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: { ...buildCommandEnv(process.env), GIT_PAGER: "", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      timeoutMs: 60_000,
      maxOutputBytes: 1024 * 1024,
    });
  } catch {
    return null;
  }
};
