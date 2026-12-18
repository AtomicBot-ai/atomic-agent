/**
 * ATO-4069: the files of a split GGUF, in the order they are fetched.
 *
 * llama.cpp loads a split model from its first part and finds the others
 * beside it by name (`…-00002-of-00002.gguf`). The other parts
 * (`LocalModelDef.extraParts`) are fetched first and the first part last,
 * so `isModelDownloaded`, which looks only at the first part, cannot say
 * "downloaded" while a part is still missing.
 */

import { resolveModelFilePath } from "../backend-paths.js";
import type { LocalModelDef } from "../catalog/models-catalog.js";
import type { DownloadProgressFn } from "./download-file.js";

export interface ModelPartTarget {
  url: string;
  dest: string;
}

/** Every file `model` is made of: its extra parts, then `filename`. */
export function modelPartTargets(dataDir: string, model: LocalModelDef): ModelPartTarget[] {
  return [
    ...(model.extraParts ?? []).map((part) => ({
      url: part.url,
      dest: resolveModelFilePath(dataDir, model.id, part.filename),
    })),
    { url: model.huggingFaceUrl, dest: resolveModelFilePath(dataDir, model.id, model.filename) },
  ];
}

/**
 * Progress over the whole model while one part downloads: the bytes of the
 * parts already on disk come first, and the total is the model's size
 * (`fileSizeGb`), or more once the server has said so.
 */
export function wholeModelProgress(
  onProgress: DownloadProgressFn | undefined,
  doneBytes: number,
  modelBytes: number,
): DownloadProgressFn | undefined {
  if (!onProgress) return undefined;
  return (_percent, transferred, total) => {
    const sofar = doneBytes + transferred;
    const all = Math.max(modelBytes, doneBytes + total);
    onProgress(all > 0 ? Math.min(100, Math.round((sofar / all) * 100)) : 0, sofar, all);
  };
}
