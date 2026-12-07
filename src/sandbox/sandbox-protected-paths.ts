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
 *   hook does not get around it. A `.git` is read-only whole, as on
 *   Linux and in Codex's `workspace-write` (ATO-3933). ATO-2825 had left
 *   objects and the state files of an operation in progress writable,
 *   but those still let a command plant files for the user's next git
 *   outside the sandbox: an object rewritten under its own name (or an
 *   `objects/info/alternates`) that `git checkout` writes out unchecked,
 *   and a `MERGE_AUTOSTASH` naming a commit the user's `git merge
 *   --abort` applies. `git add`, `commit`, `branch`, `checkout`, `stash`,
 *   `fetch` and `merge` fail inside it, as on Linux; the `os.git.*`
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
];

/** `.git` itself (create, rename, replace, delete) and all inside it. */
export const SEATBELT_GIT_PATTERN = "/\\.git(/.*)?$";

/** A git folder: the repo's, a submodule's or a linked worktree's. */
export const GIT_PREFIX = "/\\.git/(modules/.+/|worktrees/[^/]+/)?";

/**
 * The Seatbelt rules; they go after every rule that allows a write.
 * `extraParams` names `-D` parameters holding more protected folders
 * and files (`core.hooksPath`, included git config files).
 */
export function seatbeltProtectedWriteRule(extraParams: readonly string[] = []): string {
  const regexes = SEATBELT_PROTECTED_PATTERNS.map((re) => `(regex #"${re}")`);
  const extra = extraParams.map((name) => ` (subpath (param "${name}"))`).join("");
  return [
    `(deny file-write* ${regexes.join(" ")}${extra})`,
    `(deny file-write* (regex #"${SEATBELT_GIT_PATTERN}"))`,
    // A hard link out of a read-only file would be a second, writable
    // name for it (`ln .git/config c; echo … >> c`): Seatbelt checks
    // writes by path, and `link(2)` creates `c` outside the denied path.
    // `file-link` is checked against the file being linked, so this
    // refuses the link itself (review round 1 F5, ATO-3933). Symlinks
    // are not affected: a write through one is checked at its target.
    `(deny file-link ${regexes.join(" ")}${extra} (regex #"${SEATBELT_GIT_PATTERN}"))`,
  ].join("\n");
}

/**
 * The rules for git folders not named `.git` (review R2-1991.A), one per
 * `-D` parameter: read-only whole, like a `.git` (ATO-3933).
 */
export function seatbeltGitDirRules(dirParams: readonly string[]): string[] {
  if (dirParams.length === 0) return [];
  const subpaths = dirParams.map((name) => `(subpath (param "${name}"))`);
  return [
    ...subpaths.map((subpath) => `(deny file-write* ${subpath})`),
    // No hard link out of them either (see `seatbeltProtectedWriteRule`).
    `(deny file-link ${subpaths.join(" ")})`,
  ];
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
