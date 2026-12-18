/**
 * The bwrap mounts that keep the protected paths of
 * `sandbox-protected-paths.ts` read-only on Linux (ATO-2471), each at
 * its real path (ATO-3027).
 *
 * bwrap does not mount through a link: `--ro-bind p p` where `p` (or a
 * folder on the way to it) is a link either stops the whole sandbox
 * ("Can't create file at ...", as `/var/run/docker.sock` did before
 * 543e55ba2) or lands the mount somewhere else and leaves the file the
 * link points to writable. A protected name is often a link: `.zshrc`
 * into a dotfiles folder, a `core.hooksPath` named through one, a
 * `.git` linked from another checkout. So every path is resolved first
 * and the mount goes on what it resolves to, as the socket masks, the
 * denied paths and the writable roots already do. Claude Code's
 * sandbox-runtime resolves its Linux deny paths the same way before it
 * binds them.
 *
 * A link is also the one protected path a command can make point
 * anywhere, so the resolved path is checked again, not the name:
 *
 * - outside every writable folder it is read-only already (the root is
 *   bound read-only) and gets no mount. Binding it would bring the host's
 *   mounts under it back: `ln -s / .vscode` would put `/` on top of the
 *   tmpfs that hides `~/.ssh`.
 * - inside a hidden folder that is not opened again it gets no mount
 *   (`ln -s ~/.aws/credentials .envrc` would show the file), and neither
 *   does a folder that holds a hidden one.
 * - a writable folder itself, or one that holds one, gets no mount
 *   either: `ln -s /tmp .vscode` would make the temp folder read-only
 *   and `ln -s . .envrc` the whole working folder, for every later
 *   command. The skip is reported in `notes` so the caller can say so.
 *
 * Not covered: the link itself. A mount goes on what a link points to,
 * never on the link, so a command can still replace a linked `.zshrc`
 * with a file of its own.
 */
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, relative } from "node:path";

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The real path, or null when it resolves to nothing (a dangling link). */
function resolved(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * The bwrap mounts for the protected paths. Each one that resolves to
 * something (a dangling link cannot be bound) is bound read-only at its
 * real path, once, minus those the notes above leave out.
 *
 * First, every folder between a working folder and a protected path is
 * bound onto itself, writable as before. That makes each a mount point
 * (as is each protected path), and a mount point cannot be renamed or
 * removed (`EBUSY`): otherwise moving the folder that holds a nested
 * repo (or `mv .git old && mkdir -p .git/hooks`) would leave a fresh,
 * unprotected `.git` in place for the user's next commit.
 *
 * `roots` are the working folders, `writable` every folder the command
 * can write (the working folders when omitted), `hidden` the denied
 * paths and `reopened` the folders bound back inside them. A protected
 * path left unmounted because it resolves to a writable folder (or one
 * that holds one) gets a line in `notes`, when given.
 */
export function bwrapProtectedArgs(
  paths: readonly string[],
  roots: readonly string[],
  hidden: readonly string[],
  reopened: readonly string[],
  writable: readonly string[] = roots,
  notes?: string[],
): string[] {
  // Each list by both spellings: as named and as resolved.
  const both = (dirs: readonly string[]) => [...new Set(dirs.flatMap((d) => [d, resolved(d) ?? d]))];
  const work = both(roots);
  const open = both(writable);
  const deny = both(hidden);
  const back = both(reopened);
  const keep = new Set<string>();
  for (const path of paths) {
    const at = resolved(path);
    if (at === null) continue;
    if (!open.some((dir) => isInside(at, dir))) continue;
    const isReopened = back.some((dir) => isInside(at, dir));
    if (deny.some((dir) => isInside(at, dir)) && !isReopened) continue;
    // A folder that holds a hidden one: binding it would show it again.
    if (deny.some((dir) => dir !== at && isInside(dir, at))) continue;
    // A writable folder, or one that holds one (`ln -s /tmp .vscode`,
    // `ln -s . .envrc`): binding it would make that folder read-only.
    if ([...work, ...open].some((dir) => isInside(dir, at))) {
      notes?.push(`protected path ${path} left writable: it resolves to ${at}, which is or holds a writable folder`);
      continue;
    }
    keep.add(at);
  }
  const folders = new Set<string>();
  for (const path of keep) {
    const root = work.find((r) => isInside(path, r) && r !== path);
    if (root === undefined) continue;
    for (let dir = dirname(path); dir !== root && isInside(dir, root); dir = dirname(dir)) {
      folders.add(dir);
    }
  }
  // Outer folders first, so an inner bind lands on top of an outer one.
  const binds = [...folders].sort((a, b) => a.length - b.length);
  return [
    ...binds.flatMap((dir) => ["--bind", dir, dir]),
    ...[...keep].flatMap((path) => ["--ro-bind", path, path]),
  ];
}
