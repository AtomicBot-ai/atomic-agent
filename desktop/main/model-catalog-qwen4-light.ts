/**
 * ATO-4589. The vendored rows for the smaller Qwen4-35B-A3B quants.
 *
 * SOURCE OF TRUTH: `src/local-llm/catalog/qwen4-light-quants.ts`, spread into
 * `LOCAL_MODELS_CATALOG` right after `qwen-4-35b-a3b`. Copied verbatim, like
 * every row of `model-catalog.ts`; `test/model-catalog-drift.test.mjs`
 * compares them field for field. Kept in their own file so the vendored
 * table stays under the 300-line limit.
 */

import type { CuratedModelMeta } from "./model-catalog-meta.js";

export const QWEN4_LIGHT_QUANT_META: readonly CuratedModelMeta[] = [
  {
    id: "qwen-4-35b-a3b-iq2-xxs",
    moe: true,
    purpose: "coding",
    name: "Qwen 4 35B-A3B UD-IQ2_XXS GGUF",
    description: "Smallest Qwen 4, 2-bit, text only, 8 GB GPU with 32 GB RAM",
    minRamGb: 26,
    recommendedRamGb: 32,
    sizeGb: 23.4,
    filename: "Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf",
    contextLabel: "1M",
    vision: false,
    tag: "New",
  },
  {
    id: "qwen-4-35b-a3b-q2-k-xl",
    moe: true,
    purpose: "coding",
    name: "Qwen 4 35B-A3B UD-Q2_K_XL GGUF",
    description: "Qwen 4, 2-bit, text only, 16 GB GPU with 40 GB RAM",
    minRamGb: 32,
    recommendedRamGb: 40,
    sizeGb: 27.68,
    filename: "Qwen4-35B-A3B-UD-Q2_K_XL-00001-of-00002.gguf",
    contextLabel: "1M",
    vision: false,
    tag: "New",
  },
  {
    id: "qwen-4-35b-a3b-q3-k-xl",
    moe: true,
    purpose: "coding",
    name: "Qwen 4 35B-A3B UD-Q3_K_XL GGUF",
    description: "Qwen 4, 3-bit, text only, 24 GB GPU with 48 GB RAM",
    minRamGb: 34,
    recommendedRamGb: 48,
    sizeGb: 30.88,
    filename: "Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf",
    contextLabel: "1M",
    vision: false,
    tag: "New",
  },
];
