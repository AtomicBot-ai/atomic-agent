/**
 * ATO-4590. Which layers of a hybrid model are recurrent, when the GGUF
 * header does not say so itself.
 *
 * llama.cpp reads the per-layer flags from `<arch>.attention.recurrent_layers`
 * and, failing that, derives them from `<arch>.full_attention_interval`.
 * When the interval key is absent too, it falls back to a default that
 * lives in the architecture's loader, not in the file. Without the same
 * default the KV sizer would count every layer of such a model as full
 * attention and fit a context several times smaller than the model can
 * hold.
 *
 * Pure.
 */

/**
 * The interval llama.cpp assumes when the header omits
 * `full_attention_interval`, per architecture. Source: the arch loaders
 * in llama.cpp v1.1.1 (b12977), `src/models/qwen4exp.cpp`
 * (`uint32_t full_attn_interval = 4;`, every 4th layer attends).
 */
const DEFAULT_FULL_ATTENTION_INTERVAL: Readonly<Record<string, number>> = {
  qwen4exp: 4,
};

/** The header's interval, else the architecture's llama.cpp default, else `null`. */
export function resolveFullAttentionInterval(
  architecture: string,
  fromHeader: number | null,
): number | null {
  if (fromHeader !== null) return fromHeader;
  return DEFAULT_FULL_ATTENTION_INTERVAL[architecture] ?? null;
}

/**
 * Key suffixes that carry explicit per-layer recurrent flags, in the
 * order they are tried. `attention.recurrent_layers` is the one
 * llama.cpp itself reads and writes (`LLM_KV_ATTENTION_RECURRENT_LAYERS`);
 * the other two are older spellings already in use.
 */
export const RECURRENT_LAYER_KEY_SUFFIXES: readonly string[] = [
  "attention.recurrent_layers",
  "recurrent_layer_arr",
  "layer_is_recurrent",
];
