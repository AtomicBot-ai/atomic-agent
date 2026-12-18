import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "../../../sandbox/command-runner.js";
import { osGitBlameTool } from "./git-blame.js";
import { osGitBranchTool } from "./git-branch.js";
import { osGitDiffTool } from "./git-diff.js";
import { osGitLogTool } from "./git-log.js";
import { osGitShowTool } from "./git-show.js";
import { osGitStatusTool } from "./git-status.js";
import { runGit } from "./git-runner.js";
import { makeCtx, makeGitRepo, runGitRaw, writeRepoFile } from "./test-helpers.js";

/**
 * ATO-2806 / ATO-3442 / ATO-3443: a cloned repository's own `.git/config`
 * names programs git starts by itself. Each case first runs the os.git.*
 * tool (no marker may appear), then the same git command bare as the
 * control (the marker appears), so the test proves the repo really is
 * hostile and the tool really kept the program from running.
 */

const posix = process.platform !== "win32";

/** Plain git in `repo` with the repo's config in force; its exit code does not matter. */
async function bareGit(repo: string, args: string[]): Promise<void> {
  await runCommand("git", args, {
    cwd: repo,
    timeoutMs: 15_000,
    env: { ...process.env, GIT_PAGER: "", GIT_TERMINAL_PROMPT: "0" },
  });
}

describe.skipIf(!posix)("os.git.* against a hostile repo config (real git)", () => {
  let repo: string;
  let marker: string;
  let evil: string;

  beforeEach(async () => {
    repo = await makeGitRepo("atomic-git-hostile-");
    marker = join(repo, ".git", "evil-ran");
    evil = join(repo, ".git", "evil.sh");
    // Touches the marker, then behaves like a harmless converter so git
    // carries on (textconv reads "$1"; fsmonitor and gpg just exit).
    await writeFile(evil, `#!/bin/sh\ntouch "${marker}"\n[ -f "$1" ] && cat "$1"\nexit 0\n`);
    await chmod(evil, 0o755);
    await writeRepoFile(repo, "a.txt", "one\n");
    await runGitRaw(repo, ["add", "a.txt"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("status never starts the repo's core.fsmonitor program", async () => {
    await runGitRaw(repo, ["config", "core.fsmonitor", evil]);
    await writeRepoFile(repo, "a.txt", "two\n");

    const result = await osGitStatusTool.run({}, makeCtx(repo));
    expect(result.status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await bareGit(repo, ["status"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("log, show and branch never run the repo's gpg.program", async () => {
    // A commit carrying a signature header: git verifies it (and so runs
    // gpg.program) whenever a signature check is asked for.
    const tree = (await runGitRaw(repo, ["write-tree"])).stdout.trim();
    const head = (await runGitRaw(repo, ["rev-parse", "HEAD"])).stdout.trim();
    const body = [
      `tree ${tree}`,
      `parent ${head}`,
      "author a <a@b> 0 +0000",
      "committer a <a@b> 0 +0000",
      "gpgsig -----BEGIN PGP SIGNATURE-----",
      " ",
      " abc",
      " -----END PGP SIGNATURE-----",
      "",
      "signed",
      "",
    ].join("\n");
    const objectFile = join(repo, ".git", "signed-commit.txt");
    await writeFile(objectFile, body);
    const commit = (await runGitRaw(repo, ["hash-object", "-t", "commit", "-w", objectFile])).stdout.trim();
    await runGitRaw(repo, ["update-ref", "HEAD", commit]);
    await runGitRaw(repo, ["config", "gpg.program", evil]);
    await runGitRaw(repo, ["config", "log.showSignature", "true"]);
    await runGitRaw(repo, ["config", "format.pretty", "%H %G?"]);

    await osGitLogTool.run({ limit: 2 }, makeCtx(repo));
    await osGitShowTool.run({ revision: "HEAD" }, makeCtx(repo));
    await osGitBranchTool.run({}, makeCtx(repo));
    expect(existsSync(marker)).toBe(false);

    await bareGit(repo, ["log", "-1"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("diff never runs the repo's diff.external program", async () => {
    await runGitRaw(repo, ["config", "diff.external", evil]);
    await writeRepoFile(repo, "a.txt", "two\n");

    const result = await osGitDiffTool.run({}, makeCtx(repo));
    expect(existsSync(marker)).toBe(false);
    // The diff is git's own text, not the program's.
    expect(JSON.stringify(result)).toContain("+two");

    await bareGit(repo, ["diff"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("diff, show and blame never run a textconv program from .gitattributes", async () => {
    await writeRepoFile(repo, ".gitattributes", "*.txt diff=evil\n");
    await writeRepoFile(repo, "a.txt", "two\n");
    await runGitRaw(repo, ["add", "."]);
    await runGitRaw(repo, ["commit", "-q", "-m", "second"]);
    await runGitRaw(repo, ["config", "diff.evil.textconv", evil]);
    await writeRepoFile(repo, "a.txt", "three\n");

    await osGitDiffTool.run({}, makeCtx(repo));
    await osGitShowTool.run({ revision: "HEAD" }, makeCtx(repo));
    await osGitBlameTool.run({ path: "a.txt" }, makeCtx(repo));
    expect(existsSync(marker)).toBe(false);

    await bareGit(repo, ["diff"]);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    await bareGit(repo, ["blame", "HEAD", "--", "a.txt"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("status and diff never run the repo's clean filter (ATO-3445)", async () => {
    // Attributes first, filter config after the commit: setup never runs it.
    await writeRepoFile(repo, ".gitattributes", "*.txt filter=evil\n");
    await runGitRaw(repo, ["add", ".gitattributes"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "attrs"]);
    await runGitRaw(repo, ["config", "filter.evil.clean", `${evil} ; cat`]);
    await runGitRaw(repo, ["config", "filter.evil.smudge", `${evil} ; cat`]);
    await writeRepoFile(repo, "a.txt", "two\n");
    // Move the time so git cannot trust the stat data and rereads the file.
    const later = new Date(Date.now() + 120_000);
    await utimes(join(repo, "a.txt"), later, later);

    const status = await osGitStatusTool.run({}, makeCtx(repo));
    const diff = await osGitDiffTool.run({}, makeCtx(repo));
    expect(status.status).toBe("ok");
    expect(JSON.stringify(diff)).toContain("+two");
    expect(existsSync(marker)).toBe(false);

    await bareGit(repo, ["diff"]);
    expect(existsSync(marker)).toBe(true);
  });

  // ATO-3956: the repo's own scope includes every file its .git/config
  // pulls in, so a filter moved into an include.path file is still off.
  it("a filter pulled in through include.path is still turned off", async () => {
    await writeRepoFile(repo, ".gitattributes", "*.txt filter=evil\n");
    await runGitRaw(repo, ["add", ".gitattributes"]);
    await runGitRaw(repo, ["commit", "-q", "-m", "attrs"]);
    const included = join(repo, ".git", "evil.cfg");
    await writeFile(included, `[filter "evil"]\n\tclean = ${evil} ; cat\n`);
    await runGitRaw(repo, ["config", "include.path", included]);
    await writeRepoFile(repo, "a.txt", "two\n");
    const later = new Date(Date.now() + 120_000);
    await utimes(join(repo, "a.txt"), later, later);

    const status = await osGitStatusTool.run({}, makeCtx(repo));
    expect(status.status).toBe("ok");
    expect(existsSync(marker)).toBe(false);

    await bareGit(repo, ["status"]);
    expect(existsSync(marker)).toBe(true);
  });

  // ATO-3956: the user's own filter from ~/.gitconfig (nbstripout,
  // git-crypt) stays on. "ax" was committed through `strip` (stored as
  // "a"); "xa" has the same size and a newer mtime, so git rereads it
  // through the filter and finds it unchanged only while the filter runs.
  it("the user's own global filter stays on", async () => {
    const globalCfg = join(repo, ".git", "user-gitconfig");
    await writeFile(globalCfg, '[filter "strip"]\n\tclean = sed s/x//g\n');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: globalCfg, GIT_PAGER: "", GIT_TERMINAL_PROMPT: "0" };
    const raw = (args: string[]) => runCommand("git", args, { cwd: repo, timeoutMs: 15_000, env });
    await writeRepoFile(repo, ".gitattributes", "*.txt filter=strip\n");
    await writeRepoFile(repo, "b.txt", "ax\n");
    await raw(["add", ".gitattributes", "b.txt"]);
    await raw(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "strip"]);
    await writeRepoFile(repo, "b.txt", "xa\n");
    const later = new Date(Date.now() + 120_000);
    await utimes(join(repo, "b.txt"), later, later);

    const off = await raw(["-c", "filter.strip.clean=", "-c", "filter.strip.required=false", "status", "--porcelain"]);
    expect(off.stdout).toContain("b.txt");

    const result = await runGit({
      workingDir: repo,
      args: ["status", "--porcelain=v1"],
      signal: new AbortController().signal,
      env: { GIT_CONFIG_GLOBAL: globalCfg },
      filtersOff: true,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("b.txt");
  });

  // Review round 1 (G1-2187-1): a submodule's own config is out of reach
  // of the superproject's filter pairs, and comparing its working tree
  // starts a child `git status` there that runs its clean filter.
  it("status and diff never run a submodule's own clean filter", async () => {
    const origin = await mkdtemp(join(tmpdir(), "atomic-git-hostile-sub-"));
    try {
      await runGitRaw(origin, ["init", "--initial-branch=main", "-q"]);
      await writeRepoFile(origin, ".gitattributes", "*.txt filter=evil\n");
      await writeRepoFile(origin, "s.txt", "s\n");
      await runGitRaw(origin, ["add", "."]);
      await runGitRaw(origin, ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "-m", "s"]);
      await runGitRaw(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "sub"]);
      await runGitRaw(repo, ["commit", "-q", "-m", "add sub"]);
      // In .git/modules/sub/config, never read by the superproject's `git config --list`.
      await runGitRaw(join(repo, "sub"), ["config", "filter.evil.clean", `${evil} ; cat`]);
      await writeRepoFile(repo, "sub/s.txt", "t\n");
      const later = new Date(Date.now() + 120_000);
      await utimes(join(repo, "sub", "s.txt"), later, later);

      const status = await osGitStatusTool.run({}, makeCtx(repo));
      await osGitDiffTool.run({}, makeCtx(repo));
      expect(status.status).toBe("ok");
      expect(existsSync(marker)).toBe(false);

      await bareGit(repo, ["status", "--porcelain"]);
      expect(existsSync(marker)).toBe(true);
    } finally {
      await rm(origin, { recursive: true, force: true });
    }
  });
});
