import { describe, expect, it } from "vitest";
import { ENGINE_TOO_OLD_SENTENCE, withEngineTooOldHint, withEngineTooOldHintFor } from "./engine-too-old-hint.js";

/** ATO-4601: a model newer than the engine is named as that, not as a raw start error. */
const LAUNCH = "[atomic-agent] launch: model qwen4-35b\n";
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
  it("reads the reason from the engine log under the data dir", () => {
    expect(withEngineTooOldHintFor("Core: load failed", "/d", () => "model_unsupported")).toBe(`${ENGINE_TOO_OLD_SENTENCE} Core: load failed`);
    expect(withEngineTooOldHintFor("Core: load failed", "/d", () => "out_of_memory")).toBe("Core: load failed");
  });

  it("never throws when the log cannot be read", () => {
    expect(withEngineTooOldHintFor("x", "/d", () => { throw new Error("EACCES"); })).toBe("x");
  });
});
