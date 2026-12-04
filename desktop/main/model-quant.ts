/**
 * ATO-3986 — what a weights file says about its own quantization.
 *
 * A curated model's row shows how its weights are stored (method and
 * bits per weight), the way LM Studio and Hugging Face show `Q4_K_M` on
 * every file. The facts come from the file name only, the same place
 * `quantBitsFromName` (quant-fit.ts, ATO-450) reads the bits from for the
 * Hugging Face list; nothing is estimated. The plain-words quality label
 * is the renderer's (model-quant-quality.js), so one table serves both
 * the catalogue rows and the Hugging Face quant list.
 */

import { quantBitsFromName } from "./quant-fit.js";

export interface ModelQuant {
  /** The quant as llama.cpp names it, upper case: `Q4_K_XL`, `IQ4_NL`, `Q8_0`, `BF16`. */
  method: string;
  /** Bits per weight, from the name; `null` when the name does not say. */
  bits: number | null;
  /** An Unsloth Dynamic quant (`UD-`): the layers that matter most are kept at higher precision. */
  dynamic: boolean;
  /** Quantization-aware trained weights (`qat` in the name): trained to be stored at this size. */
  qat: boolean;
}

const METHOD = /(?:^|[-_.])((?:ud-)?(?:i?q\d(?:_[a-z0-9]+)*|tq\d_\d|mxfp\d|bf16|fp16|f16))(?=\.gguf$|[-.]|$)/i;

/** The quant method token in a GGUF file name, or `null`. */
export function quantMethodFromName(path: string): string | null {
  const name = path.split("/").pop() ?? path;
  const m = METHOD.exec(name);
  if (!m) return null;
  return m[1]!.replace(/^ud-/i, "").toUpperCase();
}

/** Everything the name says about its quantization; `null` when it names no quant. */
export function describeQuant(path: string): ModelQuant | null {
  const method = quantMethodFromName(path);
  if (method === null) return null;
  const name = (path.split("/").pop() ?? path).toLowerCase();
  return {
    method,
    bits: quantBitsFromName(path),
    dynamic: /(?:^|[-_.])ud-/.test(name),
    qat: /(?:^|[-_.])qat(?:[-_.]|$)/.test(name),
  };
}
