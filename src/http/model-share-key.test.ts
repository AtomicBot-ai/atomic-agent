import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { serveApiKeyPath } from "../cli/serve-api-key.js";
import {
  ensureModelShareKey,
  MODEL_SHARE_KEY_FILE,
  modelShareKeyPath,
  readModelShareKey,
  replaceShareKey,
  rotateModelShareKey,
  rotateModelShareKeyAsync,
} from "./model-share-key.js";

/** ATO-2336: the share key is its own owner-only file, apart from serve's key. */
let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "model-share-key-"));
});

afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe("model share key", () => {
  it("is absent until made, then the same key on every read", () => {
    expect(readModelShareKey(stateDir)).toBeNull();
    const key = ensureModelShareKey(stateDir);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(ensureModelShareKey(stateDir)).toBe(key);
    expect(readModelShareKey(stateDir)).toBe(key);
  });

  it("lives in its own file, not the serve API key's", () => {
    expect(modelShareKeyPath(stateDir)).toBe(join(stateDir, MODEL_SHARE_KEY_FILE));
    expect(modelShareKeyPath(stateDir)).not.toBe(serveApiKeyPath(stateDir));
  });

  it.skipIf(process.platform === "win32")("is readable by its owner only", () => {
    ensureModelShareKey(stateDir);
    expect(statSync(modelShareKeyPath(stateDir)).mode & 0o777).toBe(0o600);
  });

  it("rotates to a new key that replaces the old one", () => {
    const before = ensureModelShareKey(stateDir);
    const after = rotateModelShareKey(stateDir);
    expect(after).toMatch(/^[0-9a-f]{64}$/);
    expect(after).not.toBe(before);
    expect(readModelShareKey(stateDir)).toBe(after);
    if (process.platform !== "win32") {
      expect(statSync(modelShareKeyPath(stateDir)).mode & 0o777).toBe(0o600);
    }
  });

  it("leaves the old key alone after disconnect", async () => {
    const old = ensureModelShareKey(stateDir);
    expect(await rotateModelShareKeyAsync(stateDir, () => false)).toBeNull();
    expect(readModelShareKey(stateDir) === old).toBe(true);
  });

  it("rotates into a state dir that has no key yet", () => {
    const key = rotateModelShareKey(stateDir);
    expect(key).not.toBeNull();
    expect(readModelShareKey(stateDir)).toBe(key);
  });
});

describe("share key replacement", () => {
  it("uses the same private file after a Windows sharing violation", () => {
    const moves: string[][] = [];
    const waits = [...replaceShareKey("private", "key", (from, to) => {
      moves.push([String(from), String(to)]);
      if (moves.length < 3) throw Object.assign(new Error(), { code: "EBUSY" });
    }, "win32")];
    expect(waits).toEqual([25, 50]);
    expect(moves).toEqual(Array(3).fill(["private", "key"]));
  });

  it("can finish an HTTP rotation after three seconds of Windows contention", () => {
    let elapsed = 0;
    for (const delay of replaceShareKey("private", "key", () => {
      if (elapsed < 3300) throw Object.assign(new Error(), { code: "EPERM" });
    }, "win32", true)) elapsed += delay;
    expect(elapsed).toBe(4425);
  });

  it("bounds the asynchronous Windows retry budget and preserves permanent errors", () => {
    for (const [platform, code, limit] of [
      ["win32", "EACCES", 6675], ["win32", "EIO", 0], ["linux", "EBUSY", 0],
    ] as const) {
      let elapsed = 0;
      const err = Object.assign(new Error(code), { code });
      expect(() => {
        for (const delay of replaceShareKey("private", "key", () => {
          throw err;
        }, platform, true)) elapsed += delay;
      }).toThrow(err);
      expect(elapsed).toBe(limit);
    }
  });

  it.each([
    ["win32", "EACCES", 9],
    ["win32", "ENOSPC", 1],
    ["linux", "EPERM", 1],
  ] as const)("bounds failures on %s for %s", (os, code, limit) => {
    let count = 0;
    const err = Object.assign(new Error(code), { code });
    expect(() => [...replaceShareKey("private", "key", () => {
      count++;
      throw err;
    }, os)]).toThrow(err);
    expect(count).toBe(limit);
  });
});
