import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeSyntheticGguf } from "./gguf-metadata.fixtures.js";
import { readGgufMetadataSync } from "./gguf-metadata.js";
import { readGgufFileType } from "./gguf-file-type.js";

/**
 * ATO-4601: `general.file_type` comes after the tokenizer, which on a big
 * vocabulary is past the launch's 8 MiB header budget (byte 11,070,606 in
 * Ternary-Bonsai-2.5-27B-Q2_0.gguf).
 */
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gguf-ftype-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function write(name: string, buf: Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, buf);
  return path;
}

describe("readGgufFileType", () => {
  it("reads the file type of a small header", () => {
    const path = write("a.gguf", encodeSyntheticGguf({ "general.architecture": "qwen35", "general.file_type": 41 }));
    expect(readGgufFileType(path)).toBe(41);
  });

  it("reaches a file type that sits after a tokenizer bigger than 8 MiB", () => {
    // ~300k tokens of 32 bytes: about 12 MB of strings before the key.
    const tokens = Array.from({ length: 300_000 }, (_, i) => `tok${String(i).padStart(29, "0")}`);
    const path = write("big.gguf", encodeSyntheticGguf({
      "general.architecture": "qwen35",
      "tokenizer.ggml.tokens": tokens,
      "general.quantization_version": 2,
      "general.file_type": 41,
    }));
    // The launch's own read stops short of it...
    expect(readGgufMetadataSync(path).keys["general.file_type"]).toBeUndefined();
    // ...this one does not.
    expect(readGgufFileType(path)).toBe(41);
  });

  it("is null for a file with no file type, a file that is not GGUF and a missing file", () => {
    expect(readGgufFileType(write("n.gguf", encodeSyntheticGguf({ "general.architecture": "llama" })))).toBeNull();
    expect(readGgufFileType(write("x.gguf", Buffer.from("PK\u0003\u0004 not a gguf")))).toBeNull();
    expect(readGgufFileType(join(dir, "gone.gguf"))).toBeNull();
  });
});
