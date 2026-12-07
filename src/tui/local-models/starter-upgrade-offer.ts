/**
 * ATO-4567: the desktop's upgrade strip (`desktop/renderer/upgrade-chat.js`,
 * ATO-1044 + ATO-1475) in terminal form.
 *
 * After the starter lands: ask before downloading the best model for this
 * machine, download it in the background without switching, then ask
 * "switch now / later". Each step is one chat line naming the command that
 * answers it (`/model upgrade download | not-now | switch | later`); a bare
 * `/model upgrade` repeats where the offer stands. A switch asked for while
 * a reply is running waits for that reply, as the desktop's does.
 */

import { getConfig } from "../../config/index.js";
import { isModelDownloaded, type LocalModelDef, type LocalModelId } from "../../local-llm/index.js";
import type { TuiAction } from "../tui-action.js";
import {
  askLine,
  downloadingLine,
  failedLine,
  laterLine,
  NOTHING_OFFERED_LINE,
  notNowLine,
  planStarterUpgrade,
  readyLine,
  switchingLine,
  upgradeName,
  type StarterUpgradePlan,
} from "./starter-upgrade.js";
import {
  readStarterUpgradeMemory,
  starterUpgradeMemoryPath,
  writeStarterUpgradeMemory,
} from "./starter-upgrade-store.js";
import type { StarterUpgradeVerb } from "./starter-upgrade-verbs.js";


export type StarterUpgradePhase = "ask" | "downloading" | "ready";

export interface StarterUpgradeOfferDeps {
  emit(action: TuiAction): void;
  /** `<stateDir>/starter-upgrade.json`, read on use so a moved state dir is followed. */
  memoryPath(): string;
  /** Weights only: the download must not switch the model by itself. */
  download(model: LocalModelDef): Promise<void>;
  isDownloaded(model: LocalModelDef): boolean;
  /** The usual local pick (`LocalModelsOrchestrator.setActive`). */
  switchTo(model: LocalModelDef): Promise<void>;
  isTurnRunning(): boolean;
  plan?: (landed: Pick<LocalModelDef, "id">, declinedId: string | null) => Promise<StarterUpgradePlan>;
  /** How often a held switch re-checks the running reply. Default 1s. */
  holdPollMs?: number;
}

export class StarterUpgradeOffer {
  private phaseValue: StarterUpgradePhase | null = null;
  private model: LocalModelDef | null = null;

  constructor(private readonly deps: StarterUpgradeOfferDeps) {}

  get phase(): StarterUpgradePhase | null {
    return this.phaseValue;
  }

  /** The starter became the active model: name the bigger one, if any. Never throws. */
  async afterStarterLanded(landed: Pick<LocalModelDef, "id">): Promise<void> {
    if (this.phaseValue !== null) return;
    const memory = readStarterUpgradeMemory(this.deps.memoryPath());
    const plan = await (this.deps.plan ?? planStarterUpgrade)(landed, memory.declinedId);
    if (!plan || this.phaseValue !== null) return;
    this.model = plan.model;
    this.phaseValue = plan.kind === "ask" ? "ask" : "ready";
    this.say(plan.kind === "ask" ? askLine(plan.model) : readyLine(plan.model));
  }

  /**
   * An adopted download job at launch: when it is the one this offer
   * started, the offer takes it over (resume without switching, or ask
   * to switch if it finished) and answers true; the caller then skips its
   * own landing, which would switch unasked.
   */
  adopt(model: LocalModelDef): boolean {
    if (readStarterUpgradeMemory(this.deps.memoryPath()).downloadingId !== model.id) return false;
    this.model = model;
    if (this.deps.isDownloaded(model)) this.offerSwitch(model);
    else void this.startDownload(model);
    return true;
  }

  /** `/model upgrade [verb]`. */
  async command(verb: StarterUpgradeVerb): Promise<void> {
    const model = this.model;
    if (!model || this.phaseValue === null) {
      this.say(NOTHING_OFFERED_LINE);
      return;
    }
    if (verb === "download" && this.phaseValue === "ask") return this.startDownload(model);
    if (verb === "not-now" && this.phaseValue === "ask") {
      writeStarterUpgradeMemory(this.deps.memoryPath(), { declinedId: model.id });
      this.phaseValue = null;
      this.say(notNowLine(model));
      return;
    }
    if (verb === "switch" && this.phaseValue === "ready") {
      this.phaseValue = null;
      this.switchWhenIdle(model);
      return;
    }
    if (verb === "later" && this.phaseValue === "ready") {
      this.phaseValue = null;
      this.say(laterLine(model));
      return;
    }
    // A bare `/model upgrade`, or a verb that does not fit the step: say where it stands.
    this.say(
      this.phaseValue === "ask" ? askLine(model) : this.phaseValue === "downloading" ? downloadingLine(model) : readyLine(model),
    );
  }

  private async startDownload(model: LocalModelDef): Promise<void> {
    this.phaseValue = "downloading";
    writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: model.id });
    this.say(downloadingLine(model));
    try {
      await this.deps.download(model);
    } catch {
      // Reported below by what is (not) on disk.
    }
    writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: null });
    if (this.deps.isDownloaded(model)) {
      this.offerSwitch(model);
      return;
    }
    // Back to the question, so `download` is the retry.
    this.phaseValue = "ask";
    this.say(failedLine(model));
  }

  private offerSwitch(model: LocalModelDef): void {
    this.phaseValue = "ready";
    this.say(readyLine(model));
  }

  private switchWhenIdle(model: LocalModelDef): void {
    if (!this.deps.isTurnRunning()) {
      this.say(switchingLine(model));
      void this.deps.switchTo(model);
      return;
    }
    this.say(`${upgradeName(model)} takes over when the current reply finishes.`);
    const poll = (): void => {
      const timer = setTimeout(() => {
        if (this.deps.isTurnRunning()) return poll();
        this.say(switchingLine(model));
        void this.deps.switchTo(model);
      }, this.deps.holdPollMs ?? 1000);
      timer.unref?.();
    };
    poll();
  }

  private say(text: string): void {
    this.deps.emit({ type: "system_message", text });
  }
}

/** What `LocalModelsOrchestrator` lends the offer. */
export interface StarterUpgradeHost {
  emit(action: TuiAction): void;
  pullModel(
    id: LocalModelId,
    mode: "with-mmproj" | "gguf-only",
    opts: { askNotify: false; land: false },
  ): Promise<void>;
  setActive(id: LocalModelId): Promise<void>;
  isTurnRunning(): boolean;
}

/** The offer wired to the live config and disk. */
export function starterUpgradeOfferFor(host: StarterUpgradeHost): StarterUpgradeOffer {
  return new StarterUpgradeOffer({
    emit: (action) => host.emit(action),
    memoryPath: () => starterUpgradeMemoryPath(getConfig().paths.stateDir),
    download: (model) =>
      host.pullModel(model.id, model.supportsVision ? "with-mmproj" : "gguf-only", { askNotify: false, land: false }),
    isDownloaded: (model) => isModelDownloaded(getConfig().paths.localModelsDataDir, model),
    switchTo: (model) => host.setActive(model.id),
    isTurnRunning: () => host.isTurnRunning(),
  });
}
