import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileIndex } from "./file-index.js";
import type { StatDevice } from "./folder-mount.js";

/**
 * ATO-2477: an unmounted drive whose mountpoint holds a stray file walks
 * as non-empty; the emptied-folder guard (ATO-1648) let the rest of its
 * index be dropped. The device check keeps it and marks the folder
 * unavailable. The devices are faked: `docs` is its own volume while
 * `mounted` is true.
 */

let root: string;
let docs: string;
let index: FileIndex | null = null;
const state = { mounted: true };
const dev: StatDevice = async (path) =>
  state.mounted && (path === docs || path.startsWith(docs + sep)) ? 2 : 1;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "atomic-file-index-mount-")));
  docs = join(root, "docs");
  mkdirSync(docs);
  mkdirSync(join(root, "home"));
  writeFileSync(join(docs, "a.md"), "# A\nThe lease termination date is in March.");
  writeFileSync(join(docs, "b.md"), "# B\nRent is due on the first.");
  writeFileSync(join(docs, "c.md"), "# C\nDeposit is two months.");
  state.mounted = true;
});

afterEach(async () => {
  await index?.close();
  index = null;
  rmSync(root, { recursive: true, force: true });
});

function open(): FileIndex {
  index = new FileIndex({
    dbFile: join(root, "state", "files-index.sqlite"),
    validation: { systemDirs: [], home: join(root, "home") },
    statDevice: dev,
  });
  return index;
}

describe("FileIndex with an unmounted drive (ATO-2477)", () => {
  it("keeps the index and marks the folder unavailable when a stray file sits under the mountpoint", async () => {
    const fileIndex = open();
    await fileIndex.addFolder(docs);
    await fileIndex.idle();
    expect(fileIndex.status()).toMatchObject({ found: 3, indexed: 3 });
    expect(fileIndex.listFolders()[0]?.unavailable).toBeUndefined();

    // Unmounted, with one stray file on the disk underneath.
    state.mounted = false;
    rmSync(join(docs, "b.md"));
    rmSync(join(docs, "c.md"));
    writeFileSync(join(docs, "stray.md"), "# Stray\nwritten while the drive was out");
    fileIndex.start();
    await fileIndex.idle();

    expect(fileIndex.status()).toMatchObject({ found: 3, indexed: 3 });
    expect(fileIndex.status().lastError).toMatchObject({ path: docs, message: "folder's drive is not mounted; kept its index" });
    expect(fileIndex.listFolders()[0]?.unavailable).toBe(true);

    // Mounted again: the folder walks normally and the flag goes.
    state.mounted = true;
    fileIndex.start();
    await fileIndex.idle();
    expect(fileIndex.listFolders()[0]?.unavailable).toBeUndefined();
    expect(fileIndex.status().found).toBe(2);
  });

  it("walks a folder whose path stopped being a separate volume for good, once its known files read fine", async () => {
    const fileIndex = open();
    await fileIndex.addFolder(docs);
    await fileIndex.idle();
    expect(fileIndex.status()).toMatchObject({ found: 3, indexed: 3 });

    // The data now lives on the system disk at the same path: never a
    // mount point again, every known file still there, plus a new one.
    state.mounted = false;
    writeFileSync(join(docs, "d.md"), "# D\nThe new file after the move.");
    fileIndex.start();
    await fileIndex.idle();

    expect(fileIndex.listFolders()[0]?.unavailable).toBeUndefined();
    expect(fileIndex.status()).toMatchObject({ found: 4, indexed: 4 });

    // The next pass stays available too: nothing stale is stored.
    fileIndex.start();
    await fileIndex.idle();
    expect(fileIndex.listFolders()[0]?.unavailable).toBeUndefined();
    expect(fileIndex.status().lastError).toBeUndefined();
  });

  // ATO-3972: the five oldest files were all an old copy under the
  // mountpoint needed to pass the previous sample.
  it("keeps the index when an old partial copy under the mountpoint holds only the oldest files", async () => {
    const fileIndex = open();
    await fileIndex.addFolder(docs);
    await fileIndex.idle();
    // Two later passes, so d/e and then f/g/h get the newest ids.
    for (const batch of [["d.md", "e.md"], ["f.md", "g.md", "h.md"]]) {
      for (const name of batch) writeFileSync(join(docs, name), `# ${name}\nmore text`);
      fileIndex.start();
      await fileIndex.idle();
    }
    expect(fileIndex.status()).toMatchObject({ found: 8, indexed: 8 });

    // Unmounted; what is left under the mountpoint is a copy made before
    // the three newest files existed.
    state.mounted = false;
    for (const name of ["f.md", "g.md", "h.md"]) rmSync(join(docs, name));
    fileIndex.start();
    await fileIndex.idle();

    expect(fileIndex.status()).toMatchObject({ found: 8, indexed: 8 });
    expect(fileIndex.listFolders()[0]?.unavailable).toBe(true);
  });
});
