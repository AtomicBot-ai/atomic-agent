import { opendir } from "node:fs/promises";
import type { FolderEntry, FolderListing } from "./folder-listing.js";

/**
 * Most names read from one folder. Enough to count a full Downloads
 * folder meaningfully, small enough that a folder of a million files
 * costs a fraction of a second.
 */
export const FOLDER_LISTING_CAP = 1000;

/**
 * The names at the top of `dir`, and nothing else (ATO-4566): no file is
 * opened, no subfolder is entered, symlinks are not followed, and reading
 * stops at `cap` entries. A folder that cannot be read lists as empty,
 * which the builder answers with the generic suggestions.
 */
export async function listFolderNames(
  dir: string,
  cap: number = FOLDER_LISTING_CAP,
): Promise<FolderListing> {
  const entries: FolderEntry[] = [];
  let handle;
  try {
    handle = await opendir(dir);
  } catch {
    return { entries, truncated: false };
  }
  let truncated = false;
  try {
    for await (const dirent of handle) {
      if (entries.length >= cap) {
        truncated = true;
        break;
      }
      entries.push({ name: dirent.name, kind: dirent.isDirectory() ? "dir" : "file" });
    }
  } catch {
    // A folder that vanished or stopped being readable mid-walk: keep what was read.
  }
  // Breaking out of `for await` closes the handle; closing it again throws.
  return { entries, truncated };
}
