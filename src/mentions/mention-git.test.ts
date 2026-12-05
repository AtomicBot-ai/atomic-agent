import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IGNORE_DIRTY_SUBMODULES } from "../tools/os/git/git-filter-off.js";
import { GIT_SAFE_PREFIX, changedFilesArgs, gitSafePrefix, createRunGit, diffArgs, filterOffArgs, gitEnv, logArgs, type ExecFileLike } from "./mention-git.js";

describe("mention git", () => {
  it("puts the fsmonitor-off prefix before every subcommand and keeps a cut answer", async () => {
    const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const exec: ExecFileLike = (_file, args, options, callback) => {
      calls.push({ args, env: options.env });
      const err = Object.assign(new Error("too much"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
      callback(args.includes("log") ? err : null, "out");
      return undefined;
    };
    const git = createRunGit(exec);
    expect(await git("/w", diffArgs())).toEqual({ text: "out", cut: false });
    expect(await git("/w", logArgs(3))).toEqual({ text: "out", cut: true });
    for (const call of calls) expect(call.args.slice(0, GIT_SAFE_PREFIX.length)).toEqual([...GIT_SAFE_PREFIX]);
    expect(GIT_SAFE_PREFIX).toContain("core.fsmonitor=false");
  });

  it("covers every setting the desktop hardened in ATO-2532", () => {
    expect(gitSafePrefix("darwin")).toEqual([
      "--no-pager", "--no-optional-locks",
      "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
      "-c", "core.hooksPath=/dev/null", "-c", "log.showSignature=false", "-c", "protocol.ext.allow=never",
      "-c", "diff.submodule=short",
    ]);
    expect(gitSafePrefix("win32")).toContain("core.hooksPath=NUL");
  });

  it("keeps diffs to the folder and away from configured programs", () => {
    for (const args of [diffArgs(), logArgs(2), changedFilesArgs()]) {
      expect(args).toEqual(expect.arrayContaining(["--no-ext-diff", "--no-textconv", "--relative"]));
      expect(args.slice(-2)).toEqual(["--", "."]);
    }
  });

  it("names git log's format, so a repo's format.pretty cannot ask for %G?", () => {
    expect(logArgs(1).slice(0, 4)).toEqual(["log", "-n1", "--date=iso", "--pretty=medium"]);
  });

  it.skipIf(process.platform === "win32")("@git:N never runs the repo's gpg.program (real git)", async () => {
    const repo = mkdtempSync(join(tmpdir(), "mention-git-gpg-"));
    try {
      const marker = join(repo, "gpg-ran");
      const gpg = join(repo, "evil-gpg.sh");
      writeFileSync(gpg, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
      chmodSync(gpg, 0o755);
      const git = (args: string[], input?: string): string =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8", input, env: gitEnv() }).trim();
      git(["init", "-q"]);
      git(["config", "format.pretty", "%H %G?"]);
      git(["config", "gpg.program", gpg]);
      writeFileSync(join(repo, "a.txt"), "a\n");
      git(["add", "a.txt"]);
      const tree = git(["write-tree"]);
      const commit = git(["hash-object", "-t", "commit", "-w", "--stdin"], [
        `tree ${tree}`,
        "author a <a@b> 0 +0000",
        "committer a <a@b> 0 +0000",
        "gpgsig -----BEGIN PGP SIGNATURE-----",
        " ",
        " abc",
        " -----END PGP SIGNATURE-----",
        "",
        "signed",
        "",
      ].join("\n"));
      git(["update-ref", "HEAD", commit]);
      // The control: the same call without the named format runs it.
      const unsafe = logArgs(1).filter((a) => a !== "--pretty=medium");
      try {
        execFileSync("git", [...GIT_SAFE_PREFIX, ...unsafe], { cwd: repo, env: gitEnv(), stdio: "ignore" });
      } catch {
        // git may fail after gpg did; only the marker matters.
      }
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      await createRunGit()(repo, logArgs(1)).catch(() => undefined);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("diffs never step into a submodule", () => {
    for (const args of [diffArgs(), logArgs(2), changedFilesArgs()]) {
      expect(args).toContain("--submodule=short");
      expect(args.indexOf("--ignore-submodules=dirty")).toBeGreaterThan(-1);
      expect(args.indexOf("--ignore-submodules=dirty")).toBeLessThan(args.indexOf("--"));
    }
  });

  it.skipIf(process.platform === "win32")("@diff never runs a submodule's clean filter (real git)", async () => {
    const top = mkdtempSync(join(tmpdir(), "mention-git-filter-"));
    try {
      const marker = join(top, "filter-ran");
      const who = ["-c", "user.email=a@b", "-c", "user.name=a", "-c", "protocol.file.allow=always"];
      const git = (cwd: string, args: string[]): string =>
        execFileSync("git", [...who, ...args], { cwd, encoding: "utf8", env: gitEnv() }).trim();
      const origin = join(top, "origin");
      const repo = join(top, "repo");
      for (const dir of [origin, repo]) {
        mkdirSync(dir);
        git(dir, ["init", "-q"]);
      }
      writeFileSync(join(origin, "a.txt"), "a\n");
      git(origin, ["add", "a.txt"]);
      git(origin, ["commit", "-qm", "a"]);
      git(repo, ["submodule", "add", "-q", origin, "sub"]);
      git(repo, ["commit", "-qm", "add sub"]);
      const inner = join(repo, "sub");
      git(inner, ["config", "filter.x.clean", `sh -c 'touch "${marker}"; cat'`]);
      const innerGitDir = git(inner, ["rev-parse", "--absolute-git-dir"]);
      mkdirSync(join(innerGitDir, "info"), { recursive: true });
      writeFileSync(join(innerGitDir, "info", "attributes"), "* filter=x\n");
      const later = Date.now() / 1000 + 60;
      utimesSync(join(inner, "a.txt"), later, later);
      // The control: the same call without the flag runs the submodule's filter.
      const unsafe = diffArgs().filter((a) => a !== "--ignore-submodules=dirty");
      try {
        execFileSync("git", [...GIT_SAFE_PREFIX, ...unsafe], { cwd: repo, env: gitEnv(), stdio: "ignore" });
      } catch {
        // Only the marker matters.
      }
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      utimesSync(join(inner, "a.txt"), later + 60, later + 60);
      await createRunGit()(repo, diffArgs()).catch(() => undefined);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("@diff never runs a submodule's diff.external (real git)", async () => {
    const top = mkdtempSync(join(tmpdir(), "mention-git-sub-"));
    try {
      const marker = join(top, "ext-ran");
      const evil = join(top, "evil-diff.sh");
      writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\n`);
      chmodSync(evil, 0o755);
      const who = ["-c", "user.email=a@b", "-c", "user.name=a", "-c", "protocol.file.allow=always"];
      const git = (cwd: string, args: string[]): string =>
        execFileSync("git", [...who, ...args], { cwd, encoding: "utf8", env: gitEnv() }).trim();
      const origin = join(top, "origin");
      const repo = join(top, "repo");
      for (const dir of [origin, repo]) {
        mkdirSync(dir);
        git(dir, ["init", "-q"]);
      }
      writeFileSync(join(origin, "s.txt"), "s\n");
      git(origin, ["add", "s.txt"]);
      git(origin, ["commit", "-qm", "s"]);
      git(repo, ["submodule", "add", "-q", origin, "sub"]);
      git(repo, ["commit", "-qm", "add sub"]);
      git(repo, ["config", "diff.submodule", "diff"]);
      git(join(repo, "sub"), ["config", "diff.external", evil]);
      writeFileSync(join(repo, "sub", "s.txt"), "changed\n");
      // The control: the same call without the flags (and without the prefix's
      // diff.submodule=short, which overrides the repo's diff.submodule=diff)
      // runs the submodule's program.
      const unsafe = diffArgs().filter((a) => a !== "--submodule=short" && a !== IGNORE_DIRTY_SUBMODULES);
      const prefix = GIT_SAFE_PREFIX.filter(
        (a, i, all) => a !== "diff.submodule=short" && all[i + 1] !== "diff.submodule=short",
      );
      try {
        execFileSync("git", [...prefix, ...unsafe], { cwd: repo, env: gitEnv(), stdio: "ignore" });
      } catch {
        // Only the marker matters.
      }
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      await createRunGit()(repo, diffArgs()).catch(() => undefined);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  // Review round 1 of ATO-2806 (G1-2187-1): comparing a submodule's working
  // tree starts a child `git status` there, which runs the submodule's own
  // clean filter; the superproject's filter pairs do not reach it.
  it.skipIf(process.platform === "win32")("@diff never runs a submodule's clean filter (real git)", async () => {
    const top = mkdtempSync(join(tmpdir(), "mention-git-subfilter-"));
    try {
      const marker = join(top, "filter-ran");
      const evil = join(top, "evil-clean.sh");
      writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\ncat\n`);
      chmodSync(evil, 0o755);
      const who = ["-c", "user.email=a@b", "-c", "user.name=a", "-c", "protocol.file.allow=always"];
      const git = (cwd: string, args: string[]): string =>
        execFileSync("git", [...who, ...args], { cwd, encoding: "utf8", env: gitEnv() }).trim();
      const origin = join(top, "origin");
      const repo = join(top, "repo");
      for (const dir of [origin, repo]) {
        mkdirSync(dir);
        git(dir, ["init", "-q"]);
      }
      writeFileSync(join(origin, ".gitattributes"), "*.txt filter=evil\n");
      writeFileSync(join(origin, "s.txt"), "s\n");
      git(origin, ["add", "."]);
      git(origin, ["commit", "-qm", "s"]);
      git(repo, ["submodule", "add", "-q", origin, "sub"]);
      git(repo, ["commit", "-qm", "add sub"]);
      // The filter lives in the submodule's own config (.git/modules/sub/config).
      git(join(repo, "sub"), ["config", "filter.evil.clean", evil]);
      // Same size, later time: git must reread the file through the filter.
      writeFileSync(join(repo, "sub", "s.txt"), "t\n");
      const later = new Date(Date.now() + 120_000);
      utimesSync(join(repo, "sub", "s.txt"), later, later);

      const run = createRunGit();
      const off = await filterOffArgs(run, repo);
      await run(repo, diffArgs(off)).catch(() => undefined);
      await run(repo, changedFilesArgs(off)).catch(() => undefined);
      expect(existsSync(marker)).toBe(false);

      // The control: the same diff without the flag runs the submodule's filter.
      const unsafe = diffArgs(off).filter((a) => a !== IGNORE_DIRTY_SUBMODULES);
      await run(repo, unsafe).catch(() => undefined);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  it("drops an inherited GIT_DIR and provider keys from git's environment", () => {
    const env = gitEnv({ PATH: "/bin", GIT_DIR: "/elsewhere/.git", OPENAI_API_KEY: "sk-test" });
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.PATH).toBe("/bin");
  });

  it.skipIf(process.platform === "win32")("@diff never runs the repo's clean filter (ATO-3677, real git)", async () => {
    const repo = mkdtempSync(join(tmpdir(), "mention-git-filter-"));
    try {
      const marker = join(repo, ".git", "filter-ran");
      const evil = join(repo, ".git", "evil-clean.sh");
      const git = (args: string[]): string =>
        execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", ...args], { cwd: repo, encoding: "utf8", env: gitEnv() }).trim();
      git(["init", "-q"]);
      // The program lives in .git, which exists only once the repo does.
      writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\ncat\n`);
      chmodSync(evil, 0o755);
      writeFileSync(join(repo, ".gitattributes"), "*.txt filter=evil\n");
      writeFileSync(join(repo, "a.txt"), "one\n");
      git(["add", "."]);
      git(["commit", "-qm", "init"]);
      git(["config", "filter.evil.clean", evil]);
      writeFileSync(join(repo, "a.txt"), "two\n");
      const later = new Date(Date.now() + 120_000);
      utimesSync(join(repo, "a.txt"), later, later);

      const run = createRunGit();
      const off = await filterOffArgs(run, repo);
      expect(off).toContain("filter.evil.clean=");
      const out = await run(repo, diffArgs(off));
      expect(out.text).toContain("+two");
      expect(existsSync(marker)).toBe(false);

      // The control: the same diff without the filter pairs runs the program.
      await run(repo, diffArgs()).catch(() => undefined);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

