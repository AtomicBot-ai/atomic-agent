import { stat } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Is an added folder's drive still mounted (ATO-2477)?
 *
 * The emptied-folder guard (ATO-1648) only catches "had files, now walks
 * empty". On Linux an unmounted mountpoint is a plain directory on the
 * disk underneath, and one stray file written there makes the folder walk
 * as non-empty, so the rest of its index was dropped as deleted.
 *
 * When a folder is added (or first seen with its drive mounted) the
 * mount point of the volume it lives on is remembered: the topmost
 * ancestor still on the folder's device. A pass then asks whether that
 * path is still a mount point: its device differs from its parent's.
 * This is how util-linux `mountpoint(1)` decides, and it survives a
 * remount that hands the drive a new device number, which comparing the
 * stored `st_dev` itself would not.
 */

/** The device of a path; throws when the path cannot be read. */
export type StatDevice = (path: string) => Promise<number | bigint>;

export const statDevice: StatDevice = async (path) => (await stat(path)).dev;

/**
 * The mount point of the volume `folder` is on, or `null` when it is the
 * system's root volume (nothing to lose by an unmount) or cannot be read.
 */
export async function findMountPoint(folder: string, dev: StatDevice = statDevice): Promise<string | null> {
  try {
    let current = folder;
    const device = await dev(current);
    for (;;) {
      const parent = dirname(current);
      if (parent === current) return null;
      if ((await dev(parent)) !== device) return current;
      current = parent;
    }
  } catch {
    return null;
  }
}

/**
 * `true` when `mountPoint` is no longer a mount point: it now sits on its
 * parent's device, so whatever is under it is the disk underneath, not
 * the drive. `false` when it is still mounted or cannot be read (a
 * missing mountpoint makes the folder unreadable, which the walk already
 * treats as "keep the index").
 */
export async function isUnmounted(mountPoint: string, dev: StatDevice = statDevice): Promise<boolean> {
  try {
    return (await dev(mountPoint)) === (await dev(dirname(mountPoint)));
  } catch {
    return false;
  }
}
