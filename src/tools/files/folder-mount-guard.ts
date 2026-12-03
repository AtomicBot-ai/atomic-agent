import { stat } from "node:fs/promises";

import type Database from "better-sqlite3";

import { findMountPoint, isUnmounted, statDevice, type StatDevice } from "./folder-mount.js";

/** Indexed files checked before an unmounted-looking folder is walked. */
const KNOWN_FILE_SAMPLE = 5;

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
    if (stored !== null) {
      if (!(await isUnmounted(stored, this.dev))) return false;
      // Not a mount point any more. Either the drive is out (keep the
      // index), or the path stopped being a separate volume for good:
      // the data now sits on the system disk at the same place. Only the
      // second keeps the files the index already knows, so a sample of
      // them all being there re-derives the mount point and walks.
      if (!(await this.knownFilesPresent(folder))) return true;
      this.write(folder, await findMountPoint(folder, this.dev));
      return false;
    }
    const found = await findMountPoint(folder, this.dev);
    if (found !== null) this.write(folder, found);
    return false;
  }

  /**
   * `true` when the folder holds files and a few of the ones the index
   * knows are all still on disk. A stray file under an unmounted
   * mountpoint does not pass this; the moved data does. Cheap: at most
   * `KNOWN_FILE_SAMPLE` stats per pass.
   */
  private async knownFilesPresent(folder: string): Promise<boolean> {
    const rows = this.db
      .prepare(`SELECT path FROM files WHERE folder = ? ORDER BY id LIMIT ?`)
      .all(folder, KNOWN_FILE_SAMPLE) as { path: string }[];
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
