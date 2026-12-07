import { describe, expect, it } from "vitest";

import { engineRunsModel } from "./engine-model-gate.js";
import { getLocalModelDef, LOCAL_MODELS_CATALOG } from "./models-catalog.js";
import { QWEN4_LIGHT_QUANT_MODELS } from "./qwen4-light-quants.js";

const NGRAM_TABLE_BYTES = 11_520_258_240;
// Hugging Face byte counts of the first part, unsloth/Qwen4-35B-A3B-GGUF, 07.12.2026.
const WEIGHTS_BYTES: Record<string, number> = {
  "qwen-4-35b-a3b-iq2-xxs": 11_876_524_128,
  "qwen-4-35b-a3b-q2-k-xl": 16_161_538_144,
  "qwen-4-35b-a3b-q3-k-xl": 19_360_743_520,
};

describe("light Qwen 4 quants (ATO-4589)", () => {
  it("adds three entries to the catalog, right after the main Qwen 4 entry", () => {
    const ids = LOCAL_MODELS_CATALOG.map((m) => m.id);
    const main = ids.indexOf("qwen-4-35b-a3b");
    expect(ids.slice(main + 1, main + 4)).toEqual(Object.keys(WEIGHTS_BYTES));
  });

  it("takes both parts of each quant from that quant's folder in unsloth's repo", () => {
    for (const def of QWEN4_LIGHT_QUANT_MODELS) {
      const quant = def.name.split(" ")[3]!;
      const folder = `https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/${quant}/`;
      expect(def.filename, def.id).toBe(`Qwen4-35B-A3B-${quant}-00001-of-00002.gguf`);
      expect(def.huggingFaceUrl, def.id).toBe(`${folder}${def.filename}`);
      expect(def.extraParts, def.id).toEqual([
        {
          filename: `Qwen4-35B-A3B-${quant}-00002-of-00002.gguf`,
          url: `${folder}Qwen4-35B-A3B-${quant}-00002-of-00002.gguf`,
        },
      ]);
    }
  });

  it("counts the shared n-gram table in each size and gets smaller than the main entry", () => {
    const main = getLocalModelDef("qwen-4-35b-a3b");
    for (const def of QWEN4_LIGHT_QUANT_MODELS) {
      const bytes = WEIGHTS_BYTES[def.id]! + NGRAM_TABLE_BYTES;
      expect(def.fileSizeGb, def.id).toBeCloseTo(bytes / 1e9, 2);
      expect(def.sizeLabel, def.id).toBe(`${(bytes / 1e9).toFixed(1)} GB`);
      expect(def.fileSizeGb, def.id).toBeLessThan(main.fileSizeGb);
      expect(def.minRamGb, def.id).toBeGreaterThan(def.fileSizeGb);
      expect(def.recommendedRamGb, def.id).toBeGreaterThan(def.minRamGb);
      expect(def.description, def.id).toContain(`with ${def.recommendedRamGb} GB RAM`);
    }
  });

  it("is gated like the main entry: hidden on today's engine, offered from b12969", () => {
    for (const def of QWEN4_LIGHT_QUANT_MODELS) {
      expect(def.minEngineBuild, def.id).toBe(12969);
      expect(engineRunsModel(def, "b10298-2.1.0"), def.id).toBe(false);
      expect(engineRunsModel(def, "b12977-3.0.0"), def.id).toBe(true);
    }
  });

  it("is text only, unranked, with the main entry's sampling and window", () => {
    const main = getLocalModelDef("qwen-4-35b-a3b");
    for (const def of QWEN4_LIGHT_QUANT_MODELS) {
      expect(def.supportsVision, def.id).toBe(false);
      expect(def.recommendRank, def.id).toBeUndefined();
      expect(def.spotlight, def.id).toBeUndefined();
      expect(def.sampling, def.id).toBe(main.sampling);
      expect(def.maxContextLength, def.id).toBe(main.maxContextLength);
      expect(def.family, def.id).toBe("qwen");
    }
  });
});
