import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { StatDevice } from "./folder-mount.js";
import { FolderMountGuard } from "./folder-mount-guard.js";

/**
 * ATO-3972: the stored mount point reads as a plain directory. Only a
 * folder that still holds the indexed files (give or take one deleted
 * since the last walk, review round 1) is treated as data that moved; an old partial copy under the mountpoint, or a mount point the
 * system is configured to mount, keeps the folder unavailable.
 */

let root: string;
let drive: string;
let db: Database.Database;
const state = { mounted: true };
const dev: StatDevice = async (path) => (state.mounted && (path === drive || path.startsWith(drive + sep)) ? 2 : 1);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "atomic-mount-guard-")));
  drive = join(root, "drive");
  mkdirSync(drive);
  db = new Database(":memory:");
  db.exec(`CREATE TABLE folders (path TEXT PRIMARY KEY, mount_point TEXT);
           CREATE TABLE files (id INTEGER PRIMARY KEY, folder TEXT, path TEXT)`);
  db.prepare(`INSERT INTO folders (path) VALUES (?)`).run(drive);
  for (let i = 1; i <= 8; i += 1) {
    const path = join(drive, `f${i}.md`);
    writeFileSync(path, `file ${i}`);
    db.prepare(`INSERT INTO files (id, folder, path) VALUES (?, ?, ?)`).run(i, drive, path);
  }
  state.mounted = true;
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function guard(configured: ReadonlySet<string> = new Set()): FolderMountGuard {
  return new FolderMountGuard(db, dev, async () => configured);
}

describe("FolderMountGuard (ATO-3972)", () => {
  it("keeps the folder unavailable when an old copy under the mountpoint holds only the oldest files", async () => {
    const g = guard();
    expect(await g.unmounted(drive)).toBe(false);
    state.mounted = false;
    for (const i of [6, 7, 8]) rmSync(join(drive, `f${i}.md`));
    expect(await g.unmounted(drive)).toBe(true);
    // Still unavailable on the next pass: the mount point was not re-derived.
    expect(await g.unmounted(drive)).toBe(true);
  });

  it("one indexed file deleted since the last walk does not freeze the folder as drive out", async () => {
    const g = guard();
    await g.unmounted(drive);
    state.mounted = false;
    rmSync(join(drive, "f4.md"));
    expect(await g.unmounted(drive)).toBe(false);
    // The mount point was re-derived: later passes walk the folder.
    expect(await g.unmounted(drive)).toBe(false);
  });

  it("re-derives a 3-file folder with one file gone, and keeps one with two gone unavailable", async () => {
    db.exec(`DELETE FROM files WHERE id > 3`);
    const g = guard();
    await g.unmounted(drive);
    state.mounted = false;
    rmSync(join(drive, "f3.md"));
    rmSync(join(drive, "f2.md"));
    expect(await g.unmounted(drive)).toBe(true);
    writeFileSync(join(drive, "f2.md"), "file 2");
    expect(await g.unmounted(drive)).toBe(false);
  });

  it("keeps the folder unavailable when none of the indexed files is there", async () => {
    db.exec(`DELETE FROM files WHERE id > 1`);
    const g = guard();
    await g.unmounted(drive);
    state.mounted = false;
    rmSync(join(drive, "f1.md"));
    expect(await g.unmounted(drive)).toBe(true);
  });

  it("treats a folder that still holds every indexed file as moved for good", async () => {
    const g = guard();
    await g.unmounted(drive);
    state.mounted = false;
    expect(await g.unmounted(drive)).toBe(false);
  });

  it("never treats a mount point listed in fstab as moved, even with every file present", async () => {
    const g = guard(new Set([drive]));
    await g.unmounted(drive);
    state.mounted = false;
    expect(await g.unmounted(drive)).toBe(true);
  });
});
