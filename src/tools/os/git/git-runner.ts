import { stat } from "node:fs/promises";
import {
  runCommand,
  type CommandOptions,
  type CommandResult,
} from "../../../sandbox/command-runner.js";
import { buildCommandEnv } from "../../../sandbox/command-env.js";
import { resolveUserPath } from "../expand-home.js";
import { readFilterOff, withSubmodulesUnread } from "./git-filter-off.js";
import { assertGuestRepoInside, guestGitEnv } from "./git-guest-scope.js";
import { gitSafePrefix } from "./git-safe-prefix.js";

/**
 * Result of running `git <subcommand> …` with a structured failure mode.
 * All git tools use this so callers get a uniform shape regardless of
 * which subcommand they asked for.
 */
export interface GitRunResult extends CommandResult {
  repoRoot: string;
}

export interface GitRunOptions {
  /** Repo root or a path inside a repo; if omitted, we use the tool's working dir. */
  repo?: string | undefined;
  /** Working directory of the ToolContext, used when `repo` is omitted. */
  workingDir: string;
  /** Subcommand + args — e.g. `["log", "--pretty=…"]`. */
  args: string[];
  /** Default 15s; bumped by callers that stream a lot of lines. */
  timeoutMs?: number;
  /** Cap git's stdout+stderr. */
  maxOutputBytes?: number;
  /** Abort signal from the ToolContext. */
  signal: AbortSignal;
  /** Extra env vars — e.g. `GIT_PAGER=cat` is always injected. */
  env?: NodeJS.ProcessEnv;
  /** A channel guest's call (`ToolContext.guest`): git stays inside `workingDir`. */
  guest?: boolean | undefined;
  /**
   * Keep the repository's hooks. Only for an approved push or clone; every
   * other call, commit / checkout / pull / fetch / add included, runs with
   * `core.hooksPath` pointed at nothing (ATO-2806, ATO-3447, see git-safe-prefix.ts).
   */
  allowRepoHooks?: boolean | undefined;
  /**
   * The call compares working-tree files (status, diff, blame): read the
   * repository's clean/smudge filters first and turn them off, the real
   * Git LFS filter excepted (ATO-3445, git-filter-off.ts). A config that
   * cannot be read or turned off fails the call instead of running git
   * with the repository's filters on. A `status` / `diff` call also gets
   * `--ignore-submodules=dirty`, so no submodule's filters run either.
   */
  filtersOff?: boolean | undefined;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024;

/**
 * Shared shell-out helper for every `os.git.*` tool. Enforces:
 *  - The safe prefix (git-safe-prefix.ts, ATO-2806): a repository's own
 *    config never starts its fsmonitor, gpg.program, `ext::` helper or
 *    hooks; with `filtersOff` its clean/smudge filters stay off too.
 *  - `--no-pager` + empty `GIT_PAGER` + `GIT_TERMINAL_PROMPT=0` so git never
 *    blocks on a pager or credential prompt inside the agent. `GIT_PAGER=cat`
 *    would fail on native Windows where `cat` is not on PATH; an empty pager
 *    plus `--no-pager` is cross-platform.
 *  - Timeout + output-size cap inherited from `runCommand`.
 *  - The agent's provider keys and tokens are not inherited (ATO-347,
 *    `buildCommandEnv`): git runs hooks and configured helpers, which
 *    must not read them. A caller's explicit `env` still wins.
 *  - A guest's call never leaves the working directory (`git-guest-scope.ts`).
 *  - Repo root resolution — the repo is always validated before git runs
 *    so we fail loudly if the path is outside any repo.
 */
export async function runGit(options: GitRunOptions): Promise<GitRunResult> {
  const repoRoot = await resolveRepoRoot(options.repo, options.workingDir);
  const base: NodeJS.ProcessEnv = {
    ...buildCommandEnv(process.env),
    ...options.env,
    GIT_PAGER: "",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
  const guest = options.guest === true;
  const env = guest ? guestGitEnv(base, options.workingDir) : base;
  if (guest) {
    await assertGuestRepoInside(repoRoot, options.workingDir, env, options.signal);
  }
  const prefix = gitSafePrefix(process.platform, {
    allowRepoHooks: options.allowRepoHooks,
  });
  const exec = (args: readonly string[]): Promise<CommandResult> =>
    spawnGit([...prefix, ...args], {
      cwd: repoRoot,
      env,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
      signal: options.signal,
    });
  let filterArgs: string[] = [];
  let args: string[] = [...options.args];
  if (options.filtersOff === true) {
    const off = await readFilterOff(exec);
    if (!off.ok) throw new Error(`os.git: ${off.reason}`);
    filterArgs = off.args;
    // A submodule's own filters are out of reach of the pairs above: git
    // stays out of its working tree (review round 1, git-filter-off.ts).
    args = withSubmodulesUnread(args);
  }
  const result = await exec([...filterArgs, ...args]);
  // What operators see in messages: the fixed safety options are left out.
  return { ...result, args: ["--no-pager", ...options.args], repoRoot };
}

async function spawnGit(
  args: string[],
  options: CommandOptions,
): Promise<CommandResult> {
  try {
    return await runCommand("git", args, options);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error(
        "os.git: git was not found on PATH. Install Git and ensure it is on PATH.",
      );
    }
    throw err;
  }
}

async function resolveRepoRoot(
  explicit: string | undefined,
  workingDir: string,
): Promise<string> {
  const candidate = explicit
    ? resolveUserPath(explicit, workingDir)
    : workingDir;
  try {
    const info = await stat(candidate);
    if (!info.isDirectory()) {
      throw new Error(`os.git: repo path ${candidate} is not a directory`);
    }
  } catch (err) {
    throw new Error(
      `os.git: cannot access repo ${candidate}: ${(err as Error).message}`,
    );
  }
  return candidate;
}

/**
 * Turn a git failure (non-zero exit) into a clear error. Git's own stderr
 * is preserved verbatim because its messages are uniformly the most
 * useful thing to show the operator.
 */
export function requireGitSuccess(tool: string, result: GitRunResult): void {
  if (result.timedOut) {
    throw new Error(`${tool}: git timed out after ${result.durationMs}ms`);
  }
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim() || "(no stderr)";
    throw new Error(
      `${tool}: git ${result.args.join(" ")} exited with ${result.exitCode}: ${stderr}`,
    );
  }
}
