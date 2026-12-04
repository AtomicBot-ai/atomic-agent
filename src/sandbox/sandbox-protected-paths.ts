/**
 * Paths a sandboxed command may not write even inside its working folder
 * (ATO-2471). The working folder is writable, but some files in it run
 * code later, outside the sandbox: a git hook on the user's next commit,
 * `core.hooksPath` or `core.fsmonitor` in `.git/config`, a `commondir`
 * that points git at a copy of the repo with its own hooks, a hooks
 * folder in the work tree (husky, `core.hooksPath`), a shell rc file in
 * a dotfiles repo linked into the home folder, `.envrc` on the next `cd`
 * with direnv, a VS Code task or a JetBrains run configuration on the
 * next open. Same class as the package-cache escape of ATO-1651.
 *
 * Same list as Claude Code's sandbox-runtime mandatory deny paths (shell
 * rc files, `.gitconfig`, `.gitmodules`, `.git/hooks`, `.git/config`,
 * `.vscode`, `.idea`), plus `.envrc`, fish's and git's XDG config and
 * the hook managers' files; Codex keeps `.git` read-only in its
 * `workspace-write` profile.
 *
 * - macOS: fixed Seatbelt regexes, at any depth (no outside text goes
 *   into the profile). Seatbelt matches resolved paths, so a link to a
 *   hook does not get around it. Nothing inside a `.git` is writable
 *   except objects and the state files of an operation in progress
 *   (`ORIG_HEAD`, `MERGE_MSG`, ..., their locks), so `config`,
 *   `commondir`, `hooks`, `info` and a worktree's `gitdir` stay as they
 *   are. Refs, `HEAD`, `packed-refs`, the index (ATO-2825) and the reflog
 *   in `logs` are read-only too: a command that moves a branch to a
 *   commit of its own, logs one, or stages a file, has the user's next
 *   `git checkout` (`git checkout -`) or `git stash` write that file
 *   outside the sandbox. `git add`, `commit`, `branch`,
 *   `checkout` and `stash` fail inside it, as on Linux; the `os.git.*`
 *   tools run outside it. `.git` itself cannot be created, renamed or
 *   replaced.
 * - Linux: bwrap has no patterns, so the working folders are searched
 *   (depth 3, as Claude Code does) and each protected path that exists
 *   is bound back read-only at its real path (`bwrap-protected-args.ts`,
 *   ATO-3027), each `.git` whole (git commands that write
 *   the repo fail inside the sandbox there, as in Codex), and the
 *   folders above each one are made mount points so they cannot be
 *   renamed away. A protected path that does not exist yet cannot be
 *   refused on Linux (bwrap would have to create it on the user's disk
 *   as a mount point); it is reported after the command instead
 *   (`sandbox-new-protected.ts`, ATO-3028).
 * - Both: the folder `core.hooksPath` names and the files the git
 *   config includes (`git-hooks-path.ts`) are protected too, and so is
 *   a git folder with another name (a `.git` file's `gitdir:`, its
 *   `commondir`, a bare repo; `git-dirs.ts`): on macOS like a `.git`, on
 *   Linux read-only whole.
 */
import { lstatSync, readdirSync, type Stats } from "node:fs";
import { join } from "node:path";

import { GIT_DATA_DIRS, GIT_REF_DIRS } from "./git-dirs.js";

/** Protected file names, wherever they are. */
export const PROTECTED_FILE_NAMES: readonly string[] = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".zlogout",
  ".envrc",
  ".gitconfig",
  ".gitmodules",
  // Hook managers: their config names the commands a hook runs.
  ".pre-commit-config.yaml",
  "lefthook.yml",
  ".lefthook.yml",
];

/** Protected folders, wherever they are: every write inside them. */
export const PROTECTED_DIR_NAMES: readonly string[] = [
  ".vscode",
  ".idea",
  // Hook folders in the work tree (husky, the usual `core.hooksPath`).
  ".husky",
  ".githooks",
];

/** Protected folders under a `.config` folder (fish, git's XDG config). */
export const PROTECTED_XDG_DIRS: readonly string[] = ["fish", "git"];

const escape = (name: string): string => name.replace(/[.]/g, "\\.");

/**
 * The Seatbelt regexes (POSIX extended, matched on the resolved path).
 * Written as plain strings here; `seatbeltProtectedWriteRule` puts them
 * into `#"..."` literals.
 */
export const SEATBELT_PROTECTED_PATTERNS: readonly string[] = [
  `/(${PROTECTED_FILE_NAMES.map(escape).join("|")})$`,
  `/\\.config/(${PROTECTED_XDG_DIRS.join("|")})(/.*)?$`,
  `/(${PROTECTED_DIR_NAMES.map(escape).join("|")})(/.*)?$`,
  // A submodule whose name ends in a data folder's name (`lib/objects`):
  // `.git/modules/lib/objects/hooks/pre-commit` also reads as submodule
  // `lib`'s objects, which the git rule below leaves writable. What runs
  // code stays read-only under `modules/` whatever the reading, and so
  // do the refs (ATO-2825): `modules/sub/refs/heads/objects` also reads
  // as the objects of a submodule named `sub/refs/heads`. The reflog too
  // (review round 2): `modules/vendor/lfs/logs/HEAD` also reads as the
  // `lfs` data of a submodule named `vendor`. Costs git-lfs its error log
  // in a submodule's `lfs/logs`.
  `/\\.git/modules/.+/(hooks(/.*)?|config|config\\.worktree|commondir|gitdir|sequencer(/.*)?|rebase-merge(/.*)?|rebase-apply(/.*)?|logs(/.*)?|(${GIT_REF_DIRS.join("|")})(/.*)?)$`,
];

/** `.git` itself (create, rename, replace, delete) and all inside it. */
export const SEATBELT_GIT_PATTERN = "/\\.git(/.*)?$";

/** A git folder: the repo's, a submodule's or a linked worktree's. */
export const GIT_PREFIX = "/\\.git/(modules/.+/|worktrees/[^/]+/)?";

/**
 * State files git writes in a git folder (each with its `.lock`). Not
 * `HEAD`, `packed-refs`, `packed-refs.new` or the index (ATO-2825): they
 * name the commit, or hold the files, a later checkout writes.
 */
const GIT_STATE_FILES = [
  "ORIG_HEAD", "FETCH_HEAD", "MERGE_HEAD", "MERGE_MSG", "MERGE_MODE",
  "MERGE_RR", "AUTO_MERGE", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD",
  "BISECT_[A-Z_]+", "NOTES_MERGE_REF", "COMMIT_EDITMSG", "TAG_EDITMSG",
  "SQUASH_MSG", "NOTES_EDITMSG", "shallow", "gc\\.pid", "gc\\.log",
  // Review round 2 (false blocks): `git add -e`'s patch, `merge --autostash`,
  // gitk's cache. Data, never a program.
  "ADD_EDIT\\.patch", "MERGE_AUTOSTASH", "gitk\\.cache",
];

/** The name of a state file git writes in a git folder, at the end of a path. */
export const SEATBELT_GIT_STATE_FILE_PATTERN = `/(${GIT_STATE_FILES.join("|")})(\\.lock)?$`;

/** In or under a ref folder (`refs`, `reftable`), at any depth. */
export const SEATBELT_GIT_REF_TREE_PATTERN = `/(${GIT_REF_DIRS.join("|")})(/.*)?$`;

/**
 * Inside a `.git`, objects and the state files, and only those.
 * `config`, `config.worktree`, `commondir`, `gitdir`, `hooks`, `info`,
 * the refs, `HEAD`, `packed-refs`, the index (ATO-2825), the reflog in
 * `logs` (review G1-2192-1) and anything new stay read-only, and so do
 * `rebase-merge` and `rebase-apply` (review R2-1991.B: their todo list
 * takes `exec <command>` lines, which `git rebase --continue` runs
 * outside the sandbox; `git rebase` fails inside it instead) and
 * `sequencer` (review F1991-R3.1: its `opts` names a merge strategy that
 * `git cherry-pick --continue` runs; a cherry-pick or revert of several
 * commits fails inside it).
 */
export const SEATBELT_GIT_WRITABLE_PATTERNS: readonly string[] = [
  `${GIT_PREFIX}(${GIT_DATA_DIRS.join("|")})(/.*)?$`,
  `${GIT_PREFIX}${SEATBELT_GIT_STATE_FILE_PATTERN.slice(1)}`,
];

/**
 * The Seatbelt rules; they go after every rule that allows a write.
 * `extraParams` names `-D` parameters holding more protected folders
 * and files (`core.hooksPath`, included git config files).
 */
export function seatbeltProtectedWriteRule(extraParams: readonly string[] = []): string {
  const regexes = SEATBELT_PROTECTED_PATTERNS.map((re) => `(regex #"${re}")`);
  const extra = extraParams.map((name) => ` (subpath (param "${name}"))`).join("");
  const gitData = SEATBELT_GIT_WRITABLE_PATTERNS.map((re) => `(regex #"${re}")`);
  return [
    `(deny file-write* ${regexes.join(" ")}${extra})`,
    `(deny file-write* (require-all (regex #"${SEATBELT_GIT_PATTERN}") (require-not (require-any ${gitData.join(" ")}))))`,
  ].join("\n");
}

/** The `-D` parameter names of one git folder not named `.git` (`git-dirs.ts`). */
export interface SeatbeltGitDirParams {
  /** The git folder. */
  dir: string;
  /** Its data folders (and its worktrees' and submodules'). */
  data: readonly string[];
}

/**
 * The rules for git folders not named `.git` (review R2-1991.A), one per
 * folder: the same as for a `.git`, writes inside it only to its data
 * folders and to a state file git writes (`ORIG_HEAD`, ...). Paths come
 * as parameters; the state-file regex is fixed and only matches the
 * last name, so it does not count under a ref folder (ATO-2825:
 * `refs/heads/ORIG_HEAD` would be a new branch).
 */
export function seatbeltGitDirRules(dirs: readonly SeatbeltGitDirParams[]): string[] {
  return dirs.map(({ dir, data }) => {
    const keep = [
      `(require-all (regex #"${SEATBELT_GIT_STATE_FILE_PATTERN}") (require-not (regex #"${SEATBELT_GIT_REF_TREE_PATTERN}")))`,
      ...data.map((name) => `(subpath (param "${name}"))`),
    ];
    return `(deny file-write* (require-all (subpath (param "${dir}")) (require-not (require-any ${keep.join(" ")}))))`;
  });
}

export interface ProtectedScanLimits {
  /** Folder levels below each root searched (the root is level 0). */
  maxDepth?: number;
  /** Folders read in all, so a huge tree cannot stall a command. */
  maxDirs?: number;
}

/** Never searched: large and never holds a project's own config. */
const SKIP_DIRS = new Set(["node_modules", ".hg", ".svn"]);

function lstat(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * The protected paths that exist under the working folders (Linux).
 * Links are not followed into; a protected name that is a link is
 * listed itself (`bwrapProtectedArgs` mounts at what it points to).
 */
export function findProtectedPaths(
  roots: readonly string[],
  limits: ProtectedScanLimits = {},
): string[] {
  return scanProtectedPaths(roots, limits).paths;
}

/** What a bounded search found, and whether the folder limit cut it short. */
export interface ProtectedScan {
  paths: string[];
  /** False when folders were still waiting when `maxDirs` ran out. */
  complete: boolean;
}

/** `findProtectedPaths`, saying whether it read every folder within `maxDepth`. */
export function scanProtectedPaths(
  roots: readonly string[],
  limits: ProtectedScanLimits = {},
): ProtectedScan {
  const maxDepth = limits.maxDepth ?? 3;
  let budget = limits.maxDirs ?? 3000;
  const out: string[] = [];
  const queue: { dir: string; depth: number }[] = roots.map((dir) => ({ dir, depth: 0 }));
  while (queue.length > 0 && budget > 0) {
    const { dir, depth } = queue.shift() as { dir: string; depth: number };
    budget -= 1;
    for (const name of names(dir)) {
      const path = join(dir, name);
      // A `.git` is read-only whole: its config, hooks and `commondir`
      // (which can point git at a copy with other hooks) all run code.
      // A `.git` file (a worktree or submodule pointer) likewise: it
      // would point git at a folder of the command's choosing.
      if (name === ".git" || PROTECTED_FILE_NAMES.includes(name) || PROTECTED_DIR_NAMES.includes(name)) {
        out.push(path);
        continue;
      }
      const st = lstat(path);
      if (st === null || !st.isDirectory() || SKIP_DIRS.has(name)) continue;
      if (name === ".config") {
        for (const sub of PROTECTED_XDG_DIRS) {
          if (lstat(join(path, sub)) !== null) out.push(join(path, sub));
        }
      }
      if (depth < maxDepth) queue.push({ dir: path, depth: depth + 1 });
    }
  }
  return { paths: [...new Set(out)], complete: queue.length === 0 };
}
