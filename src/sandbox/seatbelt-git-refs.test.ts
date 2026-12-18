import { describe, expect, it } from "vitest";

import { buildOsSandboxPolicy, buildSeatbeltProfile } from "./os-sandbox.js";
import {
  SEATBELT_GIT_PATTERN,
  SEATBELT_PROTECTED_PATTERNS,
  seatbeltGitDirRules,
  seatbeltProtectedWriteRule,
} from "./sandbox-protected-paths.js";

/**
 * ATO-2825: inside the macOS sandbox the refs, `HEAD`, `packed-refs` and
 * the index are read-only. A command that points a branch (or `HEAD`) at
 * a commit it built, or stages a file, writes nothing dangerous itself,
 * but the user's next `git checkout` or `git stash` writes that commit's
 * files (a hook folder, an editor task) outside the sandbox. ATO-3933
 * closes the rest of the `.git`: objects and the state files.
 */

const test = (re: string, path: string) => new RegExp(re).test(path);
// The two rules of `seatbeltProtectedWriteRule`.
const protectedOnMac = (path: string) =>
  SEATBELT_PROTECTED_PATTERNS.some((re) => test(re, path)) || test(SEATBELT_GIT_PATTERN, path);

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

  it("ATO-3933: objects and the state files of an operation in progress are read-only too", () => {
    for (const path of [
      "/w/.git/objects/ab/cdef",
      "/w/.git/objects/pack/pack-1.pack",
      "/w/.git/objects/info/alternates",
      "/w/.git/ORIG_HEAD",
      "/w/.git/FETCH_HEAD",
      "/w/.git/MERGE_HEAD",
      "/w/.git/MERGE_AUTOSTASH",
      "/w/.git/MERGE_MSG.lock",
      "/w/.git/worktrees/wt/ORIG_HEAD",
      "/w/.git/modules/sub/objects/ab/cdef",
    ]) {
      expect(protectedOnMac(path), path).toBe(true);
    }
    // Not git folders at all.
    for (const path of ["/w/src/refs/heads/main", "/w/src/HEAD.md", "/w/src/index", "/w/packed-refs", "/w/src/objects/ab"]) {
      expect(protectedOnMac(path), path).toBe(false);
    }
  });

  it("go into the profile: the .git rule has no exception", () => {
    const rule = seatbeltProtectedWriteRule();
    expect(rule.split("\n")[1]).toBe(`(deny file-write* (regex #"${SEATBELT_GIT_PATTERN}"))`);
    expect(rule).not.toContain("require-not");
    // Review round 1 F5: no hard link out of the read-only .git either.
    const link = rule.split("\n")[2]!;
    expect(link.startsWith("(deny file-link ")).toBe(true);
    expect(link).toContain(`(regex #"${SEATBELT_GIT_PATTERN}")`);
    const profile = buildSeatbeltProfile(
      buildOsSandboxPolicy({ workspaceRoots: ["/w"], network: true, home: "/home/op", tmp: "/var/tmp-op" }),
    );
    expect(profile.split("\n")).toContain(rule.split("\n")[1]);
  });
});

describe("review G1-2192-1: the reflog attack against the generated profile", () => {
  it("denies appending a line to .git/logs/HEAD, by the rule the profile carries", () => {
    const profile = buildSeatbeltProfile(
      buildOsSandboxPolicy({ workspaceRoots: ["/w"], network: true, home: "/home/op", tmp: "/var/tmp-op" }),
    );
    expect(profile.split("\n")).toContain(`(deny file-write* (regex #"${SEATBELT_GIT_PATTERN}"))`);
    for (const path of ["/w/.git/logs/HEAD", "/w/.git/logs/refs/heads/main", "/w/vendor/lib/.git/logs/HEAD"]) {
      expect(test(SEATBELT_GIT_PATTERN, path), path).toBe(true);
    }
  });
});

describe("a git folder with another name (.bare), ATO-3933", () => {
  it("is read-only whole, by one rule per folder", () => {
    expect(seatbeltGitDirRules(["G0", "G1"])).toEqual([
      '(deny file-write* (subpath (param "G0")))',
      '(deny file-write* (subpath (param "G1")))',
      '(deny file-link (subpath (param "G0")) (subpath (param "G1")))',
    ]);
    expect(seatbeltGitDirRules([])).toEqual([]);
  });
});
