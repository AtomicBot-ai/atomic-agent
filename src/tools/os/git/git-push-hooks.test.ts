import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildOsGitCloneTool } from "./git-clone.js";
import { buildOsGitFetchTool } from "./git-fetch.js";
import { buildOsGitPushTool } from "./git-push.js";
import type { GitRemoteToolOptions } from "./git-remote-policy.js";
import { makeApprovingGate, makeCtx, makeGitRepo, runGitRaw, writeRepoFile } from "./test-helpers.js";

/**
 * Review round 1 of ATO-3447. Push used to keep the repo's hooks so Git
 * LFS could upload from pre-push, but a hook runs with the push's
 * environment, GitHub token included. Push now runs with hooks off and
 * uploads LFS objects itself first. Fetch never runs hooks; clone keeps
 * only the operator's own template hooks.
 */

const posix = process.platform !== "win32";

async function script(path: string, body: string): Promise<void> {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

/** A hook in a folder the repo's own config names, as a hostile clone would set it. */
async function installHook(repo: string, name: string, marker: string): Promise<void> {
  const dir = join(repo, ".git", "repo-hooks");
  await mkdir(dir, { recursive: true });
  await runGitRaw(repo, ["config", "core.hooksPath", dir]);
  await script(join(dir, name), `touch "${marker}"`);
}

const remoteOptions = (): GitRemoteToolOptions => ({
  approvals: makeApprovingGate(),
  approvalRequired: true,
  isRemoteSyncEnabled: () => true,
  env: {},
});

describe.skipIf(!posix)("push, fetch and clone and the repo's hooks (real git)", () => {
  let scratch: string;
  let repo: string;
  let bare: string;
  let marker: string;
  let lfsLog: string;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "atomic-git-push-hooks-"));
    repo = await makeGitRepo("atomic-git-push-hooks-repo-");
    bare = join(scratch, "remote.git");
    marker = join(scratch, "hook-ran");
    lfsLog = join(scratch, "lfs-args");
    await runGitRaw(scratch, ["init", "--bare", "-q", "--initial-branch=main", bare]);
    await runGitRaw(repo, ["remote", "add", "origin", bare]);
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "a.txt"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
    // A stand-in git-lfs ahead of any real one: it records how it was called.
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await script(join(bin, "git-lfs"), `echo "$@" >> "${lfsLog}"\nexit 0`);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  }, 30_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(repo, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  });

  it("push never runs the repo's pre-push hook, and a repo without LFS makes no LFS call", async () => {
    await installHook(repo, "pre-push", marker);
    const tool = buildOsGitPushTool({ ...remoteOptions(), resolveToken: () => "ghp_test" });
    const result = await tool.run({}, makeCtx(repo));
    expect(result.status).toBe("ok");
    expect(result.details.lfs).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(lfsLog)).toBe(false);

    await writeRepoFile(repo, "b.txt", "b\n");
    await runGitRaw(repo, ["add", "b.txt"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "b"]);
    await runGitRaw(repo, ["push", "-q", "origin", "main"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("a branch that tracks LFS files uploads them with git lfs push before the push", async () => {
    await installHook(repo, "pre-push", marker);
    await writeRepoFile(repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
    await runGitRaw(repo, ["add", ".gitattributes"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "track bin with lfs"]);

    const result = await buildOsGitPushTool(remoteOptions()).run({}, makeCtx(repo));
    expect(result.status).toBe("ok");
    expect(result.details.lfs).toBe(true);
    expect((await readFile(lfsLog, "utf8")).trim()).toBe("push origin main");
    expect(existsSync(marker)).toBe(false);
  });

  it("a failed LFS upload stops the push", async () => {
    await script(join(scratch, "bin", "git-lfs"), "echo boom >&2\nexit 2");
    await writeRepoFile(repo, ".gitattributes", "*.bin filter=lfs -text\n");
    await runGitRaw(repo, ["add", ".gitattributes"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "lfs"]);

    await expect(buildOsGitPushTool(remoteOptions()).run({}, makeCtx(repo))).rejects.toThrow(/Git LFS upload failed/);
    expect((await runGitRaw(bare, ["branch", "--list"])).stdout.trim()).toBe("");
  });

  it("fetch never runs a hook (reference-transaction)", async () => {
    await runGitRaw(repo, ["push", "-q", "origin", "main"]);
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
    await installHook(repo, "reference-transaction", marker);

    await advance("c.txt");
    expect((await buildOsGitFetchTool(remoteOptions()).run({}, makeCtx(repo))).status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await advance("d.txt");
    await runGitRaw(repo, ["fetch", "-q", "origin"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("clone runs the operator's template hook, never one from the cloned repo", async () => {
    const theirs = join(scratch, "theirs-ran");
    await script(join(repo, ".git", "hooks", "post-checkout"), `touch "${theirs}"`);
    await runGitRaw(repo, ["push", "-q", "origin", "main"]);
    await script(join(bare, "hooks", "post-checkout"), `touch "${theirs}"`);
    const template = join(scratch, "template");
    await mkdir(join(template, "hooks"), { recursive: true });
    await script(join(template, "hooks", "post-checkout"), `touch "${marker}"`);
    vi.stubEnv("GIT_TEMPLATE_DIR", template);

    const dest = join(scratch, "clone");
    const result = await buildOsGitCloneTool(remoteOptions()).run({ url: bare, dest }, makeCtx(scratch));
    expect(result.status).toBe("ok");
    expect(existsSync(join(dest, "a.txt"))).toBe(true);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(theirs)).toBe(false);
  });
});
