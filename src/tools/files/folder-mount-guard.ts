import { stat } from "node:fs/promises";

import type Database from "better-sqlite3";

import { findMountPoint, isUnmounted, statDevice, type StatDevice } from "./folder-mount.js";
import { readConfiguredMountPoints } from "./folder-mount-table.js";

/**
 * Indexed files that may be missing while the folder still counts as
 * data that moved (review round 1): one, or 5% of a large folder. A file
 * deleted on the drive after the last walk must not freeze the folder as
 * "drive out" for good; an old partial copy misses far more than this.
 */
export function movedMissingAllowance(indexed: number): number {
  return Math.max(1, Math.floor(indexed * 0.05));
}

/**
 * Remembers the mount point of each added folder's volume
 * (`folders.mount_point`) and tells a pass when that volume is not
 * mounted (ATO-2477). Kept apart from `FileIndexStore`: one job, and the
 * store is at its size limit.
 */
export class FolderMountGuard {
  constructor(
    private readonly db: Database.Database,
    private readonly dev: StatDevice = statDevice,
    private readonly configured: () => Promise<ReadonlySet<string>> = readConfiguredMountPoints,
  ) {}

  /**
   * `true` when the folder's drive is not mounted now, so the folder must
   * not be walked: what is under it is the disk underneath. A folder with
   * no mount point stored yet (added before this, or added while on the
   * system volume) records one the first time its drive is seen mounted.
   */
  async unmounted(folder: string): Promise<boolean> {
    const stored = this.read(folder);
    if (stored !== null) {
      if (!(await isUnmounted(stored, this.dev))) return false;
      // Not a mount point any more. Either the drive is out (keep the
      // index), or the path stopped being a separate volume for good:
      // the data now sits on the system disk at the same place. Only the
      // second keeps the files the index already knows, give or take a
      // deleted one (ATO-3972: a sample of the oldest ones passed on an
      // old partial copy left under the mountpoint). A mount point the
      // system is configured to mount is never "moved for good".
      if ((await this.configured()).has(stored)) return true;
      if (!(await this.knownFilesPresent(folder))) return true;
      this.write(folder, await findMountPoint(folder, this.dev));
      return false;
    }
    const found = await findMountPoint(folder, this.dev);
    if (found !== null) this.write(folder, found);
    return false;
  }

  /**
   * `true` when the folder holds the indexed files, give or take
   * `movedMissingAllowance`. This is the secondary signal: the primary
   * one is the device check (`isUnmounted`, the mount point now sits on
   * its parent's device, as util-linux `mountpoint(1)` decides) and the
   * fstab table. A stray file, or an old partial copy written under an
   * unmounted mountpoint, does not pass; data that moved does, even after
   * a file or two was deleted on the drive since the last walk. Newest
   * first, so a copy older than the index runs out of allowance early.
   */
  private async knownFilesPresent(folder: string): Promise<boolean> {
    const rows = this.db.prepare(`SELECT path FROM files WHERE folder = ? ORDER BY id DESC`).all(folder) as {
      path: string;
    }[];
    if (rows.length === 0) return false;
    const allowance = movedMissingAllowance(rows.length);
    let missing = 0;
    for (const row of rows) {
      try {
        await stat(row.path);
      } catch {
        missing += 1;
        if (missing > allowance) return false;
      }
    }
    return missing < rows.length;
  }

  private read(folder: string): string | null {
    const row = this.db.prepare(`SELECT mount_point AS mountPoint FROM folders WHERE path = ?`).get(folder) as
      | { mountPoint: string | null }
      | undefined;
    return row?.mountPoint ?? null;
  }

  private write(folder: string, mountPoint: string | null): void {
    this.db.prepare(`UPDATE folders SET mount_point = ? WHERE path = ?`).run(mountPoint, folder);
  }
}
