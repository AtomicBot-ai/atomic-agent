import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AutofixStore, autofixKey, enableAutofix } from "../../github/index.js";
import type { ToolDefinition } from "../tool-registry.js";
import { makeCtx } from "../os/git/test-helpers.js";
import { guardAutofixDefaultBranchPush, type GitProbe } from "./autofix-push-guard.js";

/** A git that answers the three reads the guard makes. */
function fakeGit(facts: { url?: string; head?: string; remoteHead?: string }): { git: GitProbe; seen: string[][] } {
  const seen: string[][] = [];
  const git: GitProbe = async ({ args }) => {
    seen.push(args);
    const answer = (out: string | undefined) => (out === undefined ? { exitCode: 1, stdout: "" } : { exitCode: 0, stdout: `${out}\n` });
    if (args[0] === "remote") return answer(facts.url);
    if (args.includes("HEAD")) return answer(facts.head);
    if (args[args.length - 1]?.startsWith("refs/remotes/")) return answer(facts.remoteHead);
    return { exitCode: 1, stdout: "" };
  };
  return { git, seen };
}

/** A registry holding a fake `os.git.push` that records it ran. */
function registryWithPush() {
  const tools = new Map<string, ToolDefinition>();
  const ran: Record<string, unknown>[] = [];
  tools.set("os.git.push", {
    name: "os.git.push",
    description: "push",
    readonly: false,
    async run(args) {
      ran.push(args);
      return { tool: "os.git.push", status: "ok", summary: "pushed", details: {}, truncated: false };
    },
  });
  const registry = {
    has: (n: string) => tools.has(n),
    get: (n: string) => tools.get(n)!,
    register: (t: ToolDefinition) => void tools.set(t.name, t),
  };
  return { registry, ran, push: () => tools.get("os.git.push")! };
}

describe("os.git.push while PR autofix is on (ATO-2516)", () => {
  let stateDir: string;
  beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), "autofix-push-guard-"));
  });
  afterEach(async () => {
    await rm(stateDir, { recursive: true, force: true });
  });
  const enable = (slug = "acme/widgets", n = 42) =>
    new AutofixStore(stateDir).set(autofixKey(slug, n), enableAutofix("feat/x", 3, new Date()));

  function install(
    facts: Parameters<typeof fakeGit>[0],
    token: string | null,
    defaultBranch = "release",
    isRemoteSyncEnabled?: () => boolean,
  ) {
    const { registry, ran, push } = registryWithPush();
    const { git, seen } = fakeGit(facts);
    const apiCalls: string[] = [];
    guardAutofixDefaultBranchPush(registry, {
      stateDir: () => stateDir,
      resolveToken: () => token,
      isOffline: () => false,
      git,
      ...(isRemoteSyncEnabled ? { isRemoteSyncEnabled } : {}),
      apiFactory: () => ({
        getRepo: async (owner: string, repo: string) => {
          apiCalls.push(`${owner}/${repo}`);
          return { fullName: `${owner}/${repo}`, defaultBranch, private: false, htmlUrl: "", permissions: { push: true, admin: false } };
        },
      }),
    });
    return { ran, push, seen, apiCalls };
  }

  it("refuses the repo's default branch (from GitHub) before the push tool runs", async () => {
    await enable();
    const { ran, push, apiCalls } = install({ url: "git@github.com:acme/widgets.git", head: "release" }, "ghp_x");
    const res = await push().run({}, makeCtx(tmpdir()));
    expect(res.status).toBe("error");
    expect(res.details).toMatchObject({ refused: "default_branch", repo: "acme/widgets", branch: "release", autofixPrs: [42] });
    expect(res.summary).toContain('github.pr.autofix {"action": "push", "number": 42}');
    expect(ran).toEqual([]);
    expect(apiCalls).toEqual(["acme/widgets"]);
  });

  it("refuses a protected name passed as `branch` even when it is not the default", async () => {
    await enable();
    const { ran, push } = install({ url: "https://github.com/acme/widgets.git" }, "ghp_x");
    const res = await push().run({ branch: "main" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "protected_branch" });
    expect(ran).toEqual([]);
  });

  it("sees through refs/heads/ and a non-string remote, as the tool itself does", async () => {
    await enable();
    const { ran, push, seen } = install({ url: "git@github.com:acme/widgets.git" }, "ghp_x");
    const res = await push().run({ remote: 5, branch: "refs/heads/release" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "default_branch", remote: "origin", branch: "release" });
    expect(seen).toContainEqual(["remote", "get-url", "--push", "--all", "origin"]);
    expect(ran).toEqual([]);
  });

  it("without a token, reads the default branch from <remote>/HEAD", async () => {
    await enable();
    const { ran, push, seen, apiCalls } = install(
      { url: "git@github.com:acme/widgets.git", remoteHead: "upstream/release" },
      null,
    );
    const res = await push().run({ remote: "upstream", branch: "release" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "default_branch", defaultBranch: "release", remote: "upstream" });
    expect(seen).toContainEqual(["remote", "get-url", "--push", "--all", "upstream"]);
    expect(apiCalls).toEqual([]);
    expect(ran).toEqual([]);
  });

  it("fails closed when autofix is on and the default branch cannot be learnt", async () => {
    await enable();
    const { ran, push } = install({ url: "git@github.com:acme/widgets.git" }, null);
    const res = await push().run({ branch: "feat/y" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "default_branch_unknown" });
    expect(ran).toEqual([]);
  });

  it("lets a feature-branch push through to the tool", async () => {
    await enable();
    const { ran, push } = install({ url: "git@github.com:acme/widgets.git" }, "ghp_x");
    const res = await push().run({ branch: "feat/x" }, makeCtx(tmpdir()));
    expect(res.status).toBe("ok");
    expect(ran).toEqual([{ branch: "feat/x" }]);
  });

  it("does nothing while autofix is off for that repository", async () => {
    await enable("acme/other");
    const { ran, push, apiCalls } = install({ url: "git@github.com:acme/widgets.git", head: "main" }, "ghp_x");
    const res = await push().run({}, makeCtx(tmpdir()));
    expect(res.status).toBe("ok");
    expect(ran).toHaveLength(1);
    expect(apiCalls).toEqual([]);
  });

  it("lets non-GitHub remotes and unreadable facts through to the tool's own checks", async () => {
    await enable();
    // Review round 2: main / master to another host is not GitHub, even with no recorded HEAD.
    for (const url of ["https://gitlab.com/acme/widgets.git", "git@git.example.com:acme/widgets.git", "ssh://git@gitea.internal.example/acme/widgets.git"]) {
      const other = install({ url, head: "main" }, "ghp_x");
      const res = await other.push().run({}, makeCtx(tmpdir()));
      expect(res.status, url).toBe("ok");
      expect(other.ran, url).toHaveLength(1);
      expect((await other.push().run({ branch: "master" }, makeCtx(tmpdir()))).status, url).toBe("ok");
    }
    const detached = install({ url: "git@github.com:acme/widgets.git" }, "ghp_x");
    expect((await detached.push().run({}, makeCtx(tmpdir()))).status).toBe("ok");
    expect(detached.ran).toHaveLength(1);
  });

  it("normalises the branch the way git does: heads/, refs/heads/, src:dst and HEAD:dst all write the default", async () => {
    await enable();
    for (const branch of ["heads/release", "refs/heads/release", "refs/heads/heads/release", "release:release", "HEAD:release", "feat/x:refs/heads/release", "+release"]) {
      const { ran, push } = install({ url: "git@github.com:acme/widgets.git", head: "feat/x" }, "ghp_x");
      const res = await push().run({ branch }, makeCtx(tmpdir()));
      expect(res.details, branch).toMatchObject({ refused: "default_branch", branch: "release" });
      expect(ran, branch).toEqual([]);
    }
  });

  it("refuses heads/main and main:main as protected names, and HEAD when the current branch is the default", async () => {
    await enable();
    for (const branch of ["heads/main", "refs/heads/main", "main:main", "HEAD:main", "heads/master"]) {
      const { ran, push } = install({ url: "git@github.com:acme/widgets.git", head: "feat/x" }, "ghp_x");
      const res = await push().run({ branch }, makeCtx(tmpdir()));
      expect(res.details, branch).toMatchObject({ refused: "protected_branch" });
      expect(ran, branch).toEqual([]);
    }
    const onDefault = install({ url: "git@github.com:acme/widgets.git", head: "release" }, "ghp_x");
    const res = await onDefault.push().run({ branch: "HEAD" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "default_branch", branch: "release" });
  });

  it("checks every push URL: a guarded repository behind the second one refuses", async () => {
    await enable();
    const { ran, push, apiCalls } = install(
      { url: "https://github.com/acme/mirror.git\nhttps://github.com/acme/widgets.git" },
      "ghp_x",
    );
    const res = await push().run({ branch: "release" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "default_branch", repo: "acme/widgets" });
    expect(apiCalls).toEqual(["acme/widgets"]);
    expect(ran).toEqual([]);
  });

  it("fails closed on a push URL it cannot place (an SSH host alias) for a name that could be the default", async () => {
    await enable();
    const alias = "git@gh-work:acme/widgets.git";
    const protectedName = install({ url: alias, remoteHead: "origin/release" }, "ghp_x");
    const res = await protectedName.push().run({ branch: "main" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "unrecognised_remote", url: alias });
    expect(protectedName.ran).toEqual([]);
    const remoteHead = install({ url: alias, remoteHead: "origin/release" }, "ghp_x");
    expect((await remoteHead.push().run({ branch: "release" }, makeCtx(tmpdir()))).details).toMatchObject({ refused: "unrecognised_remote" });
    // No recorded HEAD (right after `git remote add`): the protected names still refuse,
    // a feature branch does not (review round 2).
    const unknownHead = install({ url: alias }, "ghp_x");
    expect((await unknownHead.push().run({ branch: "master" }, makeCtx(tmpdir()))).details).toMatchObject({ refused: "unrecognised_remote" });
    const unknownFeature = install({ url: alias }, "ghp_x");
    expect((await unknownFeature.push().run({ branch: "feat/x" }, makeCtx(tmpdir()))).status).toBe("ok");
    expect(unknownFeature.ran).toHaveLength(1);
    const sshAlias = install({ url: "ssh://git@gh-work/acme/widgets.git" }, "ghp_x");
    expect((await sshAlias.push().run({ branch: "main" }, makeCtx(tmpdir()))).details).toMatchObject({ refused: "unrecognised_remote" });
    const feature = install({ url: alias, remoteHead: "origin/release" }, "ghp_x");
    expect((await feature.push().run({ branch: "feat/x" }, makeCtx(tmpdir()))).status).toBe("ok");
    expect(feature.ran).toHaveLength(1);
  });

  it("never quotes URL credentials in the refusal", async () => {
    await enable();
    const { push } = install({ url: "https://user:s3cret@gh-work/acme/widgets.git" }, "ghp_x");
    const res = await push().run({ branch: "main" }, makeCtx(tmpdir()));
    expect(res.details).toMatchObject({ refused: "unrecognised_remote", url: "https://gh-work/acme/widgets.git" });
    expect(JSON.stringify(res)).not.toContain("s3cret");
  });

  it("steps aside with Remote sync off: no git read, no GitHub lookup, the tool refuses on its own", async () => {
    await enable();
    const { ran, push, seen, apiCalls } = install({ url: "git@github.com:acme/widgets.git", head: "release" }, "ghp_x", "release", () => false);
    const res = await push().run({}, makeCtx(tmpdir()));
    expect(res.status).toBe("ok");
    expect(ran).toHaveLength(1);
    expect(seen).toEqual([]);
    expect(apiCalls).toEqual([]);
  });

  it("wraps once and reports a registry without os.git.push", () => {
    const { registry, push } = registryWithPush();
    const opts = { stateDir: () => stateDir };
    expect(guardAutofixDefaultBranchPush(registry, opts)).toBe(true);
    const first = push();
    expect(guardAutofixDefaultBranchPush(registry, opts)).toBe(true);
    expect(push()).toBe(first);
    const empty = { has: () => false, get: () => { throw new Error("none"); }, register: () => undefined };
    expect(guardAutofixDefaultBranchPush(empty, opts)).toBe(false);
  });
});
