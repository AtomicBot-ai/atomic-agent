import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readStarterUpgradeMemory, starterUpgradeMemoryPath, writeStarterUpgradeMemory } from "./starter-upgrade-store.js";

describe("starter upgrade memory (ATO-4567)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "starter-upgrade-store-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads nothing said when the file is missing or broken", () => {
    const path = starterUpgradeMemoryPath(dir);
    expect(readStarterUpgradeMemory(path)).toEqual({ declinedId: null, downloadingId: null });
    writeFileSync(path, "{not json");
    expect(readStarterUpgradeMemory(path)).toEqual({ declinedId: null, downloadingId: null });
  });

  it("merges each write into what was there", () => {
    const path = starterUpgradeMemoryPath(dir);
    writeStarterUpgradeMemory(path, { declinedId: "gemma-4-26b-a4b" });
    writeStarterUpgradeMemory(path, { downloadingId: "qwen-3.5-9b" });
    expect(readStarterUpgradeMemory(path)).toEqual({ declinedId: "gemma-4-26b-a4b", downloadingId: "qwen-3.5-9b" });
    writeStarterUpgradeMemory(path, { downloadingId: null });
    expect(readStarterUpgradeMemory(path).downloadingId).toBeNull();
  });
});
