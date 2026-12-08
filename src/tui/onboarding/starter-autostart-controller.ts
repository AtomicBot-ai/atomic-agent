/**
 * ATO-4564: the starter model's download, seen from the chat.
 *
 * The desktop's `starter-chat.js` in terminal form: one line when the
 * download starts, a message typed meanwhile waits in the queue instead of
 * bouncing back to the editor, one line when the model answers, one line if
 * the download fails. Esc picks something else (the first-run picker), which
 * stops the starter download first: a person who chose another model does
 * not want 1.3 GB they did not ask for.
 *
 * The download itself is `LocalModelsOrchestrator.pullModel`, the same path
 * the picker uses: it fetches the engine first on a fresh install, lands the
 * model and starts the server. Progress is the status bar's download chip,
 * as for any pull.
 */

import { getConfig } from "../../config/index.js";
import { getLocalModelDef, isBackendDownloaded, type LocalModelId } from "../../local-llm/index.js";
import { isCloudTextProviderReady } from "../local-backend-readiness.js";
import type { TuiAction } from "../tui-action.js";
import {
  STARTER_MESSAGE_WAITS,
  STARTER_READY_LINE,
  starterDownloadingLine,
  starterFailedLine,
} from "./starter-autostart.js";

/** `null` until `begin`; `ready` and a picked alternative end its say. */
export type StarterPhase = "downloading" | "installing" | "ready" | "failed";

export interface StarterAutostartBus {
  emit(action: TuiAction): void;
  subscribe(listener: (action: TuiAction) => void): () => void;
}

export interface StarterModelPuller {
  pullModel(
    id: LocalModelId,
    mode?: "with-mmproj" | "gguf-only" | "mmproj-only",
    opts?: { askNotify?: boolean; trigger?: "first_run" },
  ): Promise<void>;
  /** The engine alone (coalesced with any other caller's). */
  pullBackend(): Promise<void>;
  cancelPull(kind: "chat"): Promise<void>;
}

export interface StarterAutostartOptions {
  /** A cloud route chosen meanwhile answers now: nothing waits for the starter (desktop `starterHoldsSend`). */
  cloudReady?: () => boolean;
  /** The engine is on disk already, so the weights can start at once. */
  backendReady?: () => boolean;
}

export class StarterAutostart {
  private phaseValue: StarterPhase | null = null;
  private toldWaiting = false;
  private startedId: LocalModelId | null = null;
  /** The starter's weights pull started (its worker may not report progress yet). */
  private weightsStarted = false;
  /** The starter's weights reported progress, so a cancel reaches the worker. */
  private weightsRunning = false;
  /**
   * Esc landed between the weights' start and their first progress report
   * (a cancel before then finds no worker): stop them at that report,
   * unless the person picks a model meanwhile, the starter included.
   */
  private stopAtProgress = false;
  private readonly cloudReady: () => boolean;
  private readonly backendReady: () => boolean;

  constructor(
    private readonly bus: StarterAutostartBus,
    private readonly models: StarterModelPuller,
    options: StarterAutostartOptions = {},
  ) {
    this.cloudReady = options.cloudReady ?? isCloudTextProviderReady;
    this.backendReady =
      options.backendReady ??
      (() => {
        const cfg = getConfig();
        return isBackendDownloaded(cfg.paths.localModelsDataDir, cfg.localModels.managed.engine);
      });
    bus.subscribe((action) => this.observe(action));
  }

  get phase(): StarterPhase | null {
    return this.phaseValue;
  }

  /**
   * Start the download and say so. Called once, by the launch that decided
   * to (tui-command). The engine comes first on a fresh install; Esc while
   * it downloads means the starter's weights never start (the engine is
   * kept: every local model needs it).
   */
  begin(modelId: LocalModelId): void {
    if (this.phaseValue !== null) return;
    this.phaseValue = "downloading";
    this.startedId = modelId;
    this.bus.emit({
      type: "system_message",
      text: starterDownloadingLine(getLocalModelDef(modelId).sizeLabel),
    });
    void this.fetch(modelId);
  }

  private async fetch(modelId: LocalModelId): Promise<void> {
    if (!this.backendReady()) {
      await this.models.pullBackend();
      // Esc (another pick) or an engine failure happened meanwhile.
      if (this.phaseValue !== "downloading" || !this.backendReady()) return;
    }
    await this.models.pullModel(modelId, "with-mmproj", { askNotify: false, trigger: "first_run" });
  }

  /**
   * A message sent before the model is ready: park it and answer true. A
   * queued message drained early goes back to the head, a new one to the
   * tail. While the weights download every message parks. Once they are on
   * disk (the server is starting) a new message parks only behind ones
   * already parked, so typing order survives (A, B parked, C after them);
   * with none parked it runs and waits for the model switch the usual way
   * (`waitForSwitch`), which also reports a server that failed to start.
   */
  holdMessage(
    text: string,
    fromQueue: boolean,
    park: (text: string, atFront: boolean) => void,
    queued = 0,
  ): boolean {
    if (this.cloudReady()) return false;
    const holding =
      this.phaseValue === "downloading" || (this.phaseValue === "installing" && !fromQueue && queued > 0);
    if (!holding) return false;
    park(text, fromQueue);
    if (!fromQueue && !this.toldWaiting) {
      this.toldWaiting = true;
      this.bus.emit({ type: "composer_notice", text: STARTER_MESSAGE_WAITS });
    }
    return true;
  }

  /** The managed server came up (every start path reports here): the starter answers now. */
  noteDaemonReady(): void {
    if (this.phaseValue !== "installing" && this.phaseValue !== "downloading") return;
    this.phaseValue = "ready";
    this.bus.emit({ type: "system_message", text: STARTER_READY_LINE });
  }

  /** The person picked a model to download (the picker, `/model pull`, the Models tab): nothing of theirs is stopped. */
  noteUserPick(): void {
    this.stopAtProgress = false;
  }

  /**
   * Esc on an empty composer while the starter is still coming (or failed):
   * stop it and open the picker. Answers whether Esc was used; otherwise Esc
   * keeps its usual meaning (the menu).
   */
  pickAnother(openPicker: () => void): boolean {
    if (this.phaseValue !== "downloading" && this.phaseValue !== "failed") return false;
    const wasDownloading = this.phaseValue === "downloading";
    // Cleared first: the cancelled pull reports a failure this must not echo,
    // and `fetch` reads it to skip the weights after the engine.
    this.phaseValue = null;
    if (wasDownloading && this.weightsRunning) void this.models.cancelPull("chat");
    else if (wasDownloading && this.weightsStarted) this.stopAtProgress = true;
    openPicker();
    return true;
  }

  private observe(action: TuiAction): void {
    if (action.type === "local_models_pull_started" && action.pull.kind === "chat") {
      if (action.pull.modelId === this.startedId && this.phaseValue === "downloading") this.weightsStarted = true;
      // Another model's pull: the starter is not coming.
      else this.stopAtProgress = false;
      return;
    }
    if (action.type === "local_models_pull_progress" && action.kind === "chat") {
      if (this.stopAtProgress) {
        this.stopAtProgress = false;
        void this.models.cancelPull("chat");
      } else if (this.phaseValue === "downloading" && this.weightsStarted) {
        this.weightsRunning = true;
      }
      return;
    }
    if (this.phaseValue === "downloading") {
      if (action.type === "local_models_pull_finished" && action.kind === "chat") {
        this.phaseValue = "installing";
        return;
      }
      if (action.type === "local_models_pull_failed" && (action.kind === "chat" || action.kind === "backend")) {
        this.phaseValue = "failed";
        this.bus.emit({ type: "system_message", text: starterFailedLine(action.error), variant: "warn" });
      }
      return;
    }
    // The weights landed but the landing itself failed (the server did
    // not start): say so once, Esc still picks another.
    if (this.phaseValue === "installing" && action.type === "local_models_pull_failed" && action.kind === "chat") {
      this.phaseValue = "failed";
      this.bus.emit({ type: "system_message", text: starterFailedLine(action.error), variant: "warn" });
    }
  }
}
