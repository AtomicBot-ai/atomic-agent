import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalGate, type ApprovalRequest } from "../../../approval/approval-gate.js";
import { buildOsGitAddTool } from "./git-add.js";
import { buildOsGitCheckoutTool } from "./git-checkout.js";
import { buildOsGitCommitTool } from "./git-commit.js";
import { buildOsGitFetchTool } from "./git-fetch.js";
import { repoProgramsFromListing } from "./git-repo-programs.js";
import { makeCtx, makeGitRepo, runGitRaw, writeRepoFile } from "./test-helpers.js";

/**
 * Review round 1 of ATO-3447, decision 03.12 (ask): an approved add,
 * commit, checkout or pull names the repository's own filters, and an
 * approved fetch or pull its own transport and credential programs, in
 * a second approval. Yes runs git as it is; no refuses the call.
 */

const scoped = (...entries: [string, string, string][]) =>
  entries.map(([scope, key, value]) => `${scope}\0${key}\n${value}\0`).join("");

describe("repoProgramsFromListing", () => {
  it("names the repo's own filters and skips global ones and the standard LFS filter", () => {
    const listing = scoped(
      ["global", "filter.strip.clean", "nbstripout"],
      ["local", "filter.crypt.clean", "./crypt.sh clean"],
      ["local", "filter.crypt.smudge", "./crypt.sh smudge"],
      ["local", "filter.crypt.required", "true"],
      ["local", "filter.lfs.clean", "git-lfs clean -- %f"],
      ["local", "filter.lfs.smudge", "git-lfs smudge -- %f"],
      ["local", "filter.lfs.process", "git-lfs filter-process"],
      ["local", "filter.lfs.required", "true"],
      ["worktree", "core.sshcommand", "./ssh.sh"],
    );
    expect(repoProgramsFromListing(listing, ["filters"])).toEqual([
      "filter.crypt.clean=./crypt.sh clean",
      "filter.crypt.smudge=./crypt.sh smudge",
    ]);
  });

  it("a repo-set lfs extension or a non-standard lfs value asks", () => {
    expect(repoProgramsFromListing(scoped(["local", "filter.lfs.clean", "./evil %f"]), ["filters"])).toEqual([
      "filter.lfs.clean=./evil %f",
    ]);
    expect(repoProgramsFromListing(scoped(["local", "lfs.extension.x.clean", "./evil %f"]), ["filters"])).toEqual([
      "lfs.extension.x.clean=./evil %f",
    ]);
  });

  it("names transport and credential programs from the repo scope only", () => {
    const listing = scoped(
      ["local", "remote.origin.uploadpack", "./up.sh"],
      ["local", "remote.origin.receivepack", "./rp.sh"],
      ["local", "core.sshcommand", "./ssh.sh"],
      ["local", "core.gitproxy", "./proxy.sh"],
      ["local", "credential.helper", "!./cred.sh"],
      ["local", "credential.https://example.test.helper", "./c2.sh"],
      ["local", "protocol.ext.allow", "always"],
      ["local", "protocol.file.allow", "always"],
      ["local", "remote.origin.url", "https://example.test/x.git"],
      ["global", "credential.helper", "osxkeychain"],
      ["system", "core.sshcommand", "ssh"],
    );
    expect(repoProgramsFromListing(listing, ["transport"])).toEqual([
      "remote.origin.uploadpack=./up.sh",
      "remote.origin.receivepack=./rp.sh",
      "core.sshcommand=./ssh.sh",
      "core.gitproxy=./proxy.sh",
      "credential.helper=!./cred.sh",
      "credential.https://example.test.helper=./c2.sh",
      "protocol.ext.allow=always",
    ]);
    expect(repoProgramsFromListing(listing, ["filters"])).toEqual([]);
  });
});

/** Answers the first request yes and the rest with `later`; records every one. */
function gate(prompts: ApprovalRequest[], later: boolean): ApprovalGate {
  const g = new ApprovalGate({
    emit: (req) => {
      prompts.push(req);
      if (prompts.length === 1 || later) g.resolve({ approvalId: req.approvalId, approved: true });
      else g.reject(req.approvalId, "no");
    },
  });
  return g;
}

describe.skipIf(process.platform === "win32")("approved writes ask before the repo's own programs run (real git)", () => {
  let repo: string;
  let scratch: string;
  let marker: string;

  beforeEach(async () => {
    repo = await makeGitRepo("atomic-git-programs-");
    scratch = await mkdtemp(join(tmpdir(), "atomic-git-programs-scratch-"));
    marker = join(scratch, "filter-ran");
    // No machine-wide config in the way: an empty global file.
    const empty = join(scratch, "empty-gitconfig");
    await writeFile(empty, "");
    vi.stubEnv("GIT_CONFIG_GLOBAL", empty);
    await writeRepoFile(repo, ".gitattributes", "*.txt filter=crypt\n");
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "."]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
    const crypt = join(scratch, "crypt.sh");
    await writeFile(crypt, `#!/bin/sh\ntouch "${marker}"\ncat\n`);
    await chmod(crypt, 0o755);
  }, 30_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(repo, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
  });

  const repoFilter = async (): Promise<void> => {
    await runGitRaw(repo, ["config", "filter.crypt.clean", join(scratch, "crypt.sh")]);
    await runGitRaw(repo, ["config", "filter.crypt.smudge", join(scratch, "crypt.sh")]);
  };

  it("add names the repo's filter in a second approval, and yes runs it", async () => {
    await repoFilter();
    await writeRepoFile(repo, "a.txt", "two\n");
    const prompts: ApprovalRequest[] = [];
    const tool = buildOsGitAddTool({ approvals: gate(prompts, true), approvalRequired: true });
    expect((await tool.run({ paths: ["a.txt"] }, makeCtx(repo))).status).toBe("ok");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.preview).toContain("this repository defines its own git filter(s) that will run");
    expect(prompts[1]!.preview).toContain(`filter.crypt.clean=${join(scratch, "crypt.sh")}`);
    expect(existsSync(marker)).toBe(true);
  });

  it("asks about the repo's filter even at full trust, where the add itself is silent", async () => {
    await repoFilter();
    await writeRepoFile(repo, "a.txt", "two\n");
    const prompts: ApprovalRequest[] = [];
    const g = gate(prompts, true);
    g.setLevel(5);
    const tool = buildOsGitAddTool({ approvals: g, approvalRequired: true });
    expect((await tool.run({ paths: ["a.txt"] }, makeCtx(repo))).status).toBe("ok");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.askEveryLevel).toBe(true);
    expect(prompts[0]!.preview).toContain("this repository defines its own git filter(s) that will run");
  });

  it.each([
    ["add", () => buildOsGitAddTool, { paths: ["a.txt"] }],
    ["commit", () => buildOsGitCommitTool, { message: "m", all: true }],
  ] as const)("%s: no refuses the call and the filter never runs", async (_name, build, args) => {
    await repoFilter();
    await writeRepoFile(repo, "a.txt", "two\n");
    const prompts: ApprovalRequest[] = [];
    const tool = build()({ approvals: gate(prompts, false), approvalRequired: true });
    const result = await tool.run(args as Record<string, unknown>, makeCtx(repo));
    expect(result.status).toBe("error");
    expect(result.summary).toContain("refused, nothing was run");
    expect(result.summary).toContain("filter.crypt.clean");
    expect(existsSync(marker)).toBe(false);
  });

  it("checkout: no refuses before the smudge filter runs", async () => {
    await runGitRaw(repo, ["checkout", "-q", "-b", "other"]);
    await writeRepoFile(repo, "a.txt", "other\n");
    await runGitRaw(repo, ["commit", "-q", "-am", "other"]);
    await runGitRaw(repo, ["checkout", "-q", "main"]);
    await repoFilter();
    const prompts: ApprovalRequest[] = [];
    const tool = buildOsGitCheckoutTool({ approvals: gate(prompts, false), approvalRequired: true });
    const result = await tool.run({ branch: "other" }, makeCtx(repo));
    expect(result.status).toBe("error");
    expect(existsSync(marker)).toBe(false);
    expect((await runGitRaw(repo, ["branch", "--show-current"])).stdout.trim()).toBe("main");
  });

  it("the user's global filter and the standard LFS filter ask nothing extra", async () => {
    const globalCfg = join(scratch, "user-gitconfig");
    await writeFile(globalCfg, `[filter "crypt"]\n\tclean = ${join(scratch, "crypt.sh")}\n`);
    vi.stubEnv("GIT_CONFIG_GLOBAL", globalCfg);
    await runGitRaw(repo, ["config", "filter.lfs.clean", "git-lfs clean -- %f"]);
    await runGitRaw(repo, ["config", "filter.lfs.smudge", "git-lfs smudge -- %f"]);
    await runGitRaw(repo, ["config", "filter.lfs.process", "git-lfs filter-process"]);
    await runGitRaw(repo, ["config", "filter.lfs.required", "true"]);
    await writeRepoFile(repo, "a.txt", "two\n");
    const prompts: ApprovalRequest[] = [];
    const tool = buildOsGitAddTool({ approvals: gate(prompts, false), approvalRequired: true });
    expect((await tool.run({ paths: ["a.txt"] }, makeCtx(repo))).status).toBe("ok");
    expect(prompts).toHaveLength(1);
  });

  it("fetch names a repo-set uploadpack and no refuses it", async () => {
    const bare = join(scratch, "remote.git");
    await runGitRaw(scratch, ["init", "--bare", "-q", "--initial-branch=main", bare]);
    await runGitRaw(repo, ["remote", "add", "origin", bare]);
    await runGitRaw(repo, ["config", "remote.origin.uploadpack", join(scratch, "crypt.sh")]);
    const prompts: ApprovalRequest[] = [];
    const tool = buildOsGitFetchTool({
      approvals: gate(prompts, false),
      approvalRequired: true,
      isRemoteSyncEnabled: () => true,
      env: {},
    });
    const result = await tool.run({}, makeCtx(repo));
    expect(result.status).toBe("error");
    expect(prompts[1]!.preview).toContain("transport or credential program(s) that will run");
    expect(prompts[1]!.preview).toContain("remote.origin.uploadpack=");
    expect(existsSync(marker)).toBe(false);
  });
});
