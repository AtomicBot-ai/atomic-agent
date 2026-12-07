import { createSessionCompactionHandler } from "./route-compaction.js";
import { createRollbackLastTurnHandler } from "./route-rollback-last-turn.js";
import { createListPreviousRepliesHandler, createRestorePreviousReplyHandler } from "./route-previous-replies.js";
import { createListMessageVersionsHandler, createSwitchVersionHandler } from "./route-message-versions.js";
import { createForkSessionHandler, createListRewindPointsHandler, createRewindHandler } from "./route-session-rewind.js";
import { createResumeInterruptedTurnHandler } from "./route-resume-interrupted-turn.js";
import type { RouteDefinition } from "./http-server.js";
import {
  createDeleteLogbookEntriesHandler,
  createLogbookDayHandler,
  createLogbookIndicatorHandler,
  createLogbookSettingsHandler,
  createLogbookStatusHandler,
} from "./route-logbook.js";

import { createChatCompletionsHandler } from "./openai-chat-completions.js";
import {
  createAnthropicCountTokensHandler,
  createAnthropicMessagesHandler,
} from "./anthropic-messages.js";
import { createResponsesHandler } from "./openai-responses.js";
import { createAgUiRunHandler } from "./route-ag-ui.js";
import { createCancelCompletionHandler } from "./openai-completions-cancel.js";
import { createHealthHandler } from "./route-health.js";
import { createLocalModelRecheckHandler } from "./route-local-model-recheck.js";
import { createModelTiersHandler } from "./route-model-tiers.js";
import { createUsageHandler } from "./route-usage.js";
import { createModelsHandler } from "./route-models.js";
import { createCapabilitiesHandler } from "./route-capabilities.js";
import {
  createAnswerMcpElicitationHandler,
  createListMcpElicitationsHandler,
} from "./route-mcp-elicitation.js";
import {
  createGetConfigHandler,
  createPatchConfigHandler,
  createPutConfigHandler,
} from "./route-config.js";
import { createGetSecretsHandler, createPutSecretHandler } from "./route-secrets.js";
import {
  createGetSkillHandler,
  createInstallSkillHandler,
  createListSkillsHandler,
  createUninstallSkillHandler,
} from "./route-skills.js";
import {
  createProjectTrustAnswerHandler,
  createProjectTrustStatusHandler,
} from "./route-project-trust.js";
import { createListCommandsHandler, createRenderCommandHandler } from "./route-commands.js";
import {
  createFallbackLocalQuestionAnswerHandler,
  createFallbackLocalQuestionStatusHandler,
} from "./route-fallback-local-question.js";
import {
  createPostReplyOfferAnswerHandler,
  createPostReplyOfferNextHandler,
} from "./route-post-reply-offers.js";
import {
  createAckUndeliveredSteersHandler,
  createDeleteSessionHandler,
  createGetSessionHandler,
  createGetSessionNextStepHandler,
  createGetUndeliveredSteersHandler,
  createListSessionsHandler,
  createSearchSessionsHandler,
  createSteerSessionHandler,
} from "./route-sessions.js";
import { createRenameSessionHandler } from "./route-session-title.js";
import { createGetSessionGoalHandler, createSessionGoalActionHandler } from "./route-session-goal.js";
import { createExportSessionHandler } from "./route-session-export.js";
import { createSetSessionArchivedHandler } from "./route-session-archived.js";
import {
  createListShellJobsHandler,
  createShellJobInputHandler,
  createShellJobOutputHandler,
  createShellJobResizeHandler,
  createStopShellJobHandler,
} from "./route-shell-jobs.js";
import { createSetSessionTrashedHandler } from "./route-session-trashed.js";
import {
  createEscalateFusionWorkerHandler,
  createListFusionWorkersHandler,
  createSteerFusionWorkerHandler,
  createStopFusionWorkerHandler,
} from "./route-fusion-workers.js";
import {
  createApprovalEventsHandler,
  createResolveApprovalHandler,
} from "./route-approval.js";
import { createAnswerQuestionHandler } from "./route-question.js";
import { createShellSecretHandler } from "./route-shell-secret.js";
import {
  createAddApprovalRuleHandler,
  createDeleteApprovalRuleHandler,
  createListApprovalRulesHandler,
} from "./route-approval-rules.js";
import {
  createCancelTaskHandler,
  createCreateTaskHandler,
  createDrainTasksHandler,
  createGetTaskHandler,
  createListTasksHandler,
  createRunTaskHandler,
  createWakeTasksHandler,
} from "./route-tasks.js";
import {
  createListTaskRunsHandler,
  createPauseTaskHandler,
  createResumeTaskHandler,
} from "./route-task-controls.js";
import {
  createTaskBoardHandler,
  createUpdateTaskBoardCardHandler,
} from "./route-task-board.js";
import {
  createAddBoardCommentHandler,
  createBoardProfilesHandler,
  createListBoardCommentsHandler,
} from "./route-task-board-comments.js";
import {
  createAcceptIdeaHandler,
  createDismissIdeaHandler,
  createListIdeasHandler,
  createRefreshIdeasHandler,
} from "./route-ideas.js";
import { createStarterSuggestionsHandler } from "./route-starter-suggestions.js";
import { createWebhookHandler } from "./route-webhooks.js";
import { createListWebhooksHandler } from "./route-webhooks-list.js";
import {
  createCreateWebhookHandler,
  createDeleteWebhookHandler,
} from "./route-webhooks-admin.js";
import { createCodingModeHandlers } from "./route-coding-mode.js";
import { createGetOfflineModeHandler, createSetOfflineModeHandler } from "./route-offline-mode.js";
import { createGetPrivacyShieldHandler, createSetPrivacyShieldHandler } from "./route-privacy-shield.js";
import { createContextPreviewHandler } from "./route-context-preview.js";
import { createPlainCompleteHandler } from "./route-complete.js";
import { createSideQuestionHandler } from "./route-side-question.js";
import { createCouncilHandler } from "./route-council.js";
import {
  createMcpOAuthHandlers,
  createRestartMcpServerHandler,
  createSetMcpServerEnabledHandler,
} from "./route-mcp.js";
import { createTelegramPairingHandlers } from "./route-telegram-pairing.js";
import { createSetActiveLlmHandler } from "./route-llm-active.js";
import { createLocalModelsTextHandler } from "./route-local-models.js";
import {
  createPanelIconPngHandler,
  createPanelIconSvgHandler,
  createPanelManifestHandler,
  createPanelPageHandler,
  createPanelScriptHandler,
} from "./route-panel.js";
import { createSetSessionWorkingDirHandler } from "./session-working-dir.js";
import { createPairPageHandler, createPairRedeemHandler } from "./route-device-pairing.js";
import { createPairCodePageHandler, createPairCodeRedeemHandler } from "./route-pair-code.js";
import { createDevicePairingHandler, createListDevicesHandler, createRevokeDeviceHandler } from "./route-devices.js";
import type { DeviceSessions } from "./device-sessions.js";
import { createRestoreFileHandler } from "./route-fs-restore.js";
import { createReconnectMemoryEmbeddingsHandler } from "./route-memory-embeddings.js";
import * as importFacts from "./route-import-facts.js";
import { createAddFileFolderHandler, createFileIndexStatusHandler, createListFileFoldersHandler, createRemoveFileFolderHandler, createRetrySkippedFilesHandler } from "./route-files.js";
import { createExpandMentionsHandler, createProblemsHandler } from "./route-mentions.js";
import {
  createDeleteMemoryNoteHandler,
  createDeleteProfileFactHandler,
  createEditMemoryNoteHandler,
  createEditProfileFactHandler,
  createListMemoryNotesHandler,
  createListProfileFactsHandler,
  createProfileFactHistoryHandler,
} from "./route-memory.js";
import {
  createListMemoryChangesHandler,
  createRestoreMemoryChangeHandler,
  createRestoreProfileVersionHandler,
} from "./route-memory-history.js";
import { createTelegramChannelHandler } from "./route-telegram-channel.js";
import { createDiscordChannelHandler } from "./route-discord-channel.js";
import { createMetricsHandler } from "./route-metrics.js";
import { a2aRoutes, type A2aOptions } from "./route-a2a.js";
import { createMcpEndpointHandlers, MCP_ENDPOINT_PATH } from "./route-mcp-endpoint.js";
import type { PrometheusRegistry } from "../tracing/prometheus-registry.js";
import { createRawModelHandlers, RAW_MODEL_PREFIX, type RawModelHandlers, type RawModelShareDeps } from "./route-raw-model.js";
import { createModelShareHandlers } from "./route-model-share.js";
import type { ModelShareListener } from "./model-share-listener.js";
import { createLocalModelHandlers, LOCAL_MODEL_PREFIX, type LocalModelDeps } from "./route-local-model.js";

export interface RouteTableOptions {
  /**
   * What the runtime counted since boot, for `GET /metrics` (ATO-646).
   * Without it the route still answers the readings it takes at scrape
   * time (turns running, tasks per status).
   */
  metricsRegistry?: PrometheusRegistry;
  /**
   * ATO-693: the A2A agent card and JSON-RPC endpoint (route-a2a.ts).
   * Off unless serve was started with `--a2a`; `null`/omitted leaves both
   * routes out of the table, so they answer 404.
   */
  a2a?: A2aOptions | null;
  /** ATO-2336: what the raw model routes read; tests inject their own (route-raw-model.ts). */
  rawModel?: RawModelShareDeps;
  /**
   * ATO-2483: serve's raw handlers, shared with the share listener so both
   * keep one in-flight cap and one auth throttle. Omitted, they are made here.
   */
  rawModelHandlers?: RawModelHandlers;
  /** ATO-2483: the share listener `POST /api/model-share` opens and closes; omitted, only the setting is written. */
  modelShare?: ModelShareListener | null;
  /** ATO-2308: phones paired by QR. Omitted, the pairing routes answer 404. */
  devices?: DeviceSessions | null;
  /** ATO-2447: where the `/local/v1` routes send requests; tests inject their own (route-local-model.ts). */
  localModel?: LocalModelDeps;
}

/**
 * Build the full atomic-agent HTTP route table. All handlers are
 * instantiated here so the serve command only needs to hand the
 * runtime to `createHttpServer`. Unauthenticated routes are the
 * minimum set an OpenAI SDK probes before attempting auth: `/health`
 * and `/v1/models`.
 */
export function buildRouteTable(options: RouteTableOptions = {}): RouteDefinition[] {
  // One closure for the GET and the POST: the coding mode is per-process
  // state, and the live switches cannot be read back as the mode that
  // set them (see route-coding-mode.ts `inferMode`).
  const codingMode = createCodingModeHandlers();
  // Same reason: the last pairing window's outcome is per-process state
  // the GET reads back after the POST opened it.
  const telegramPairing = createTelegramPairingHandlers();
  // Same again: MCP browser sign-ins in progress and their loopback
  // listener belong to this server.
  const mcpOAuth = createMcpOAuthHandlers();
  // ATO-549: the MCP sessions open on `/mcp` belong to this server too.
  const mcpEndpoint = createMcpEndpointHandlers();
  // ATO-2336: one in-flight cap shared by both raw routes.
  const rawModel = options.rawModelHandlers ?? createRawModelHandlers(options.rawModel);
  const modelShare = createModelShareHandlers({ listener: options.modelShare ?? null });
  const localModel = createLocalModelHandlers(options.localModel);
  return [
    {
      method: "GET",
      path: "/health",
      handler: createHealthHandler(),
      requiresAuth: false,
    },
    {
      method: "GET",
      path: "/v1/models",
      handler: createModelsHandler(),
      requiresAuth: false,
    },
    // ATO-2336: the bare local model for other apps, off by default. Not
    // behind the serve key: the handler takes the share key and only it.
    { method: "GET", path: `${RAW_MODEL_PREFIX}/models`, handler: rawModel.models, requiresAuth: false },
    { method: "POST", path: `${RAW_MODEL_PREFIX}/chat/completions`, handler: rawModel.chatCompletions, requiresAuth: false },
    // ATO-2483: Settings › Models "Share this model": the mode, the key and the addresses (admin).
    { method: "GET", path: "/api/model-share", handler: modelShare.get },
    { method: "POST", path: "/api/model-share", handler: modelShare.set },
    // ATO-1128: the phone panel's page; it holds no data and asks for the key (route-panel.ts).
    { method: "GET", path: "/panel", handler: createPanelPageHandler(), requiresAuth: false },
    { method: "GET", path: "/panel/app.js", handler: createPanelScriptHandler(), requiresAuth: false },
    { method: "GET", path: "/panel/manifest.webmanifest", handler: createPanelManifestHandler(), requiresAuth: false },
    { method: "GET", path: "/panel/icon.svg", handler: createPanelIconSvgHandler(), requiresAuth: false },
    { method: "GET", path: "/panel/icon-180.png", handler: createPanelIconPngHandler(), requiresAuth: false },
    // ATO-2308: the QR link of `atag pair`; the one-time token in the path is the credential.
    { method: "GET", path: "/pair/{token}", handler: createPairPageHandler(options.devices ?? null), requiresAuth: false },
    { method: "POST", path: "/pair/{token}", handler: createPairRedeemHandler(options.devices ?? null), requiresAuth: false },
    // ATO-2494: the same pairing by its short code, for the iPhone home-screen app.
    { method: "GET", path: "/panel/pair", handler: createPairCodePageHandler(options.devices ?? null), requiresAuth: false },
    { method: "POST", path: "/panel/pair", handler: createPairCodeRedeemHandler(options.devices ?? null), requiresAuth: false },
    { method: "POST", path: "/api/devices/pairing", handler: createDevicePairingHandler(options.devices ?? null) },
    { method: "GET", path: "/api/devices", handler: createListDevicesHandler(options.devices ?? null) },
    { method: "DELETE", path: "/api/devices/{id}", handler: createRevokeDeviceHandler(options.devices ?? null) },
    // ATO-646: Prometheus scrape target. Authenticated like every /api route.
    { method: "GET", path: "/metrics", handler: createMetricsHandler(options.metricsRegistry) },
    // ATO-549: the agent as an MCP server over Streamable HTTP (route-mcp-endpoint.ts).
    { method: "POST", path: MCP_ENDPOINT_PATH, handler: mcpEndpoint.post },
    { method: "GET", path: MCP_ENDPOINT_PATH, handler: mcpEndpoint.get },
    { method: "DELETE", path: MCP_ENDPOINT_PATH, handler: mcpEndpoint.delete },
    {
      method: "POST",
      path: "/v1/chat/completions",
      handler: createChatCompletionsHandler(),
    },
    {
      method: "POST",
      path: "/v1/chat/completions/{completion_id}/cancel",
      handler: createCancelCompletionHandler(),
    },
    // ATO-1080: Anthropic Messages and OpenAI Responses on the same turn path
    // (compat-bridge.ts), for Claude Code, Codex and the Agents SDK.
    { method: "POST", path: "/v1/messages", handler: createAnthropicMessagesHandler() },
    { method: "POST", path: "/v1/messages/count_tokens", handler: createAnthropicCountTokensHandler() },
    { method: "POST", path: "/v1/responses", handler: createResponsesHandler() },
    // ATO-2447: the bare local model for `atag launch`, behind the serve key (route-local-model.ts).
    { method: "GET", path: `${LOCAL_MODEL_PREFIX}/models`, handler: localModel.models },
    { method: "POST", path: `${LOCAL_MODEL_PREFIX}/chat/completions`, handler: localModel.chatCompletions },
    { method: "POST", path: `${LOCAL_MODEL_PREFIX}/responses`, handler: localModel.responses },
    { method: "POST", path: `${LOCAL_MODEL_PREFIX}/messages`, handler: localModel.messages },
    { method: "POST", path: `${LOCAL_MODEL_PREFIX}/messages/count_tokens`, handler: localModel.countTokens },
    // ATO-694: the same turn as AG-UI events, for AG-UI web frontends (route-ag-ui.ts).
    { method: "POST", path: "/api/ag-ui", handler: createAgUiRunHandler() },
    {
      method: "GET",
      path: "/api/capabilities",
      handler: createCapabilitiesHandler(),
    },
    // ATO-32: the Cheap / Balanced / Best picks (presets/model-tiers.ts).
    { method: "GET", path: "/api/model-tiers", handler: createModelTiersHandler() },
    // ATO-2442: tokens and cost per day, tools, projects, saved by local (route-usage.ts).
    { method: "GET", path: "/api/usage", handler: createUsageHandler() },
    { method: "POST", path: "/api/sessions/{id}/compact", handler: createSessionCompactionHandler(true) },
    { method: "GET", path: "/api/sessions/{id}/compaction", handler: createSessionCompactionHandler(false) },
    { method: "GET", path: "/api/config", handler: createGetConfigHandler() },
    {
      method: "PATCH",
      path: "/api/config",
      handler: createPatchConfigHandler(),
    },
    // ATO-1022: the desktop's whole-file write, without an `atag config set` process.
    { method: "PUT", path: "/api/config", handler: createPutConfigHandler() },
    // ATO-1639: the desktop saves keys wherever the agent keeps them (.env or the OS keychain).
    { method: "GET", path: "/api/secrets", handler: createGetSecretsHandler() },
    { method: "PUT", path: "/api/secrets/{name}", handler: createPutSecretHandler() },
    { method: "GET", path: "/api/skills", handler: createListSkillsHandler() },
    {
      method: "GET",
      path: "/api/skills/{name}",
      handler: createGetSkillHandler(),
    },
    {
      method: "POST",
      path: "/api/skills/install",
      handler: createInstallSkillHandler(),
    },
    {
      method: "POST",
      path: "/api/skills/uninstall",
      handler: createUninstallSkillHandler(),
    },
    // ATO-2441: slash commands for the desktop `/` menu (route-commands.ts).
    { method: "GET", path: "/api/commands", handler: createListCommandsHandler() },
    { method: "POST", path: "/api/commands/render", handler: createRenderCommandHandler() },
    { method: "GET", path: "/api/project-trust", handler: createProjectTrustStatusHandler() },
    { method: "POST", path: "/api/project-trust", handler: createProjectTrustAnswerHandler() },
    // ATO-1461: the one-time "Keep the local model as the last-resort fallback?" question.
    { method: "GET", path: "/api/fallback/local-question", handler: createFallbackLocalQuestionStatusHandler() },
    { method: "POST", path: "/api/fallback/local-question", handler: createFallbackLocalQuestionAnswerHandler() },
    { method: "POST", path: "/api/offers/post-reply", handler: createPostReplyOfferNextHandler() },
    { method: "POST", path: "/api/offers/post-reply/answer", handler: createPostReplyOfferAnswerHandler() },
    {
      method: "POST",
      path: "/api/mcp/servers/{name}/restart",
      handler: createRestartMcpServerHandler(),
    },
    {
      method: "POST",
      path: "/api/mcp/servers/{name}/enable",
      handler: createSetMcpServerEnabledHandler(true),
    },
    {
      method: "POST",
      path: "/api/mcp/servers/{name}/disable",
      handler: createSetMcpServerEnabledHandler(false),
    },
    // Browser sign-in (OAuth) for remote MCP servers.
    { method: "POST", path: "/api/mcp/servers/{name}/auth/start", handler: mcpOAuth.start },
    { method: "GET", path: "/api/mcp/servers/{name}/auth", handler: mcpOAuth.status },
    { method: "POST", path: "/api/mcp/servers/{name}/auth/signout", handler: mcpOAuth.signOut },
    {
      method: "GET",
      path: "/api/sessions",
      handler: createListSessionsHandler(),
    },
    // ATO-1149: full-text search over past chats. Before `{id}`, which
    // would otherwise take `search` for a session id.
    { method: "GET", path: "/api/sessions/search", handler: createSearchSessionsHandler() },
    {
      method: "GET",
      path: "/api/sessions/{id}",
      handler: createGetSessionHandler(),
    },
    {
      method: "DELETE",
      path: "/api/sessions/{id}",
      handler: createDeleteSessionHandler(),
    },
    {
      method: "PATCH",
      path: "/api/sessions/{id}",
      handler: createRenameSessionHandler(),
    },
    // ATO-1054: one chat as Markdown / HTML / DOCX (PDF is printed from the HTML by the client).
    { method: "GET", path: "/api/sessions/{id}/export", handler: createExportSessionHandler() },
    // ATO-731: one chat's folder, changed without restarting serve.
    { method: "POST", path: "/api/sessions/{id}/working-dir", handler: createSetSessionWorkingDirHandler() },
    // ATO-1040: the chat's goal, and the TUI's /goal set, pause, resume and clear.
    { method: "GET", path: "/api/sessions/{id}/goal", handler: createGetSessionGoalHandler() },
    { method: "POST", path: "/api/sessions/{id}/goal", handler: createSessionGoalActionHandler() },
    // ATO-1093: the suggested next message after the last finished turn.
    { method: "GET", path: "/api/sessions/{id}/next-step", handler: createGetSessionNextStepHandler() },
    // ATO-1150: archive or unarchive a chat (metadata.archived, seen by the desktop and the terminal).
    { method: "POST", path: "/api/sessions/{id}/archived", handler: createSetSessionArchivedHandler() },
    // ATO-2332: the desktop's Trash (metadata.trashed); search leaves a chat in Trash out.
    { method: "POST", path: "/api/sessions/{id}/trashed", handler: createSetSessionTrashedHandler() },
    // ATO-1298: take the last plain question and answer back, for a real retry.
    { method: "POST", path: "/api/sessions/{id}/rollback-last-turn", handler: createRollbackLastTurnHandler() },
    // ATO-864: the earlier answers a regenerate kept, and putting one back.
    { method: "GET", path: "/api/sessions/{id}/previous-replies", handler: createListPreviousRepliesHandler() },
    { method: "POST", path: "/api/sessions/{id}/restore-previous-reply", handler: createRestorePreviousReplyHandler() },
    // ATO-2470: every version of every question (edits and regenerates), and switching to one.
    { method: "GET", path: "/api/sessions/{id}/message-versions", handler: createListMessageVersionsHandler() },
    { method: "POST", path: "/api/sessions/{id}/switch-version", handler: createSwitchVersionHandler() },
    // ATO-1056 / ATO-1058: roll a chat back to a question with its files, or fork it there.
    { method: "GET", path: "/api/sessions/{id}/rewind-points", handler: createListRewindPointsHandler() },
    { method: "POST", path: "/api/sessions/{id}/rewind/preview", handler: createRewindHandler(true) },
    { method: "POST", path: "/api/sessions/{id}/rewind", handler: createRewindHandler(false) },
    { method: "POST", path: "/api/sessions/{id}/fork", handler: createForkSessionHandler() },
    // ATO-563: put back a file the agent replaced, from its saved copy (the desktop's Revert).
    { method: "POST", path: "/api/sessions/{id}/fs/restore", handler: createRestoreFileHandler() },
    // ATO-448: continue a reply a restart cut off, on the person's click.
    { method: "POST", path: "/api/sessions/{id}/resume", handler: createResumeInterruptedTurnHandler() },
    {
      method: "POST",
      path: "/api/sessions/{id}/steer",
      handler: createSteerSessionHandler(),
    },
    {
      method: "GET",
      path: "/api/sessions/{id}/steer",
      handler: createGetUndeliveredSteersHandler(),
    },
    {
      method: "DELETE",
      path: "/api/sessions/{id}/steer",
      handler: createAckUndeliveredSteersHandler(),
    },
    // ATO-568: the person's stop / steer / escalate on one running fusion
    // worker of this session's fan-out (the desktop's subagent panel).
    { method: "GET", path: "/api/sessions/{id}/fusion/workers", handler: createListFusionWorkersHandler() },
    { method: "POST", path: "/api/sessions/{id}/fusion/workers/{taskId}/stop", handler: createStopFusionWorkerHandler() },
    { method: "POST", path: "/api/sessions/{id}/fusion/workers/{taskId}/steer", handler: createSteerFusionWorkerHandler() },
    { method: "POST", path: "/api/sessions/{id}/fusion/workers/{taskId}/escalate", handler: createEscalateFusionWorkerHandler() },
    // ATO-2485: the agent's kept shell jobs in the desktop's terminal tab;
    // the person's input goes to the job only (route-shell-jobs.ts).
    { method: "GET", path: "/api/sessions/{id}/shell-jobs", handler: createListShellJobsHandler() },
    { method: "GET", path: "/api/sessions/{id}/shell-jobs/{jobId}/output", handler: createShellJobOutputHandler() },
    { method: "POST", path: "/api/sessions/{id}/shell-jobs/{jobId}/input", handler: createShellJobInputHandler() },
    { method: "POST", path: "/api/sessions/{id}/shell-jobs/{jobId}/resize", handler: createShellJobResizeHandler() },
    { method: "POST", path: "/api/sessions/{id}/shell-jobs/{jobId}/stop", handler: createStopShellJobHandler() },
    {
      method: "POST",
      path: "/api/approval/resolve",
      handler: createResolveApprovalHandler(),
    },
    {
      method: "GET",
      path: "/api/events",
      handler: createApprovalEventsHandler(),
    },
    // ATO-489: the answer to an `ask_user` question shown from /api/events.
    { method: "POST", path: "/api/question/answer", handler: createAnswerQuestionHandler() },
    // ATO-2486: a password an interactive shell job asks for, typed by the person.
    { method: "POST", path: "/api/shell/secret", handler: createShellSecretHandler() },
    // ATO-1492: an MCP server's question to the person, shown from
    // /api/events?elicitation=1. Never through the approval routes.
    { method: "GET", path: "/api/mcp/elicitation", handler: createListMcpElicitationsHandler() },
    { method: "POST", path: "/api/mcp/elicitation/answer", handler: createAnswerMcpElicitationHandler() },
    // ATO-1141: saved "always allow" / ask / deny rules.
    { method: "GET", path: "/api/approval-rules", handler: createListApprovalRulesHandler() },
    // ATO-1011: a rule added by hand, like Claude Code's /permissions.
    { method: "POST", path: "/api/approval-rules", handler: createAddApprovalRuleHandler() },
    { method: "DELETE", path: "/api/approval-rules/{id}", handler: createDeleteApprovalRuleHandler() },
    // The two routes the desktop needs and the TUI does not: the coding-mode
    // stance it projects onto the approval ladder, and the context figure it
    // shows before the first message of a session.
    { method: "GET", path: "/api/coding-mode", handler: codingMode.get },
    { method: "POST", path: "/api/coding-mode", handler: codingMode.set },
    // ATO-1084: the network kill switch and its outbound counter.
    { method: "GET", path: "/api/offline-mode", handler: createGetOfflineModeHandler() },
    { method: "POST", path: "/api/offline-mode", handler: createSetOfflineModeHandler() },
    // ATO-1082: Privacy Shield switch and its "masked N" counter.
    { method: "GET", path: "/api/privacy-shield", handler: createGetPrivacyShieldHandler() },
    { method: "POST", path: "/api/privacy-shield", handler: createSetPrivacyShieldHandler() },
    { method: "POST", path: "/api/context-preview", handler: createContextPreviewHandler() },
    // ATO-875: one plain model call, no tools, no session (route-complete.ts).
    { method: "POST", path: "/api/complete", handler: createPlainCompleteHandler() },
    // ATO-1152: the TUI's `/btw` side question, nothing saved (route-side-question.ts).
    { method: "POST", path: "/api/btw", handler: createSideQuestionHandler() },
    // ATO-2432: the model council, the desktop's council view (route-council.ts).
    { method: "POST", path: "/api/council", handler: createCouncilHandler() },
    // ATO-873: the desktop's Reconnect button after a local server answered 404/405.
    { method: "POST", path: "/api/local-model/recheck", handler: createLocalModelRecheckHandler() },
    // ATO-1021: the desktop's model pick, swapped live instead of restarting serve.
    { method: "POST", path: "/api/llm/active", handler: createSetActiveLlmHandler() },
    // ATO-1127: this machine's local models, for a desktop connected from another computer.
    { method: "GET", path: "/api/local-models/list", handler: createLocalModelsTextHandler("list") },
    { method: "GET", path: "/api/local-models/status", handler: createLocalModelsTextHandler("status") },
    // ATO-1213: and its embedding models, which the remote desktop listed as none.
    { method: "GET", path: "/api/local-models/list-embeddings", handler: createLocalModelsTextHandler("list-embeddings") },
    // ATO-1024: the desktop starts serve first and attaches the embedding server once it is up.
    { method: "POST", path: "/api/memory/embeddings/reconnect", handler: createReconnectMemoryEmbeddingsHandler() },
    // ATO-1617 / ATO-1629: facts about the person from a chat export, ticked before saving (route-import-facts.ts).
    { method: "POST", path: "/api/import/facts/start", handler: importFacts.createStartImportFactsHandler() },
    { method: "GET", path: "/api/import/facts/jobs/{id}", handler: importFacts.createGetImportFactsJobHandler() },
    { method: "POST", path: "/api/import/facts/jobs/{id}/stop", handler: importFacts.createStopImportFactsJobHandler() },
    { method: "POST", path: "/api/import/facts/jobs/{id}/save", handler: importFacts.createSaveImportFactsHandler() },
    { method: "DELETE", path: "/api/import/facts/jobs/{id}", handler: importFacts.createForgetImportFactsJobHandler() },
    { method: "GET", path: "/api/import/facts/receipts", handler: importFacts.createListImportReceiptsHandler() },
    { method: "POST", path: "/api/import/facts/receipts/{id}/undo", handler: importFacts.createUndoImportReceiptHandler() },
    // ATO-1621: "My files", the folders the agent indexes and its progress (route-files.ts).
    { method: "GET", path: "/api/files/folders", handler: createListFileFoldersHandler() },
    { method: "POST", path: "/api/files/folders", handler: createAddFileFolderHandler() },
    { method: "DELETE", path: "/api/files/folders", handler: createRemoveFileFolderHandler() },
    { method: "GET", path: "/api/files/status", handler: createFileIndexStatusHandler() },
    // ATO-2472: the composer's `@` mentions and `@problems`, shared with the terminal (route-mentions.ts).
    { method: "POST", path: "/api/mentions/expand", handler: createExpandMentionsHandler() },
    { method: "GET", path: "/api/problems", handler: createProblemsHandler() },
    { method: "POST", path: "/api/files/retry", handler: createRetrySkippedFilesHandler() },
    // ATO-1124: the person's own list / edit / delete of notes and profile facts (route-memory.ts).
    { method: "GET", path: "/api/memory/notes", handler: createListMemoryNotesHandler() },
    { method: "PATCH", path: "/api/memory/notes/{id}", handler: createEditMemoryNoteHandler() },
    { method: "DELETE", path: "/api/memory/notes/{id}", handler: createDeleteMemoryNoteHandler() },
    { method: "GET", path: "/api/memory/profile", handler: createListProfileFactsHandler() },
    { method: "GET", path: "/api/memory/profile/{key}/history", handler: createProfileFactHistoryHandler() },
    { method: "PATCH", path: "/api/memory/profile/{key}", handler: createEditProfileFactHandler() },
    { method: "DELETE", path: "/api/memory/profile/{key}", handler: createDeleteProfileFactHandler() },
    // ATO-1059: what changed in memory, and the undo of one change (route-memory-history.ts).
    { method: "GET", path: "/api/memory/changes", handler: createListMemoryChangesHandler() },
    { method: "POST", path: "/api/memory/changes/{id}/restore", handler: createRestoreMemoryChangeHandler() },
    { method: "POST", path: "/api/memory/profile/{key}/restore", handler: createRestoreProfileVersionHandler() },
    // ATO-859: pairing the Telegram owner from the desktop; the code is in the POST's reply only.
    { method: "POST", path: "/api/telegram/pairing", handler: telegramPairing.start },
    { method: "GET", path: "/api/telegram/pairing", handler: telegramPairing.status },
    { method: "DELETE", path: "/api/telegram/pairing", handler: telegramPairing.cancel },
    // ATO-758: the channel's state, and another poller of the same bot when that is what holds it off.
    { method: "GET", path: "/api/telegram/channel", handler: createTelegramChannelHandler() },
    // ATO-516: the Discord channel's live state, for the desktop's Discord tab.
    { method: "GET", path: "/api/discord/channel", handler: createDiscordChannelHandler() },
    { method: "POST", path: "/api/tasks", handler: createCreateTaskHandler() },
    { method: "GET", path: "/api/tasks", handler: createListTasksHandler() },
    { method: "GET", path: "/api/tasks/{id}", handler: createGetTaskHandler() },
    {
      method: "DELETE",
      path: "/api/tasks/{id}",
      handler: createCancelTaskHandler(),
    },
    {
      method: "POST",
      path: "/api/tasks/{id}/run",
      handler: createRunTaskHandler(),
    },
    // ATO-590: the desktop's schedule controls (pause, resume, run history).
    { method: "POST", path: "/api/tasks/{id}/pause", handler: createPauseTaskHandler() },
    { method: "POST", path: "/api/tasks/{id}/resume", handler: createResumeTaskHandler() },
    { method: "GET", path: "/api/tasks/{id}/runs", handler: createListTaskRunsHandler() },
    // ATO-2257: the task board (cards in lanes); moving a card leaves the status alone.
    { method: "GET", path: "/api/task-board", handler: createTaskBoardHandler() },
    { method: "POST", path: "/api/tasks/{id}/board", handler: createUpdateTaskBoardCardHandler() },
    // ATO-2498: a card's comment thread and the profiles it can be assigned to.
    { method: "GET", path: "/api/tasks/{id}/board/comments", handler: createListBoardCommentsHandler() },
    { method: "POST", path: "/api/tasks/{id}/board/comments", handler: createAddBoardCommentHandler() },
    { method: "GET", path: "/api/task-board/profiles", handler: createBoardProfilesHandler() },
    {
      method: "POST",
      path: "/api/tasks/drain",
      handler: createDrainTasksHandler(),
    },
    // ATO-2534: the logbook's state, switch and visible-mark report, for the desktop's chip (route-logbook.ts).
    { method: "GET", path: "/api/logbook", handler: createLogbookStatusHandler() },
    { method: "PATCH", path: "/api/logbook/settings", handler: createLogbookSettingsHandler() },
    { method: "POST", path: "/api/logbook/indicator", handler: createLogbookIndicatorHandler() },
    // ATO-2526: the desktop's day timeline, and deleting notes from it.
    { method: "GET", path: "/api/logbook/day", handler: createLogbookDayHandler() },
    { method: "DELETE", path: "/api/logbook/entries", handler: createDeleteLogbookEntriesHandler() },
    // ATO-458: suggestions built from local tasks and goals; accept files a task.
    { method: "GET", path: "/api/ideas", handler: createListIdeasHandler() },
    { method: "POST", path: "/api/ideas/refresh", handler: createRefreshIdeasHandler() },
    { method: "POST", path: "/api/ideas/{id}/accept", handler: createAcceptIdeaHandler() },
    { method: "POST", path: "/api/ideas/{id}/dismiss", handler: createDismissIdeaHandler() },
    { method: "GET", path: "/api/starter-suggestions", handler: createStarterSuggestionsHandler() },
    {
      method: "GET",
      path: "/api/webhooks",
      handler: createListWebhooksHandler(),
    },
    // ATO-592: the desktop's powerMonitor "resume" runs due tasks now.
    { method: "POST", path: "/api/tasks/wake", handler: createWakeTasksHandler() },
    {
      method: "POST",
      path: "/api/webhooks/{name}",
      handler: createWebhookHandler(),
    },
    // ATO-445: the desktop's Webhooks screen adds and removes routes.
    { method: "POST", path: "/api/webhooks", handler: createCreateWebhookHandler() },
    { method: "DELETE", path: "/api/webhooks/{name}", handler: createDeleteWebhookHandler() },
    ...(options.a2a ? a2aRoutes(options.a2a) : []),
  ];
}
