/**
 * The git half of a Fusion branch set (ATO-946, split out of
 * `branch-workspace.ts`): the runner and the snapshot every workspace is
 * made from. The snapshot is taken with the repository's clean/smudge
 * filters off, the standard Git LFS filter excepted (ATO-3675).
 */
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { runCommand, type CommandResult } from "../../sandbox/command-runner.js";
import { buildCommandEnv } from "../../sandbox/command-env.js";
import { withRepoFiltersOff } from "../os/git/git-filters-off-exec.js";
import { gitSafePrefix } from "../os/git/git-safe-prefix.js";

/** Runs git; resolves `null` when git is not there to run. */
export type GitExec = (
  args: readonly string[],
  cwd: string,
) => Promise<CommandResult | null>;

const GIT_TIMEOUT_MS = 120_000;
const GIT_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/**
 * Git with no prompt and none of the agent's keys in its environment,
 * behind the safe prefix `runGit` uses (ATO-3976): no pager, no hooks,
 * and no `core.fsmonitor` program, which `git stash create` would
 * otherwise start while it refreshes the index for the snapshot.
 */
export const defaultGitExec: GitExec = async (args, cwd) => {
  try {
    return await runCommand(
      "git",
      [...gitSafePrefix(), ...args],
      {
        cwd,
        env: {
          ...buildCommandEnv(process.env),
          GIT_PAGER: "",
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
        timeoutMs: GIT_TIMEOUT_MS,
        maxOutputBytes: GIT_MAX_OUTPUT_BYTES,
      },
    );
  } catch {
    return null;
  }
};

export function ok(result: CommandResult | null): result is CommandResult {
  return (
    result !== null &&
    result.exitCode === 0 &&
    !result.timedOut &&
    !result.truncated
  );
}

/** `NUL`-separated git output as a list, empty entries dropped. */
function zList(stdout: string): string[] {
  return stdout.split("\0").filter((entry) => entry.length > 0);
}

/** What a git snapshot needs: the commit, and what lives outside it. */
export interface GitSnapshot {
  top: string;
  /** The working directory relative to the repo's top. */
  rel: string;
  commit: string;
  untracked: string[];
  /** Ignored entries; a trailing `/` marks a directory. */
  ignored: string[];
  /** `-c` pairs that turn the repo's clean/smudge filters off (ATO-3675), for `worktree add`. */
  filterOff: string[];
}

export async function gitSnapshot(
  realDir: string,
  git: GitExec,
): Promise<GitSnapshot | null> {
  const topResult = await git(["rev-parse", "--show-toplevel"], realDir);
  if (!ok(topResult)) return null;
  const top = await realpath(topResult.stdout.trim()).catch(() => null);
  if (top === null) return null;
  const rel = relative(top, realDir);
  if (rel.startsWith("..")) return null;
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"], realDir);
  if (!ok(head)) return null;
  // A commit object of the tracked files' current state; the working
  // tree, the index and the stash list are left exactly as they were.
  // The repo's clean filters stay off while stash hashes the working tree,
  // and its smudge filters while worktree add writes the copy (ATO-3675).
  // A config that cannot be read whole: no git snapshot, a folder copy.
  const filters = await withRepoFiltersOff(git, realDir, []);
  if (!filters.ok) return null;
  const stash = await git([...filters.args, "stash", "create"], realDir);
  if (!ok(stash)) return null;
  const commit = stash.stdout.trim() || head.stdout.trim();
  const untracked = await git(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    realDir,
  );
  const ignored = await git(
    ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
    realDir,
  );
  if (!ok(untracked) || !ok(ignored)) return null;
  return {
    top,
    rel,
    commit,
    untracked: zList(untracked.stdout),
    ignored: zList(ignored.stdout),
    filterOff: filters.args,
  };
}
