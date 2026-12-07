import { scrubGithubToken } from "../../../github/index.js";
import { runGit, type GitRunResult } from "./git-runner.js";

/**
 * Git LFS for a push that runs without the repository's hooks (review
 * round 1 of ATO-3447). LFS uploads its objects from the `pre-push`
 * hook, but a hook runs as a child of the push with the push's
 * environment, GitHub token included, and a cloned repository chooses
 * which hook that is. So the push keeps hooks off, and when the branch
 * tracks LFS files the upload is done first, explicitly, the way the
 * stock hook would: `git lfs push <remote> <branch>`, through the same
 * safe prefix and the same per-call token. Precedent: git-lfs's own
 * `pre-push` hook is exactly `git lfs pre-push "$@"`, and `git lfs push`
 * is its documented manual form.
 */

interface PushProbe {
  repo: string | undefined;
  workingDir: string;
  signal: AbortSignal;
}

/**
 * Whether any `.gitattributes` at the tip of `branch` routes files
 * through the `lfs` filter. Reads the committed tree, so nothing runs.
 */
export async function branchUsesLfs(probe: PushProbe, branch: string): Promise<boolean> {
  const res = await runGit({
    ...probe,
    args: ["grep", "-q", "--no-textconv", "-e", "filter=lfs", branch, "--", ":(glob)**/.gitattributes"],
    timeoutMs: 15_000,
  });
  if (res.exitCode === 0) return true;
  if (res.exitCode === 1 && !res.timedOut) return false;
  throw new Error(
    `os.git.push: could not check whether ${branch} uses Git LFS, so nothing was pushed: ${res.stderr.trim() || `exit ${String(res.exitCode)}`}`,
  );
}

/** Upload the branch's LFS objects; throws, before anything is pushed, when that fails. */
export async function pushLfsObjects(
  probe: PushProbe,
  remote: string,
  branch: string,
  env: NodeJS.ProcessEnv,
): Promise<GitRunResult> {
  const res = await runGit({ ...probe, args: ["lfs", "push", remote, branch], env, timeoutMs: 600_000 });
  if (res.exitCode === 0) return res;
  if (/'lfs' is not a git command|git-lfs.*not found/i.test(res.stderr)) {
    throw new Error(
      `os.git.push: ${branch} tracks Git LFS files but git-lfs is not installed, so nothing was pushed. Install Git LFS and try again.`,
    );
  }
  throw new Error(
    scrubGithubToken(
      `os.git.push: the Git LFS upload failed, so nothing was pushed: ${res.stderr.trim() || `exit ${String(res.exitCode)}`}`,
    ),
  );
}
