import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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
import { prepareAutofixWorktree } from "./pr-autofix-git.js";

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
});
