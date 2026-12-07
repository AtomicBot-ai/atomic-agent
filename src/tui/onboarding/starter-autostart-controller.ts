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

import { getLocalModelDef, type LocalModelId } from "../../local-llm/index.js";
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
    opts?: { askNotify?: boolean },
  ): Promise<void>;
  cancelPull(kind: "chat"): Promise<void>;
}

export class StarterAutostart {
  private phaseValue: StarterPhase | null = null;
  private toldWaiting = false;
  private startedId: LocalModelId | null = null;
  /**
   * Esc picked another before the starter's weights were reported running
   * (the engine comes first on a fresh install, and a pull is only
   * cancellable once its worker reports progress): stop it at its first
   * progress report. Dropped when another chat model starts instead.
   */
  private stopPending = false;
  /** The starter's weights reported progress, so a cancel reaches the worker. */
  private weightsRunning = false;

  constructor(
    private readonly bus: StarterAutostartBus,
    private readonly models: StarterModelPuller,
    /** A cloud route chosen meanwhile answers now: nothing waits for the starter (desktop `starterHoldsSend`). */
    private readonly cloudReady: () => boolean = isCloudTextProviderReady,
  ) {
    bus.subscribe((action) => this.observe(action));
  }

  get phase(): StarterPhase | null {
    return this.phaseValue;
  }

  /** Start the download and say so. Called once, by the launch that decided to (tui-command). */
  begin(modelId: LocalModelId): void {
    if (this.phaseValue !== null) return;
    this.phaseValue = "downloading";
    this.startedId = modelId;
    this.bus.emit({
      type: "system_message",
      text: starterDownloadingLine(getLocalModelDef(modelId).sizeLabel),
    });
    void this.models.pullModel(modelId, "with-mmproj", { askNotify: false });
  }

  /**
   * A message sent before the model is ready: park it and answer true. A
   * queued message drained early goes back to the head, a new one to the
   * tail, so typing order survives. False once the weights are on disk:
   * from there the landing holds the model switch, and a turn waits for it
   * the way it waits for any model switch (`waitForSwitch`), which also
   * reports a server that failed to start instead of parking forever.
   */
  holdMessage(text: string, fromQueue: boolean, park: (text: string, atFront: boolean) => void): boolean {
    if (this.phaseValue !== "downloading" || this.cloudReady()) return false;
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

  /**
   * Esc on an empty composer while the starter is still coming (or failed):
   * stop it and open the picker. Answers whether Esc was used; otherwise Esc
   * keeps its usual meaning (the menu).
   */
  pickAnother(openPicker: () => void): boolean {
    if (this.phaseValue !== "downloading" && this.phaseValue !== "failed") return false;
    const wasDownloading = this.phaseValue === "downloading";
    // Cleared first: the cancelled pull reports a failure this must not echo.
    this.phaseValue = null;
    // The engine download, when it is still running, is left to finish:
    // every local model needs it. The starter's weights are stopped now,
    // or as soon as they start if the engine was still on its way.
    if (wasDownloading && this.weightsRunning) void this.models.cancelPull("chat");
    else if (wasDownloading) this.stopPending = true;
    openPicker();
    return true;
  }

  private observe(action: TuiAction): void {
    if (action.type === "local_models_pull_started" && action.pull.kind === "chat") {
      // Another model's pull (the picker Esc opened): the starter is not coming.
      if (action.pull.modelId !== this.startedId) this.stopPending = false;
      return;
    }
    if (action.type === "local_models_pull_progress" && action.kind === "chat") {
      if (this.stopPending) {
        this.stopPending = false;
        void this.models.cancelPull("chat");
      } else if (this.phaseValue === "downloading") {
        this.weightsRunning = true;
      }
      return;
    }
    // The engine failed: the starter's pull ends there, nothing to stop later.
    if (action.type === "local_models_pull_failed" && action.kind === "backend") this.stopPending = false;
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
