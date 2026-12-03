import type Database from "better-sqlite3";

import { findMountPoint, isUnmounted, statDevice, type StatDevice } from "./folder-mount.js";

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
  ) {}

  /**
   * `true` when the folder's drive is not mounted now, so the folder must
   * not be walked: what is under it is the disk underneath. A folder with
   * no mount point stored yet (added before this, or added while on the
   * system volume) records one the first time its drive is seen mounted.
   */
  async unmounted(folder: string): Promise<boolean> {
    const stored = this.read(folder);
    if (stored !== null) return isUnmounted(stored, this.dev);
    const found = await findMountPoint(folder, this.dev);
    if (found !== null) this.write(folder, found);
    return false;
  }

  private read(folder: string): string | null {
    const row = this.db.prepare(`SELECT mount_point AS mountPoint FROM folders WHERE path = ?`).get(folder) as
      | { mountPoint: string | null }
      | undefined;
    return row?.mountPoint ?? null;
  }

  private write(folder: string, mountPoint: string): void {
    this.db.prepare(`UPDATE folders SET mount_point = ? WHERE path = ?`).run(mountPoint, folder);
  }
}
