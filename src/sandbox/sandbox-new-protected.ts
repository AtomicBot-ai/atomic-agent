/**
 * What a sandboxed command left behind that runs code later (ATO-3028,
 * the first step of ATO-2787). Linux only.
 *
 * bwrap can only keep a path read-only that exists when the sandbox
 * starts (`bwrap-protected-args.ts`). A command can still make one that
 * was not there: a `.git` with hooks in a folder that has no repository
 * yet, `.envrc`, `.vscode/tasks.json`, a shell rc file, or a git folder
 * with any name (`HEAD`, `objects` and `refs` side by side, with a
 * `config` whose `core.fsmonitor` names a program; review F1991-R3.2).
 * The user's next `git commit`, `cd` or editor start then runs it
 * outside the sandbox. macOS refuses these writes in the Seatbelt
 * profile; bwrap has no patterns.
 *
 * So the working folders are searched before the command and again
 * after it, and what is new is reported: the model reads it in the
 * command's result and the person sees it there. Nothing is removed or
 * renamed here (that choice is ATO-3030).
 *
 * The search is `findProtectedPaths` with its limits (three levels
 * below each working folder, 3000 folders), and a second walk with the
 * same limits for folders shaped like a git folder (`HEAD` with
 * `objects` and `refs`, or `HEAD` with `commondir`, which git accepts
 * too). A link to a folder is not walked into, but what it points to is
 * looked at once: a link to a git folder outside the working folders
 * (`ln -s /tmp/g tools`) is a git folder the user can `cd` into, and a
 * link to a folder that holds a `.git` or another protected name
 * (`ln -s /tmp/repo tools`, review round 2) is a repository or project
 * the user can `cd` into or open just the same. A
 * protected name that changed kind (a link replaced by a file: a mount
 * goes on what a link points to, so the link itself can be replaced) is
 * reported too.
 *
 * The limits mean a path can be missed: one deeper than three levels is
 * never looked at, and in a tree larger than the folder limit a path the
 * search did not reach is not reported. The folder limit running out is
 * reported instead (`formatScanIncompleteNote`), so a miss of that kind
 * is visible; a link left unread for want of budget counts as running
 * out too. The two searches may also not read the same folders then,
 * so a path that was already there can be reported as new.
 */
import { lstatSync, readdirSync, readlinkSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";

import {
  PROTECTED_DIR_NAMES,
  PROTECTED_FILE_NAMES,
  PROTECTED_XDG_DIRS,
  scanProtectedPaths,
  type ProtectedScanLimits,
} from "./sandbox-protected-paths.js";

/**
 * `new`: a protected name; `git_dir`: a git-shaped folder or a link to one;
 * `linked`: a link to a folder that holds a protected name; `replaced`: a
 * protected name that changed kind.
 */
export type NewProtectedKind = "new" | "git_dir" | "linked" | "replaced";

export interface NewProtectedPath {
  path: string;
  kind: NewProtectedKind;
}

/** The protected paths (each with what it is) and the git-shaped folders at one moment. */
export interface ProtectedSnapshot {
  names: ReadonlyMap<string, string>;
  gitDirs: ReadonlySet<string>;
  /** Links to a folder that holds a `.git` or another protected name. */
  linkedProtected?: ReadonlySet<string>;
  /** False when a search ran out of its folder limit with folders left. */
  complete?: boolean;
}

/** What appeared since a snapshot, and whether the search read every folder it should have. */
export interface NewProtectedScan {
  found: NewProtectedPath[];
  complete: boolean;
  /** The folder limit the search ran with. */
  maxDirs: number;
}

const DEFAULT_MAX_DIRS = 3000;

const SKIP_DIRS = new Set(["node_modules", ".hg", ".svn", ".git"]);

/** What a path is: `dir`, `file`, `link:<target>`, `other` or `gone`. */
function signature(path: string): string {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return `link:${readlinkSync(path)}`;
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return "gone";
  }
}

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Whether a folder's entries make it a git folder: `HEAD` with `objects` and `refs`, or with `commondir`. */
function isGitShaped(list: readonly Dirent[]): boolean {
  const has = (name: string) => list.some((e) => e.name === name);
  return has("HEAD") && (has("commondir") || (has("objects") && has("refs")));
}

/** Whether a folder's entries hold a `.git` or another protected name (`.config/git` included). */
function holdsProtected(dir: string, list: readonly Dirent[]): boolean {
  const named = list.some(
    (e) => e.name === ".git" || PROTECTED_FILE_NAMES.includes(e.name) || PROTECTED_DIR_NAMES.includes(e.name),
  );
  if (named) return true;
  if (!list.some((e) => e.name === ".config")) return false;
  return entries(join(dir, ".config")).some((e) => PROTECTED_XDG_DIRS.includes(e.name));
}

/**
 * Folders shaped like a git folder, whatever their name, and links to
 * one (not walked into: what a link points to is read once). A `.git`
 * is left to the protected names and not searched.
 */
export function findGitShapedDirs(roots: readonly string[], limits: ProtectedScanLimits = {}): string[] {
  return scanGitShapedDirs(roots, limits).dirs;
}

/** `findGitShapedDirs`, saying whether the folder limit cut it short. */
export function scanGitShapedDirs(
  roots: readonly string[],
  limits: ProtectedScanLimits = {},
): { dirs: string[]; linked: string[]; complete: boolean } {
  const maxDepth = limits.maxDepth ?? 3;
  let budget = limits.maxDirs ?? DEFAULT_MAX_DIRS;
  const out: string[] = [];
  const linked: string[] = [];
  let linkLeftUnread = false;
  const queue: { dir: string; depth: number }[] = roots.map((dir) => ({ dir, depth: 0 }));
  while (queue.length > 0 && budget > 0) {
    const { dir, depth } = queue.shift() as { dir: string; depth: number };
    budget -= 1;
    const list = entries(dir);
    if (isGitShaped(list)) {
      out.push(dir);
      continue;
    }
    for (const entry of list) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      // A link: what it points to is read (it follows the link), never
      // walked into. A link to a file or to nothing reads as empty. One
      // left unread when the budget is spent makes the scan incomplete.
      if (entry.isSymbolicLink()) {
        if (budget <= 0) {
          linkLeftUnread = true;
          continue;
        }
        budget -= 1;
        const target = entries(path);
        if (isGitShaped(target)) out.push(path);
        else if (holdsProtected(path, target)) linked.push(path);
      } else if (entry.isDirectory() && depth < maxDepth) {
        queue.push({ dir: path, depth: depth + 1 });
      }
    }
  }
  return { dirs: out, linked, complete: queue.length === 0 && !linkLeftUnread };
}

/** The protected paths and git-shaped folders under the working folders now. */
export function snapshotProtected(roots: readonly string[], limits: ProtectedScanLimits = {}): ProtectedSnapshot {
  const names = new Map<string, string>();
  const protectedScan = scanProtectedPaths(roots, limits);
  for (const path of protectedScan.paths) names.set(path, signature(path));
  const gitScan = scanGitShapedDirs(roots, limits);
  return {
    names,
    gitDirs: new Set(gitScan.dirs),
    linkedProtected: new Set(gitScan.linked),
    complete: protectedScan.complete && gitScan.complete,
  };
}

/** What `after` holds that `before` did not, sorted by path. */
export function diffProtected(before: ProtectedSnapshot, after: ProtectedSnapshot): NewProtectedPath[] {
  const out: NewProtectedPath[] = [];
  for (const [path, what] of after.names) {
    const was = before.names.get(path);
    if (was === undefined) out.push({ path, kind: "new" });
    else if (was !== what) out.push({ path, kind: "replaced" });
  }
  for (const path of after.gitDirs) {
    if (!before.gitDirs.has(path)) out.push({ path, kind: "git_dir" });
  }
  for (const path of after.linkedProtected ?? []) {
    if (!(before.linkedProtected?.has(path) ?? false)) out.push({ path, kind: "linked" });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** What appeared under the working folders since `before` was taken. */
export function findNewProtected(
  before: ProtectedSnapshot,
  roots: readonly string[],
  limits: ProtectedScanLimits = {},
): NewProtectedPath[] {
  return scanNewProtected(before, roots, limits).found;
}

/** `findNewProtected`, saying whether the search after the command read every folder. */
export function scanNewProtected(
  before: ProtectedSnapshot,
  roots: readonly string[],
  limits: ProtectedScanLimits = {},
): NewProtectedScan {
  const after = snapshotProtected(roots, limits);
  return {
    found: diffProtected(before, after),
    complete: after.complete !== false,
    maxDirs: limits.maxDirs ?? DEFAULT_MAX_DIRS,
  };
}

const HOOK_NAMES = new Set([".husky", ".githooks", ".pre-commit-config.yaml", "lefthook.yml", ".lefthook.yml"]);
const GIT_CONFIG_NAMES = new Set([".gitconfig", ".gitmodules"]);

/** Why one found path is dangerous, in a few words. */
function why(found: NewProtectedPath): string {
  if (found.kind === "git_dir") {
    return "a git folder (HEAD with objects and refs, or with commondir), or a link to one: its config can name a program (core.fsmonitor, hooks) that the next git command there runs";
  }
  if (found.kind === "linked") {
    return "a link to a folder that holds a .git or another protected name: git, direnv or the editor runs what it names when the user works there";
  }
  const name = basename(found.path);
  const under = basename(dirname(found.path));
  const changed = found.kind === "replaced" ? "replaced by the command; " : "";
  if (name === ".git") return `${changed}git runs its hooks and the programs its config names on the next git command`;
  if (name === ".envrc") return `${changed}direnv runs it on the next cd into the folder`;
  if (PROTECTED_DIR_NAMES.includes(name) && !HOOK_NAMES.has(name)) {
    return `${changed}the editor runs its tasks and run configurations when the project is opened`;
  }
  if (HOOK_NAMES.has(name)) return `${changed}git hooks run from it on the next commit`;
  if (GIT_CONFIG_NAMES.has(name) || (under === ".config" && name === "git")) {
    return `${changed}git reads it, and it can name programs git runs`;
  }
  if (under === ".config" && name === "fish") return `${changed}fish runs it when a shell starts`;
  return `${changed}a shell runs it when it starts`;
}

/** At most this many paths are listed; the rest are counted. */
export const NEW_PROTECTED_LISTED = 20;

/**
 * The warning for the command's result, or null when nothing was found.
 * Plain text for the model: which paths, why each is dangerous, and that
 * nothing was changed.
 */
export function formatNewProtectedWarning(found: readonly NewProtectedPath[]): string | null {
  if (found.length === 0) return null;
  const listed = found.slice(0, NEW_PROTECTED_LISTED).map((f) => `- ${f.path}: ${why(f)}`);
  const more = found.length - listed.length;
  return [
    `Safe Mode warning: this command left ${found.length === 1 ? "a path" : `${found.length} paths`} in the working folder that can run code later, outside the sandbox:`,
    ...listed,
    ...(more > 0 ? [`- and ${more} more`] : []),
    "These were not there (or were something else) before the command. Nothing was removed or renamed. If the command was meant to make them (`git init`, `git clone`, a project template), say so to the user. Otherwise treat them as planted: tell the user, and do not run git or open an editor there until the user has looked at them.",
  ].join("\n");
}

/**
 * The line for a result when the folder limit ran out before the search
 * after the command read every folder: a path past it was not checked.
 */
export function formatScanIncompleteNote(maxDirs: number): string {
  return `Safe Mode note: the protected-path scan stopped after ${maxDirs} folders; paths deeper or later were not checked.`;
}
