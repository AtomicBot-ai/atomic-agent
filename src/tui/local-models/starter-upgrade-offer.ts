/**
 * ATO-4567: the desktop's upgrade strip (`desktop/renderer/upgrade-chat.js`,
 * ATO-1044 + ATO-1475) in terminal form.
 *
 * After the starter lands: ask before downloading the best model for this
 * machine, download it in the background without switching, then ask
 * "switch now / later". Each question is a line above the composer
 * answered with keys (`model-upgrade-prompt.ts`: ctrl+y, Esc, ctrl+d), plus
 * one chat line naming the `/model upgrade download | not-now | switch |
 * later` fallback; a bare `/model upgrade` repeats where the offer stands.
 * A switch asked for while a reply is running waits for that reply, as the
 * desktop's does.
 *
 * The download marker (`starter-upgrade-store.ts`) stays while a worker may
 * still finish the job: a download handed to another watch, a quit, a
 * failure or an interruption all leave it, so whoever adopts the job later
 * (this session or the next launch) gives it back here, fetched without
 * switching, and asks. It is cleared only when the files landed or the job
 * is gone.
 */

import type { LocalModelDef } from "../../local-llm/index.js";
import type { TuiAction } from "../tui-action.js";
import type { ModelUpgradeAnswer, ModelUpgradePrompt } from "./model-upgrade-prompt.js";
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
import { readStarterUpgradeMemory, writeStarterUpgradeMemory } from "./starter-upgrade-store.js";
import type { StarterUpgradeVerb } from "./starter-upgrade-verbs.js";

export type StarterUpgradePhase = "ask" | "downloading" | "ready";

/** What the job record says once a watch returned without the files: may a worker still finish it? */
export type UpgradeJobState = "running" | "resumable" | "gone";

export interface StarterUpgradeOfferDeps {
  emit(action: TuiAction): void;
  /** `<stateDir>/starter-upgrade.json`, read on use so a moved state dir is followed. */
  memoryPath(): string;
  /** Weights only: the download must not switch the model by itself. */
  download(model: LocalModelDef): Promise<void>;
  isDownloaded(model: LocalModelDef): boolean;
  jobState(model: LocalModelDef): UpgradeJobState;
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
  /** "Later" on the download question: no line for the rest of this run; `/model upgrade` still answers. */
  private askHidden = false;

  constructor(private readonly deps: StarterUpgradeOfferDeps) {}

  get phase(): StarterUpgradePhase | null {
    return this.phaseValue;
  }

  /**
   * True while the keyed line is up (a question to answer). The post-reply
   * offer waits for it: one offer line above the composer at a time.
   */
  get promptUp(): boolean {
    return this.currentPrompt() !== null;
  }

  /** The starter became the active model: name the bigger one, if any. Never throws. */
  async afterStarterLanded(landed: Pick<LocalModelDef, "id">): Promise<void> {
    if (this.phaseValue !== null) return;
    const memory = readStarterUpgradeMemory(this.deps.memoryPath());
    const plan = await (this.deps.plan ?? planStarterUpgrade)(landed, memory.declinedId);
    if (!plan || this.phaseValue !== null) return;
    this.model = plan.model;
    if (plan.kind === "ask") this.ask(plan.model);
    else this.offerSwitch(plan.model);
  }

  /**
   * A download job adopted by the orchestrator (launch, or a refresh after
   * another watch ended): when it is the one this offer started, the offer
   * takes it over (resume without switching, or ask to switch if it
   * finished) and answers true; the caller then skips its own landing,
   * which would switch unasked.
   */
  adopt(model: LocalModelDef): boolean {
    if (readStarterUpgradeMemory(this.deps.memoryPath()).downloadingId !== model.id) return false;
    this.model = model;
    if (this.deps.isDownloaded(model)) {
      writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: null });
      this.offerSwitch(model);
    } else {
      void this.startDownload(model, this.phaseValue === "downloading");
    }
    return true;
  }

  /** The line above the composer was answered with its keys. */
  async answer(answer: ModelUpgradeAnswer): Promise<void> {
    if (this.phaseValue === "ask") {
      if (answer === "yes") return this.command("download");
      if (answer === "never") return this.command("not-now");
      return this.command("later");
    }
    if (this.phaseValue === "ready") return this.command(answer === "yes" ? "switch" : "later");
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
      this.setPhase(null);
      this.say(notNowLine(model));
      return;
    }
    if (verb === "later" && this.phaseValue === "ask") {
      this.askHidden = true;
      this.showPrompt();
      this.say(`Later. ${upgradeName(model)} stays on offer: /model upgrade download gets it any time.`);
      return;
    }
    if (verb === "switch" && this.phaseValue === "ready") {
      this.setPhase(null);
      this.switchWhenIdle(model);
      return;
    }
    if (verb === "later" && this.phaseValue === "ready") {
      this.setPhase(null);
      this.say(laterLine(model));
      return;
    }
    // A bare `/model upgrade`, or a verb that does not fit the step: say where it stands.
    this.say(
      this.phaseValue === "ask" ? askLine(model) : this.phaseValue === "downloading" ? downloadingLine(model) : readyLine(model),
    );
  }

  private ask(model: LocalModelDef): void {
    this.askHidden = false;
    this.setPhase("ask");
    this.say(askLine(model));
  }

  private async startDownload(model: LocalModelDef, quiet = false): Promise<void> {
    this.setPhase("downloading");
    writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: model.id });
    if (!quiet) this.say(downloadingLine(model));
    try {
      await this.deps.download(model);
    } catch {
      // Judged below by what is on disk and what the job record says.
    }
    if (this.deps.isDownloaded(model)) {
      writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: null });
      this.offerSwitch(model);
      return;
    }
    const job = this.deps.jobState(model);
    // Handed to another watch (another pull started) or the app is closing:
    // the worker goes on, and its adoption comes back here.
    if (job === "running") return;
    // A failed or interrupted job keeps its marker so the next launch
    // resumes it without switching; a cancelled or vanished one does not.
    if (job === "gone") writeStarterUpgradeMemory(this.deps.memoryPath(), { downloadingId: null });
    this.askHidden = false;
    this.setPhase("ask");
    this.say(failedLine(model));
  }

  private offerSwitch(model: LocalModelDef): void {
    this.setPhase("ready");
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

  private setPhase(phase: StarterUpgradePhase | null): void {
    this.phaseValue = phase;
    this.showPrompt();
  }

  /** The keyed line mirrors the phase: a question for ask (unless put off) and ready, nothing otherwise. */
  private showPrompt(): void {
    this.deps.emit({ type: "model_upgrade_prompt_set", prompt: this.currentPrompt() });
  }

  private currentPrompt(): ModelUpgradePrompt | null {
    const model = this.model;
    const phase = this.phaseValue;
    return model && (phase === "ready" || (phase === "ask" && !this.askHidden))
      ? { phase, name: upgradeName(model), sizeLabel: model.sizeLabel }
      : null;
  }

  private say(text: string): void {
    this.deps.emit({ type: "system_message", text });
  }
}
