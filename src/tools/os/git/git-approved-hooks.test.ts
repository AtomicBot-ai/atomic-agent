import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildOsGitAddTool } from "./git-add.js";
import { buildOsGitCheckoutTool } from "./git-checkout.js";
import { buildOsGitCommitTool } from "./git-commit.js";
import { buildOsGitPullTool } from "./git-pull.js";
import type { GitRemoteToolOptions } from "./git-remote-policy.js";
import { makeApprovingGate, makeCtx, makeGitRepo, runGitRaw, writeRepoFile } from "./test-helpers.js";

/**
 * ATO-3447, decision A (03.12): an approved add / commit / checkout /
 * pull runs without the repository's own hooks. Each case puts a hook
 * in the repo that touches a marker, runs the tool (no marker), then
 * runs the same git command bare as the control (the marker appears),
 * so the test proves the hook is live and the tool kept it from running.
 */

const posix = process.platform !== "win32";

/**
 * A hook in a folder the repo's own config names (`core.hooksPath`), as a
 * hostile clone would set it; it also keeps the control independent of
 * any global hooksPath on the machine running the test.
 */
async function installHook(repo: string, name: string, marker: string): Promise<void> {
  const dir = join(repo, ".git", "repo-hooks");
  await mkdir(dir, { recursive: true });
  await runGitRaw(repo, ["config", "core.hooksPath", dir]);
  const hook = join(dir, name);
  await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\nexit 0\n`);
  await chmod(hook, 0o755);
}

const approve = { approvals: makeApprovingGate(), approvalRequired: true };

describe.skipIf(!posix)("approved git writes run without the repo's hooks (real git)", () => {
  let repo: string;
  let marker: string;

  beforeEach(async () => {
    repo = await makeGitRepo("atomic-git-hooks-");
    marker = join(repo, ".git", "hook-ran");
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "a.txt"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("commit (with paths and with all) never runs pre-commit or commit-msg", async () => {
    await installHook(repo, "pre-commit", marker);
    await installHook(repo, "commit-msg", marker);
    const tool = buildOsGitCommitTool(approve);

    await writeRepoFile(repo, "a.txt", "two\n");
    expect((await tool.run({ message: "paths", paths: ["a.txt"] }, makeCtx(repo))).status).toBe("ok");
    await writeRepoFile(repo, "b.txt", "new\n");
    expect((await tool.run({ message: "all", all: true }, makeCtx(repo))).status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await writeRepoFile(repo, "a.txt", "three\n");
    await runGitRaw(repo, ["commit", "-q", "-am", "bare"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("checkout never runs post-checkout", async () => {
    await installHook(repo, "post-checkout", marker);
    const tool = buildOsGitCheckoutTool(approve);

    expect((await tool.run({ branch: "feature", create: true }, makeCtx(repo))).status).toBe("ok");
    expect((await tool.run({ branch: "main" }, makeCtx(repo))).status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await runGitRaw(repo, ["checkout", "-q", "feature"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("add never runs a hook either (post-index-change)", async () => {
    await installHook(repo, "post-index-change", marker);
    await writeRepoFile(repo, "c.txt", "c\n");

    expect((await buildOsGitAddTool(approve).run({ paths: ["c.txt"] }, makeCtx(repo))).status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await writeRepoFile(repo, "d.txt", "d\n");
    await runGitRaw(repo, ["add", "d.txt"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("pull never runs post-merge", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "atomic-git-hooks-remote-"));
    try {
      const bare = join(scratch, "remote.git");
      await runGitRaw(scratch, ["init", "--bare", "-q", "--initial-branch=main", bare]);
      await runGitRaw(repo, ["remote", "add", "origin", bare]);
      await runGitRaw(repo, ["push", "-q", "-u", "origin", "main"]);
      const other = join(scratch, "other");
      await runGitRaw(scratch, ["clone", "-q", bare, other]);
      await runGitRaw(other, ["config", "user.name", "Other"]);
      await runGitRaw(other, ["config", "user.email", "other@test"]);
      const advance = async (name: string): Promise<void> => {
        await writeRepoFile(other, name, `${name}\n`);
        await runGitRaw(other, ["add", "."]);
        await runGitRaw(other, ["commit", "-q", "-m", name]);
        await runGitRaw(other, ["push", "-q", "origin", "main"]);
      };
      await installHook(repo, "post-merge", marker);

      await advance("e.txt");
      const options: GitRemoteToolOptions = {
        approvals: makeApprovingGate(),
        approvalRequired: true,
        isRemoteSyncEnabled: () => true,
        env: {},
      };
      expect((await buildOsGitPullTool(options).run({}, makeCtx(repo))).status).toBe("ok");
      expect(existsSync(join(repo, "e.txt"))).toBe(true);
      expect(existsSync(marker)).toBe(false);

      await advance("f.txt");
      await runGitRaw(repo, ["pull", "-q", "--ff-only", "origin", "main"]);
      expect(existsSync(marker)).toBe(true);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});
