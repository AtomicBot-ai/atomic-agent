import { describe, expect, it } from "vitest";

import { snapshotForImport } from "./sqlite-snapshot.js";

describe("private import snapshot", () => {
  it("isolates retries from stale data and sidecars", async () => {
    const paths: string[] = [];
    const file = await snapshotForImport("source", "scratch", async (_, path) => {
      paths.push(path);
      if (paths.length < 3) throw Object.assign(new Error(), { code: "SQLITE_BUSY" });
    }, "win32");
    expect(new Set(paths).size).toBe(3);
    expect(file).toBe(paths[2]);
  });

  it.each([
    ["win32", "EBUSY", 3],
    ["win32", "SQLITE_CORRUPT", 1],
    ["linux", "SQLITE_BUSY", 1],
  ] as const)("bounds failures on %s for %s", async (os, code, limit) => {
    let count = 0;
    const err = Object.assign(new Error(code), { code });
    await expect(snapshotForImport("source", "scratch", async () => {
      count++;
      throw err;
    }, os)).rejects.toBe(err);
    expect(count).toBe(limit);
  });
});
