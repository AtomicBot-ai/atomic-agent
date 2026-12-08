import { describe, expect, it } from "vitest";
import { quantWarning, quantWarningForModelFile } from "./quant-engine-gate.js";

/**
 * ATO-4601: Hadamard-rotated weights (`prism.hadamard.version` in the
 * header, Ternary-Bonsai's Q2_0) on an engine older than llama.cpp b11556
 * load and answer with nonsense, so they are warned about first. Plain Q2_0
 * runs on the bundled b10298 engine and gets no warning.
 */
const OLD = "b10298-2.1.0";
const OLD_CORE = "Atomic Core 0.24.14 · b10298-2.1.0";
const NEW = "b12969-3.0.0";
const rotated = (fileType: number | null) => ({ fileType, hadamard: true });
const plain = (fileType: number | null) => ({ fileType, hadamard: false });

describe("quantWarning", () => {
  it("warns about Hadamard-rotated Q2_0 on an engine older than b11556, plain and under Core", () => {
    for (const tag of [OLD, OLD_CORE]) {
      const text = quantWarning("Ternary Bonsai 27B", rotated(41), tag);
      // The desktop parses these first words (desktop/main/quant-warning.ts).
      expect(text).toMatch(/^Ternary Bonsai 27B is quantized as Q2_0, which needs an engine based on llama\.cpp b11556 or newer/);
      expect(text).toContain(`the installed engine is ${tag}`);
      expect(text).toContain("Update Atomic Agent (atomic-agent update)");
    }
  });

  it("says nothing about plain Q2_0 on b10298: the fork runs that quant type", () => {
    expect(quantWarning("m", plain(41), OLD)).toBeNull();
    expect(quantWarning("m", plain(41), OLD_CORE)).toBeNull();
  });

  it("warns about rotated weights whatever the file type, with the type named", () => {
    expect(quantWarning("m", rotated(15), OLD)).toMatch(/^m is quantized as Q4_K_M, which needs an engine based on llama\.cpp b11556 or newer/);
    expect(quantWarning("m", rotated(null), OLD)).toMatch(/^m is quantized as unlabelled, which needs/);
    expect(quantWarning("m", rotated(142), OLD)).toMatch(/^m is quantized as type_142, which needs/);
  });

  it("says nothing about rotated weights once the engine is new enough", () => {
    expect(quantWarning("m", rotated(41), NEW)).toBeNull();
    expect(quantWarning("m", rotated(41), "b11556-2.2.0")).toBeNull();
  });

  it("treats an engine tag with no build as too old for rotated weights, like the catalog does", () => {
    expect(quantWarning("m", rotated(41), "dev-latest")).not.toBeNull();
  });

  it("says nothing for a plain type every build runs, a guessed type, no facts or no engine", () => {
    expect(quantWarning("m", plain(15), OLD)).toBeNull();
    expect(quantWarning("m", plain(1024), OLD)).toBeNull();
    expect(quantWarning("m", plain(null), OLD)).toBeNull();
    expect(quantWarning("m", null, OLD)).toBeNull();
    expect(quantWarning("m", rotated(41), null)).toBeNull();
    expect(quantWarning("m", rotated(41), undefined)).toBeNull();
  });

  it("warns about a file type the b10298 engine does not define, and only on that build", () => {
    // PrismML's PQ2_0 file says file type 141 (read from the published file).
    expect(quantWarning("m", plain(141), OLD)).toContain("file type 141");
    expect(quantWarning("m", plain(5), OLD)).toContain("file type 5"); // removed Q4_2
    expect(quantWarning("m", plain(46), OLD)).toBeNull(); // the fork's own Q6_CR
    expect(quantWarning("m", plain(141), NEW)).toBeNull();
  });
});

describe("quantWarningForModelFile", () => {
  it("reads the facts from the header", () => {
    expect(quantWarningForModelFile("m", "/models/m.gguf", OLD, () => rotated(41))).toContain("Q2_0");
    expect(quantWarningForModelFile("m", "/models/m.gguf", OLD, () => plain(41))).toBeNull();
    expect(quantWarningForModelFile("m", "/models/m.gguf", OLD, () => null)).toBeNull();
  });

  it("does not read the file without an engine, and never throws", () => {
    let read = 0;
    expect(quantWarningForModelFile("m", "/m.gguf", undefined, () => { read += 1; return rotated(41); })).toBeNull();
    expect(read).toBe(0);
    expect(quantWarningForModelFile("m", "/m.gguf", OLD, () => { throw new Error("EIO"); })).toBeNull();
  });
});
