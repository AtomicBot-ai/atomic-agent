import type {
  ModelDownloadResult,
  ModelDownloadStartedEvent,
  ModelDownloadTrigger,
  TerminalProductEvent,
} from "../../analytics/index.js";
import { LOCAL_MODELS_CATALOG, type DownloadJob, type LocalModelDef } from "../../local-llm/index.js";

/**
 * One chat-model download as the TUI reports it (ATO-4754): sends
 * `model_download_started` when it begins and `model_download_finished`
 * once, with the desktop's property names. The started properties come
 * from the model's definition here, never from a name the operator typed:
 * a model outside the curated catalogue goes out as `hf_custom` (a
 * Hugging Face file) or `custom` (one already on disk).
 */
export interface ModelDownloadReport {
  /** Send the finish; later calls are ignored. `job` is the worker's last record, when there is one. */
  finish(result: ModelDownloadResult, job?: Pick<DownloadJob, "percent" | "mmprojError"> | null): void;
}

export interface ModelDownloadReportOptions {
  trigger: ModelDownloadTrigger;
  /** Only the vision projector downloads; the weights were on disk. */
  projectorOnly: boolean;
  send: (event: TerminalProductEvent) => void;
  now?: () => number;
}

/** What `model_download_started` says about `def`. */
export function describeDownloadModel(
  def: LocalModelDef,
  trigger: ModelDownloadTrigger,
  projectorOnly: boolean,
): Omit<ModelDownloadStartedEvent, "name"> {
  const curated = LOCAL_MODELS_CATALOG.some((m) => m.id === def.id);
  return {
    modelId: curated ? def.id : def.localPath ? "custom" : "hf_custom",
    source: curated ? "curated" : "hf",
    ...(Number.isFinite(def.fileSizeGb) && def.fileSizeGb > 0 ? { sizeGb: def.fileSizeGb } : {}),
    hasProjector: def.supportsVision && def.mmprojUrl !== undefined,
    trigger,
    projectorOnly,
  };
}

export function beginModelDownloadReport(
  def: LocalModelDef,
  options: ModelDownloadReportOptions,
): ModelDownloadReport {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const described = describeDownloadModel(def, options.trigger, options.projectorOnly);
  safeSend(options.send, { name: "model_download_started", ...described });
  let finished = false;
  return {
    finish(result, job) {
      if (finished) return;
      finished = true;
      safeSend(options.send, {
        name: "model_download_finished",
        ...described,
        result,
        ms: Math.max(0, now() - startedAt),
        percentReached: result === "ok" ? 100 : (job?.percent ?? 0),
        projectorSkipped: result === "ok" && typeof job?.mmprojError === "string",
      });
    },
  };
}

/** Analytics must never break a download. */
function safeSend(send: (event: TerminalProductEvent) => void, event: TerminalProductEvent): void {
  try {
    send(event);
  } catch {
    /* never */
  }
}
