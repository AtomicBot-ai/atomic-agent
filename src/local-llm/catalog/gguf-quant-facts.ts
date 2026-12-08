import { readGgufMetadataSync } from "./gguf-metadata.js";

/**
 * ATO-4601: the two header facts the quant check needs, read before a load.
 *
 *  - `fileType`: `general.file_type`, the llama.cpp `llama_ftype` the weights
 *    were quantized to (`LLAMA_FTYPE_MOSTLY_Q2_0` = 41, ...), or null.
 *  - `hadamard`: the file carries `prism.hadamard.version`, the key PrismML's
 *    converter writes for weights stored in a Hadamard-rotated basis. Such
 *    weights need the activation transform upstream llama.cpp added in
 *    b11556 (PR #29600); an engine without it loads them with no error and
 *    answers with nonsense. A plain Q2_0 file has no such key and runs on
 *    older engines.
 *
 * The launch's own header read (`readModelHeader`, 8 MiB) is not enough for
 * `general.file_type`: llama.cpp writes it after the tokenizer, and a big
 * vocabulary pushes it past 8 MiB. Measured on
 * Ternary-Bonsai-2.5-27B-Q2_0.gguf (Hugging Face, 07.12.2026): file type at
 * byte 11,070,606, `prism.hadamard.version` at byte 1,132. So this read has
 * its own, larger budget, and keeps no arrays (only their lengths are
 * walked). Null when the file is not GGUF or cannot be read.
 */
export interface GgufQuantFacts {
  fileType: number | null;
  hadamard: boolean;
}

export const GGUF_QUANT_FACTS_MAX_BYTES = 32 * 1024 * 1024;

export function readGgufQuantFacts(path: string, maxBytes: number = GGUF_QUANT_FACTS_MAX_BYTES): GgufQuantFacts | null {
  try {
    const { keys } = readGgufMetadataSync(path, { maxBytes, maxArrayElements: 0 });
    const value = keys["general.file_type"];
    return {
      fileType: typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null,
      hadamard: keys["prism.hadamard.version"] !== undefined,
    };
  } catch {
    return null;
  }
}
