import { engineRunsModel, engineUpstreamBuild } from "./engine-model-gate.js";
import { readGgufQuantFacts, type GgufQuantFacts } from "./gguf-quant-facts.js";
import { llamaFtypeName } from "./llama-ftype-names.js";

/**
 * ATO-4601: warn before a model file is loaded on an engine too old to run
 * it. Some files do not fail on an old engine, they load and answer with
 * nonsense: Ternary-Bonsai-2.5-27B stores its weights in a Hadamard-rotated
 * basis, and its model card says the runtime "these weights need" landed in
 * llama.cpp b11556 (PR #29600, the `prism.hadamard.*` header keys) and that
 * "older stock builds load Q2_0 without any warning and produce garbage".
 * The quant type is not the cause: the bundled fork at b10298 runs plain
 * Q2_0 (same type id as upstream). So the check keys on the header's
 * `prism.hadamard.version`, whatever the file type, and the start goes ahead
 * with a warning (never a refusal: the person may know better).
 *
 * Keyed by the engine's upstream llama.cpp build, the same key the catalog
 * uses for architectures (`engine-model-gate.ts`, `minEngineBuild`): an
 * engine built from a newer llama.cpp lifts the warning by itself.
 */
export const HADAMARD_MIN_ENGINE_BUILD = 11556;

/**
 * Every `llama_ftype` the bundled fork's b10298 builds define (llama.h at
 * b10298-2.1.0: 0-3, 7-32, 36-46). A file type outside it is one the engine
 * does not know; llama.cpp then refuses its tensors at load
 * ("invalid ggml type"), which `engine-exit-reason.ts` already words, and
 * this says it before the load. Only judged on an engine of exactly that
 * build: the list of any other build is not known here, and a guess would
 * warn about files that load fine.
 */
const KNOWN_FILE_TYPES_BUILD = 10298;
const KNOWN_FILE_TYPES: ReadonlySet<number> = new Set([
  0, 1, 2, 3,
  ...Array.from({ length: 26 }, (_, i) => 7 + i), // 7..32
  ...Array.from({ length: 11 }, (_, i) => 36 + i), // 36..46
]);
/** `LLAMA_FTYPE_GUESSED`: the file did not say. */
const FILE_TYPE_GUESSED = 1024;

const UPDATE = "Update Atomic Agent (atomic-agent update), or pick another quantization of this model.";

/**
 * The warning for a model with these header facts, on the engine tagged
 * `engineTag` (`readBackendVersion(...)?.tag`), or null when there is
 * nothing to say. No engine tag: nothing (no engine to judge). The first
 * words ("<model> is quantized as <type>, which needs an engine based on
 * llama.cpp b<N> or newer") are what the desktop parses
 * (desktop/main/quant-warning.ts).
 */
export function quantWarning(
  modelName: string,
  facts: GgufQuantFacts | null,
  engineTag: string | null | undefined,
): string | null {
  if (!facts || !engineTag) return null;
  if (facts.hadamard) {
    if (engineRunsModel({ minEngineBuild: HADAMARD_MIN_ENGINE_BUILD }, engineTag)) return null;
    return `${modelName} is quantized as ${llamaFtypeName(facts.fileType)}, which needs an engine based on llama.cpp b${HADAMARD_MIN_ENGINE_BUILD} or newer for its Hadamard-rotated weights; the installed engine is ${engineTag}. On an older engine it loads without an error and answers with nonsense. ${UPDATE}`;
  }
  const { fileType } = facts;
  if (fileType === null || fileType === FILE_TYPE_GUESSED) return null;
  if (engineUpstreamBuild(engineTag) === KNOWN_FILE_TYPES_BUILD && !KNOWN_FILE_TYPES.has(fileType)) {
    return `${modelName} uses a quantization type (file type ${fileType}) the installed engine (${engineTag}) does not know, so it will likely fail to load. ${UPDATE}`;
  }
  return null;
}

/** `quantWarning` for the model file at `path`, reading its header. Never throws. */
export function quantWarningForModelFile(
  modelName: string,
  path: string,
  engineTag: string | null | undefined,
  readFacts: (path: string) => GgufQuantFacts | null = readGgufQuantFacts,
): string | null {
  if (!engineTag) return null;
  let facts: GgufQuantFacts | null;
  try {
    facts = readFacts(path);
  } catch {
    return null;
  }
  return quantWarning(modelName, facts, engineTag);
}
