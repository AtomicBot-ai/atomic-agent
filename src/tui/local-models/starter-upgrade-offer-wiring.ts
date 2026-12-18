import { getConfig } from "../../config/index.js";
import {
  downloadJobId,
  isModelDownloaded,
  readDownloadJob,
  type LocalModelDef,
  type LocalModelId,
} from "../../local-llm/index.js";
import type { TuiAction } from "../tui-action.js";
import { StarterUpgradeOffer, type UpgradeJobState } from "./starter-upgrade-offer.js";
import { starterUpgradeMemoryPath } from "./starter-upgrade-store.js";

/** What `LocalModelsOrchestrator` lends the offer (ATO-4567). */
export interface StarterUpgradeHost {
  emit(action: TuiAction): void;
  pullModel(
    id: LocalModelId,
    mode: "with-mmproj" | "gguf-only",
    opts: { askNotify: false; land: false; trigger: "upgrade" },
  ): Promise<void>;
  setActive(id: LocalModelId): Promise<void>;
  isTurnRunning(): boolean;
}

/**
 * Whether a worker may still finish the job: `running` (another watch or
 * the next launch picks it up), `resumable` (failed on an outage or
 * interrupted: the next launch resumes it), `gone` (cancelled, done
 * elsewhere, or no record).
 */
export function upgradeJobState(dataDir: string, model: Pick<LocalModelDef, "id">): UpgradeJobState {
  const job = readDownloadJob(dataDir, downloadJobId("chat", model.id));
  if (!job) return "gone";
  if (job.status === "running") return "running";
  if (job.status === "interrupted" || (job.status === "failed" && job.resumable)) return "resumable";
  return "gone";
}

/** The offer wired to the live config and disk. */
export function starterUpgradeOfferFor(host: StarterUpgradeHost): StarterUpgradeOffer {
  return new StarterUpgradeOffer({
    emit: (action) => host.emit(action),
    memoryPath: () => starterUpgradeMemoryPath(getConfig().paths.stateDir),
    download: (model) =>
      host.pullModel(model.id, model.supportsVision ? "with-mmproj" : "gguf-only", { askNotify: false, land: false, trigger: "upgrade" }),
    isDownloaded: (model) => isModelDownloaded(getConfig().paths.localModelsDataDir, model),
    jobState: (model) => upgradeJobState(getConfig().paths.localModelsDataDir, model),
    switchTo: (model) => host.setActive(model.id),
    isTurnRunning: () => host.isTurnRunning(),
  });
}
