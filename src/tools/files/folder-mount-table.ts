import { readFile } from "node:fs/promises";

/**
 * The mount points the system is configured to mount (ATO-3972).
 *
 * A path listed in `/etc/fstab` is a mount point by the operator's own
 * declaration: when it reads as a plain directory, the drive is out, and
 * whatever sits under it (an old copy written before the drive was
 * mounted over it) is not the folder. util-linux `findmnt --fstab` and
 * systemd's `.mount` units read the same table to know where a volume
 * belongs. On a system without the file (macOS, Windows) the set is empty
 * and the guard falls back to the known-files check.
 */

/** Reads the fstab text; throws when there is none. */
export type ReadFstab = () => Promise<string>;

const readEtcFstab: ReadFstab = () => readFile("/etc/fstab", "utf8");

/** The configured mount points, or an empty set when the table cannot be read. */
export async function readConfiguredMountPoints(read: ReadFstab = readEtcFstab): Promise<ReadonlySet<string>> {
  try {
    return parseFstabMountPoints(await read());
  } catch {
    return new Set();
  }
}

/**
 * The second field of every entry, with fstab's octal escapes decoded
 * (`\040` is a space). Comments, blank lines and swap / `none` entries
 * are skipped; a trailing slash is dropped so it compares with a stored
 * mount point.
 */
export function parseFstabMountPoints(text: string): ReadonlySet<string> {
  const points = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const field = line.split(/\s+/)[1];
    if (field === undefined || !field.startsWith("/")) continue;
    const decoded = field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
    points.add(decoded.length > 1 ? decoded.replace(/\/+$/, "") : decoded);
  }
  return points;
}
