/**
 * `@diff`, `@git:N` and the `@folder/` listing, read with git (ATO-2241,
 * shared since ATO-2472). execFile with fixed arguments (no shell; N is a
 * checked integer), a time limit and an output cap. `--relative -- .`
 * keeps diff and log to the working folder: when it is inside a bigger
 * checkout, changes and commits elsewhere in it are not read.
 *
 * The folder's own `.git/config` can name programs git runs. Every call
 * starts with gitSafePrefix() (src/tools/os/git/git-safe-prefix.ts, one
 * list shared with the os.git.* tools since ATO-2806), the list the
 * desktop hardened in ATO-2532 (desktop/main/git-safe-args.ts) so nothing
 * is lost now that the desktop reads mentions through core:
 *  - `--no-pager`: git never starts `core.pager`;
 *  - `--no-optional-locks`: a read does not rewrite the index (and so
 *    fires no `post-index-change` hook);
 *  - `core.fsmonitor=false`, `core.untrackedCache=false`;
 *  - `core.hooksPath=<null>`: `/dev/null`, or `NUL` on Windows, so no hook
 *    is found;
 *  - `log.showSignature=false`, together with the explicit `--pretty=medium`
 *    in logArgs (a repo's `format.pretty` with `%G?` would verify a signed
 *    commit): `git log` never runs `gpg.program`;
 *  - `protocol.ext.allow=never`: no `ext::` remote helper command;
 *  - `diff.submodule=short`: no child diff inside a submodule.
 * `@diff` and the changed-file list compare working-tree files, which runs
 * a repo's clean filter: they read the folder's own filters first and turn
 * them off, real Git LFS and the user's global filters excepted
 * (filterOffArgs, ATO-3677 / ATO-2785 / ATO-3956).
 * `--no-ext-diff --no-textconv` stop the configured external diff and
 * textconv programs; `--submodule=short` keeps git from diffing inside a
 * submodule, whose own config those flags do not reach, and
 * `--ignore-submodules=dirty` keeps it from starting a status (and the
 * submodule's clean filters) inside one. The environment
 * is the command environment of the shell tool (no provider keys)
 * without an inherited GIT_DIR.
 */

import { execFile } from "node:child_process";

import { buildCommandEnv } from "../sandbox/command-env.js";
import {
  FILTER_CONFIG_ARGS,
  IGNORE_DIRTY_SUBMODULES,
  filterOffFromConfig,
  repoScopeListing,
} from "../tools/os/git/git-filter-off.js";
import { gitNullPath, gitSafePrefix } from "../tools/os/git/git-safe-prefix.js";

export { gitNullPath, gitSafePrefix };

export const GIT_TIMEOUT_MS = 5_000;
/** Most output kept from git before the message's own caps apply. */
export const GIT_MAX_OUTPUT = 1024 * 1024;

/** gitSafePrefix() for this platform. */
export const GIT_SAFE_PREFIX: readonly string[] = gitSafePrefix();

export interface GitOutput {
  text: string;
  /** git wrote more than the output cap. */
  cut: boolean;
}

/** Runs git with `args` (the subcommand on); GIT_SAFE_PREFIX is put in front. */
export type RunGit = (cwd: string, args: readonly string[]) => Promise<GitOutput>;

// `--submodule=short`: with a repo's `diff.submodule=diff` git runs a child
// diff inside each changed submodule, which reads that submodule's own
// `diff.external` (the -c prefix reaches it, --no-ext-diff does not).
// `--ignore-submodules=dirty`: comparing a submodule's working tree starts
// a child `git status` there, which runs that submodule's own clean filter
// (review round 1 of ATO-2806, git-filter-off.ts).
const DIFF_FLAGS = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
  IGNORE_DIRTY_SUBMODULES,
  "--relative",
];

/**
 * `git diff HEAD`: staged and unstaged changes to tracked files under the
 * folder. `filterOff` (from filterOffArgs) goes in front of the subcommand.
 */
export function diffArgs(filterOff: readonly string[] = []): string[] {
  return [...filterOff, "diff", "HEAD", ...DIFF_FLAGS, "--", "."];
}

/** `git diff HEAD --name-only`: the changed tracked files under the folder, relative to it. */
export function changedFilesArgs(filterOff: readonly string[] = []): string[] {
  return [...filterOff, "diff", "HEAD", "--name-only", "-z", ...DIFF_FLAGS, "--", "."];
}

/**
 * The `-c` pairs that turn off the folder's clean/smudge filters, read
 * once per mention with `git` (git-filter-off.ts). Throws when the config
 * cannot be read whole or a filter cannot be turned off, so the caller
 * skips the diff rather than running the repo's program.
 */
export async function filterOffArgs(git: RunGit, cwd: string): Promise<string[]> {
  const out = await git(cwd, FILTER_CONFIG_ARGS);
  if (out.cut) throw new Error("git config output was cut; cannot tell which filters to turn off");
  const off = filterOffFromConfig(repoScopeListing(out.text));
  if (!off.ok) throw new Error(off.reason);
  return off.args;
}

/** `git log -n<count> --stat -p` for the commits that touch the folder. */
export function logArgs(count: number): string[] {
  const n = Math.max(1, Math.floor(count));
  // `medium` is git's default; naming it keeps a repo's `format.pretty` (and its %G?) out.
  return ["log", `-n${n}`, "--date=iso", "--pretty=medium", "--stat", "-p", ...DIFF_FLAGS, "--", "."];
}

/** `git ls-files`: tracked plus untracked files under the folder, minus .gitignore. */
export function lsFilesArgs(): string[] {
  return ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
}

export type ExecFileLike = (
  file: string,
  args: string[],
  options: { cwd: string; timeout: number; maxBuffer: number; windowsHide: boolean; encoding: "utf8"; env: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string) => void,
) => unknown;

/** The environment git gets: no provider keys, no inherited GIT_DIR and friends pointing it elsewhere. */
export function gitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = buildCommandEnv(base);
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  return env;
}

export function createRunGit(
  exec: ExecFileLike = execFile as unknown as ExecFileLike,
  limits: { timeoutMs: number; maxOutput: number } = { timeoutMs: GIT_TIMEOUT_MS, maxOutput: GIT_MAX_OUTPUT },
): RunGit {
  return (cwd, args) =>
    new Promise((done, fail) => {
      exec(
        "git",
        [...GIT_SAFE_PREFIX, ...args],
        { cwd, timeout: limits.timeoutMs, maxBuffer: limits.maxOutput, windowsHide: true, encoding: "utf8", env: gitEnv() },
        (error, stdout) => {
          const code = (error as { code?: unknown } | null)?.code;
          // Past the cap Node stops git and hands over what it had: keep that.
          if (error && code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return done({ text: String(stdout), cut: true });
          if (error) return fail(error);
          done({ text: String(stdout), cut: false });
        },
      );
    });
}

export const runGit: RunGit = createRunGit();
