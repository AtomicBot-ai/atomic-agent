import type { CommandResult } from "../../../sandbox/command-runner.js";
import { readFilterOff } from "./git-filter-off.js";

/**
 * `git worktree add` (and the `git stash create` Fusion takes its
 * snapshot with) run a repository's clean / smudge filters on every file
 * they write or hash (ATO-3675). The callers that make a working copy for
 * the agent (`/new worktree`, Fusion's per-task workspaces, the PR
 * autofix worktree) do not go through `runGit`, so this puts the same
 * `-c filter.<name>.*=` pairs in front of their arguments: every filter
 * the repo names is off, the standard Git LFS filter excepted
 * (`git-filter-off.ts`). A repo with git-crypt or its own filter gets its
 * files as they are stored. A config that cannot be read whole refuses
 * the call instead of running git with the filters on.
 *
 * Decision 03.12 (option A): turn them off, the same as reads already do
 * (ATO-3445) and the desktop does for its git calls (ATO-2785).
 */

/** Runs git in `cwd`; `null` when git could not be started. */
export type NullableGitExec = (args: string[], cwd: string) => Promise<CommandResult | null>;

export type FiltersOffArgs = { ok: true; args: string[] } | { ok: false; reason: string };

/** `args` behind the pairs that turn off the filters of the repository at `cwd`. */
export async function withRepoFiltersOff(
  exec: NullableGitExec,
  cwd: string,
  args: readonly string[],
): Promise<FiltersOffArgs> {
  const off = await readFilterOff(
    async (read) => (await exec([...read], cwd)) ?? { exitCode: null, stdout: "", stderr: "git was not found on PATH" },
  );
  return off.ok ? { ok: true, args: [...off.args, ...args] } : off;
}
