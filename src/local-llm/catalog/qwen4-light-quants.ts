/**
 * ATO-4589. Smaller quants of Qwen4-35B-A3B than the UD-Q4_K_XL entry in
 * `models-catalog.ts`, for machines that cannot hold 36 GB.
 *
 * All from unsloth/Qwen4-35B-A3B-GGUF. Every quant is two parts: the
 * weights, and an n-gram embedding table that is the same file for each
 * quant (11,520,258,240 bytes). The engine keeps that table in memory
 * whole, so on an 8 or 16 GB GPU the model runs with its experts in
 * system RAM (`--n-cpu-moe`, `moe-split-fit.ts`), which is why the RAM
 * figures below count both parts. Sizes are the Hugging Face byte counts
 * read 07.12.2026. RAM figures follow the main entry (36.24 GB → 40/48):
 * the minimum about 1.1× the download, the recommendation the next
 * common size above 1.3×.
 *
 * Like the main entry: text only, unranked (offered, never
 * auto-recommended), and gated on an engine based on llama.cpp b12969,
 * the build that added the qwen4exp architecture.
 */

import { QWEN_SAMPLING } from "./catalog-sampling.js";
import type { LocalModelDef } from "./models-catalog.js";

const REPO = "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main";
const NGRAM_TABLE_BYTES = 11_520_258_240;

interface LightQuant {
  id: LocalModelDef["id"];
  quant: string;
  weightsBytes: number;
  description: string;
  minRamGb: number;
  recommendedRamGb: number;
}

const LIGHT_QUANTS: readonly LightQuant[] = [
  {
    id: "qwen-4-35b-a3b-iq2-xxs",
    quant: "UD-IQ2_XXS",
    weightsBytes: 11_876_524_128,
    description: "Smallest Qwen 4, 2-bit, text only, 8 GB GPU with 32 GB RAM",
    minRamGb: 26,
    recommendedRamGb: 32,
  },
  {
    id: "qwen-4-35b-a3b-q2-k-xl",
    quant: "UD-Q2_K_XL",
    weightsBytes: 16_161_538_144,
    description: "Qwen 4, 2-bit, text only, 16 GB GPU with 40 GB RAM",
    minRamGb: 32,
    recommendedRamGb: 40,
  },
  {
    id: "qwen-4-35b-a3b-q3-k-xl",
    quant: "UD-Q3_K_XL",
    weightsBytes: 19_360_743_520,
    description: "Qwen 4, 3-bit, text only, 24 GB GPU with 48 GB RAM",
    minRamGb: 34,
    recommendedRamGb: 48,
  },
];

function toDef(q: LightQuant): LocalModelDef {
  const part = (n: 1 | 2): string => `Qwen4-35B-A3B-${q.quant}-0000${n}-of-00002.gguf`;
  const totalGb = (q.weightsBytes + NGRAM_TABLE_BYTES) / 1e9;
  return {
    id: q.id,
    name: `Qwen 4 35B-A3B ${q.quant} GGUF`,
    filename: part(1),
    huggingFaceUrl: `${REPO}/${q.quant}/${part(1)}`,
    extraParts: [{ filename: part(2), url: `${REPO}/${q.quant}/${part(2)}` }],
    fileSizeGb: Math.round(totalGb * 100) / 100,
    sizeLabel: `${totalGb.toFixed(1)} GB`,
    description: q.description,
    maxContextLength: 1_048_576,
    contextLabel: "1M",
    minRamGb: q.minRamGb,
    recommendedRamGb: q.recommendedRamGb,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    tag: "New",
    supportsVision: false,
    minEngineBuild: 12969,
  };
}

/** The light Qwen 4 entries, smallest first. */
export const QWEN4_LIGHT_QUANT_MODELS: readonly LocalModelDef[] = LIGHT_QUANTS.map(toDef);
