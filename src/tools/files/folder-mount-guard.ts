import { stat } from "node:fs/promises";

import type Database from "better-sqlite3";

import { findMountPoint, isUnmounted, statDevice, type StatDevice } from "./folder-mount.js";
import { readConfiguredMountPoints } from "./folder-mount-table.js";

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
      // second keeps every file the index already knows (ATO-3972: a
      // sample of the oldest ones passed on an old partial copy left
      // under the mountpoint). A mount point the system is configured to
      // mount is never "moved for good".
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
   * `true` when the folder holds files and every one the index knows is
   * still on disk. A stray file, or an old partial copy written under an
   * unmounted mountpoint, does not pass this; data that moved does.
   * Newest first, so a copy older than the index fails on the first stat;
   * a full pass happens only when the data really is all there, after
   * which the mount point is re-derived and this does not run again.
   */
  private async knownFilesPresent(folder: string): Promise<boolean> {
    const rows = this.db.prepare(`SELECT path FROM files WHERE folder = ? ORDER BY id DESC`).all(folder) as {
      path: string;
    }[];
    if (rows.length === 0) return false;
    for (const row of rows) {
      try {
        await stat(row.path);
      } catch {
        return false;
      }
    }
    return true;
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
