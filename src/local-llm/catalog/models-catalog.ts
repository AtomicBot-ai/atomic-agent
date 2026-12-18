/**
 * Curated GGUF catalog (Qwen + Gemma + Nemotron + Muse). URLs mirror
 * atomic-hermes desktop local LLM models; `family` replaces UI-only
 * icon fields.
 */

import {
  GEMMA_4_SAMPLING,
  MUSE_GLIMMER_SAMPLING,
  NEMOTRON_35_SAMPLING,
  QWEN_35_SMALL_SAMPLING,
  QWEN_SAMPLING,
} from "./catalog-sampling.js";
import type { LocalModelSampling } from "./model-sampling-sets.js";
import { QWEN4_LIGHT_QUANT_MODELS } from "./qwen4-light-quants.js";

export type CuratedLocalModelId =
  | "qwen-3.5-2b"
  | "qwen-3.5-4b"
  | "qwen-3.5-9b"
  | "qwen-3.5-35b"
  | "qwen-3-next-80b-a3b"
  | "qwen-3.6-27b"
  | "qwen-3.6-35b-a3b"
  | "qwen-3.8-27b"
  | "qwen-3.8-27b-uncensored"
  | "qwen-4-35b-a3b"
  | "qwen-4-35b-a3b-iq2-xxs"
  | "qwen-4-35b-a3b-q2-k-xl"
  | "qwen-4-35b-a3b-q3-k-xl"
  | "gemma-4-e4b"
  | "gemma-4-12b"
  | "gemma-4-26b-a4b"
  | "gemma-4-31b"
  | "nemotron-3.5-30b-a3b"
  | "muse-glimmer-30b";

/**
 * A chat model identifier: a curated catalog entry, or a model the
 * operator added from an arbitrary Hugging Face repo (`custom-<slug>`,
 * minted by `buildCustomModelId`). The `custom-` prefix is load-bearing
 * — it opens the id space without weakening the typed wall against
 * `EmbeddingModelId`, since no embedding id can satisfy this type.
 */
export type LocalModelId = CuratedLocalModelId | `custom-${string}`;

/**
 * Memory-v2 phase 1B. Embedding model identifiers. A separate union
 * from `LocalModelId` so the type system prevents an embedding-only
 * model from accidentally being passed as a chat-completion target
 * (and vice versa). Both run through the same `llama-server` binary
 * but on a **second daemon process** with `--embeddings` enabled —
 * `llama-server` cannot serve `/completion` and `/embedding` from the
 * same instance because `--embeddings` forces pooling-only mode.
 */
export type EmbeddingModelId =
  | "nomic-embed-text-v1.5"
  | "bge-small-en-v1.5"
  | "bge-base-en-v1.5"
  | "bge-m3"
  | "jina-embeddings-v2-base-en"
  | "embeddinggemma-2";

export interface LocalModelDef {
  id: LocalModelId;
  name: string;
  filename: string;
  huggingFaceUrl: string;
  /**
   * Absolute path of a GGUF the operator already had on disk (issue
   * #631, `local-gguf.ts`). When set, the weights are launched from this
   * path instead of `<dataDir>/models/<id>/<filename>`, are never
   * downloaded, and are never deleted by `removeModel`.
   */
  localPath?: string;
  fileSizeGb: number;
  sizeLabel: string;
  description: string;
  maxContextLength: number;
  contextLabel: string;
  minRamGb: number;
  recommendedRamGb: number;
  /**
   * GPU memory the model wants, decimal GB, when its source says
   * (ATO-27 external catalogs). Only the compatibility mark reads it.
   */
  vramGb?: number;
  /** `custom` covers every user-added model, whatever it is underneath. */
  family: "qwen" | "gemma" | "nemotron" | "muse" | "custom";
  /**
   * Jinja file under `assets/ai-models/` passed to llama-server as
   * `--chat-template-file`, overriding the template baked into the GGUF.
   *
   * **Invariant:** an override MUST preserve every reasoning marker
   * `detectModelProfile` keys on (`<think>` + `enable_thinking` for Qwen,
   * `<|channel>thought` + `<|turn>` for Gemma 4). llama-server echoes the
   * override back at `/props.chat_template`, which is the runtime's only
   * profile signal — a template without those markers demotes a thinking
   * model to `plain-instruct`, `buildGrammar` then drops the reasoning
   * prelude from the GBNF root, and the sampler is forced to open with `[`
   * and stalls in `ws` until `n_predict`. Prefer leaving this unset.
   */
  chatTemplateAsset?: string;
  /**
   * Place in the recommendation order, 1 = the first choice. Set only on
   * widely used model families (Qwen, Gemma); `recommendedModelFor` picks
   * the best-ranked entry the machine runs comfortably. An entry without
   * a rank is still offered, just never auto-recommended. Models with few
   * active weights (`-A3B`, `-A4B`) come before dense ones of their size,
   * because a fast first answer matters most; no dense 27B+ entry may
   * outrank one that fits the same memory (pinned by the tests).
   */
  recommendRank?: number;
  tag?: string;
  /**
   * Reduced-refusal ("abliterated" / uncensored) weights. Such entries
   * are opt-in only: the first-run picker pins them to the bottom of the
   * model list, renders their `tag` as a warning, and never picks one as
   * the auto-recommendation (`recommendedModelFor`,
   * `recommendLocalModel`) — downloading one must always be a deliberate
   * act, not the path of least resistance.
   */
  uncensored?: boolean;
  /**
   * Puts the model on the "new model" hint (`spotlightModelFor`). Set on
   * launch day, removed when the launch is over.
   */
  spotlight?: boolean;
  /**
   * One plain sentence saying what the model is, shown in the first-run
   * picker in place of the description. Set on reduced-refusal entries
   * so a newcomer reads what "uncensored" means instead of only a
   * warning. Desktop shows the same text.
   */
  note?: string;
  /**
   * Vision capability flag. When `true`, the model has an associated
   * mmproj projector file that llama-server needs (via `--mmproj <path>`)
   * to enable multimodal input. The runtime uses this to gate the
   * `vision.describe` tool registration. Required when `mmprojUrl` is set.
   */
  supportsVision: boolean;
  /**
   * The sampling the model card recommends (ATO-2482,
   * `catalog-sampling.ts`), with an optional set per thinking mode. On a
   * curated entry it sits over the GGUF header's `general.sampling.*` and
   * is used only when `localModels.modelSampling` is on. On an added
   * model (`localModels.customModels[].sampling`) it is the person's own
   * choice and is always used, like `localModels.modelSamplingOverrides`.
   */
  sampling?: LocalModelSampling;
  /** HTTP URL of the mmproj GGUF projector file. Set iff `supportsVision`. */
  mmprojUrl?: string;
  /** On-disk filename for the projector. Set iff `supportsVision`. */
  mmprojFilename?: string;
  /** Approximate projector size in GB, surfaced in the TUI for download UX. */
  mmprojFileSizeGb?: number;
  /**
   * A smaller catalog model with the same tokenizer that can draft for
   * this one (`--model-draft`, ATO-2424). Used only when
   * `localModels.managed.draftModel` is `"auto"`, and only when it fits
   * beside the fitted context (`server/draft-model.ts`). Paired only on
   * dense models without a recurrent state: speculative decoding cannot
   * take back rejected tokens from a hybrid's state (Qwen 3.5 and later,
   * Nemotron), and a mixture-of-experts model gains little from it.
   */
  draftModelId?: LocalModelId;
  /**
   * The rest of a split GGUF (`…-00002-of-00002.gguf`), when `filename` is
   * its first part. Saved beside it under these names, which llama.cpp
   * needs to find the other parts. Downloaded before `filename`, so the
   * first part on disk still means the whole model is there.
   */
  extraParts?: readonly { filename: string; url: string }[];
  /**
   * The upstream llama.cpp build the engine has to be based on before it
   * can load this model's architecture (`engine-model-gate.ts`). Absent:
   * any engine. A model that needs a newer engine is not offered until
   * one is installed, unless it is already on disk.
   */
  minEngineBuild?: number;
}

export const LOCAL_MODELS_CATALOG: readonly LocalModelDef[] = [
  {
    id: "gemma-4-e4b",
    name: "Gemma 4 E4B QAT GGUF",
    filename: "gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/main/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf",
    fileSizeGb: 4.22,
    sizeLabel: "4.2 GB",
    description: "Small and light Gemma, for 8 GB machines and up",
    recommendRank: 10,
    maxContextLength: 131_072,
    contextLabel: "128K",
    minRamGb: 6,
    recommendedRamGb: 8,
    family: "gemma",
    sampling: GEMMA_4_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/main/mmproj-BF16.gguf",
    mmprojFilename: "mmproj-BF16.gguf",
    mmprojFileSizeGb: 0.99,
  },
  {
    id: "gemma-4-12b",
    name: "Gemma 4 12B QAT GGUF",
    filename: "gemma-4-12B-it-qat-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/main/gemma-4-12B-it-qat-UD-Q4_K_XL.gguf",
    fileSizeGb: 6.72,
    sizeLabel: "6.7 GB",
    description: "Mid-size Gemma, for 12 GB machines and up",
    recommendRank: 9,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 8,
    recommendedRamGb: 12,
    family: "gemma",
    sampling: GEMMA_4_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/resolve/main/mmproj-BF16.gguf",
    mmprojFilename: "mmproj-BF16.gguf",
    mmprojFileSizeGb: 0.175,
  },
  {
    id: "gemma-4-26b-a4b",
    name: "Gemma 4 26B-A4B QAT GGUF",
    filename: "gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF/resolve/main/gemma-4-26B-A4B-it-qat-UD-Q4_K_XL.gguf",
    fileSizeGb: 14.25,
    sizeLabel: "14.2 GB",
    description: "Big Gemma that stays quick for its size, 20 GB and up",
    recommendRank: 2,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 16,
    recommendedRamGb: 20,
    family: "gemma",
    sampling: GEMMA_4_SAMPLING,
    tag: "High Performance",
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF/resolve/main/mmproj-BF16.gguf",
    mmprojFilename: "mmproj-BF16.gguf",
    mmprojFileSizeGb: 1.19,
  },
  {
    id: "gemma-4-31b",
    name: "Gemma 4 31B QAT GGUF",
    filename: "gemma-4-31B-it-qat-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/gemma-4-31B-it-qat-GGUF/resolve/main/gemma-4-31B-it-qat-UD-Q4_K_XL.gguf",
    fileSizeGb: 17.29,
    sizeLabel: "17.3 GB",
    description: "Biggest Gemma, for 24 GB machines and up",
    recommendRank: 6,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 20,
    recommendedRamGb: 24,
    family: "gemma",
    sampling: GEMMA_4_SAMPLING,
    tag: "High Performance",
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/gemma-4-31B-it-qat-GGUF/resolve/main/mmproj-BF16.gguf",
    mmprojFilename: "mmproj-BF16.gguf",
    mmprojFileSizeGb: 1.2,
    // Gemma 4 family, a quarter of the weights; the launch still checks
    // the two tokenizers match before using it (ATO-2424).
    draftModelId: "gemma-4-e4b",
  },
  {
    id: "qwen-3.8-27b",
    name: "Qwen 3.8 27B GGUF",
    filename: "Qwen3.8-27B-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/Qwen3.8-27B-UD-Q4_K_XL.gguf",
    fileSizeGb: 17.9,
    sizeLabel: "17.9 GB",
    description: "Newest big Qwen, for 28 GB machines and up",
    recommendRank: 4,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 20,
    recommendedRamGb: 28,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    tag: "New",
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.8-27B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.93,
  },
  {
    id: "qwen-3.6-27b",
    name: "Qwen 3.6 27B GGUF",
    filename: "Qwen3.6-27B-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.6-27B-GGUF/resolve/main/Qwen3.6-27B-UD-Q4_K_XL.gguf",
    fileSizeGb: 17.6,
    sizeLabel: "17.6 GB",
    description: "Big Qwen, older version, for 28 GB machines and up",
    recommendRank: 5,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 20,
    recommendedRamGb: 28,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.6-27B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.93,
  },
  {
    id: "qwen-3.6-35b-a3b",
    name: "Qwen 3.6 35B-A3B GGUF",
    filename: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf",
    fileSizeGb: 22.4,
    sizeLabel: "22.4 GB",
    description: "Big Qwen that stays quick for its size, 36 GB and up",
    recommendRank: 1,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 24,
    recommendedRamGb: 36,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.9,
  },
  /* ATO-1041: the starter model the desktop fetches on its first launch
     (not shipped in the installer, Nadya 25.10), so a first chat answers
     without a key or a long download. Never auto-recommended: no
     recommendRank, the picker's recommendation is unchanged. */
  {
    id: "qwen-3.5-2b",
    name: "Qwen 3.5 2B GGUF",
    filename: "Qwen3.5-2B-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-UD-Q4_K_XL.gguf",
    fileSizeGb: 1.34,
    sizeLabel: "1.3 GB",
    description: "Tiny starter model, ready in a minute; any machine",
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 4,
    recommendedRamGb: 6,
    family: "qwen",
    sampling: QWEN_35_SMALL_SAMPLING,
    supportsVision: false,
  },
  {
    id: "qwen-3.5-4b",
    name: "Qwen 3.5 4B GGUF",
    filename: "Qwen3.5-4B-Q4_K_M.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf",
    fileSizeGb: 2.7,
    sizeLabel: "2.7 GB",
    description: "Small and quick to download, for 8 GB machines and up",
    recommendRank: 8,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 6,
    recommendedRamGb: 8,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.67,
  },
  {
    id: "qwen-3.5-9b",
    name: "Qwen 3.5 9B GGUF",
    filename: "Qwen3.5-9B-Q4_K_M.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/Qwen3.5-9B-Q4_K_M.gguf",
    fileSizeGb: 5.3,
    sizeLabel: "5.3 GB",
    description: "Everyday mid-size Qwen, for 16 GB machines and up",
    recommendRank: 7,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 10,
    recommendedRamGb: 16,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.92,
  },
  {
    id: "qwen-3.5-35b",
    name: "Qwen 3.5 35B-A3B GGUF",
    filename: "Qwen3.5-35B-A3B-Q4_K_M.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3.5-35B-A3B-GGUF/resolve/main/Qwen3.5-35B-A3B-Q4_K_M.gguf",
    fileSizeGb: 22.0,
    sizeLabel: "22 GB",
    description: "Older big Qwen, for 36 GB machines and up",
    recommendRank: 3,
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 24,
    recommendedRamGb: 36,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    tag: "High Performance",
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Qwen3.5-35B-A3B-GGUF/resolve/main/mmproj-F16.gguf",
    mmprojFilename: "mmproj-F16.gguf",
    mmprojFileSizeGb: 0.9,
  },
  /* ATO-2455: the biggest mixture-of-experts Qwen, for a GPU with memory
     of its own plus plenty of RAM (experts in RAM, `--n-cpu-moe`) or a
     64 GB machine. Unranked: offered, never auto-recommended. The
     Instruct build's template has no `<think>`, so it runs as a plain
     instruct model with the generic tool grammar. The UD-Q4_K_XL file is
     one GGUF (46,067,137,312 bytes on Hugging Face, 28.11.2026). */
  {
    id: "qwen-3-next-80b-a3b",
    name: "Qwen 3 Next 80B-A3B GGUF",
    filename: "Qwen3-Next-80B-A3B-Instruct-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF/resolve/main/Qwen3-Next-80B-A3B-Instruct-UD-Q4_K_XL.gguf",
    fileSizeGb: 46.07,
    sizeLabel: "46.1 GB",
    description: "Biggest Qwen, text only, for 64 GB machines and up",
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 48,
    recommendedRamGb: 64,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    supportsVision: false,
  },
  /* ATO-4069: Qwen 4 (Apache 2.0, 04.12.2026). Its qwen4exp architecture
     landed in llama.cpp b12969 (#33626), so the entry is offered only on
     an engine based on that build or newer. Every quant is a two-part GGUF:
     the second part is the n-gram embedding table, the same file for all
     quants (11,520,258,240 bytes). Sizes are the Hugging Face byte counts
     of unsloth/Qwen4-35B-A3B-GGUF, 04.12.2026. The repo ships a projector,
     but #33626 added no projector support, so the entry is text only until
     vision is checked on a real engine. Unranked: offered, never
     auto-recommended. */
  {
    id: "qwen-4-35b-a3b",
    name: "Qwen 4 35B-A3B GGUF",
    filename: "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf",
    extraParts: [
      {
        filename: "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf",
        url: "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf",
      },
    ],
    fileSizeGb: 36.24,
    sizeLabel: "36.2 GB",
    description: "Newest Qwen, quick for its size, text only, 48 GB and up",
    maxContextLength: 1_048_576,
    contextLabel: "1M",
    minRamGb: 40,
    recommendedRamGb: 48,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    tag: "New",
    supportsVision: false,
    minEngineBuild: 12969,
  },
  // ATO-4589: the smaller quants of the same model, `qwen4-light-quants.ts`.
  ...QWEN4_LIGHT_QUANT_MODELS,
  {
    id: "nemotron-3.5-30b-a3b",
    name: "NVIDIA Nemotron 3.5 Lightning 30B-A3B GGUF",
    filename: "NVIDIA-Nemotron-3.5-Lightning-30B-A3B-AD-IQ4_NL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/AtomicChat/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF/resolve/main/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-AD-IQ4_NL.gguf",
    fileSizeGb: 19.65,
    sizeLabel: "19.7 GB",
    description: "Big NVIDIA model, text only, for 32 GB machines and up",
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 24,
    recommendedRamGb: 32,
    family: "nemotron",
    sampling: NEMOTRON_35_SAMPLING,
    tag: "New",
    supportsVision: false,
  },
  {
    id: "muse-glimmer-30b",
    name: "Meta Muse Glimmer 30B GGUF",
    filename: "Muse-Glimmer-30B-UD-Q4_K_XL.gguf",
    huggingFaceUrl:
      "https://huggingface.co/unsloth/Muse-Glimmer-30B-GGUF/resolve/main/Muse-Glimmer-30B-UD-Q4_K_XL.gguf",
    fileSizeGb: 15.9,
    sizeLabel: "15.9 GB",
    // Vision is fully wired (mmproj below). The native ATEM/Harmony tool
    // format is NOT: the daemon passes `model.id` as the llama-server
    // alias (`daemon-lifecycle.ts`), and `muse-glimmer-30b` matches no
    // alias hint in `selectBaseProfile`, so this resolves to
    // `plain-instruct` and tool calls go through the generic GBNF array
    // grammar. Pinned by `models-catalog.test.ts`; reword only when a
    // native profile actually lands.
    description: "Big Meta model, generic tool calling, 32 GB and up",
    maxContextLength: 131_072,
    contextLabel: "128K",
    minRamGb: 20,
    recommendedRamGb: 32,
    family: "muse",
    sampling: MUSE_GLIMMER_SAMPLING,
    tag: "New",
    supportsVision: true,
    mmprojUrl:
      "https://huggingface.co/unsloth/Muse-Glimmer-30B-GGUF/resolve/main/mmproj-Muse-Glimmer-30B-Q8_0.gguf",
    mmprojFilename: "mmproj-Muse-Glimmer-30B-Q8_0.gguf",
    mmprojFileSizeGb: 2.05,
  },
  {
    // Kept LAST on purpose: the Manage panel draws the catalog in array
    // order and the onboarding picker pins uncensored entries to the
    // bottom — an entry inserted above would put reduced-refusal weights
    // ahead of the safe defaults.
    //
    // The `noMTP` file is deliberate: the repo's fused quants carry an
    // inline MTP (speculative-decoding) head, while noMTP is a standard
    // GGUF that any llama-server loads — and the daemon has no
    // `--model-draft` wiring to use an MTP head anyway.
    id: "qwen-3.8-27b-uncensored",
    // Spelt like the other Qwen entries ("Qwen 3.8 27B GGUF"); the
    // desktop picker uses the same name, description and note.
    name: "Qwen 3.8 27B Uncensored GGUF",
    filename: "Qwen3.8-27B-Uncensored-noMTP-Q4_K_M.gguf",
    huggingFaceUrl:
      "https://huggingface.co/JonathanColetti/Qwen3.8-27B-Uncensored-GGUF/resolve/main/Qwen3.8-27B-Uncensored-noMTP-Q4_K_M.gguf",
    fileSizeGb: 16.5,
    sizeLabel: "16.5 GB",
    description: "Reduced-refusal Qwen 3.8 27B (abliterated)",
    note: "Fewer safety refusals: it may answer requests other models decline.",
    maxContextLength: 262_144,
    contextLabel: "256K",
    minRamGb: 20,
    recommendedRamGb: 32,
    family: "qwen",
    sampling: QWEN_SAMPLING,
    tag: "Use at your own risk",
    uncensored: true,
    supportsVision: true,
    // The repo renamed its projector from `…-vision-f16.gguf` to the
    // conventional `mmproj-` prefix after this entry first shipped; the
    // old URL answers 404, which stranded a fully downloaded model
    // (installer and daemon key on these two fields, so the filename
    // here must track the repo exactly).
    mmprojUrl:
      "https://huggingface.co/JonathanColetti/Qwen3.8-27B-Uncensored-GGUF/resolve/main/mmproj-Qwen3.8-27B-Uncensored-F16.gguf",
    mmprojFilename: "mmproj-Qwen3.8-27B-Uncensored-F16.gguf",
    mmprojFileSizeGb: 0.93,
  },
];

export const DEFAULT_LLAMACPP_MODEL_ID: LocalModelId = "qwen-3.5-4b";

/**
 * Models the operator added themselves, mirrored out of
 * `localModels.customModels` in the user config so that every existing
 * catalog consumer — daemon start, the installer, the TUI rows, the CLI
 * — resolves them through the same pair of lookups below.
 *
 * A module-level registry rather than a `getConfig()` call because
 * `config-schema` imports this file, and the import cycle would cost
 * more than the mutable module state does. `loadConfig()` populates it.
 */
let customModels: readonly LocalModelDef[] = [];

export function setCustomLocalModels(defs: readonly LocalModelDef[]): void {
  customModels = defs;
}

/**
 * ATO-27: rows from an opt-in external catalog (`external-catalog.ts`),
 * published by `loadConfig` the same way. Empty unless the operator put a
 * catalog file in the state directory or fetched one from a URL.
 */
let externalModels: readonly LocalModelDef[] = [];

export function setExternalLocalModels(defs: readonly LocalModelDef[]): void {
  externalModels = defs;
}

/**
 * The curated catalog, then external catalog rows, then the operator's
 * own additions. A model the operator added keeps its own definition
 * when an external row has the same id.
 */
export function listLocalModels(): readonly LocalModelDef[] {
  const own = new Set(customModels.map((m) => m.id));
  return [
    ...LOCAL_MODELS_CATALOG,
    ...externalModels.filter((m) => !own.has(m.id)),
    ...customModels,
  ];
}

/** ATO-1041: what the desktop downloads on its first launch, before anything is chosen. */
export const STARTER_LOCAL_MODEL_ID: CuratedLocalModelId = "qwen-3.5-2b";

export function getLocalModelDef(id: LocalModelId): LocalModelDef {
  const found = listLocalModels().find((m) => m.id === id);
  if (!found) throw new Error(`unknown local model id: ${id}`);
  return found;
}

export function isKnownLocalModelId(raw: string): raw is LocalModelId {
  return listLocalModels().some((m) => m.id === raw);
}

/**
 * Embedding model definition. Mirrors `LocalModelDef` minus the chat
 * concerns (vision/mmproj, chat template, context length) and adds
 * embedding-specific fields (`dim`, `pooling`).
 *
 * The embedding daemon runs on its own port and is feature-gated by
 * `config.localModels.embeddings.enabled` — when disabled or the model
 * is not on disk, no second daemon is spawned and the memory subsystem
 * falls back to FTS5-only recall (memory-v2 phase 1B graceful
 * degradation).
 */
export interface EmbeddingModelDef {
  id: EmbeddingModelId;
  name: string;
  filename: string;
  huggingFaceUrl: string;
  fileSizeGb: number;
  sizeLabel: string;
  description: string;
  /** Output vector dimensionality emitted by `/embedding`. */
  dim: number;
  /** Pooling strategy passed to llama-server via `--pooling`. */
  pooling: "mean" | "last" | "cls" | "rank";
  minRamGb: number;
  recommendedRamGb: number;
  /**
   * The model's architecture is newer than the TurboQuant llama.cpp fork
   * that runs chat models, so it runs only in Atomic Core's own embedding
   * module (stock llama.cpp builds Core installs on demand), never as a
   * managed `llama-server` or a Core model session.
   */
  requiresCoreEmbeddingModule?: true;
  /**
   * Task prefixes from the model card, prepended to the text per
   * `EmbedRequest.purpose`. Absent: the text is embedded as is.
   */
  prompts?: Readonly<Record<"query" | "document" | "similarity", string>>;
  /**
   * Cosine a note needs to be recalled on meaning alone (no shared
   * keyword). Models differ in where unrelated texts land: absent, memory
   * uses its default (0.35, fitted to EmbeddingGemma). The values below
   * are estimates from the models' published similarity ranges, not
   * measurements on our notes.
   */
  minCosine?: number;
}

/**
 * Curated embedding GGUFs. The catalog spans three quality tiers and
 * two language scopes so operators can pick a fit for their hardware
 * without leaving the TUI:
 *
 *  - **Ultra-light English** (`bge-small-en-v1.5`, 33 MB) — minimum
 *    viable hybrid recall on low-RAM hosts.
 *  - **General-purpose English** (`nomic-embed-text-v1.5`, 84 MB —
 *    catalog default; `bge-base-en-v1.5`, 118 MB; `jina-v2-base-en`,
 *    146 MB) — three 768-dim alternatives differing on training data
 *    and (for Jina) 8192-token context window.
 *  - **Multilingual SOTA** (`bge-m3`, 635 MB) — covers 100+ languages
 *    including Russian, 1024 dim, 8192 context. Heavier on disk but
 *    plug-and-play (no E5-style query/passage prefix scheme).
 *
 * All entries route to llama-server's `/embedding` endpoint and rely
 * on `--pooling` matching the model's training-time pooling head. A
 * mismatch silently produces garbage cosine similarities, so the
 * `pooling` field is load-bearing — verify against the model card
 * before changing.
 */
export const EMBEDDING_MODELS_CATALOG: readonly EmbeddingModelDef[] = [
  {
    id: "nomic-embed-text-v1.5",
    name: "Nomic Embed Text v1.5",
    filename: "nomic-embed-text-v1.5.Q4_K_M.gguf",
    huggingFaceUrl:
      "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf",
    fileSizeGb: 0.084,
    sizeLabel: "84 MB",
    description: "General-purpose 768-dim text embeddings",
    dim: 768,
    pooling: "mean",
    minRamGb: 1,
    recommendedRamGb: 2,
    // Unrelated texts commonly score 0.4–0.5.
    minCosine: 0.55,
  },
  {
    id: "bge-small-en-v1.5",
    name: "BGE Small English v1.5",
    filename: "bge-small-en-v1.5-q8_0.gguf",
    huggingFaceUrl:
      "https://huggingface.co/CompendiumLabs/bge-small-en-v1.5-gguf/resolve/main/bge-small-en-v1.5-q8_0.gguf",
    fileSizeGb: 0.034,
    sizeLabel: "33 MB",
    description: "Compact English 384-dim embeddings",
    dim: 384,
    pooling: "cls",
    minRamGb: 1,
    recommendedRamGb: 1,
    // BGE v1.5 compresses similarities into roughly 0.4–1.
    minCosine: 0.6,
  },
  {
    id: "bge-base-en-v1.5",
    name: "BGE Base English v1.5",
    filename: "bge-base-en-v1.5-q8_0.gguf",
    huggingFaceUrl:
      "https://huggingface.co/CompendiumLabs/bge-base-en-v1.5-gguf/resolve/main/bge-base-en-v1.5-q8_0.gguf",
    fileSizeGb: 0.118,
    sizeLabel: "118 MB",
    description: "Higher-quality English 768-dim embeddings (BGE base)",
    dim: 768,
    pooling: "cls",
    minRamGb: 1,
    recommendedRamGb: 2,
    minCosine: 0.6,
  },
  {
    id: "bge-m3",
    name: "BGE-M3 Multilingual",
    filename: "bge-m3-Q8_0.gguf",
    huggingFaceUrl:
      "https://huggingface.co/lm-kit/bge-m3-gguf/resolve/main/bge-m3-Q8_0.gguf",
    fileSizeGb: 0.635,
    sizeLabel: "635 MB",
    description:
      "Multilingual SOTA (100+ langs incl. Russian), 1024-dim, 8192 ctx",
    dim: 1024,
    pooling: "cls",
    minRamGb: 2,
    recommendedRamGb: 4,
    minCosine: 0.45,
  },
  {
    id: "jina-embeddings-v2-base-en",
    name: "Jina Embeddings v2 Base English",
    filename: "jina-embeddings-v2-base-en-Q8_0.gguf",
    huggingFaceUrl:
      "https://huggingface.co/second-state/jina-embeddings-v2-base-en-GGUF/resolve/main/jina-embeddings-v2-base-en-Q8_0.gguf",
    fileSizeGb: 0.146,
    sizeLabel: "146 MB",
    description:
      "English 768-dim with 8192-token context (ALiBi long-doc embeddings)",
    dim: 768,
    pooling: "mean",
    minRamGb: 1,
    recommendedRamGb: 2,
    minCosine: 0.55,
  },
  {
    // Google's EmbeddingGemma 2 (`gemma-embedding2`, llama.cpp b11454+):
    // Apache-2.0, 100+ languages. Core's module starts it with the
    // GGUF's own pooling, so `pooling` here is informational only.
    id: "embeddinggemma-2",
    name: "EmbeddingGemma 2",
    filename: "embeddinggemma-2-Q8_0.gguf",
    huggingFaceUrl:
      "https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/main/embeddinggemma-2-Q8_0.gguf",
    fileSizeGb: 0.31,
    sizeLabel: "310 MB",
    description:
      "Multilingual (100+ langs), 768-dim; needs the Atomic Core engine",
    dim: 768,
    pooling: "mean",
    minRamGb: 1,
    recommendedRamGb: 2,
    requiresCoreEmbeddingModule: true,
    prompts: {
      query: "task: search result | query: ",
      document: "title: none | text: ",
      similarity: "task: sentence similarity | query: ",
    },
  },
];

export const DEFAULT_EMBEDDING_MODEL_ID: EmbeddingModelId =
  "nomic-embed-text-v1.5";

export function getEmbeddingModelDef(id: EmbeddingModelId): EmbeddingModelDef {
  const found = EMBEDDING_MODELS_CATALOG.find((m) => m.id === id);
  if (!found) throw new Error(`unknown embedding model id: ${id}`);
  return found;
}

export function isKnownEmbeddingModelId(raw: string): raw is EmbeddingModelId {
  return EMBEDDING_MODELS_CATALOG.some((m) => m.id === raw);
}
