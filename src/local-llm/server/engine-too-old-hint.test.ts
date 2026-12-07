import { describe, expect, it } from "vitest";
import { ENGINE_TOO_OLD_SENTENCE, withEngineTooOldHint, withEngineTooOldHintFor } from "./engine-too-old-hint.js";

/** ATO-4601: a model newer than the engine is named as that, not as a raw start error. */
const LAUNCH = "[atomic-agent] launch: model qwen4-35b (qwen35, 40 layers, trained context 262144)\n";
const QWEN4 = "llama_model_load: error loading model: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\n";

describe("withEngineTooOldHint", () => {
  it("puts the sentence in front for an unknown pre-tokenizer", () => {
    expect(withEngineTooOldHint("start failed", LAUNCH + QWEN4)).toBe(`${ENGINE_TOO_OLD_SENTENCE} start failed`);
  });

  it("does the same for an unknown architecture", () => {
    expect(withEngineTooOldHint("x", LAUNCH + "unknown model architecture: 'qwen4exp'\n")).toBe(`${ENGINE_TOO_OLD_SENTENCE} x`);
  });

  it("leaves another failure alone", () => {
    expect(withEngineTooOldHint("x", LAUNCH + "cudaMalloc failed: out of memory\n")).toBe("x");
    expect(withEngineTooOldHint("x", "")).toBe("x");
  });

  it("never adds it twice", () => {
    const once = withEngineTooOldHint("x", LAUNCH + QWEN4);
    expect(withEngineTooOldHint(once, LAUNCH + QWEN4)).toBe(once);
  });

  it("reads only the current run: an earlier run's line does not count", () => {
    expect(withEngineTooOldHint("x", LAUNCH + QWEN4 + "[atomic-agent] launch: model gemma\n")).toBe("x");
  });
});

describe("withEngineTooOldHintFor", () => {
  const T0 = Date.UTC(2026, 11, 7, 12, 0, 0, 500);
  const attempt = { modelId: "qwen4-35b", startedAt: T0 };
  const log = (text: string, mtimeMs = T0 + 2_000) => () => ({ text, mtimeMs });

  it("adds the sentence when this start wrote the log for this model", () => {
    expect(withEngineTooOldHintFor("Core: load failed", "/d", attempt, log(LAUNCH + QWEN4))).toBe(`${ENGINE_TOO_OLD_SENTENCE} Core: load failed`);
  });

  it("leaves another failure of this start alone", () => {
    expect(withEngineTooOldHintFor("x", "/d", attempt, log(LAUNCH + "cudaMalloc failed: out of memory\n"))).toBe("x");
  });

  // Review round 1: Qwen 4 failed, then model B failed before it launched
  // anything ("not downloaded"); the log's last run is Qwen 4's.
  it("never puts it on another model's pre-launch failure", () => {
    const b = { modelId: "gemma-4-12b", startedAt: T0 + 60_000 };
    expect(withEngineTooOldHintFor("model gemma-4-12b not downloaded", "/d", b, log(LAUNCH + QWEN4, T0 + 2_000)))
      .toBe("model gemma-4-12b not downloaded");
    // Even with a fresh mtime, the run is not B's.
    expect(withEngineTooOldHintFor("x", "/d", b, log(LAUNCH + QWEN4, T0 + 70_000))).toBe("x");
  });

  it("never puts it on the same model's later pre-launch failure (the log is older than the attempt)", () => {
    const later = { modelId: "qwen4-35b", startedAt: T0 + 60_000 };
    expect(withEngineTooOldHintFor("already running at pid 7", "/d", later, log(LAUNCH + QWEN4, T0 + 2_000))).toBe("already running at pid 7");
  });

  it("does not mistake a longer model id for this one", () => {
    expect(withEngineTooOldHintFor("x", "/d", { modelId: "qwen4", startedAt: T0 }, log(LAUNCH + QWEN4))).toBe("x");
  });

  it("allows a coarse (whole-second) mtime written in the attempt's first second", () => {
    expect(withEngineTooOldHintFor("x", "/d", attempt, log(LAUNCH + QWEN4, T0 - 500))).toBe(`${ENGINE_TOO_OLD_SENTENCE} x`);
  });

  it("never throws when the log cannot be read", () => {
    expect(withEngineTooOldHintFor("x", "/d", attempt, () => { throw new Error("ENOENT"); })).toBe("x");
    expect(withEngineTooOldHintFor("x", "/d", attempt, () => null)).toBe("x");
  });
});
