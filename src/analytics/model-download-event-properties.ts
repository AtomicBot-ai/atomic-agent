/**
 * `model_download_started` / `model_download_finished` from the terminal
 * (ATO-4754). Same event names and property names as the desktop
 * (`desktop/main/analytics/catalog.ts` `downloadProps`, `downloads.ts`),
 * so a dashboard unions both and splits them by `surface`.
 *
 * The terminal sends the subset it can measure honestly: `model_id`,
 * `source`, `size_gb`, `has_projector`, `trigger`, `projector_only`, and
 * on the finish `result`, `ms`, `percent_reached`, `projector_skipped`
 * (`ms` is left out for a download adopted from an earlier launch whose
 * worker record has no end time).
 * Not sent: `quant`, `fit`, `reason`, `avg_mbps` (a resumed partial makes
 * the byte count say more than this run moved).
 *
 * `model_id` is a curated catalogue id, or a stand-in for anything the
 * operator added (`hf_custom` for a Hugging Face file, `custom` for one
 * already on disk): never a repo, a file name or a path.
 */

/** Desktop `DOWNLOAD_TRIGGERS` (`catalog-values.ts`). */
export const MODEL_DOWNLOAD_TRIGGERS = [
  "onboarding",
  "settings",
  "selector",
  "first_run",
  "upgrade",
  "spotlight",
  "other",
] as const;
export type ModelDownloadTrigger = (typeof MODEL_DOWNLOAD_TRIGGERS)[number];

export const MODEL_DOWNLOAD_RESULTS = ["ok", "failed", "cancelled"] as const;
export type ModelDownloadResult = (typeof MODEL_DOWNLOAD_RESULTS)[number];

export interface ModelDownloadStartedEvent {
  name: "model_download_started";
  /** A curated catalogue id, `hf_custom` or `custom`. */
  modelId: string;
  source: "curated" | "hf";
  sizeGb?: number;
  hasProjector: boolean;
  trigger: ModelDownloadTrigger;
  projectorOnly: boolean;
}

export interface ModelDownloadFinishedEvent extends Omit<ModelDownloadStartedEvent, "name"> {
  name: "model_download_finished";
  result: ModelDownloadResult;
  /** Left out for a download this process did not see start, when the worker record cannot say. */
  ms?: number;
  percentReached: number;
  projectorSkipped: boolean;
}

export type ModelDownloadEvent = ModelDownloadStartedEvent | ModelDownloadFinishedEvent;

/** A catalogue id's shape; a user-added id (`custom-…`) never passes. */
const CATALOG_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const STAND_INS = ["hf_custom", "custom"];

function cleanModelId(value: string): string | null {
  if (STAND_INS.includes(value)) return value;
  if (value.startsWith("custom")) return null;
  return CATALOG_ID.test(value) ? value : null;
}

function oneOf<T extends string>(list: readonly T[], value: string): T | null {
  return (list as readonly string[]).includes(value) ? (value as T) : null;
}

const finiteNonNegative = (value: number): boolean => Number.isFinite(value) && value >= 0;

/** The event's properties, or `null` when a value is outside its list. */
export function modelDownloadEventProperties(
  event: ModelDownloadEvent,
): Record<string, string | number | boolean> | null {
  const modelId = cleanModelId(event.modelId);
  const source = oneOf(["curated", "hf"] as const, event.source);
  const trigger = oneOf(MODEL_DOWNLOAD_TRIGGERS, event.trigger);
  if (modelId === null || source === null || trigger === null) return null;
  const base: Record<string, string | number | boolean> = {
    model_id: modelId,
    source,
    ...(event.sizeGb !== undefined && finiteNonNegative(event.sizeGb)
      ? { size_gb: Math.round(event.sizeGb * 10) / 10 }
      : {}),
    has_projector: event.hasProjector === true,
    trigger,
    projector_only: event.projectorOnly === true,
  };
  if (event.name === "model_download_started") return base;
  const result = oneOf(MODEL_DOWNLOAD_RESULTS, event.result);
  if (result === null) return null;
  const percent = finiteNonNegative(event.percentReached)
    ? Math.min(100, Math.round(event.percentReached))
    : 0;
  return {
    ...base,
    result,
    ...(event.ms !== undefined && finiteNonNegative(event.ms) ? { ms: Math.round(event.ms) } : {}),
    percent_reached: result === "ok" ? 100 : percent,
    projector_skipped: event.projectorSkipped === true,
  };
}
