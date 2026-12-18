/**
 * What a fusion task changed in its workspace (branch isolation,
 * ATO-946), judged by size and mtime: the manifest taken when the
 * workspace is made (`branch-workspace.ts`) and the walk that compares
 * the workspace against it at merge time (`branch-merge.ts`).
 */
import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { VERIFY_COPY_EXCLUDED } from "../verify/verify-workspace-copy.js";

/** Where conflicting sides are saved for the merge task, relative to the working directory. */
export const BRANCH_MERGE_DIR = join(".atomic-agent", "fusion-merge");

/** Size and mtime of one file at workspace creation: what "changed" is measured against. */
export interface FileStamp {
  size: number;
  mtimeMs: number;
}

function isUnderMergeDir(rel: string): boolean {
  return rel === BRANCH_MERGE_DIR || rel.startsWith(`${BRANCH_MERGE_DIR}${sep}`);
}

/**
 * Every regular file under `root` with its size and mtime. Symlinks are
 * not followed, the copy exclusions (`.git`, `node_modules`, …) and the
 * merge folder are skipped: none of it is merged back.
 */
export async function stampTree(root: string): Promise<Map<string, FileStamp>> {
  const out = new Map<string, FileStamp>();
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (VERIFY_COPY_EXCLUDED.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (isUnderMergeDir(rel)) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const info = await lstat(full);
          out.set(rel, { size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // Vanished mid-walk.
        }
      }
    }
  }
  return out;
}

/**
 * The paths (relative to the workspace's `dir`) a task added, changed or
 * removed, judged by size and mtime against its manifest. A file merely
 * touched is weeded out later by comparing bytes with the base.
 */
export async function touchedPaths(workspace: {
  readonly dir: string;
  readonly manifest: ReadonlyMap<string, FileStamp>;
}): Promise<string[]> {
  const now = await stampTree(workspace.dir);
  const out: string[] = [];
  for (const [rel, stamp] of now) {
    const before = workspace.manifest.get(rel);
    if (
      before === undefined ||
      before.size !== stamp.size ||
      before.mtimeMs !== stamp.mtimeMs
    ) {
      out.push(rel);
    }
  }
  for (const rel of workspace.manifest.keys()) {
    if (!now.has(rel)) out.push(rel);
  }
  return out.sort();
}
