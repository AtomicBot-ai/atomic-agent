import { engineRunsModel, engineUpstreamBuild } from "./engine-model-gate.js";
import { readGgufFileType } from "./gguf-file-type.js";

/**
 * ATO-4601: warn before a model file is loaded on an engine too old to run
 * its quantization. Some new quant types do not fail on an old engine, they
 * load and answer with nonsense: Ternary-Bonsai-2.5-27B's model card says
 * its Q2_0 file needs llama.cpp b11556 or newer (the Hadamard activation
 * runtime), and that "older stock builds load Q2_0 without any warning and
 * produce garbage". llama.cpp itself cannot tell: the type id exists, only
 * its meaning changed. So the file's `general.file_type` is compared here
 * with what the installed engine's build can run, and the start goes ahead
 * with a warning (never a refusal: the person may know better).
 *
 * Keyed by the engine's upstream llama.cpp build, the same key the catalog
 * uses for architectures (`engine-model-gate.ts`, `minEngineBuild`): an
 * engine built from a newer llama.cpp lifts the warning by itself.
 *
 * Numbers are llama.cpp's `enum llama_ftype` (include/llama.h). Read
 * 07.12.2026 from ggml-org/llama.cpp master and from the bundled fork
 * AtomicBot-ai/atomic-llama-cpp-turboquant at b10298-2.1.0: both have
 * `LLAMA_FTYPE_MOSTLY_Q2_0 = 41` (ggml type 42). Above 41 they part ways
 * (upstream 42 is F8_E4M3, the fork's 42 is its own Q8_CR), so a number
 * past 41 means nothing without knowing whose build wrote the file.
 */
export interface QuantEngineRequirement {
  /** `general.file_type`, a `llama_ftype`. */
  readonly fileType: number;
  /** The name llama.cpp prints for it. */
  readonly name: string;
  /** The first upstream llama.cpp build that runs it correctly. */
  readonly minEngineBuild: number;
}

export const QUANT_ENGINE_REQUIREMENTS: readonly QuantEngineRequirement[] = [
  { fileType: 41, name: "Q2_0", minEngineBuild: 11556 },
];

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
 * The warning for a model whose file type is `fileType`, on the engine
 * tagged `engineTag` (`readBackendVersion(...)?.tag`), or null when there
 * is nothing to say. No engine tag: nothing (no engine to judge).
 */
export function quantWarning(
  modelName: string,
  fileType: number | null,
  engineTag: string | null | undefined,
): string | null {
  if (fileType === null || fileType === FILE_TYPE_GUESSED || !engineTag) return null;
  const need = QUANT_ENGINE_REQUIREMENTS.find((r) => r.fileType === fileType);
  if (need) {
    if (engineRunsModel({ minEngineBuild: need.minEngineBuild }, engineTag)) return null;
    return `${modelName} is quantized as ${need.name}, which needs an engine based on llama.cpp b${need.minEngineBuild} or newer; the installed engine is ${engineTag}. On an older engine it loads without an error and answers with nonsense. ${UPDATE}`;
  }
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
  readFileType: (path: string) => number | null = readGgufFileType,
): string | null {
  if (!engineTag) return null;
  let fileType: number | null;
  try {
    fileType = readFileType(path);
  } catch {
    return null;
  }
  return quantWarning(modelName, fileType, engineTag);
}
