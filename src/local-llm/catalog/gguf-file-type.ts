import { readGgufMetadataSync } from "./gguf-metadata.js";

/**
 * ATO-4601: `general.file_type` of a GGUF file, the llama.cpp `llama_ftype`
 * its weights were quantized to (`LLAMA_FTYPE_MOSTLY_Q2_0` = 41, ...), or
 * null when the file has none, is not GGUF, or cannot be read.
 *
 * The launch's own header read (`readModelHeader`, 8 MiB) is not enough for
 * this key: llama.cpp writes `general.quantization_version` and
 * `general.file_type` after the tokenizer, and a big vocabulary pushes them
 * past 8 MiB. Measured on Ternary-Bonsai-2.5-27B-Q2_0.gguf (Hugging Face,
 * 07.12.2026): the key sits at byte 11,070,606. So this read has its own,
 * larger budget, and keeps no arrays (only their lengths are walked).
 */
export const GGUF_FILE_TYPE_MAX_BYTES = 32 * 1024 * 1024;

export function readGgufFileType(path: string, maxBytes: number = GGUF_FILE_TYPE_MAX_BYTES): number | null {
  try {
    const meta = readGgufMetadataSync(path, { maxBytes, maxArrayElements: 0 });
    const value = meta.keys["general.file_type"];
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}
