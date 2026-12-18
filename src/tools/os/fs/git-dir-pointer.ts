import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isWriteIntoGitDir } from "./git-dir-writes.js";

/**
 * Whether `absolutePath` is a protected entry (hooks, config, attributes,
 * commondir) of the git folder that the repository around it points at
 * through a `.git` FILE (`gitdir: ./.bare`, review round 1 F3): the bare
 * clone plus worktrees layout, `git init --separate-git-dir`, a linked
 * worktree. git reads hooks and config from that folder whatever it is
 * called, so a write there plants code exactly like `.git/hooks/…`.
 *
 * Walks up from the path to the first `.git` entry, as git's own
 * discovery does; a `.git` folder ends the walk (`isGitDirWrite` covers
 * it). Any read error means "no pointer": this only adds questions.
 */
export async function gitPointerWrite(absolutePath: string): Promise<boolean> {
  let dir = dirname(absolutePath);
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGit = join(dir, ".git");
    const kind = await entryKind(dotGit);
    if (kind === "dir") return false;
    if (kind === "file") {
      const gitDir = await pointedGitDir(dotGit);
      return gitDir !== null && isWriteIntoGitDir(absolutePath, resolve(dir, gitDir));
    }
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}

async function entryKind(path: string): Promise<"file" | "dir" | null> {
  try {
    const stat = await lstat(path);
    if (stat.isDirectory()) return "dir";
    return stat.isFile() ? "file" : null;
  } catch {
    return null;
  }
}

/** The `gitdir:` of a `.git` file, or `null`. Files over 4 KB are not a pointer. */
async function pointedGitDir(path: string): Promise<string | null> {
  try {
    const text = await readFile(path, "utf8");
    if (text.length > 4096) return null;
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(text);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}
