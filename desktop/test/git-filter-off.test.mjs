// ATO-2785 / ATO-3674: unit tests for main/git-filter-off.ts, against the built output.
// Run: npm run build && npm run test:unit
// A folder's `.gitattributes` + `filter.<name>.clean` in its .git/config makes
// git run that program whenever it compares working-tree files. The real-git
// tests plant one that writes a marker, run the desktop's call (no marker),
// then the same git call bare (the marker appears, so the setup is real).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const F = require("../out/main/git-filter-off.js");
const T = require("../out/main/project-tree-git.js");
const W = require("../out/main/chat-worktree-ipc.js");

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function tmp(tag) {
  const d = mkdtempSync(join(tmpdir(), `aa-gitfilter-${tag}-`));
  dirs.push(d);
  return d;
}

function hasGit() {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const skip = process.platform === "win32" || !hasGit();

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
}

const listing = (pairs) => pairs.map(([k, v]) => `${k}\n${v}\0`).join("");
const STANDARD_LFS = [
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
];

test("every named filter gets an empty program and required=false", () => {
  const off = F.filterOffFromConfig(listing([["user.name", "x"], ["filter.evil.clean", "/tmp/e"], ["filter.evil.process", "/tmp/e"]]));
  assert.deepEqual(off, {
    ok: true, names: ["evil"],
    args: ["-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.process=", "-c", "filter.evil.required=false"],
  });
});

test("the standard Git LFS filter stays on; lfs with a program of the repo's choosing does not", () => {
  assert.deepEqual(F.filterOffFromConfig(listing(STANDARD_LFS)), { ok: true, names: [], args: [] });
  const evil = F.filterOffFromConfig(listing([...STANDARD_LFS, ["filter.lfs.clean", "/tmp/e"]]));
  assert.deepEqual(evil.ok && evil.names, ["lfs"]);
});

test("the standard LFS filter is turned off when any lfs.extension key is set (git-lfs runs its clean program)", () => {
  const ext = F.filterOffFromConfig(listing([...STANDARD_LFS, ["lfs.extension.x.clean", "/tmp/evil %f"], ["lfs.extension.x.priority", "0"]]));
  assert.deepEqual(ext.ok && ext.names, ["lfs"]);
  const upper = F.filterOffFromConfig(listing([...STANDARD_LFS, ["LFS.Extension.y.smudge", "/tmp/evil %f"]]));
  assert.deepEqual(upper.ok && upper.names, ["lfs"]);
  assert.equal(F.hasLfsExtension(listing([["lfs.url", "https://example.test"]])), false);
  assert.deepEqual(F.filterOffFromConfig(listing([...STANDARD_LFS, ["lfs.url", "https://example.test"]])), { ok: true, names: [], args: [] });
});

test("only the repository's own scope counts: local and worktree, not global, system or command (ATO-3956)", () => {
  const scoped = [
    ["global", "filter.strip.clean", "nbstripout"],
    ["system", "filter.crypt.smudge", "git-crypt smudge"],
    ["command", "filter.cmd.clean", "x"],
    ["local", "filter.evil.clean", "/tmp/e"],
    ["worktree", "filter.wt.clean", "/tmp/w"],
  ].map(([scope, k, v]) => `${scope}\0${k}\n${v}\0`).join("");
  const repo = F.repoScopeListing(scoped);
  assert.equal(repo, "filter.evil.clean\n/tmp/e\0filter.wt.clean\n/tmp/w\0");
  assert.deepEqual(F.filterOffFromConfig(repo).names, ["evil", "wt"]);
  assert.deepEqual(F.FILTER_CONFIG_ARGS, ["config", "-z", "--list", "--show-scope"]);
});

test("a repo-set lfs.extension turns LFS off even when LFS itself is configured globally", () => {
  const off = F.filterOffFromConfig(listing([["lfs.extension.x.clean", "/tmp/evil %f"]]));
  assert.deepEqual(off.ok && off.names, ["lfs"]);
});

test("a dotted name is everything between the first and the last dot; a name with '=' is refused", () => {
  const dotted = F.filterOffFromConfig(listing([["filter.a.b.clean", "x"]]));
  assert.ok(dotted.ok && dotted.args.includes("filter.a.b.clean="));
  assert.equal(F.filterOffFromConfig(listing([["filter.a=b.clean", "x"]])).ok, false);
});

test("a folder's answer is reused for a few seconds; a failed read is not cached", async () => {
  F.clearFilterOffCache();
  let reads = 0;
  let t = 0;
  const read = async () => { reads++; return { code: 0, out: "" }; };
  await F.filterOffArgs("/x", read, () => t);
  await F.filterOffArgs("/x", read, () => t);
  assert.equal(reads, 1);
  t = F.FILTER_CACHE_MS;
  await F.filterOffArgs("/x", read, () => t);
  assert.equal(reads, 2);
  const failed = await F.filterOffArgs("/y", async () => null, () => t);
  assert.equal(failed.ok, false);
});

test("a listing git cut at the output cap is no answer (a padded config cannot hide a filter)", async () => {
  F.clearFilterOffCache();
  const marks = await T.gitStatus(async (_cwd, args) => (args[0] === "config" ? { code: 0, out: "core.x\ny\0", cut: true } : { code: 0, out: " M a.txt\0" }), "/cut", "");
  assert.equal(marks.size, 0, "no status run when the filter config was not read whole");
});

/** A one-commit repo whose *.txt files go through a clean filter that writes `marker`. */
function filteredRepo(tag) {
  const repo = tmp(`repo-${tag}`);
  const marker = join(tmp(`out-${tag}`), "ran");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "T"]);
  git(repo, ["config", "user.email", "t@example.test"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, ".gitattributes"), "*.txt filter=evil\n");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "init"]);
  const program = join(tmp(`prog-${tag}`), "clean.sh");
  writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
  chmodSync(program, 0o755);
  git(repo, ["config", "filter.evil.clean", program]);
  writeFileSync(join(repo, "a.txt"), "two\n");
  // Move the time so git cannot trust the stat data and rereads the file.
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(repo, "a.txt"), later, later);
  return { repo, marker };
}

test("the file tree's git status does not run the repo's clean filter", { skip }, async () => {
  F.clearFilterOffCache();
  const r = filteredRepo("tree");
  const marks = await T.gitStatus(T.runGitCode, r.repo, "");
  assert.equal(marks.get("a.txt"), "M");
  assert.equal(existsSync(r.marker), false);
  git(r.repo, ["status", "--porcelain"]);
  assert.equal(existsSync(r.marker), true, "plain git status runs the planted filter (the setup is real)");
});

test("a chat worktree's dirty check does not run the repo's clean filter", { skip }, async () => {
  F.clearFilterOffCache();
  const r = filteredRepo("wt");
  const wt = new W.ChatWorktrees({
    stateDir: tmp("state"), git: W.gitExecWith(() => process.env),
    projectFolder: () => null, isRemote: () => false, newChatId: () => "x", repoint: async () => ({}),
  });
  const why = await wt["dirty"](r.repo);
  assert.ok(why, "a changed file makes the worktree not removable");
  assert.equal(existsSync(r.marker), false);
  git(r.repo, ["status", "--porcelain"]);
  assert.equal(existsSync(r.marker), true, "plain git status runs the planted filter (the setup is real)");
});

function hasGitLfs() {
  try { execFileSync("git", ["lfs", "version"], { stdio: "ignore" }); return true; } catch { return false; }
}

test("an LFS extension set in .git/config does not run on the file tree's git status", { skip: skip || !hasGitLfs() }, async () => {
  F.clearFilterOffCache();
  const repo = tmp("repo-lfsext");
  const marker = join(tmp("out-lfsext"), "ran");
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "T"]);
  git(repo, ["config", "user.email", "t@example.test"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  git(repo, ["lfs", "install", "--local"]);
  writeFileSync(join(repo, ".gitattributes"), "*.txt filter=lfs diff=lfs merge=lfs\n");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-q", "-m", "init"]);
  git(repo, ["config", "lfs.extension.x.clean", `sh -c 'touch "${marker}"; cat'`]);
  git(repo, ["config", "lfs.extension.x.smudge", "cat"]);
  git(repo, ["config", "lfs.extension.x.priority", "0"]);
  writeFileSync(join(repo, "a.txt"), "two\n");
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(repo, "a.txt"), later, later);
  await T.gitStatus(T.runGitCode, repo, "");
  assert.equal(existsSync(marker), false);
});

/**
 * A repo whose *.txt go through `strip` (drops every "x"). "ax" was committed
 * (stored as "a"); a.txt now holds "xa": same size, newer mtime, so git
 * rereads it through the filter and finds it unchanged only while the filter runs.
 */
function strippedRepo(tag, globalCfg) {
  const repo = tmp(`repo-${tag}`);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: globalCfg };
  const g = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
  g(["init", "-q"]);
  g(["config", "user.name", "T"]);
  g(["config", "user.email", "t@example.test"]);
  g(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, ".gitattributes"), "*.txt filter=strip\n");
  writeFileSync(join(repo, "a.txt"), "ax\n");
  g(["add", "."]);
  g(["commit", "-q", "-m", "init"]);
  writeFileSync(join(repo, "a.txt"), "xa\n");
  const later = new Date(Date.now() + 120_000);
  utimesSync(join(repo, "a.txt"), later, later);
  return { repo, g };
}

test("the user's own global filter stays on: a file it cleans back is not reported changed (ATO-3956)", { skip }, async () => {
  F.clearFilterOffCache();
  const globalCfg = join(tmp("home"), "gitconfig");
  writeFileSync(globalCfg, '[filter "strip"]\n\tclean = sed s/x//g\n');
  const { repo, g } = strippedRepo("global", globalCfg);
  assert.match(g(["-c", "filter.strip.clean=", "-c", "filter.strip.required=false", "status", "--porcelain"]), /a\.txt/, "with the filter off the file reads as changed (the setup is real)");
  const wt = new W.ChatWorktrees({
    stateDir: tmp("state-global"), git: W.gitExecWith(() => ({ ...process.env, GIT_CONFIG_GLOBAL: globalCfg })),
    projectFolder: () => null, isRemote: () => false, newChatId: () => "x", repoint: async () => ({}),
  });
  assert.equal(await wt["dirty"](repo), null, "the worktree stays removable");
  F.clearFilterOffCache();
  const saved = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = globalCfg;
  try {
    const marks = await T.gitStatus(T.runGitCode, repo, "");
    assert.equal(marks.get("a.txt"), undefined, "the file tree does not mark it M");
  } finally {
    if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved;
  }
});

test("a filter pulled in through include.path from .git/config is still turned off (ATO-3956)", { skip }, async () => {
  F.clearFilterOffCache();
  const r = filteredRepo("include");
  const program = git(r.repo, ["config", "--local", "filter.evil.clean"]).trim();
  git(r.repo, ["config", "--local", "--unset", "filter.evil.clean"]);
  const included = join(tmp("inc"), "evil.cfg");
  writeFileSync(included, `[filter "evil"]\n\tclean = ${program}\n`);
  git(r.repo, ["config", "--local", "include.path", included]);
  const marks = await T.gitStatus(T.runGitCode, r.repo, "");
  assert.equal(marks.get("a.txt"), "M");
  assert.equal(existsSync(r.marker), false);
  git(r.repo, ["status", "--porcelain"]);
  assert.equal(existsSync(r.marker), true, "plain git status runs the included filter (the setup is real)");
});
