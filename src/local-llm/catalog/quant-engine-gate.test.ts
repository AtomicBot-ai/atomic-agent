import { describe, expect, it } from "vitest";
import { quantWarning, quantWarningForModelFile } from "./quant-engine-gate.js";

/**
 * ATO-4601: a Q2_0 file (llama_ftype 41) on an engine older than llama.cpp
 * b11556 loads and answers with nonsense, so it is warned about first.
 */
const OLD = "b10298-2.1.0";
const OLD_CORE = "Atomic Core 0.24.14 · b10298-2.1.0";
const NEW = "b12969-3.0.0";

describe("quantWarning", () => {
  it("warns about Q2_0 on an engine older than b11556, plain and under Core", () => {
    for (const tag of [OLD, OLD_CORE]) {
      const text = quantWarning("Ternary Bonsai 27B", 41, tag);
      expect(text).toContain("Ternary Bonsai 27B is quantized as Q2_0");
      expect(text).toContain("llama.cpp b11556 or newer");
      expect(text).toContain(`the installed engine is ${tag}`);
      expect(text).toContain("Update Atomic Agent (atomic-agent update)");
    }
  });

  it("says nothing once the engine is new enough", () => {
    expect(quantWarning("m", 41, NEW)).toBeNull();
    expect(quantWarning("m", 41, "b11556-2.2.0")).toBeNull();
  });

  it("treats an engine tag with no build as too old, like the catalog does", () => {
    expect(quantWarning("m", 41, "dev-latest")).not.toBeNull();
  });

  it("says nothing for a type every build runs, a guessed type, no type or no engine", () => {
    expect(quantWarning("m", 15, OLD)).toBeNull(); // Q4_K_M
    expect(quantWarning("m", 1024, OLD)).toBeNull();
    expect(quantWarning("m", null, OLD)).toBeNull();
    expect(quantWarning("m", 41, null)).toBeNull();
    expect(quantWarning("m", 41, undefined)).toBeNull();
  });

  it("warns about a file type the b10298 engine does not define, and only on that build", () => {
    // PrismML's PQ2_0 file says file type 141 (read from the published file).
    expect(quantWarning("m", 141, OLD)).toContain("file type 141");
    expect(quantWarning("m", 5, OLD)).toContain("file type 5"); // removed Q4_2
    expect(quantWarning("m", 46, OLD)).toBeNull(); // the fork's own Q6_CR
    expect(quantWarning("m", 141, NEW)).toBeNull();
  });
});

describe("quantWarningForModelFile", () => {
  it("reads the file type from the header", () => {
    expect(quantWarningForModelFile("m", "/models/m.gguf", OLD, () => 41)).toContain("Q2_0");
    expect(quantWarningForModelFile("m", "/models/m.gguf", OLD, () => null)).toBeNull();
  });

  it("does not read the file without an engine, and never throws", () => {
    let read = 0;
    expect(quantWarningForModelFile("m", "/m.gguf", undefined, () => { read += 1; return 41; })).toBeNull();
    expect(read).toBe(0);
    expect(quantWarningForModelFile("m", "/m.gguf", OLD, () => { throw new Error("EIO"); })).toBeNull();
  });
});
