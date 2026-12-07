import { describe, expect, it } from "vitest";

import { buildKvLayout } from "../server/context-size.js";
import {
  isHybridArchitecture,
  kvLayoutSourceFromMetadata,
  parseGgufHeader,
} from "./gguf-metadata.js";
import {
  encodeSyntheticGguf,
  type SyntheticGgufValue,
} from "./gguf-metadata.fixtures.js";
import { resolveFullAttentionInterval } from "./hybrid-layer-defaults.js";

/**
 * A synthetic qwen4exp header (ATO-4590): 40 layers like Qwen4-35B-A3B,
 * linear-attention keys, and no `full_attention_interval`. The head
 * counts are placeholders; only the layer kinds are under test.
 */
function qwen4expPairs(
  extra: Record<string, SyntheticGgufValue> = {},
): Record<string, SyntheticGgufValue> {
  return {
    "general.architecture": "qwen4exp",
    "qwen4exp.block_count": 40,
    "qwen4exp.context_length": 1_048_576,
    "qwen4exp.embedding_length": 2048,
    "qwen4exp.attention.head_count": 16,
    "qwen4exp.attention.head_count_kv": 2,
    "qwen4exp.attention.key_length": 256,
    "qwen4exp.attention.value_length": 256,
    "qwen4exp.ssm.conv_kernel": 4,
    ...extra,
  };
}

function recurrentLayers(pairs: Record<string, SyntheticGgufValue>): number {
  const source = kvLayoutSourceFromMetadata(parseGgufHeader(encodeSyntheticGguf(pairs)));
  expect(source).not.toBeNull();
  return buildKvLayout(source!).layers.filter((l) => l.kind === "recurrent").length;
}

describe("resolveFullAttentionInterval (ATO-4590)", () => {
  it("keeps the header's interval when it has one", () => {
    expect(resolveFullAttentionInterval("qwen4exp", 8)).toBe(8);
    expect(resolveFullAttentionInterval("qwen35", 4)).toBe(4);
  });

  it("falls back to llama.cpp's qwen4exp default of 4, and to nothing elsewhere", () => {
    expect(resolveFullAttentionInterval("qwen4exp", null)).toBe(4);
    expect(resolveFullAttentionInterval("llama", null)).toBeNull();
  });
});

describe("qwen4exp headers in the KV sizer (ATO-4590)", () => {
  it("counts three of every four layers as recurrent when the interval key is absent", () => {
    expect(recurrentLayers(qwen4expPairs())).toBe(30);
  });

  it("reads llama.cpp's own per-layer key, attention.recurrent_layers, over any interval", () => {
    const flags = Array.from({ length: 40 }, (_, i) => i % 2 === 0);
    expect(
      recurrentLayers(
        qwen4expPairs({
          "qwen4exp.attention.recurrent_layers": flags,
          "qwen4exp.full_attention_interval": 4,
        }),
      ),
    ).toBe(20);
  });

  it("treats qwen4exp as a hybrid whose prompt cache is reused only whole", () => {
    expect(
      isHybridArchitecture(
        parseGgufHeader(
          encodeSyntheticGguf({
            "general.architecture": "qwen4exp",
            "qwen4exp.block_count": 40,
          }),
        ),
      ),
    ).toBe(true);
  });
});
