import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeSyntheticGguf } from "./gguf-metadata.fixtures.js";
import { readGgufMetadataSync } from "./gguf-metadata.js";
import { readGgufQuantFacts } from "./gguf-quant-facts.js";

/**
 * ATO-4601: `general.file_type` comes after the tokenizer, which on a big
 * vocabulary is past the launch's 8 MiB header budget (byte 11,070,606 in
 * Ternary-Bonsai-2.5-27B-Q2_0.gguf). `prism.hadamard.version` marks weights
 * that need the b11556 activation runtime.
 */
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gguf-quant-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function write(name: string, buf: Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, buf);
  return path;
}

describe("readGgufQuantFacts", () => {
  it("reads the file type and the Hadamard marker of a small header", () => {
    const plain = write("a.gguf", encodeSyntheticGguf({ "general.architecture": "qwen35", "general.file_type": 41 }));
    expect(readGgufQuantFacts(plain)).toEqual({ fileType: 41, hadamard: false });
    const rotated = write("b.gguf", encodeSyntheticGguf({
      "general.architecture": "qwen35",
      "prism.hadamard.version": 1,
      "prism.hadamard.block_size": 128,
      "general.file_type": 41,
    }));
    expect(readGgufQuantFacts(rotated)).toEqual({ fileType: 41, hadamard: true });
  });

  it("reaches a file type that sits after a tokenizer bigger than 8 MiB", () => {
    // ~300k tokens of 32 bytes: about 12 MB of strings before the key.
    const tokens = Array.from({ length: 300_000 }, (_, i) => `tok${String(i).padStart(29, "0")}`);
    const path = write("big.gguf", encodeSyntheticGguf({
      "general.architecture": "qwen35",
      "prism.hadamard.version": 1,
      "tokenizer.ggml.tokens": tokens,
      "general.quantization_version": 2,
      "general.file_type": 41,
    }));
    // The launch's own read stops short of it...
    expect(readGgufMetadataSync(path).keys["general.file_type"]).toBeUndefined();
    // ...this one does not.
    expect(readGgufQuantFacts(path)).toEqual({ fileType: 41, hadamard: true });
  });

  it("is null for a file that is not GGUF and a missing file; no file type reads as null", () => {
    expect(readGgufQuantFacts(write("n.gguf", encodeSyntheticGguf({ "general.architecture": "llama" }))))
      .toEqual({ fileType: null, hadamard: false });
    expect(readGgufQuantFacts(write("x.gguf", Buffer.from("PK\u0003\u0004 not a gguf")))).toBeNull();
    expect(readGgufQuantFacts(join(dir, "gone.gguf"))).toBeNull();
  });
});
