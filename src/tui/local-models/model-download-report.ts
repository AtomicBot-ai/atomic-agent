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
  finish(result: ModelDownloadResult, job?: FinishedJob | null): void;
}

/** What a finish reads from the worker's last record. */
export type FinishedJob = Pick<DownloadJob, "percent" | "mmprojError"> &
  Partial<Pick<DownloadJob, "startedAt" | "finishedAt">>;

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
  return finishOnce(options.send, described, () => Math.max(0, now() - startedAt));
}

/**
 * A download this process did not see start: adopted from an earlier
 * launch, or finished while no TUI was watching. Sends no
 * `model_download_started`; the finish takes `ms` from the worker
 * record's own timestamps, and leaves it out when they do not say.
 */
export function adoptedModelDownloadReport(
  def: LocalModelDef,
  options: Omit<ModelDownloadReportOptions, "now">,
): ModelDownloadReport {
  const described = describeDownloadModel(def, options.trigger, options.projectorOnly);
  return finishOnce(options.send, described, (job) => recordMs(job));
}

/** `finishedAt - startedAt` of a worker record, when both are real times. */
export function recordMs(
  job?: { startedAt?: string; finishedAt?: string | null } | null,
): number | undefined {
  if (!job?.finishedAt || !job.startedAt) return undefined;
  const ms = Date.parse(job.finishedAt) - Date.parse(job.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function finishOnce(
  send: (event: TerminalProductEvent) => void,
  described: Omit<ModelDownloadStartedEvent, "name">,
  msFor: (job?: FinishedJob | null) => number | undefined,
): ModelDownloadReport {
  let finished = false;
  return {
    finish(result, job) {
      if (finished) return;
      finished = true;
      const ms = msFor(job);
      safeSend(send, {
        name: "model_download_finished",
        ...described,
        result,
        ...(ms !== undefined ? { ms } : {}),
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
