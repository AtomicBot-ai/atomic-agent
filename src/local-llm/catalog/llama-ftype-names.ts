/**
 * ATO-4601: the name llama.cpp prints for a `general.file_type` value
 * (`enum llama_ftype`, include/llama.h, the `LLAMA_FTYPE_MOSTLY_` /
 * `LLAMA_FTYPE_ALL_` suffix). Only 0-41: upstream master and the bundled
 * fork at b10298-2.1.0 agree up to 41 and part ways above it (upstream 42 is
 * F8_E4M3, the fork's 42 its own Q8_CR), checked 07.12.2026.
 */
const NAMES: Readonly<Record<number, string>> = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1",
  10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L", 14: "Q4_K_S", 15: "Q4_K_M",
  16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 19: "IQ2_XXS", 20: "IQ2_XS", 21: "Q2_K_S",
  22: "IQ3_XS", 23: "IQ3_XXS", 24: "IQ1_S", 25: "IQ4_NL", 26: "IQ3_S", 27: "IQ3_M",
  28: "IQ2_S", 29: "IQ2_M", 30: "IQ4_XS", 31: "IQ1_M", 32: "BF16", 36: "TQ1_0",
  37: "TQ2_0", 38: "MXFP4_MOE", 39: "NVFP4", 40: "Q1_0", 41: "Q2_0",
};

/** `Q2_0` for 41; `type_N` for a value with no shared name; `unlabelled` when the file says none. */
export function llamaFtypeName(fileType: number | null): string {
  if (fileType === null) return "unlabelled";
  return NAMES[fileType] ?? `type_${fileType}`;
}
