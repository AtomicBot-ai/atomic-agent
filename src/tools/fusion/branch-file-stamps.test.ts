import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRANCH_MERGE_DIR, stampTree, touchedPaths } from "./branch-file-stamps.js";

describe("branch file stamps", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "atomic-branch-stamps-"));
    await writeFile(join(dir, "a.txt"), "a\n");
    await writeFile(join(dir, "b.txt"), "b\n");
    await mkdir(join(dir, "node_modules"), { recursive: true });
    await writeFile(join(dir, "node_modules", "x.js"), "x\n");
    await mkdir(join(dir, BRANCH_MERGE_DIR), { recursive: true });
    await writeFile(join(dir, BRANCH_MERGE_DIR, "side.txt"), "s\n");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("stamps regular files and skips copy exclusions and the merge folder", async () => {
    expect([...(await stampTree(dir)).keys()].sort()).toEqual(["a.txt", "b.txt"]);
  });

  it("reports added, changed and removed files against the manifest", async () => {
    const manifest = await stampTree(dir);
    await writeFile(join(dir, "a.txt"), "changed\n");
    await rm(join(dir, "b.txt"));
    await writeFile(join(dir, "c.txt"), "c\n");
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, "a.txt"), later, later);
    expect(await touchedPaths({ dir, manifest })).toEqual(["a.txt", "b.txt", "c.txt"]);
  });
});
