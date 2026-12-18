import type {
  EmbeddingModelRow,
  LocalModelRow,
} from "../local-models/local-models-panel-state.js";
import type { ModelDownloadTrigger } from "../../analytics/index.js";
import type { TuiAction } from "../tui-action.js";
import type { TuiAppCallbacks } from "../tui-app.js";
import type { TuiState } from "../tui-state.js";
import { activeProviderRemovalMessage } from "../../config/llm-provider-commands.js";
import { configureWizardKindForRow } from "../providers/providers-orchestrator.js";
import type { ProviderRow } from "../providers/providers-panel-state.js";
import { createProvidersWizardState } from "../providers/providers-wizard-state.js";
import type { LlmPanelRow } from "./llm-panel-selectors.js";
import { isLocalTextActive } from "./llm-panel-selectors.js";
import { nextMode } from "./llm-panel-reducer.js";

export function triggerLlmPrimary(
  row: LlmPanelRow | null,
  state: TuiState,
  dispatch: (action: TuiAction) => void,
  callbacks: TuiAppCallbacks,
  /** For a local model's download (ATO-4754): the composer passes `selector`; absent means the LLM pane. */
  trigger?: ModelDownloadTrigger,
): void {
  if (!row) return;
  switch (row.kind) {
    case "localTextModel":
      triggerLocalChatModel(row.model, state, callbacks, trigger);
      return;
    case "localEmbeddingModel":
      triggerLocalEmbeddingModel(row.model, state, callbacks);
      return;
    case "localDaemon":
      triggerDaemonAction(state, callbacks);
      return;
    case "localBackend":
      callbacks.onLocalModelsBackendPullRequested?.();
      return;
    case "cloudProvider":
      triggerCloudProvider(row, state, dispatch, callbacks);
      return;
    case "cloudChatModel":
      triggerCloudChatModel(row, state, dispatch, callbacks);
      return;
    case "cloudEmbeddingModel":
      triggerCloudEmbeddingModel(row, dispatch, callbacks);
      return;
    case "externalUrl":
      dispatch({ type: "llm_external_url_draft_set", value: row.url });
      return;
  }
}

/** Move `delta` panes (right = +1, left = -1), wrapping at both ends. */
export function switchLlmMode(
  state: TuiState,
  dispatch: (action: TuiAction) => void,
  delta = 1,
): void {
  dispatch({
    type: "llm_mode_set",
    mode: nextMode(state.llmPanel.mode, delta),
  });
}

export function openProviderConfig(
  state: TuiState,
  dispatch: (action: TuiAction) => void,
): void {
  const configurable = (row: ProviderRow): boolean =>
    configureWizardKindForRow(row) !== null;
  const provider =
    state.providersPanel.rows.find(
      (row) => configurable(row) && row.isActiveText,
    ) ?? state.providersPanel.rows.find(configurable);
  if (provider) openProviderConfigFor(provider, dispatch);
  else {
    dispatch({
      type: "providers_wizard_opened",
      wizard: createProvidersWizardState("add"),
    });
  }
}

export function openAddProvider(dispatch: (action: TuiAction) => void): void {
  dispatch({
    type: "providers_wizard_opened",
    wizard: createProvidersWizardState("add"),
  });
}

export function activateProviderEmbedding(
  state: TuiState,
  callbacks: TuiAppCallbacks,
): void {
  const active = state.providersPanel.rows.find(
    (row) =>
      row.isActiveText && row.kind !== "llama-server" && row.embeddingModel,
  );
  if (active) callbacks.onProvidersSetActiveEmbedding?.(active.id);
}

export function triggerDaemonAction(
  state: TuiState,
  callbacks: TuiAppCallbacks,
): void {
  const running =
    state.localModelsPanel.daemon.running ||
    state.localModelsPanel.daemonPhase === "starting";
  if (running) callbacks.onLocalModelsDaemonStopRequested?.();
  else callbacks.onLocalModelsDaemonStartRequested?.();
}

function triggerCloudProvider(
  row: Extract<LlmPanelRow, { kind: "cloudProvider" }>,
  state: TuiState,
  dispatch: (action: TuiAction) => void,
  callbacks: TuiAppCallbacks,
): void {
  if (!row.available) {
    openProviderConfigFor(row.provider, dispatch);
    return;
  }
  callbacks.onProvidersSetActiveText?.(row.provider.id);
  stopLocalDaemonsForCloudSelection(state, callbacks);
}

/** A pull already in flight for this exact model — pressing Enter again must not restart it. */
function isPullInFlight(
  state: TuiState,
  kind: "chat" | "embedding",
  modelId: string,
): boolean {
  const pull =
    kind === "chat"
      ? state.localModelsPanel.pull
      : state.localModelsPanel.embeddingPull;
  return Boolean(
    pull && !pull.error && pull.kind === kind && pull.modelId === modelId,
  );
}

function triggerLocalChatModel(
  model: LocalModelRow,
  state: TuiState,
  callbacks: TuiAppCallbacks,
  trigger?: ModelDownloadTrigger,
): void {
  if (isPullInFlight(state, "chat", model.id)) return;
  // The trigger is passed only when given, so the host's default stays in charge.
  const pull = (mode: "with-mmproj" | "mmproj-only"): void => void (trigger
    ? callbacks.onLocalModelsPullRequested?.(model.id, mode, trigger)
    : callbacks.onLocalModelsPullRequested?.(model.id, mode));
  if (!model.downloaded) return pull("with-mmproj");
  if (!model.active) {
    if (trigger) callbacks.onLocalModelsSetActiveRequested?.(model.id, trigger);
    else callbacks.onLocalModelsSetActiveRequested?.(model.id);
  }
  if (!isLocalTextActive(state)) callbacks.onProvidersSetActiveText?.("local-llama");
  const chatUp =
    state.localModelsPanel.daemon.running ||
    state.localModelsPanel.daemonPhase === "starting";
  if (model.active && !chatUp) callbacks.onLocalModelsDaemonStartRequested?.();
  // A vision row whose projector is not here yet: the weights work on
  // their own, so the model goes live first and the projector follows.
  // A projector the repo stopped serving then costs vision, not the model.
  if (model.mmprojStatus === "missing") pull("mmproj-only");
}

function triggerLocalEmbeddingModel(
  model: EmbeddingModelRow,
  state: TuiState,
  callbacks: TuiAppCallbacks,
): void {
  const daemon = state.localModelsPanel.embeddingDaemon;
  const localProviderActive = state.providersPanel.rows.some(
    (row) => row.id === "local-llama" && row.isActiveEmbedding,
  );
  if (isPullInFlight(state, "embedding", model.id)) return;
  if (!model.downloaded) {
    callbacks.onLocalModelsEmbeddingPullRequested?.(model.id);
    callbacks.onProvidersSetActiveEmbedding?.("local-llama");
    return;
  }
  if (!model.active) {
    callbacks.onLocalModelsEmbeddingSetActiveRequested?.(model.id);
    callbacks.onProvidersSetActiveEmbedding?.("local-llama");
    return;
  }
  if (!localProviderActive)
    callbacks.onProvidersSetActiveEmbedding?.("local-llama");
  if (!daemon?.enabled) {
    callbacks.onLocalModelsEmbeddingToggleEnabledRequested?.();
    return;
  }
  if (!daemon.running) callbacks.onLocalModelsEmbeddingStartRequested?.();
}

function triggerCloudChatModel(
  row: Extract<LlmPanelRow, { kind: "cloudChatModel" }>,
  state: TuiState,
  dispatch: (action: TuiAction) => void,
  callbacks: TuiAppCallbacks,
): void {
  if (!row.available) {
    openProviderConfigFor(row.provider, dispatch);
    return;
  }
  // Every model row selects directly now, openai-compatible included:
  // the inline Cloud-pane list renders the full `/v1/models` catalog as
  // first-class rows (with a live fetch behind `ensureInlineModels`), so
  // Enter no longer needs to detour through the picker modal (#62).
  callbacks.onProvidersSelectChatModel?.(row.providerId, row.modelId);
  stopLocalDaemonsForCloudSelection(state, callbacks);
}

function triggerCloudEmbeddingModel(
  row: Extract<LlmPanelRow, { kind: "cloudEmbeddingModel" }>,
  dispatch: (action: TuiAction) => void,
  callbacks: TuiAppCallbacks,
): void {
  if (!row.available) {
    openProviderConfigFor(row.provider, dispatch);
    return;
  }
  callbacks.onProvidersSelectEmbeddingModel?.(row.providerId, row.modelId);
  callbacks.onLocalModelsEmbeddingDisableRequested?.();
}

export function openProviderConfigFor(
  provider: ProviderRow,
  dispatch: (action: TuiAction) => void,
): void {
  const kind = configureWizardKindForRow(provider);
  if (!kind) return;
  dispatch({
    type: "providers_wizard_opened",
    wizard: createProvidersWizardState("configure", {
      providerId: provider.id,
      kind,
      ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      ...(provider.chatModel ? { chatModel: provider.chatModel } : {}),
    }),
  });
}

/**
 * The chat route just moved to a cloud model: free the local chat
 * server. Only the chat side goes (ATO-376); the embedding model keeps
 * memory search working on the cloud route. A host without the
 * chat-only seam falls back to the full stop. The `s` key and Stop keep
 * calling the full stop.
 */
export function stopLocalDaemonsForCloudSelection(
  state: TuiState,
  callbacks: TuiAppCallbacks,
): void {
  const localRunning =
    state.localModelsPanel.daemon.running ||
    state.localModelsPanel.daemonPhase === "starting";
  if (!localRunning) return;
  const stop =
    callbacks.onLocalModelsChatStopForCloudRequested ??
    callbacks.onLocalModelsDaemonStopRequested;
  void stop?.();
}

/**
 * `d` on the Cloud pane: open the remove-provider confirm for the
 * provider row under the cursor. Model rows and anything that is not a
 * cloud provider row are a quiet no-op, like `d` on a non-link row of
 * the Fallback pane.
 *
 * The active text provider is refused with a status line instead of a
 * confirm, before the operator is asked anything. `removeLlmProvider`
 * refuses it too, on the file it reads, so a stale row cannot get
 * through and silently re-point chat at `local-llama`. Same rule as the
 * Fallback pane, where the active head cannot be removed either: switch
 * first, then remove.
 */
export function requestCloudProviderRemoval(
  row: LlmPanelRow | null,
  dispatch: (action: TuiAction) => void,
): void {
  if (row?.kind !== "cloudProvider") return;
  const provider = row.provider;
  // Belt and braces: the Cloud pane never lists the local provider, and
  // `removeLlmProvider` refuses `local-llama` on its own.
  if (provider.kind === "llama-server") return;
  if (provider.isActiveText) {
    dispatch({
      type: "providers_status",
      source: "cloud",
      line: activeProviderRemovalMessage(provider.id),
    });
    return;
  }
  dispatch({ type: "providers_remove_opened", id: provider.id });
}
