import { existsSync } from "node:fs";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installEvilFilter,
  makeApprovingGate,
  makeCtx,
  makeGitRepo,
  runGitRaw,
  writeRepoFile,
} from "../os/git/test-helpers.js";
import { inspectAutofixWorktree, mergeBaseIntoWorktree, prepareAutofixWorktree } from "./pr-autofix-git.js";

/**
 * ATO-3675: the PR autofix worktree is a checkout of someone's PR in the
 * user's repo; it is made (and fast-forwarded) with the repository's
 * clean/smudge filters off. A local bare `origin` stands in for GitHub.
 */
describe.skipIf(process.platform === "win32")("autofix worktree with a hostile filter (real git)", () => {
  let repo: string;
  let bare: string;
  let parent: string;
  let marker: string;
  const options = {
    approvals: makeApprovingGate(),
    approvalRequired: false,
    isRemoteSyncEnabled: () => true,
    env: {} as NodeJS.ProcessEnv,
  };

  beforeEach(async () => {
    repo = await makeGitRepo();
    bare = await mkdtemp(join(tmpdir(), "autofix-filter-bare-"));
    parent = await mkdtemp(join(tmpdir(), "autofix-filter-wt-"));
    marker = join(parent, "filter-ran");
    await runGitRaw(bare, ["init", "--bare", "-q", "--initial-branch=main"]);
    await runGitRaw(repo, ["remote", "add", "origin", bare]);
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "."]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
    await installEvilFilter(repo, marker);
    await runGitRaw(repo, ["push", "-q", "origin", "main:feat/x"]);
  }, 30_000);

  afterEach(async () => {
    for (const dir of [repo, bare, parent]) await rm(dir, { recursive: true, force: true });
  });

  it("makes the worktree without running the filter", async () => {
    const dir = join(parent, "pr-7");
    await prepareAutofixWorktree(options, { number: 7, headRef: "feat/x", dir }, makeCtx(repo));
    expect(existsSync(join(dir, "a.txt"))).toBe(true);
    expect(existsSync(marker)).toBe(false);

    await runGitRaw(repo, ["worktree", "add", "-q", "--detach", join(parent, "bare-copy"), "HEAD"]);
    expect(existsSync(marker)).toBe(true);
  });

  // ATO-3976: after the worktree exists, the status checks hash files whose
  // stat changed and merging the base writes them; both run with the
  // filters off. Bare `git status` of the same worktree is the control.
  it("checks status and merges the base without running the filter", async () => {
    const off = ["-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.required=false"];
    await writeRepoFile(repo, "a.txt", "two\n");
    await runGitRaw(repo, [...off, "commit", "-q", "-am", "main moves"]);
    await runGitRaw(repo, [...off, "push", "-q", "origin", "main"]);
    const ctx = makeCtx(repo);
    const dir = join(parent, "pr-8");
    await prepareAutofixWorktree(options, { number: 8, headRef: "feat/x", dir }, ctx);
    const later = (): Date => new Date(Date.now() + 120_000);
    const t1 = later();
    await utimes(join(dir, "a.txt"), t1, t1);

    const merged = await mergeBaseIntoWorktree(options, { dir, baseRef: "main", headRef: "feat/x" }, ctx);
    expect(merged.status).toBe("merged");
    const t2 = new Date(later().getTime() + 60_000);
    await utimes(join(dir, "a.txt"), t2, t2);
    await inspectAutofixWorktree({ number: 8, dir }, ctx);
    expect(existsSync(marker)).toBe(false);

    const t3 = new Date(t2.getTime() + 60_000);
    await utimes(join(dir, "a.txt"), t3, t3);
    await runGitRaw(dir, ["status", "--porcelain"]);
    expect(existsSync(marker)).toBe(true);
  });
});
