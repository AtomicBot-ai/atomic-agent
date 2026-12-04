// ATO-3676: a worker chat's copy of the project (main/project-workers.ts) and a
// chat's own branch (main/chat-worktree-git.ts) are made by `git worktree add`,
// which runs the repo's smudge filter on every file it writes. Both now turn the
// repo's own filters off first (main/git-filter-off.ts), the standard Git LFS
// filter excepted. Run: npm run build && npm run test:unit
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const W = require("../out/main/project-workers.js");
const C = require("../out/main/chat-worktree-git.js");
const S = require("../out/main/git-safe-args.js");
const F = require("../out/main/git-filter-off.js");

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function tmp(tag) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `aa-wfilter-${tag}-`)));
  dirs.push(d);
  return d;
}
function hasGit() {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const skip = process.platform === "win32" || !hasGit();
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: gitEnv });
}
const realExec = async (file, args, opts) => promisify(execFile)(file, args, { ...opts, env: gitEnv, encoding: "utf8" });

/** A committed repo whose every file goes through an `evil` smudge + process filter that writes `marker`. */
function hostileRepo(tag) {
  const repo = tmp(`repo-${tag}`);
  const marker = join(tmp(`out-${tag}`), "ran");
  git(repo, ["init", "-q", "--initial-branch=main"]);
  git(repo, ["config", "user.email", "t@example.test"]);
  git(repo, ["config", "user.name", "t"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "a.txt"), "stored bytes\n");
  writeFileSync(join(repo, ".gitattributes"), "* filter=evil\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "init"]);
  const program = join(repo, ".git", "evil.sh");
  writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\necho FILTERED\n`);
  chmodSync(program, 0o755);
  git(repo, ["config", "filter.evil.smudge", program]);
  git(repo, ["config", "filter.evil.process", program]);
  return { repo, marker };
}

test("a worker copy of a repo with a hostile filter is made without running it", { skip }, async () => {
  const { repo, marker } = hostileRepo("worker");
  const r = await W.makeWorkerDir(repo, tmp("state"), "pevil-1-1", realExec, process.platform);
  assert.equal(r.ok, true, r.error ?? "");
  assert.equal(r.kind, "worktree");
  assert.equal(readFileSync(join(r.dir, "a.txt"), "utf8"), "stored bytes\n");
  assert.equal(existsSync(marker), false);

  // Control: the same `worktree add` without the helper runs the filter.
  try { git(repo, ["worktree", "add", "-q", "--detach", join(tmp("bare"), "copy"), "HEAD"]); } catch { /* the fake process filter may fail the checkout */ }
  assert.equal(existsSync(marker), true);
});

test("a chat's own branch of a repo with a hostile filter is made without running it", { skip }, async () => {
  const { repo, marker } = hostileRepo("chat");
  const run = async (args, cwd) => {
    try {
      const { stdout, stderr } = await promisify(execFile)("git", [...S.gitSafeArgs(process.platform), ...args], { cwd, env: gitEnv, encoding: "utf8" });
      return { code: 0, stdout, stderr };
    } catch (e) {
      return { code: typeof e.code === "number" ? e.code : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
    }
  };
  const made = await C.addWorktree(run, repo, tmp("wts"), "s-feedbeef", existsSync, async (p) => realpathSync(p), async (p) => { mkdirSync(p, { recursive: true }); });
  assert.equal(made.error, undefined);
  assert.equal(readFileSync(join(made.path, "a.txt"), "utf8"), "stored bytes\n");
  assert.equal(existsSync(marker), false);

  try { git(repo, ["worktree", "add", "-q", "--detach", join(tmp("bare2"), "copy"), "HEAD"]); } catch { /* as above */ }
  assert.equal(existsSync(marker), true);
});

const scoped = (pairs) => pairs.map(([k, v]) => `local\0${k}\n${v}\0`).join("");
const STANDARD_LFS = [
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
];

test("the standard Git LFS filter is left alone; every other filter of the repo is turned off", async () => {
  F.clearFilterOffCache();
  const project = tmp("lfs");
  const calls = [];
  const exec = async (file, args) => {
    calls.push(args);
    if (args.includes("rev-parse")) return { stdout: project + "\n", stderr: "" };
    if (args.includes("config")) return { stdout: scoped([...STANDARD_LFS, ["filter.evil.smudge", "/tmp/e"]]), stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const r = await W.makeWorkerDir(project, tmp("state"), "plfs-1-1", exec, "linux");
  assert.equal(r.ok, true);
  const add = calls.find((a) => a.includes("worktree"));
  assert.ok(add.includes("filter.evil.smudge="));
  assert.ok(add.includes("filter.evil.required=false"));
  assert.ok(!add.some((a) => a.startsWith("filter.lfs.")), "filter.lfs.* is not overridden");
  assert.ok(add.indexOf("filter.evil.smudge=") < add.indexOf("worktree"), "the pairs come before the subcommand");
});

test("a config git cannot read means no copy, not an unguarded worktree add", async () => {
  F.clearFilterOffCache();
  const project = tmp("noconf");
  const calls = [];
  const exec = async (file, args) => {
    calls.push(args);
    if (args.includes("rev-parse")) return { stdout: project, stderr: "" };
    if (args.includes("config")) throw new Error("timed out");
    return { stdout: "", stderr: "" };
  };
  const r = await W.makeWorkerDir(project, tmp("state"), "pnc-1-1", exec, "linux");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "git");
  assert.ok(!calls.some((a) => a.includes("worktree")), "worktree add never ran");

  const chat = async (args) => {
    const a = args.join(" ");
    if (a === "rev-parse --show-toplevel") return { code: 0, stdout: project + "\n", stderr: "" };
    if (a.startsWith("rev-parse --verify -q HEAD")) return { code: 0, stdout: "c0ffee\n", stderr: "" };
    if (a.startsWith("rev-parse --verify -q refs/heads/")) return { code: 1, stdout: "", stderr: "" };
    if (args[0] === "config") return null;
    if (args.includes("worktree")) throw new Error("worktree add must not run");
    return { code: 0, stdout: "", stderr: "" };
  };
  const made = await C.addWorktree(chat, project, tmp("wts2"), "s-0badc0de", () => false, async (p) => p, async () => {});
  assert.match(made.error, /refused/);
});
