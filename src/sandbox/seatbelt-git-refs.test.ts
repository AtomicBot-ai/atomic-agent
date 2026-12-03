import { describe, expect, it } from "vitest";

import { GIT_DATA_DIRS, GIT_REF_DIRS, gitDataDirs } from "./git-dirs.js";
import { buildOsSandboxPolicy, buildSeatbeltProfile } from "./os-sandbox.js";
import {
  SEATBELT_GIT_PATTERN,
  SEATBELT_GIT_REF_TREE_PATTERN,
  SEATBELT_GIT_STATE_FILE_PATTERN,
  SEATBELT_GIT_WRITABLE_PATTERNS,
  SEATBELT_PROTECTED_PATTERNS,
  seatbeltGitDirRules,
  seatbeltProtectedWriteRule,
} from "./sandbox-protected-paths.js";

/**
 * ATO-2825: inside the macOS sandbox the refs, `HEAD`, `packed-refs` and
 * the index are read-only. A command that points a branch (or `HEAD`) at
 * a commit it built, or stages a file, writes nothing dangerous itself,
 * but the user's next `git checkout` or `git stash` writes that commit's
 * files (a hook folder, an editor task) outside the sandbox.
 */

const test = (re: string, path: string) => new RegExp(re).test(path);
// The two `.git` rules of `seatbeltProtectedWriteRule`.
const protectedOnMac = (path: string) =>
  SEATBELT_PROTECTED_PATTERNS.some((re) => test(re, path)) ||
  (test(SEATBELT_GIT_PATTERN, path) && !SEATBELT_GIT_WRITABLE_PATTERNS.some((re) => test(re, path)));

/** Every path a ref move or an index write goes through. */
const REF_AND_INDEX_PATHS = [
  // `git update-ref refs/heads/main <commit>`: the loose ref and its lock.
  "/w/.git/refs/heads/main",
  "/w/.git/refs/heads/main.lock",
  "/w/.git/refs/heads/new/branch",
  "/w/.git/refs",
  "/w/.git/refs/tags/v1",
  "/w/.git/refs/stash",
  "/w/.git/refs/remotes/origin/HEAD",
  // `refs/replace/<oid>` swaps one commit for another without moving a branch.
  "/w/.git/refs/replace/0123456789abcdef0123456789abcdef01234567",
  // The same through the packed file and the reftable backend.
  "/w/.git/packed-refs",
  "/w/.git/packed-refs.lock",
  "/w/.git/packed-refs.new",
  "/w/.git/reftable/tables.list",
  "/w/.git/reftable/tables.list.lock",
  "/w/.git/reftable/0x000000000001-0x000000000002-abcdef01.ref",
  // A detached or re-pointed HEAD.
  "/w/.git/HEAD",
  "/w/.git/HEAD.lock",
  // `git update-index --add --cacheinfo`: the index and its copies.
  "/w/.git/index",
  "/w/.git/index.lock",
  "/w/.git/sharedindex.0123456789abcdef0123456789abcdef01234567",
  "/w/.git/next-index-123.lock",
  // A linked worktree's and a submodule's own.
  "/w/.git/worktrees/wt/HEAD",
  "/w/.git/worktrees/wt/index",
  "/w/.git/worktrees/wt/index.lock",
  "/w/.git/worktrees/wt/refs/bisect/bad",
  "/w/.git/modules/sub/HEAD",
  "/w/.git/modules/sub/index",
  "/w/.git/modules/sub/packed-refs",
  "/w/.git/modules/sub/refs/heads/main",
  "/w/.git/modules/a/b/refs/heads/main",
  "/w/vendor/lib/.git/refs/heads/main",
  // A submodule ref whose name reads as a data folder or a state file
  // of a submodule named `sub/refs/heads`.
  "/w/.git/modules/sub/refs/heads/objects",
  "/w/.git/modules/sub/refs/heads/objects/evil",
  "/w/.git/modules/sub/refs/heads/logs",
  "/w/.git/modules/sub/refs/heads/ORIG_HEAD",
  "/w/.git/modules/sub/reftable/tables.list",
  // Not a ref under a state file's name at the top either.
  "/w/.git/refs/heads/ORIG_HEAD",
  "/w/.git/refs/heads/shallow",
  // The reflog (review G1-2192-1): a line appended to `logs/HEAD` names
  // a commit the user's next `git checkout -` writes out.
  "/w/.git/logs",
  "/w/.git/logs/HEAD",
  "/w/.git/logs/HEAD.lock",
  "/w/.git/logs/refs/heads/main",
  "/w/.git/worktrees/wt/logs/HEAD",
  "/w/.git/modules/sub/logs/HEAD",
  // Review round 2: a submodule named like a data folder (`vendor/lfs`,
  // `lib/objects`) keeps its reflog read-only too.
  "/w/.git/modules/vendor/lfs/logs/HEAD",
  "/w/.git/modules/vendor/lfs/logs/refs/heads/main",
  "/w/.git/modules/lib/objects/logs/HEAD",
  "/w/.git/modules/lib/objects/logs",
];

describe("ATO-2825: refs, HEAD, packed-refs and the index in a .git", () => {
  it("are read-only for a sandboxed command", () => {
    for (const path of REF_AND_INDEX_PATHS) {
      expect(protectedOnMac(path), path).toBe(true);
    }
  });

  it("leave objects and the state files of an operation in progress writable", () => {
    for (const path of [
      "/w/.git/objects/ab/cdef",
      "/w/.git/objects/pack/pack-1.pack",
      "/w/.git/ORIG_HEAD",
      "/w/.git/FETCH_HEAD",
      "/w/.git/MERGE_MSG.lock",
      "/w/.git/worktrees/wt/ORIG_HEAD",
      "/w/.git/modules/sub/objects/ab/cdef",
      // Not git folders at all.
      "/w/src/refs/heads/main",
      "/w/src/HEAD.md",
      "/w/src/index",
      "/w/packed-refs",
    ]) {
      expect(protectedOnMac(path), path).toBe(false);
    }
  });

  it("are not among the data folders or the state files", () => {
    expect(GIT_REF_DIRS).toEqual(["refs", "reftable"]);
    for (const name of GIT_REF_DIRS) expect(GIT_DATA_DIRS).not.toContain(name);
    expect(GIT_DATA_DIRS).not.toContain("logs");
    for (const name of ["HEAD", "HEAD.lock", "packed-refs", "packed-refs.lock", "packed-refs.new", "index", "index.lock"]) {
      expect(test(SEATBELT_GIT_STATE_FILE_PATTERN, `/w/.git/${name}`), name).toBe(false);
    }
    expect(test(SEATBELT_GIT_STATE_FILE_PATTERN, "/w/.git/ORIG_HEAD")).toBe(true);
  });

  it("go into the profile: no rule names refs, HEAD or the index as writable", () => {
    const rule = seatbeltProtectedWriteRule();
    const allowed = rule.slice(rule.indexOf("(require-not"));
    expect(allowed).not.toMatch(/\(objects\|refs\||\|reftable|\(HEAD\||packed-refs|index/);
    expect(allowed).toContain("(objects|lfs|");
    expect(allowed).not.toContain("logs");
    // A submodule's refs are denied by name, whatever the submodule is called.
    expect(rule.split("\n")[0]).toContain("|(refs|reftable)(/.*)?)$");
    const profile = buildSeatbeltProfile(
      buildOsSandboxPolicy({ workspaceRoots: ["/w"], network: true, home: "/home/op", tmp: "/var/tmp-op" }),
    );
    expect(profile.split("\n")).toContain(rule.split("\n")[1]);
  });
});

describe("review G1-2192-1: the reflog attack against the generated profile", () => {
  it("denies appending a line to .git/logs/HEAD, by the rule the profile carries", () => {
    // `printf '<head> <evil> ...\tcheckout: moving from <evil> to main' >> .git/logs/HEAD`,
    // then the user's `git checkout -` outside the sandbox checks out the planted commit.
    const profile = buildSeatbeltProfile(
      buildOsSandboxPolicy({ workspaceRoots: ["/w"], network: true, home: "/home/op", tmp: "/var/tmp-op" }),
    );
    const gitRule = profile
      .split("\n")
      .find((line) => line.includes(`(regex #"${SEATBELT_GIT_PATTERN}")`) && line.includes("(require-not"));
    if (gitRule === undefined) throw new Error("no .git rule in the profile");
    // Every regex the rule names after `require-not` is an exception to the deny.
    const exceptions = gitRule.slice(gitRule.indexOf("(require-not"));
    const allowed = [...exceptions.matchAll(/\(regex #"([^"]+)"\)/g)].map((m) => m[1] as string);
    expect(allowed.length).toBeGreaterThan(0);
    for (const path of ["/w/.git/logs/HEAD", "/w/.git/logs/refs/heads/main", "/w/vendor/lib/.git/logs/HEAD"]) {
      expect(test(SEATBELT_GIT_PATTERN, path), path).toBe(true);
      expect(allowed.some((re) => test(re, path)), path).toBe(false);
    }
    // The same rule still lets git write its objects.
    expect(allowed.some((re) => test(re, "/w/.git/objects/ab/cdef"))).toBe(true);
  });
});

describe("ATO-2825: a git folder with another name (.bare)", () => {
  it("has no ref folder among its writable data folders, its worktrees' included", () => {
    const data = gitDataDirs("/w/.bare");
    expect(data).toContain("/w/.bare/objects");
    expect(data).not.toContain("/w/.bare/logs");
    expect(data).not.toContain("/w/.bare/refs");
    expect(data).not.toContain("/w/.bare/reftable");
  });

  it("does not take a state file's name under a ref folder for a state file", () => {
    const [rule] = seatbeltGitDirRules([{ dir: "G0", data: ["G0D0", "G0D1"] }]);
    expect(rule).toBe(
      '(deny file-write* (require-all (subpath (param "G0")) (require-not (require-any ' +
        `(require-all (regex #"${SEATBELT_GIT_STATE_FILE_PATTERN}") (require-not (regex #"${SEATBELT_GIT_REF_TREE_PATTERN}"))) ` +
        '(subpath (param "G0D0")) (subpath (param "G0D1"))))))',
    );
    // The rule, by hand: a write in `.bare` is kept only for a data
    // folder or a state file that is not under a ref folder.
    const data = gitDataDirs("/w/.bare");
    const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);
    const denied = (path: string) =>
      !(
        (test(SEATBELT_GIT_STATE_FILE_PATTERN, path) && !test(SEATBELT_GIT_REF_TREE_PATTERN, path)) ||
        data.some((d) => inside(path, d))
      );
    for (const path of [
      "/w/.bare/refs/heads/main",
      "/w/.bare/refs/heads/main.lock",
      "/w/.bare/refs/heads/ORIG_HEAD",
      "/w/.bare/refs/heads/shallow",
      "/w/.bare/reftable/tables.list",
      "/w/.bare/packed-refs",
      "/w/.bare/packed-refs.lock",
      "/w/.bare/HEAD",
      "/w/.bare/HEAD.lock",
      "/w/.bare/index",
      "/w/.bare/index.lock",
      "/w/.bare/logs/HEAD",
      "/w/.bare/logs/refs/heads/main",
    ]) {
      expect(denied(path), path).toBe(true);
    }
    for (const path of ["/w/.bare/objects/ab/cd", "/w/.bare/ORIG_HEAD"]) {
      expect(denied(path), path).toBe(false);
    }
  });
});
