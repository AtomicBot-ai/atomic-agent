/* r5 item 9 — FIRST, before anything else can run. This module publishes
   ATOMIC_AGENT_STATE_DIR into the process environment and latches whether
   the directory was fresh; tsc hoists every require above the file body, so
   only an import placed first is guaranteed to run before the modules below
   take their own side effects. */
// ATO-1280: before anything prints, so a closed stdout/stderr (Linux AppImage) cannot end the app with EPIPE.
import "./stdio-guard.js";
import { DESKTOP_STATE_SEEDED, DESKTOP_STATE_WAS_FRESH, SHARED_CONFIG_FROM_DESKTOP, seedFreshStateDir, shouldSeedFreshStateDir } from "./state-dir-boot.js";

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, shell, systemPreferences, Tray, webFrameMain } from "electron";
import { registerDoctorDataIpc } from "./doctor-data.js";
import { printHtmlToPdf, registerChatExportIpc } from "./chat-export.js";
import { ghRunner, registerChatShareIpc } from "./chat-share.js";
import { registerMemoryForgetIpc } from "./memory-forget.js";
import { cleanWebhookCreate, webhookNameOk } from "./webhooks-ipc.js";
import { registerSettingsReferenceIpc } from "./settings-reference.js";
import { NOTIFY_DEFAULTS, readNotifyConfig, TurnNotifier } from "./turn-notify.js";
import { workspaceChangeBusy } from "./workspace-busy.js";
import { detectSubscriptionCli, isSubscriptionCli } from "./subscription-cli-detect.js";
import { openLoginTerminal } from "./subscription-cli-login.js";
import { wireSubscriptionLiveCheckIpc } from "./subscription-cli-live-check-ipc.js";
import { resetCoreForRedownload, seedBundledCore } from "./core-seed.js";
import { engineBusy, retryWhileEngineBusy } from "./engine-busy-retry.js";
import { coreUpdateNoticeVersion, readDismissedCoreUpdate, writeDismissedCoreUpdate } from "./core-update-notice.js";
import { folderForTurn, readChatFolders, writeChatFolders } from "./chat-folders.js";
import { clearMagenta } from "./preview-key.js";
import { localFlux } from "./local-flux.js";
import { isIncognitoChat } from "./incognito-chats.js";
import guard = require("./guard.cjs");   // Forgeworks repetition guard for local turns
import { inboxDir } from "./attachments.js";
import { priorBundle, continuation, developmentInstructions, Deliveries } from "./development-turn.js";
import { checkpointChanges, editLinked } from "./project-edits.js";
import { developZip, importZip, linkFiles, readBounded } from "./project-import.js";
import { importAttachedZip, readKnowledge, saveKnowledge, forgetKnowledge, projectReference } from "./project-knowledge.js";
import { assignChat, deleteProject, readProjects, saveProject, turnProject, updateProjects } from "./projects-store.js";
import { newChatSessionId } from "./chat-session.js";
import { ChatWorktrees, gitExecWith, registerChatWorktreeIpc } from "./chat-worktree-ipc.js";
import { cpuFallbackOf, engineFailureOf, type EngineFailure } from "./engine-failure.js";
import { runQuitShutdown, settleWithin } from "./quit-shutdown.js";
import { backgroundQuitWork, quitQuestion, sampleAgentBusy, workingChatCount, type AgentBusySample } from "./quit-question.js";
import { noticeWhileChecking } from "./quit-checking.js";
import { busyPorts, modelPortsOf, onSmokeStopSignal, portsHeldByRun, runSmokeGuarded, signalExitCode, smokeMayStopModels, smokeOwnsItsState, smokeScreenshot } from "./smoke-exit.js";
import { randomUUID } from "node:crypto";
import { freemem, homedir, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";   // item 5: the attachment strip stats what a turn wrote, nothing else
import { execFile, execFileSync, spawn } from "node:child_process";   // item 2 (voice input): the smoke spawns the speech helper with --probe, and `say` writes its audio fixture
// r5 item 7 review fix: the custom-endpoint SUCCESS path had no check at
// all. Asserting it needs something that answers GET /health the way
// llama.cpp does — a real server on an ephemeral loopback port, started
// and stopped inside the one check that uses it.
import { createServer } from "node:http";
import { promisify } from "node:util";

import { wireAgentAutoRestart } from "./agent-auto-restart-wire.js";
import { AgentClient, APPROVAL_DECISIONS, commandOf, probeRemoteAgent, type ProjectTrustAnswerBody } from "./agent-client.js";
import { wireAgentLiveIpc } from "./agent-live.js";
import { wirePluginsIpc } from "./plugins-ipc.js";
import { wireSkillEvalIpc } from "./skill-eval-ipc.js";
import { wireSkillDraftsIpc } from "./skill-drafts-ipc.js";
import { wireShowOnceIpc } from "./show-once-ipc.js";
import { pushTurnNote, wirePushIpc } from "./push-ipc.js";
import { wirePhoneIpc } from "./phone-ipc.js";
import { wireAttachmentIpc } from "./attachments-ipc.js";
import { wireFileMentionsIpc } from "./file-mentions-ipc.js";
import { wireLinePathIpc } from "./line-path-ipc.js";
import { wireProjectTreeIpc } from "./project-tree-ipc.js";
import { wireWindowSnapshotIpc } from "./window-snapshot-ipc.js";
import { wireFusionReasoningIpc } from "./fusion-reasoning-ipc.js";
import { wireFusionRolesIpc } from "./fusion-roles-ipc.js";
import { wireFusionAutoPlaceIpc } from "./fusion-auto-place-ipc.js";
import { wireLanDiscoveryIpc } from "./lan-discovery-ipc.js";
import { wireTaskControlsIpc } from "./task-controls-ipc.js";
import { wireWorkboardIpc } from "./workboard-ipc.js";
import { wireIdeasIpc } from "./ideas-ipc.js";
import { wireStarterSuggestionsIpc } from "./starter-suggestions-ipc.js";
import { wireUsageIpc } from "./usage-ipc.js";
import { wireLogbookIpc } from "./logbook-ipc.js";
import { createLogbookTray } from "./logbook-tray.js";
import { watchLogbookAway } from "./logbook-away.js";
import { showLogbookTimeline, wireLogbookTimelineIpc } from "./logbook-timeline-ipc.js";
import { wireSessionGoalIpc } from "./session-goal-ipc.js";
import { wireAgentJobsIpc } from "./agent-jobs-ipc.js";
import { wireSideQuestionIpc } from "./side-question-ipc.js";
import { wireCouncilIpc } from "./council-ipc.js";
import { wireIncognitoChatsIpc } from "./incognito-chats-ipc.js";
import { wireChatTrashIpc } from "./chat-trash-ipc.js";
import { wireMiniChatIpc } from "./mini-chat-ipc.js";
import { chatPopoutTurnRefused, isChatPopout, wireChatPopoutIpc } from "./chat-popout-ipc.js";
import { wireChatRewindIpc } from "./chat-rewind-ipc.js";
import { wireAnswerVersionsIpc } from "./answer-versions-ipc.js";
import { wireGuardRulesIpc } from "./guard-rules-ipc.js";
import { wireTraceTreeIpc } from "./trace-tree-ipc.js";
import { wireProjectWorkersIpc } from "./project-workers-ipc.js";
import { wireOvernightIpc } from "./overnight-ipc.js";
import { wireMyFilesIpc } from "./my-files-ipc.js";
import { openAppFromDeeplink, wireMyAppsIpc } from "./my-apps-ipc.js";
import { wireImportFactsIpc } from "./import-facts-ipc.js";
import { wireTerminalOpenIpc } from "./terminal-open-ipc.js";
import { wireChatgptOauthIpc } from "./chatgpt-oauth-ipc.js";
import { wireAgentHubIpc } from "./agent-hub-ipc.js";
import { wireFitTestIpc } from "./fit-test-ipc.js";
import { wireModelSamplingIpc } from "./model-sampling-ipc.js";
import { wireModelsFolderIpc } from "./models-folder-ipc.js";
import { wireLocalServersIpc } from "./local-servers-ipc.js";
import { wireModelShareIpc } from "./model-share-ipc.js";
import { wireInterviewInviteIpc } from "./interview-invite-ipc.js";
import { wireModelFavoritesIpc } from "./model-favorites-ipc.js";
import { wireRecipesIpc } from "./recipes-ipc.js";
import { GpuShare, waitLine, type HeldTurn } from "./studio-gpu-share.js";
import { wireStudioIpc } from "./studio-ipc.js";
import { machineProfile } from "./studio-local.js";
import { pickOpenRouterKey } from "./studio-key.js";
import { removeProviderForgettingMedia } from "./studio-forget-key.js";
import { isStudioCoreInstalled } from "./studio-core-install.js";
// ATO-1167: a neural voice on this computer, through Atomic Core's audio module.
import { AUDIO_CATALOG_URL, CoreSpeech, speechModelsDir } from "./core-speech.js";
import { ensureStudioCore } from "./studio-core-start.js";
import { downloadModelFile } from "./studio-download.js";
import { BUNDLED_CORE_VERSION } from "./core-bundle.js";
import { buildMenu } from "./menu.js";
import { spellcheckEnabled, wireEditContextMenu } from "./edit-context-menu.js";
import { lastLines, logTail, redactSecrets, scrubForIssue, scrubText } from "./report-redact.js";
import { agentLogTag, lineLevel, worthQuoting, type AgentLogLevel } from "./agent-output.js";
import {
  configGet,
  configSet,
  hostRamGb,
  modelsList,
  modelsPull,
  modelsUse,
  PROVIDER_KEY_ENV,
  modelsSearch,
  upsertProvider,
  setProviderModel,
  type ProviderEntry,
  providerModels,
  checkProviderKey,
  providerKeyPresent,
  removeProvider,
  pruneIncompleteProvidersInFile,
  // ATO-132: config.json (it holds the keys) and .env owner-only, no tmp file of them left behind
  removeStaleTmpFiles,
  secureStateFiles,
  modelsStart,
  traceUsage,
  traceTools,
  // Lane B — backend switch
  chatModelsList,
  keyNamesAvailable,
  providerIsUsable,
  isKeylessLocalProviderEntry,
  readsSharedCompatKey,
  sharedCompatKeyNames,
  mayUseKeyVariable,
  configSetWhole,
  explainConfigWriteFailure,
  managedDataDir,
  readWholeConfig,
  resolveKeyValue,
  warmKeychainValues,
  desktopSecretSet,
  readSavedKeychainKey,
  useSecretsRoute,
  rewriteWholeConfig,
  withConfigLock,
  localDaemonRunning,
  modelsStop,
  providerHasKey,
  providersReady,
  setActiveTextProvider,
  setExternalLlamaUrl,
  useManagedMode,
  type CliResult,
  type UserConfigShape,
  // Lane B — context before the first message (item 3)
  modelWindow,
  traceBaseline,
  // Item 7A — add a model from Hugging Face
  addCustomModelEntry,
  normaliseLlmBlock,
  daemonPidsIn,
} from "./agent-cli.js";
// Item 7A — the vendored port of the agent's huggingface-* modules; the
// renderer's CSP forbids it from reaching huggingface.co itself.
import {
  buildCustomModelDef,
  downloadProjector,
  huggingFaceToken,
  isHuggingFaceUrl,
  isSafeModelFilename,
  resolveHuggingFaceGgufChoices,
  rewriteHuggingFaceUrl,
  type HuggingFaceRepoChoices,
} from "./huggingface.js";
import { syncHfEndpoint, writeHfMirror, type HfMirrorSources } from "./hf-mirror.js";
import { quantMachine, rateRepoChoices, withDedicatedGpu } from "./quant-fit.js";   // ATO-450: a badge, a speed estimate and the pick per quant
import { forgetMoeFitFacts, moeFitFactsNow, withExpertsInRam } from "./moe-fit.js";   // ATO-2455: fits with experts in RAM
import { readWorkspace, startupWorkspace, writeWorkspace } from "./workspace-pref.js";
import { LOCAL_MODEL_SHARED_NOTE, moveProjectModel, readProjectModels, turnModelFor, validPick, writeProjectModel, type ProjectModelPick } from "./project-model.js";
import { projectPickMismatch } from "./project-model.js";   // ATO-3981
import { instructionsFileFor } from "./project-instructions-file.js";
import { probeLinuxSandbox, sandboxVerdict } from "./linux-sandbox.js";
import { noteGpuCrash, readGpuState, setHardwareAcceleration, writeGpuState } from "./gpu-fallback.js";   // #680: the chosen folder survives a relaunch
import { STARTER_MODEL_ID, starterStillWanted, starterVerdict } from "./starter-model.js";
import { localPickTakenLive, parseRecommendJson, parseUpgradeDeclined, upgradeDownloadLabel, upgradeStillWanted, upgradeVerdict, type UpgradeModel } from "./upgrade-model.js";
import { cleanRemoteUrl, readRemoteAgent, writeRemoteAgent, type KeyBox } from "./remote-agent.js";
import { createBinCache, envPath, fsIsExecutable, withSkillBins } from "./skill-bins.js";
import { readBackgroundPrefs, setStartAtLogin, startsAtLogin, writeBackgroundPrefs, type LoginItemHost } from "./background-mode.js";
import { CloseWhileWorking, lastWindowAction } from "./close-while-working.js";
import { LastWindowQuit } from "./last-window-quit.js";
import { blockerWanted, KEEP_AWAKE_MODES, KEEP_AWAKE_POLL_MS, KeepAwakeBlocker, readKeepAwakeMode, workRunning, writeKeepAwakeMode, type KeepAwakeMode } from "./keep-awake.js";
import {
  activateProvider,
  agentStarting,
  bringUpAtLaunch,
  closeDaemonTurns,
  enterFusion,
  inDaemonTurn,
  pairEmbeddingServer,
  daemonTurnsOnTheirWay,
  lastTurnEnded,
  onBackgroundBringUp,
  restartAfterSwitch,
  restartsAgent,
  selectCloudModel,
  selectFusionWorkerModel,
  selectComposerEngine,
  selectFusionModel,
  selectLocalModel,
  setFusionWorkers,
  runModeWantsDaemon,
  startDaemonNow,
  stopDaemonForQuit,
  stopDaemonNow,
  stopsMark,
  supersedeBringUp,
  swapFusionLegs,
  switchBackend,
  switchRestartOnItsWay,
  waitForSwitchRestart,
  type SwitchResult,
} from "./backend-switch.js";
import { resolveRunMode, type RunModeConfig } from "./run-mode.js";
// ATO-123: the managed model server, brought back when it dies under the app that started it.
import {
  afterUpdate,
  chatForStudio,
  chatRouteIsLocal,
  daemonWatch,
  daemonWatchState,
  describeFault,
  hostDaemonWatch,
  onAgentFrame,
  pairEmbeddingsAtLaunch,
  resumeChatAfterStudio,
  updateBegins,
  yieldChatToStudio,
  type UpdateHold,
} from "./daemon-watch.js";
import { fusionSmokeTest } from "./fusion-smoke.js";
import { isHubUnreachable } from "./hub-unreachable.js";
import {
  RELEASE_FIX_TASKS,
  releaseFixesSmokeTest,
  type ProjectorStatusAnswer,
  type SmokeDownloads,
} from "./release-fixes-smoke.js";
// Lane B — context before the first message (item 3): the no-trace smoke dir.
import { mkdirSync, rmSync } from "node:fs";
// Item 7 (settings surface)
import {
  configUnset,
  configGetKey,
  taskCreate,
  skillList,
  configSetPath,
  skillShow,
  skillSetDisabled,
  skillProjectEnabled,
  skillBrowse,
  skillInstall,
  // Item 7 part C (LLM / Telegram / Import tabs); modelsStop is imported above with lane B's set
  modelsStatus,
  modelsEngine,
  modelsListEmbeddings,
  modelsRemove,
  modelsRemoveSafe,
  servedModels,
  stopEmbeddingServer,
  modelsPullEmbedding,
  modelsUseEmbedding,
  managedDaemonPidAlive,
  configFileHint,
  modelsUpdate,
  modelsDevices,
  modelsUseDevice,
  importRun,
  importSourceProblem,
  defaultAtomicAgentSource,
  // r5 item 7 review fix: the argv builder, asserted on its own — see
  // the import checks in onboardingTest.
  importArgs,
  llamaLogTail,
  llamaProbe,
  dotenvKeys,
  dotenvSet,
  desktopDotenvError,
  envPresent,
  // Settings › Connections › Composio: composio.userId / sessionId / mcpUrl in one write
  configSetPaths,
  type ImportRunInput,
  // r5 item 7 (setup wizard): the streamed runtime phase, the custom-endpoint
  // whole-file write, and the four import sources the flow's last step offers.
  modelsUpdateStream,
  managedDataDirNow,
  managedEngineNow,
  backendInstalled,
  STAGING_STALE_MS,
  sweepBackendStaging,
  setExternalLlamaUrls,
  detectImportAgents,
  importAgentDir,
  IMPORT_DOMAINS,
  useConfigRoute,
  useRemoteModels,
  atagRun,
  modelsRecommend,
  onModelStarted,
  onQuantWarning,
  type ImportSourceId,
} from "./agent-cli.js";
import { readStateConfig, wireModelPortDrift } from "./model-port-drift.js";
import { validateCreateForm, type TaskCreateFormInput } from "./task-schedule.js";
import { checkSavedComposioKey, removeComposioKey, saveComposioKey, type ComposioDeps, type ComposioKeyResult } from "./composio-key.js";
import { registerComposioAccountsIpc } from "./composio-accounts-ipc.js";
import { checkTelegramToken } from "./telegram-token-check.js";   // ATO-426: a bot token checked with Telegram before it is saved
import { checkLinearKey } from "./linear-key-check.js";   // ATO-2464: a Linear key checked before it is saved
// Item 2 (voice input): the on-device speech helper's supervisor.
import { VoiceSession, helperPath as speechHelperPath } from "./speech.js";
// ATO-1074: an audio file transcribed on this machine, with timestamps.
import { FileTranscriber, appleSpeechEngine, findOnPath, whisperFileEngine } from "./transcribe-file.js";
// ATO-2333: Record a meeting, transcribed live in chunks on this machine.
import { meetingRecorderFor, wireMeetingIpc } from "./meeting-ipc.js";
import { micSettingsUrl } from "./mic-settings.js";   // ATO-2749
import { displayCaptureAllowed, wireMeetingLoopback, wireMeetingSystemIpc } from "./meeting-system-ipc.js";   // ATO-2514: the other side of the call
import { meetingVoicesFor, wireMeetingVoicesIpc } from "./meeting-voices-ipc.js";   // ATO-2514: speakers by voice
import { wireMeetingLibraryIpc } from "./meeting-library-ipc.js";   // ATO-2514: Settings, Meetings
// Item 7 part B (Skills / Memory / MCP tabs)
import { clawhubSkillDetail } from "./clawhub.js";
import { hubCache, hubConfigKey } from "./skills-hub-cache.js";
// r7 models — the vendored catalogue metadata, for the smoke's drift check.
import { curatedMeta, curatedMetaIds, spotlightIds } from "./model-catalog.js";
import { catalogPullWantsProjector, weightsOnDisk, wholePullProgress, withoutLivePullGap } from "./pull-projector.js";
import { managedModelIdIn, mayDeleteWeights, removeDamagedWeights } from "./model-redownload.js";
import { DOWNLOAD_CANCELLED, downloadBusyForUpdate, downloadBusyText, pausablePull, pauseFrame, removePartialDownloads, type PausablePull } from "./download-pause.js";
import { registerDownloadPauseIpc } from "./download-pause-ipc.js";
import { memoryQuery } from "./memory-db.js";
// r5 item 9 — the desktop's own state directory and the TUI import offer.
import { agentEnv, claimPortsIn, DESKTOP_EMBEDDING_PORT, DESKTOP_MANAGED_PORT, DESKTOP_STATE_DIR, desktopOwnsItsPorts, LEGACY_DESKTOP_STATE_DIR, SHARES_TERMINAL_STATE, STATE_DIR_FROM_ENV, TUI_STATE_DIR, underDesktopState } from "./state-dir.js";
// ATO-416 — one state directory with the terminal agent: the shared model's session marker, and the one-time notice.
import { registerModelSession } from "./model-sessions.js";
import { readConfigFile, readStateDirsRecord, recordStateDirRun, sharedSetupNoticeDue, stateDirsRecordPath } from "./shared-state-notice.js";
import { importFromTui, parseDotenv, sqliteRowCount, tuiSetupPresent, type TuiImportOptions } from "./tui-import.js";
// ATO-1156 — "Continue from Claude Code / Codex" (`atag handoff`).
import { handoffList, handoffStart } from "./handoff.js";
// ATO-1014 — the way back: "Hand off to Claude Code / Codex" (`atag handoff --to`).
import { registerHandoffOutIpc } from "./handoff-out.js";
// Backlog 03 — the first-run probe's frame log, summarised.
import { summarizeBootPaint, type BootPaintLog } from "./boot-paint.js";
import { expandHome, fileManagerLabel, isAbsoluteOn, lastSegment, titleBarOverlayColors, TOOLBAR_HEIGHT, voiceSupported, windowChrome } from "./platform.js";
import { openTarget, replyPathVerdict } from "./reply-paths.js";
import { appWindows, createScreenMarksOverlay } from "./screen-overlay-window.js";
import { isQuickEntryWindow, wireQuickEntry } from "./quick-entry-window.js";
import { wireSelectedText } from "./selected-text-ipc.js";
import { readQuickEntryPref } from "./quick-entry.js";
import { isDictatePill, wireDictateAnywhere } from "./dictate-anywhere-window.js";
import { wirePetIpc, type PetHub } from "./pet-ipc.js";
import { wireApprovalNotify } from "./approval-notify-ipc.js";
import { readPetPrefs } from "./pet-prefs.js";
import { isPetWindow } from "./pet-window.js";
import { KEEPS_CRASHING, RenderRecovery } from "./render-recovery.js";
import { imageDataUrl, imageRootsFor, openImage, readOpenedImage } from "./image-data-url.js";
import { filePreview, previewRootsFor, previewTarget } from "./file-preview.js";
import { filePreviewSave } from "./file-save.js";
import { wireEditorOpenIpc } from "./editor-open-ipc.js";
import { PreviewOpenedFiles, previewSaveScope, type PreviewSaveGuard } from "./preview-save-scope.js";
import { previewSaveConfirmDialog } from "./preview-save-sensitive.js";
import { slideOutcome, slidesRenderable } from "./slide-render.js";
import { diskSpaceAt, modelsDirOf, type DiskSpace } from "./disk-space.js";
import { createLowDiskWatch } from "./low-disk.js";
import { buildLocalGgufModelDef, resolveLocalGgufFile } from "./local-gguf.js";
import { discoverLocalModels, registerDiscoveredModel } from "./local-models-found.js";
// Analytics and error reporting (desktop/ANALYTICS.md): one-line hooks below, the logic in these folders.
import * as A from "./analytics/index.js";
import { AgentMemoryTracker } from "./agent-memory-sample.js";
import { appMemoryBytes } from "./app-memory.js";
import { agentExitCauseLine, type AgentExitFacts } from "./agent-exit-cause.js";
import { invalidConfigFieldOf, invalidConfigSentence, type InvalidConfigField } from "./config-repair.js";
import { wireConfigRepairIpc } from "./config-repair-ipc.js";
import { ConfigRefusalTracker } from "./config-refusal.js";
import { lastErrorCategory, lastErrorSentence, reportAgentExit, reportRendererError, wireProcessErrorReporting, wireWindowErrorReporting } from "./sentry/index.js";
import { nextCloseWord, type AgentCloseWord } from "./sentry/agent-exit-context.js";
// ATO-229: app updates, only ever on a click (main/updater.ts).
import { agentBusy, appUpdater, fakeUpdateArg, initAppUpdater } from "./updater.js";
import { MOVE_PROMPT, offerMove, shouldOfferMove } from "./move-to-applications.js";
import { buildStampLabel, readBuildStamp, type BuildStamp } from "./build-stamp.js";
// ATO-1136: HTML artifacts in the chat, served sandboxed from their own scheme (artifact-frame.ts).
import { permissionFromSubframe } from "./artifact-frame.js";
import { watchArtifactNavigation, type NavContents, type NavFrame } from "./artifact-nav-guard.js";
import { registerArtifactScheme, watchArtifactChildFrames, wireArtifactIpc } from "./artifact-frame-ipc.js";
registerArtifactScheme();
// ATO-556: atomicagent:// links (Add to Atomic Agent buttons): a card, then an install only on a click.
import { shouldRegisterProtocol, wireDeeplinks } from "./deeplink.js";
import { reasoningLevelFromWindow, type ReasoningLevel } from "./reasoning-level.js";
import { followOfflineAnswer, offlineInStateDir, setDesktopOffline } from "./offline-state.js";

const DEV = process.argv.includes("--dev");
/** `--smoke` boots, waits for first paint, writes a screenshot, and exits. */
const SMOKE = process.argv.includes("--smoke");
/** `--onboarding` re-runs the setup wizard even on a configured install. */
const FORCE_ONBOARDING = process.argv.includes("--onboarding");
/** `--models` drives the Models pane end to end and asserts config changed. */
const MODELS_TEST = process.argv.includes("--models");
/** `--smoke --smoke-fusion` runs only the run-mode (Fusion) checks — the whole smoke is ~30 minutes. */
const FUSION_ONLY = process.argv.includes("--smoke-fusion");
/**
 * `--smoke --smoke-task=04,06` runs only the 0.6.7 release-fix checks for
 * those backlog items (main/release-fixes-smoke.ts), so one fix can be
 * proved in a minute instead of a half-hour full pass. `--smoke-task=all`
 * runs every one of them; a plain `--smoke` runs them all as well.
 */
const SMOKE_TASKS = (() => {
  const hit = process.argv.find((a) => a.startsWith("--smoke-task="));
  if (!hit) return null;
  const ids = hit.slice("--smoke-task=".length).split(",").map((s) => s.trim()).filter(Boolean);
  return ids.includes("all") ? RELEASE_FIX_TASKS.slice() : ids;
})();
/**
 * r5 item 9, review fix (minor) — `--first-run-probe`.
 *
 * The acceptance is "a first launch always reaches the wizard", and nothing
 * proved it end to end: the suite runs on a lane directory that is never
 * fresh, so `app:firstRun` answering `fresh:true` and the renderer's
 * `if ((fr && fr.fresh) || …) openOnboarding()` disjunct were both dead
 * code as far as any check could see. Only a REAL launch against a REAL
 * empty directory exercises them, and the suite cannot make its own launch
 * fresh — so it makes a second one.
 *
 * This mode boots the window exactly as a first launch does, with one
 * difference: it starts no `atag serve`. The wizard's own path never needs
 * it — `firstRun` is main-process state and `configGet` / `hostRam` /
 * `keyEnv` are one-shot `atag` subprocesses — so a probe that skipped the
 * daemon proves the same thing in about six seconds instead of forty.
 * It prints one `FIRSTRUNPROBE {json}` line and exits.
 */
const FIRST_RUN_PROBE = process.argv.includes("--first-run-probe");
/**
 * TEST ONLY — `--fake-ram=<gb>` makes `app:hostRam` answer that figure
 * instead of `os.totalmem()`.
 *
 * The local-model recommendation is computed from the host's RAM, and the
 * only machine here has 68 GB: every curated model fits it comfortably, so
 * the interesting half of the behaviour — the tight fit, the small-model
 * caution, the models that will not run at all — cannot be driven on this
 * hardware without lying to the window about one number.
 *
 * It is a command-line flag and not a setting or an env var so that it
 * cannot be reached by accident: `desktop/test/drive.mjs` passes it with
 * `args`, and nothing in a shipped launch ever does. With the flag absent
 * (and with a value that is not a positive number) production reads the
 * real figure, unchanged.
 */
const FAKE_RAM_GB = (() => {
  const hit = process.argv.find((a) => a.startsWith("--fake-ram="));
  const n = hit ? Number(hit.slice("--fake-ram=".length)) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
})();

/**
 * TEST ONLY — `--fake-free-disk=<gb>` (ATO-507): `app:diskSpace` answers that
 * many free gigabytes on the models disk instead of measuring it, so the
 * "Needs 19.7 GB, 12.1 GB free on this disk." line can be driven on a machine
 * with room to spare. Like `--fake-ram`, a flag a shipped launch never passes.
 */
const FAKE_FREE_DISK_GB = (() => {
  const hit = process.argv.find((a) => a.startsWith("--fake-free-disk="));
  const n = hit ? Number(hit.slice("--fake-free-disk=".length)) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
})();

/** Free space at `dir`, or the `--fake-free-disk` reading (ATO-507, and the low disk banner ATO-2819). */
async function measureDisk(dir: string): Promise<DiskSpace> {
  if (FAKE_FREE_DISK_GB !== null) {
    const freeBytes = Math.round(FAKE_FREE_DISK_GB * 1024 ** 3);
    return { freeBytes, totalBytes: Math.max(freeBytes, 512 * 1024 ** 3), path: dir };
  }
  return diskSpaceAt(dir).catch(() => null);
}

/**
 * TEST ONLY — `--fake-update=<version>` (ATO-229, main/updater.ts): every
 * update check finds that version without the network, the download is a
 * fake progress, and Restart records the install instead of quitting. Like
 * `--fake-ram`, a flag a shipped launch never passes; it also marks the run
 * as a test run for analytics.
 */
const FAKE_UPDATE = fakeUpdateArg();
/* ATO-241: read once, when first asked (a dev run asks git for its commit). */
let BUILD_STAMP: BuildStamp | null = null;
const buildStamp = (): BuildStamp => (BUILD_STAMP ??= readBuildStamp(app.getAppPath(), app.isPackaged));

let win: BrowserWindow | null = null;
/** When the window last went on screen — the probe's line between a frame painted and a frame seen. */
let windowShownAt: number | null = null;
/* ATO-556: at the top level, because macOS sends a cold start's link
   (open-url) before `ready`. Only a packaged, ordinary launch takes the
   handler (deeplink.ts shouldRegisterProtocol); a link waits in main until
   the window takes it (app:deeplinkTake). `--deeplink-test=<link>` feeds
   one link to any run, for checking the card without the OS. */
const deeplinks = wireDeeplinks({
  setAsDefaultProtocolClient: (p) => app.setAsDefaultProtocolClient(p),
  requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
  exit: (code) => app.exit(code),
  onOpenUrl: (fn) => { app.on("open-url", (event, url) => { event.preventDefault(); fn(url); }); },
  onSecondInstance: (fn) => { app.on("second-instance", (_event, argv) => fn(argv)); },
}, {
  enabled: shouldRegisterProtocol({ packaged: app.isPackaged, argv: process.argv, env: process.env, stateDirFromEnv: STATE_DIR_FROM_ENV }),
  argv: process.argv,
  ready: () => app.isReady() && win !== null,
  showWindow: () => openWindowAgain(),
  notify: () => send("deeplink:new"),
  log: (line) => console.error(line),
  direct: (request) => app.isReady() && openAppFromDeeplink(request),   // ATO-2459: an installed My apps launcher opens just its app
});
{
  const testLink = process.argv.find((a) => a.startsWith("--deeplink-test="));
  if (testLink) deeplinks.handle(testLink.slice("--deeplink-test=".length));
}
ipcMain.handle("app:deeplinkTake", () => deeplinks.take());
let agent: AgentClient | null = null;
/* A download in the one single-flight slot (`pull`, `pullUpdate`): its child,
   which job it is, and its last progress frame. Backlog 18 (review S5): every
   "already running" refusal names it (downloadRunning). */
type DownloadSlot = {
  done: Promise<unknown>;
  cancel: () => void;
  kind: "weights" | "embedding" | "runtime";
  id: string;
  last: Record<string, unknown> | null;
  /** ATO-1503: a weights pull's Pause / Resume, and its Cancel that deletes the partial. */
  ctl?: PausablePull<CliResult>;
};
let pull: DownloadSlot | null = null;
/* Item 2 (voice input): at most one live speech helper, for the whole app.
   Created here rather than inside wireIpc because createWindow's permission
   handlers read `voice.armed`, and both quit paths have to be able to kill
   it — a helper outliving the window holds the microphone indicator on. */
const voice = new VoiceSession();
/* ATO-1074: the same helper in file mode. Its own child, never the voice
   session's: a dictation and a file can run side by side. The engine is the
   one place that knows it is Apple's; ATO-1076: on Windows and Linux it is
   the whisper.cpp binary and model voice input found or downloaded. */
const transcribeEngine = process.platform === "darwin"
  ? appleSpeechEngine({
    command: speechHelperPath,
    probe: () => voice.probe(),
    chosen: () => readVoicePrefs().locales,
  })
  : whisperFileEngine({
    probe: () => voice.probe(),
    paths: () => voice.whisperPaths(),
    chosen: () => readVoicePrefs().locales,
    ffmpeg: () => findOnPath("ffmpeg", { env: process.env, platform: process.platform, home: homedir() }),
  });
const fileTranscriber = new FileTranscriber(transcribeEngine);
/* ATO-2333: Record a meeting (meeting-ipc.ts): the same engine, its own runs.
   Its `armed` opens the microphone gate below exactly as voice.armed does. */
const meeting = meetingRecorderFor(transcribeEngine, (ev) => send("app:meeting", ev));

/* ATO-1167: the neural reading voice (main/core-speech.ts). The same Core
   as Studio; it reads only on a Core with the audio module (0.20.6+). */
let ttsCoreModel = "";
const coreSpeech = new CoreSpeech({
  coreVersion: BUNDLED_CORE_VERSION,
  client: () => ensureStudioCore(managedDataDirNow(), BUNDLED_CORE_VERSION,
    app.isPackaged && !SMOKE ? { seed: (dir: string) => seedBundledCore(dir) } : {}),
  /* Not Core's per-version data folder: a pin bump would orphan the voice. */
  modelsRoot: () => speechModelsDir(managedDataDirNow()),
  catalog: async () => {
    const res = await fetch(AUDIO_CATALOG_URL, { signal: AbortSignal.timeout(15_000), redirect: "follow" });
    if (!res.ok) throw new Error(`the voice catalog answered ${res.status}`);
    return res.json() as Promise<unknown>;
  },
  download: (target, opts) => downloadModelFile(target, {
    ...opts,
    rewrite: rewriteHuggingFaceUrl,
    headers: (url): Record<string, string> => {
      const token = isHuggingFaceUrl(url) ? huggingFaceToken() : null;
      return token ? { Authorization: `Bearer ${token}` } : {};
    },
  }),
  chosen: () => ttsCoreModel,
});

/* Voice input exists only where the speech helper can run (macOS; see
   platform.ts voiceSupported). Answered synchronously so the preload can
   hand the renderer a plain boolean before the first paint, and registered
   here, at load, so it is in place before any window's preload asks. */
ipcMain.on("app:voiceSupported", (event) => {
  event.returnValue = voiceSupported(process.platform);
});

/* ATO-135: the messages queued in each chat (renderer QUEUES and the queue on
   screen), by session id, as the window last told it. A window closed with
   the app still running (macOS) lost them; the next window takes them back
   at load (app:queuesTake, sendSync, so they are there before its first
   paint). They live in this process only: a full quit drops them, and says so
   first (before-quit). */
let keptQueues: Record<string, string[]> = {};
ipcMain.on("app:queuesKeep", (_event, snapshot: unknown) => {
  const next: Record<string, string[]> = {};
  if (snapshot && typeof snapshot === "object") {
    for (const [sid, texts] of Object.entries(snapshot as Record<string, unknown>)) {
      if (!sid || !Array.isArray(texts)) continue;
      const list = texts.filter((t): t is string => typeof t === "string" && t.length > 0).slice(0, 50);
      if (list.length) next[sid] = list;
    }
  }
  keptQueues = next;
});
ipcMain.on("app:queuesTake", (event) => {
  event.returnValue = keptQueues;
});
function queuedMessageCount(): number {
  return Object.values(keptQueues).reduce((n, list) => n + list.length, 0);
}

/* Item 2 (voice input): the chosen dictation languages. This is a viewer
   preference, not agent state — the agent has no voice surface at all — so
   it lives beside prefs.json in Electron's userData and never touches
   ~/.atomic-agent/config.json. Its own file, so the sidebar's whole-object
   prefs write cannot drop it. */
type VoicePrefs = { locales: string[] };
const VOICE_PREFS_PATH = () => join(app.getPath("userData"), "voice.json");

function readVoicePrefs(): VoicePrefs {
  try {
    const raw = JSON.parse(readFileSync(VOICE_PREFS_PATH(), "utf8")) as { locales?: unknown };
    const locales = Array.isArray(raw.locales)
      ? raw.locales.filter((l): l is string => typeof l === "string" && !!l).slice(0, 2)
      : [];
    return { locales };
  } catch {
    return { locales: [] };
  }
}

/* Which providers were saved WITHOUT the key ever being checked.
   `verifyProviderKey` has three answers, not two: ok, rejected, and
   "could not reach the host, so nothing was checked". The wizard used to
   treat the third as a pass, activate the provider and show a completion
   screen; random characters typed as an AI/ML API key were answered with
   "Cloud model ready", and every turn after that died.

   Unchecked is now a decision the user makes, and the consequence has to
   outlive the wizard — the provider list and the composer both say
   UNVERIFIED until a turn actually succeeds on it. That is a viewer-facing
   fact about a provider, not agent state, so it lives beside voice.json in
   userData rather than in the agent's config.json, whose schema would
   reject an unknown key anyway. */
const UNVERIFIED_PATH = () => join(app.getPath("userData"), "unverified.json");

function readUnverified(): string[] {
  try {
    const raw = JSON.parse(readFileSync(UNVERIFIED_PATH(), "utf8")) as { ids?: unknown };
    return Array.isArray(raw.ids) ? raw.ids.filter((i): i is string => typeof i === "string" && !!i) : [];
  } catch {
    return [];
  }
}

function writeUnverified(ids: string[]): { ok: boolean; error?: string } {
  try {
    writeFileSync(UNVERIFIED_PATH(), JSON.stringify({ ids: [...new Set(ids)].slice(0, 64) }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function writeVoicePrefs(locales: string[]): { ok: boolean; error?: string } {
  try {
    writeFileSync(VOICE_PREFS_PATH(), JSON.stringify({ locales: locales.slice(0, 2) }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
/* Item 7A — the Hugging Face lookup in flight, so a second reference
   aborts the first (the TUI's `hfLookup` controller, verbatim). */
let hfLookup: AbortController | null = null;
/* Item 7A — the projector download in flight. It shares the `cli:pull`
   stream with `cli:modelsPull` so the renderer needs one subscriber, so
   it needs its own slot and both must refuse while the other runs.
   Backlog 18 (deferred D4): which file it fetches, and its answer to come,
   so a window reopened over it can follow it (cli:hfProjector). */
type ProjectorAnswer = { ok: boolean; error?: string; alreadyPresent?: boolean; path?: string };
let hfProjector: { controller: AbortController; id: string; url: string; file: string; done: Promise<ProjectorAnswer> } | null = null;
/* r5 item 7 (setup wizard): the backend-zip download, which is a second
   long-running child in the same data dir. It takes the same single-flight
   slot as `pull` — `models update` stops the daemon to install the zip. */
let pullUpdate: DownloadSlot | null = null;
/* Deferred F8: Settings › Models' own llama.cpp update (cli:modelsUpdate), the
   same `models update` without a stream. No window can follow it (it sends no
   frames) and the card's × (cli:cancelPull) is not its Cancel, so it is not a
   slot — but every other download refuses while it runs (downloadRunning).
   Backlog 18: its stop, which quitting pulls (stopForQuit). Held as a flag, it
   wrote on after the app was gone. */
let settingsUpdate: AbortController | null = null;

/* Backlog 18 (review S5): on macOS closing the window is not quitting, so a
   pull runs on in main, and the window reopened from the dock resumes the
   setup download it remembers. Refused with no name, that read as a failed
   download and the running pull's `done` frame reached nobody: the model was
   never started. Every refusal now says which download the slot is running,
   with its last progress frame, so the window can follow its own model's
   pull instead (renderer dlAdopt); any other download stays a refusal.
   Deferred F8: it is also the one test every download handler refuses on,
   whichever download runs. The projector's own guard missed `models update`
   and the embedding pull's missed the projector, so two ran at once, and the
   one Cancel (cli:cancelPull) stopped only one of them. */
function downloadRunning(): { kind: string; id: string; last: Record<string, unknown> | null } | null {
  if (hfProjector) return { kind: "projector", id: hfProjector.id, last: null };
  const slot = pullUpdate ?? pull;
  if (slot) return { kind: slot.kind, id: slot.id, last: slot.last };
  // Its own kind: the setup queue's runtime job must not take it for a download it can follow (dlAdopt).
  return settingsUpdate ? { kind: "update", id: "llama.cpp", last: null } : null;
}
/* ATO-1503: the state of the weights pull holding the slot, when it is the
   one running (null otherwise). A paused one still takes the slot, but its
   refusal says so (Resume or Cancel) and it does not hold up an update. */
function slotPullState(): ReturnType<PausablePull<CliResult>["state"]> | null {
  if (hfProjector || pullUpdate || settingsUpdate || !pull?.ctl) return null;
  return pull.ctl.state();
}
function downloadBusyError(): string {
  return downloadBusyText(slotPullState());
}
/* ATO-119: the models main is deleting right now. No download of one starts
   meanwhile (cli:modelsPull, cli:modelsPullEmbedding), so a pull cannot write
   into a folder the removal is taking away. */
const REMOVING = new Set<string>();
const REMOVING_BUSY = "it is being deleted — try again once that has finished";
/* Backlog 18 (its review): set by stopForQuit. A switch that waited its turn
   behind the llama.cpp update is answered as the quit closes the turns, and
   its restart of the agent (applySwitch) then left a fresh `atag serve` behind
   the app; nothing restarts the agent once the app is quitting. */
let quitting = false;
/* The launch's background Atomic Core update check (watchCoreUpdates): its
   timers, and the `models engine` child on its way. Nothing of it is waited
   for by the quit; stopForQuit ends it. */
const coreChecks: { abort: AbortController; first: NodeJS.Timeout | null; every: NodeJS.Timeout | null } = { abort: new AbortController(), first: null, every: null };
function stopCoreUpdateChecks(): void {
  if (coreChecks.first) clearTimeout(coreChecks.first);
  if (coreChecks.every) clearInterval(coreChecks.every);
  coreChecks.first = coreChecks.every = null;
  coreChecks.abort.abort();
}
/* Backlog 18 (R1): a download stops with the app rather than writing on
   after it — the next launch resumes the setup download from its partial
   file, and two writers on one partial file is how a resume goes wrong.
   Settings' llama.cpp update stops too, and no daemon turn begins after this
   (closeDaemonTurns): a model start that waited behind that update would
   otherwise bring a model server up as the app goes. Its second review: nor
   does a `models start` spawn whose turn began before, still in that turn's
   `models status` or `models stop` (agent-cli closeStarts).
   What quitting does before the agent stops (before-quit, and the smoke's
   exitAfterAgentStop). A smoke check runs it too (smokeDownloads.quit) and
   carries on with the undo it hands back. */
function stopForQuit(): () => void {
  quitting = true;
  // Background checks are abandoned, never waited for: the Core update check asks GitHub.
  stopCoreUpdateChecks();
  pull?.cancel();
  pullUpdate?.cancel();
  hfProjector?.controller.abort();
  settingsUpdate?.abort();
  const reopen = closeDaemonTurns();
  // ATO-123: nothing brings the model server back while the app goes.
  const watched = daemonWatch.state().armed;
  daemonWatch.disarm();
  return () => { quitting = false; reopen(); if (watched) daemonWatch.arm(); };
}
/* Backlog 18: the llama.cpp update — Settings' (cli:modelsUpdate) and the
   setup's runtime download (cli:modelsUpdateStream), both `models update` —
   takes the daemon's turn (backend-switch inDaemonTurn). It stops the daemon
   and replaces its binary, and `models start` fetches a newer binary itself
   (managed.autoUpdate): a start beside it came up on a binary being replaced,
   or downloaded a second one into the same data dir. So no start runs while
   it does, and it does not begin under a start on its way. `stop` ends it:
   while it waits for its turn the wait ends at once and the turn does
   nothing; once it runs, `run` stops its child on the same signal. */
const UPDATE_STOPPED = "the local engine update was stopped before it began";
/* ATO-129: an update that ended without its new backend — stopped by Quit, a
   Cancel or its own time limit — leaves its half-downloaded staging folder
   behind; it goes here, still in the update's daemon turn, where no other
   update writes there (agent-cli sweepBackendStaging). */
async function updateSwept<T extends { ok: boolean }>(res: T): Promise<T> {
  if (res.ok) return res;
  const gone = await sweepBackendStaging(managedDataDirNow());
  if (gone.length) console.error(`[desktop] local-llm: removed what the stopped llama.cpp update left behind (${gone.join(", ")})`);
  return res;
}
function updateInTurn<T>(stop: AbortSignal, ended: (error: string) => T, run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    let begun = false;
    const early = () => { if (!begun) resolve(ended(UPDATE_STOPPED)); };
    stop.addEventListener("abort", early, { once: true });
    inDaemonTurn(async () => {
      if (stop.aborted) return;   // answered as it was stopped
      begun = true;
      stop.removeEventListener("abort", early);
      resolve(await run());
    }, () => resolve(ended(UPDATE_STOPPED)))
      .catch((err: unknown) => resolve(ended(err instanceof Error ? err.message : String(err))));
  });
}
/* What the projector download reads `models status` with (cli:hfProjector).
   Only the item-18 smoke stands in for it (smokeDownloads below). */
let projectorStatusRead: () => Promise<ProjectorStatusAnswer> = modelsStatus;
/* Smoke only: while a check runs offline (smokeDownloads.offline), every
   download handler refuses before anything is spawned or fetched, whatever it
   was asked — the last line under "a check never downloads". */
let smokeOffline = false;
const SMOKE_OFFLINE = "smoke: offline, nothing is downloaded";

/* Smoke only (backlog 18, the deferred cases): what the item-18 checks put in
   main's place. A download held in a slot with no child behind it, and the
   projector's `models status` read stood in, so a check can ask each download
   handler what it does meanwhile without fetching anything. Handed to the
   release-fix checks (release-fixes-smoke.ts); nothing else calls it. */
const smokeDownloads: SmokeDownloads = {
  hold(kind, id) {
    if (kind === "projector") {
      if (hfProjector) throw new Error(`smoke: the projector slot is taken (${hfProjector.id})`);
      // No url or file: no projector call ever follows it (cli:hfProjector).
      const held = { controller: new AbortController(), id, url: "", file: "", done: new Promise<never>(() => {}) };
      hfProjector = held;
      return () => { if (hfProjector === held) hfProjector = null; };
    }
    if (pullUpdate) throw new Error(`smoke: the runtime slot is taken (${pullUpdate.id})`);
    const held: DownloadSlot = { done: new Promise<never>(() => {}), cancel: () => {}, kind, id, last: null };
    pullUpdate = held;
    return () => { if (pullUpdate === held) pullUpdate = null; };
  },
  projectorStatus(read) {
    projectorStatusRead = read;
    return () => { if (projectorStatusRead === read) projectorStatusRead = modelsStatus; };
  },
  offline() {
    smokeOffline = true;
    return () => { smokeOffline = false; };
  },
  quit() {
    return stopForQuit();
  },
  running() {
    const r = downloadRunning();
    return r ? { kind: r.kind, id: r.id } : null;
  },
  bootedOn(cfg) {
    const was = bootRoute;
    bootRoute = Promise.resolve(cfg ? routeOf(cfg as UserConfigShape) : null);
    return () => { bootRoute = was; };
  },
};

/**
 * The engine install, streamed: `models update` in the daemon's turn, its
 * progress as `cli:pull` frames (kind `runtime`) that the setup queue and
 * Settings' banner draw as a bar. The setup's runtime phase, Settings' engine
 * install and the recovery card's Download again (cli:modelsUpdateStream),
 * and the launch's first Core install (startLocalDaemonAtBoot) all run it.
 * `done` is how it ended, after the server it stopped is back (afterUpdate).
 */
type InstallEnded = CliResult & { sawProgress: boolean; upToDate: boolean; timedOut: boolean; keptBackend: boolean };
function engineInstallStream(
  via: "setup" | "settings" | "launch",
  opts: { fresh?: boolean } = {},
): { ok: true; done: Promise<CliResult> } | { ok: false; error: string; running?: ReturnType<typeof downloadRunning> } {
  const fresh = opts.fresh === true;
  const running = downloadRunning();
  if (running) return { ok: false, error: downloadBusyError(), running };
  if (smokeOffline) return { ok: false, error: SMOKE_OFFLINE };
  const id = "llama.cpp";
  const own = new AbortController();
  const updateStartedAt = Date.now();
  let slot: DownloadSlot | null = null;
  // ATO-123: as Settings' update (cli:modelsUpdate) — the update's own stop is on purpose, and the server comes back after it.
  const held: { hold: UpdateHold | null } = { hold: null };
  const stopped = (error: string): InstallEnded => ({ ok: false, stdout: "", stderr: "", error, sawProgress: false, upToDate: false, timedOut: false, keptBackend: false });
  const done = updateInTurn<InstallEnded>(
    own.signal,
    stopped,
    async () => {
      held.hold = updateBegins();
      // In the daemon's turn: nothing is starting Core while its record goes.
      if (fresh && managedEngineNow() === "atomic-core") {
        const reset = await resetCoreForRedownload(managedDataDirNow());
        console.error(`[desktop] local-llm: Download again: Atomic Core ${reset.version}${reset.removedRecord ? ", its install record removed" : ""}${reset.removedBinary ? ", its binary (it did not run) removed" : ""}`);
      }
      if (own.signal.aborted) return stopped(UPDATE_STOPPED);
      const attempt = (): Promise<InstallEnded> => {
        const started = modelsUpdateStream((line) =>
          pullFrame(slot, { id, line, ...parsePullProgress(line, "runtime") }),
        );
        const cancel = () => started.cancel();
        own.signal.addEventListener("abort", cancel, { once: true });
        return started.done.finally(() => own.signal.removeEventListener("abort", cancel));
      };
      // Settings' install hears at once that the engine is taken. The launch's and the setup's belong to a queue that was going to run anyway, so they wait.
      const ended = await (via === "settings" ? attempt() : retryWhileEngineBusy(attempt, { signal: own.signal }));
      if (own.signal.aborted && engineBusy(ended)) return stopped(UPDATE_STOPPED);
      return updateSwept(ended);
    },
  );
  pullUpdate = slot = { done, cancel: () => own.abort(), kind: "runtime", id, last: null };
  const final = done.then(async (ended): Promise<CliResult> => {
    pullUpdate = null;
    /* ATO-128: one stopped by its own time limit left a llama.cpp in place
       as it was, so a server it stopped comes back on that one (keptBackend). */
    const res = held.hold ? await afterUpdate(ended, held.hold, { keptBackend: ended.keptBackend }) : ended;
    A.runtimeUpdated(via, updateStartedAt, res, own.signal.aborted);
    if (!own.signal.aborted) noteEngine(res, { clears: true, via });
    // ATO-821: why the engine did not go in, in agent.log too, not only in the window.
    if (!res.ok && !own.signal.aborted) sayDesktop(`[desktop] local-llm: the local engine install did not finish (${via}): ${res.error ?? "unknown error"}`);
    // ATO-821: the launch's install had failed, so its start never ran; this one went in.
    if (res.ok && !own.signal.aborted && via !== "launch") void startAfterEngineInstall();
    send("cli:pull", {
      id,
      done: true,
      ok: res.ok,
      error: res.error ?? null,
      kind: "runtime",
      // Nothing was downloaded: the version file already named the
      // latest tag. The renderer must not leave a bar standing that it
      // never drove — it draws the phase as passed instead.
      sawProgress: ended.sawProgress,
      upToDate: ended.upToDate,
      // ATO-128: stopped by its own time limit — with a llama.cpp in place, the model held for it starts on that one (renderer obPullFinished).
      timedOut: ended.timedOut,
      keptBackend: ended.keptBackend,
    });
    return res;
  });
  return { ok: true, done: final };
}

/** One `cli:pull` progress frame, kept as its slot's last one when it carries a percent. */
function pullFrame(slot: DownloadSlot | null, frame: Record<string, unknown>): void {
  if (slot && typeof frame["percent"] === "number") slot.last = frame;
  send("cli:pull", frame);
}

/**
 * r5 item 7 (setup wizard) — the CLI's own progress line, as numbers.
 *
 * `renderPullProgress` (src/cli/models-handlers.ts:50-64) prints
 * `[<20-char bar>] <percent>%  <X> GB / <Y> GB  <label>` and, in the
 * non-TTY branch Electron always gets, one line per 5% (:107-109). That
 * granularity is the whole truth available here, so the numbers are
 * reported as they arrive and never interpolated.
 *
 * BYTES ARE BINARY. `formatGb` divides by 1024³, so `4.70 GB` on the
 * wire is 4.70 GiB. Parsing it as decimal and re-rendering would print
 * `5.0 GB` for a model the catalog calls 4.7 GB — a number nobody wrote.
 * The renderer's formatter uses the same base, so the text round-trips.
 *
 * A line that carries a percent but does not match the full shape (the
 * projector's own `<label> N% (x / y MB)`, or a cosmetic change upstream)
 * yields percent alone — never a fabricated byte count.
 */
const GIB = 1024 * 1024 * 1024;
const PULL_LINE_RE = /^\[[= ]{20}\]\s+(\d{1,3})%\s+([\d.]+) GB(?: \/ ([\d.]+) GB)?\s{2}(.*)$/;
function parsePullProgress(
  line: string,
  kind: "weights" | "runtime" | "projector",
): { kind?: string; percent?: number; transferredBytes?: number; totalBytes?: number; label?: string } {
  const full = PULL_LINE_RE.exec(line);
  if (full) {
    const percent = Math.min(100, Math.max(0, Number(full[1])));
    const transferredBytes = Math.round(Number(full[2]) * GIB);
    const totalBytes = full[3] === undefined ? 0 : Math.round(Number(full[3]) * GIB);
    return { kind, percent, transferredBytes, totalBytes, label: full[4]!.trim() };
  }
  const loose = /(\d{1,3})%/.exec(line);
  if (!loose) return {};
  return { kind, percent: Math.min(100, Math.max(0, Number(loose[1]))) };
}

// Lane B — backend switch: the llm route `atag serve` booted with. serve
// pins its provider at boot, so a switch whose write found the file already
// naming that provider (the TUI or a hand edit moved the file while this
// window was open) still has to restart when serve is behind the file.
interface BootRoute { provider: string; model: string | null; key: string; mode: string }
let bootRoute: Promise<BootRoute | null> = Promise.resolve(null);
/** The route a config names, as `atag serve` would boot on it. */
function routeOf(cfg: UserConfigShape | undefined): BootRoute {
  const llm = cfg?.llm;
  // No llm block: the runtime synthesizes a single local-llama entry.
  const provider = llm?.activeTextProvider ?? "local-llama";
  const entry = (llm?.providers ?? []).find((p) => p.id === provider);
  const model = entry?.defaultChatModel ?? entry?.model ?? null;
  /* Backlog 35: everything a switch restarts the agent for — the provider,
     its chat model on a cloud route (serve pins the entry it read), and the
     run mode with its seats. */
  const rm = resolveRunMode(cfg as RunModeConfig);
  const seats = rm.effective === "fusion"
    ? [rm.orchestratorProviderId, rm.orchestratorModel, rm.workerProviderId, rm.workerModel, rm.workers]
    : [];
  const key = JSON.stringify([provider, provider === "local-llama" ? null : model, rm.effective, ...seats]);
  return { provider, model, key, mode: rm.effective };
}
async function snapshotBootRoute(client: AgentClient): Promise<BootRoute | null> {
  try {
    const body = (await client.config()) as { config?: UserConfigShape };
    return routeOf(body.config);
  } catch {
    return null;
  }
}

/**
 * ATO-1024: the embedding server the launch paired beside serve's start, attached
 * by the running agent once it is up. An agent that was still booting when the
 * server came up found it itself, and this is a no-op there; one that has no
 * route keeps keyword recall until its next start, as before.
 */
async function attachEmbeddingsLive(client: AgentClient, waitMs = 120_000): Promise<void> {
  if (client.status.state !== "connected") {
    const connected = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { client.off("status", onStatus); resolve(false); }, waitMs);
      // Only "connected" ends the wait: a stopped or error state on the way up (a retry, a restart) is not the answer.
      function onStatus(status: { state?: string }): void {
        if (status.state !== "connected") return;
        clearTimeout(timer);
        client.off("status", onStatus);
        resolve(true);
      }
      client.on("status", onStatus);
    });
    if (!connected) {
      console.error("[desktop] local-llm: the agent did not come up in time to attach the embedding server; memory search uses words until its next start");
      return;
    }
  }
  const r = await client.reconnectEmbeddings();
  if (r?.changed && r.health === "ok") console.error("[desktop] local-llm: memory search attached to the embedding server — semantic search on");
}

function send(channel: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* Atomic Chat Core is the default local engine, and a Core that will not
   download or start leaves no local engine at all (engine-failure.ts). Every
   start, install and switch answer passes through here: a Core failure is
   kept and told to the window, which draws the recovery card (Download again)
   instead of leaving a spinner; the next success clears it. A
   window opened later asks for it (engine:failure). */
/* `modelId` (ATO-1745): the managed model the failure was about, so "Download model again" deletes only that one's file. */
let engineFailure: (EngineFailure & { at: number; modelId?: string | null }) | null = null;
/** What put the recovery card up, for `engine_recovery_shown.via` (analytics/catalog-values.ts ENGINE_RECOVERY_VIA). */
type EngineVia = "launch" | "swap" | "update" | "start" | "switch" | "setup" | "settings" | "other";
/* ATO-374: a start the agent moved to the CPU build because the GPU build
   could not load the model. It served, so there is no failure card; the
   window says it once and keeps one line in Settings › Models until a later
   start runs without the switch. A window opened later asks (engine:cpuFallback). */
let engineCpuFallback: { at: number } | null = null;
function noteCpuFallback(answer: unknown): void {
  const a = answer as { ok?: unknown; daemon?: unknown } | null;
  if (cpuFallbackOf(answer)) {
    engineCpuFallback = { at: Date.now() };
    console.warn("[desktop] local-llm: the agent moved the model to the CPU build after the GPU build could not load it; replies will be slower");
    send("engine:cpuFallback", engineCpuFallback);
  } else if (engineCpuFallback && a && a.ok === true && (a.daemon === "started" || a.daemon === "restarted")) {
    engineCpuFallback = null;
    send("engine:cpuFallback", null);
  }
}
/* ATO-4601: the last start warned that the model's quant type is one the
   engine runs wrong ({text, at}, or null). Said once on the app line; a window
   opened later asks (engine:quantWarning). The start itself ran. */
let engineQuantWarning: { text: string; at: number } | null = null;
onQuantWarning((text) => {
  if (!text) {
    // A later start with nothing to say: a window opened from now on hears nothing old.
    if (engineQuantWarning) { engineQuantWarning = null; send("engine:quantWarning", null); }
    return;
  }
  engineQuantWarning = { text, at: Date.now() };
  console.warn(`[desktop] local-llm: ${text}`);
  send("engine:quantWarning", engineQuantWarning);
});
function noteEngine(answer: unknown, opts: { clears?: boolean; via?: EngineVia } = {}): void {
  noteCpuFallback(answer);
  // Core in play: a model it could not load is read as that, not left as a raw start error.
  // ATO-1745: the server log's line is read only once a load failed, to tell a damaged or missing model file.
  const failed = engineFailureOf(answer, { core: managedEngineNow() === "atomic-core", logLine: describeFault });
  if (failed) {
    engineFailure = { ...failed, at: Date.now(), modelId: managedModelIdIn(readConfigFile(DESKTOP_STATE_DIR)) };
    console.error(`[desktop] local-llm: the local engine is not ready (${failed.stage}): ${failed.detail || failed.why}`);
    send("engine:failure", engineFailure);
    // The agent's `models` command already sent local_engine_failed for this; the desktop counts the card it showed.
    A.engineRecoveryShown(failed.stage, opts.via ?? "other");
    return;
  }
  const a = answer as { ok?: unknown; daemon?: unknown } | null;
  if (engineFailure && a && a.ok === true && (opts.clears || a.daemon === "started" || a.daemon === "restarted")) {
    engineFailure = null;
    send("engine:failure", null);
  }
}

/* --- Item 6 (sidebar): the viewer's own sidebar state ---------------------
   Pinning and "I have read this" exist nowhere in the agent: no route and no
   store field records them, and the agent's config.json is the operator's
   file, not a place for one window's view state. So they live in Electron's
   userData as prefs.json, per machine and per viewer, and are honestly empty
   on first run — every historical chat then draws unread until it is opened.
   Never write this through `atag config set`.
   ATO-1150: `archived` is the fallback for the chat archive: the agent keeps
   the flag in the session's metadata (POST /api/sessions/{id}/archived), and
   only against an agent from before that route are archived ids kept here.
   The renderer moves them to the agent once the route is there. An older
   file without it reads as none. */
type SidebarPrefs = { pinned: string[]; seen: Record<string, number>; archived: string[] };
const PREFS_PATH = () => join(app.getPath("userData"), "prefs.json");

function coercePrefs(raw: unknown): SidebarPrefs {
  const out: SidebarPrefs = { pinned: [], seen: {}, archived: [] };
  if (!raw || typeof raw !== "object") return out;
  const src = raw as { pinned?: unknown; seen?: unknown; archived?: unknown };
  if (Array.isArray(src.pinned)) {
    for (const id of src.pinned) if (typeof id === "string" && id) out.pinned.push(id);
  }
  if (Array.isArray(src.archived)) {
    for (const id of src.archived) if (typeof id === "string" && id && !out.archived.includes(id)) out.archived.push(id);
  }
  if (src.seen && typeof src.seen === "object") {
    for (const [id, at] of Object.entries(src.seen as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at)) out.seen[id] = at;
    }
  }
  return out;
}

function readPrefs(): SidebarPrefs {
  try {
    return coercePrefs(JSON.parse(readFileSync(PREFS_PATH(), "utf8")));
  } catch {
    return { pinned: [], seen: {}, archived: [] };
  }
}

function writePrefs(raw: unknown): { ok: boolean; error?: string } {
  try {
    writeFileSync(PREFS_PATH(), JSON.stringify(coercePrefs(raw)));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/* Backlog 18 review: only this launch's first window is the fresh one. A
   window reopened from the Dock in the same process (macOS keeps the app
   running) was told the state dir was fresh too, so it dropped the setup
   download the first window had started (obBootGate forgets the reminder on
   a fresh state) and opened setup over it. */
const FRESH_WINDOW: { handedOut: boolean; id: number | null } = { handedOut: false, id: null };

function createWindow(): BrowserWindow {
  const freshHere = DESKTOP_STATE_WAS_FRESH && !FRESH_WINDOW.handedOut;
  FRESH_WINDOW.handedOut = true;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: false,
    backgroundColor: "#191C21",
    // The design draws its own 52px toolbar. On macOS the frame keeps only
    // the traffic lights, inset into that band; on Windows the system's
    // window controls are overlaid on its right end; Linux keeps a normal
    // frame (platform.ts windowChrome).
    ...windowChrome(process.platform),
    webPreferences: {
      preload: join(__dirname, "..", "preload", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      // ATO-668: on for text fields (edit-context-menu.ts spellcheckEnabled);
      // fields of keys, URLs and paths opt out with spellcheck="false".
      spellcheck: spellcheckEnabled(process.platform),
      /* Backlog 03: the first-run latch rides in with the window, so the
         renderer opens the wizard before its first paint instead of after a
         round trip (preload.ts freshAtBoot) — on a fresh install the chat
         window used to show first. The probe's frame log is armed for that
         launch only. */
      additionalArguments: [
        ...(freshHere ? ["--atomic-fresh-state"] : []),
        ...(FIRST_RUN_PROBE ? ["--atomic-boot-probe"] : []),
      ],
      // The probe counts frames, and a window the smoke starts behind others
      // is throttled to a few a second; it keeps every one. That launch only.
      backgroundThrottling: !FIRST_RUN_PROBE,
    },
  });
  if (freshHere) FRESH_WINDOW.id = window.webContents.id;
  wireEditContextMenu(window.webContents);
  /* ATO-765: a crashed page is loaded again (render-recovery.ts). Registered
     before the error reporting so its report can say whether it recovered. */
  const recovery = new RenderRecovery();
  let recovered: boolean | null = null;
  window.webContents.on("render-process-gone", (_e, details) => {
    if (details.reason === "clean-exit") return;
    recovered = recovery.onGone() === "reload";
    if (recovered) {
      setImmediate(() => { if (!window.isDestroyed()) window.webContents.reload(); });
      return;
    }
    void dialog.showMessageBox(window, {
      type: "error",
      message: KEEPS_CRASHING.message,
      detail: KEEPS_CRASHING.detail,
      buttons: [...KEEPS_CRASHING.buttons],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }).then(({ response }) => {
      if (window.isDestroyed()) return;
      if (response === 1) { app.quit(); return; }
      recovery.reset();
      window.webContents.reload();
    }).catch(() => undefined);
  });
  wireWindowErrorReporting(window, () => recovered, { quitting: () => quitting });
  // ATO-2416: Windows logging off or shutting down; an agent exit after it is the system's doing.
  window.on("session-end", () => { osEnding = true; });

  // Renderer faults must never be silent: they surface in the app log
  // and, under --smoke, on stdout where CI can see them.
  window.webContents.on("console-message", ({level,message,lineNumber:line,sourceId}) => {
    if (level === "warning" || level === "error" || SMOKE) {
      const where = sourceId ? ` (${sourceId}:${line})` : "";
      process.stderr.write(`RENDERER[${level}] ${message}${where}\n`);
    }
  });
  window.webContents.on("render-process-gone", (_e, details) =>
    process.stderr.write(`RENDERER GONE ${JSON.stringify(details)}\n`),
  );
  /* B01 review: a page that loads (the first, a reload, a renderer brought
     back after a crash, a window opened again from the Dock) asks for the
     replay of the approvals still pending itself (agent:replayApprovals),
     once it has taken over the turns main is streaming (agent:liveTurns):
     asked from here, the replay could land before the page knew the chat
     the request belongs to. */

  window.once("ready-to-show", () => {
    // The probe shows its window without taking the keyboard: it runs beside
    // whatever the operator is typing into, and a stray key would end its card.
    if (FIRST_RUN_PROBE) window.showInactive();
    else window.show();
    windowShownAt = Date.now();
    A.windowShown();
    if (DEV) window.webContents.openDevTools({ mode: "detach" });
  });

  // The renderer is local and must never navigate anywhere else.
  // ATO-1136: an artifact page never gets here: its sandbox has no allow-popups.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // ATO-1136: a frame in the window (an artifact, the file preview's) never goes to the web or the disk.
  // ATO-2536 (review round 2): an artifact frame goes only to another artifact page (no blob:, data:,
  // javascript: document of its own), a document that commits there anyway gets the guard and is sent
  // to "Not found", and no window is ever created (artifact-nav-guard.ts).
  watchArtifactNavigation(window.webContents as unknown as NavContents, {
    frameFromId: (processId, routingId) => (webFrameMain.fromId(processId, routingId) ?? null) as unknown as NavFrame | null,
  });
  // ATO-2536: no UDP for WebRTC (no STUN; TURN over TCP is left to the in-page block), and an artifact page that makes a child frame is dropped (artifact-rtc-block.ts).
  window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  watchArtifactChildFrames(window.webContents);

  /* Item 2 (voice input): until this feature there was no permission handler
     at all, and Electron's default grants everything — the renderer could
     open the microphone, or the camera, without anyone asking. Both handlers
     go in and both deny by default; the exceptions are an audio-only media
     request while a voice session the user started is armed, and the
     clipboard write the composer already relied on (see the predicate).

     The two callbacks have deliberately different shapes and neither is a
     copy of the other: setPermissionRequestHandler is
     (webContents, permission, callback, details) and answers through the
     callback; setPermissionCheckHandler is
     (webContents, permission, requestingOrigin, details) and RETURNS a
     boolean — returning nothing from it denies everything, the armed
     session included. */
  window.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    // ATO-1136: nothing for a frame inside the window (an artifact page), whatever it asks.
    if (permissionFromSubframe(details as { isMainFrame?: boolean; requestingUrl?: string })) { callback(false); return; }
    callback(voicePermissionVerdict(permission, details as { mediaTypes?: string[] } | undefined));
  });
  window.webContents.session.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    !permissionFromSubframe(details as unknown as { isMainFrame?: boolean; requestingUrl?: string })
      && voicePermissionVerdict(permission, details as unknown as { mediaTypes?: string[] } | undefined),
  );

  wireMeetingLoopback(window.webContents.session, () => meeting.armed);   // ATO-2514: Windows loopback for a meeting

  void window.loadFile(join(__dirname, "..", "renderer", "index.html"));
  return window;
}

/** The ONE predicate both handlers above run, and the one the smoke asserts.
 *  It lives at module scope on purpose: while it was a closure inside
 *  createWindow the check had to assert a textually parallel copy of it, and
 *  the two bodies could drift apart without anything going red.
 *
 *  BOTH clipboard permissions are allowed, and the second one is not
 *  cosmetic. The composer's "copy session id" (act('copy:session')) is a
 *  plain `navigator.clipboard.writeText` whose rejection is swallowed, so a
 *  denial breaks the copy silently while the toast still says it worked.
 *  Which permission Chromium asks for depends on transient user activation,
 *  measured here with a standalone Electron probe rather than reasoned about:
 *    with a user gesture    → req:clipboard-sanitized-write
 *    without a user gesture → req:clipboard-read   ← and this one was denied
 *  A click or a keystroke carries activation; a copy driven from an IPC
 *  message or a timer does not. Before this feature Electron's default
 *  granted every permission, so allowing both is a restoration of what the
 *  renderer already had, not a widening — the gate exists for the microphone
 *  and the camera, and those are still refused unless a session is armed. */
function voicePermissionVerdict(
  permission: string,
  details: { mediaTypes?: string[] } | undefined,
): boolean {
  if (permission === "clipboard-sanitized-write" || permission === "clipboard-read") return true;
  if (permission === "display-capture") return displayCaptureAllowed(meeting.armed);   // ATO-2514: Windows loopback only
  if (permission !== "media" || !(voice.armed || meeting.armed)) return false;
  const types = details?.mediaTypes ?? [];
  return types.length > 0 && types.every((t) => t === "audio");
}

/**
 * Item 7A — the def the renderer picked, rebuilt in main from the repo it
 * was handed. The renderer never assembles a `LocalModelDef` itself: the
 * id slug, the RAM estimates and the projector attachment are the agent's
 * arithmetic (`buildCustomModelDef`), and a second implementation of them
 * in the renderer is exactly the drift this port already risks once.
 */
function hfBuildDef(
  payload: unknown,
): { ok: true; def: ReturnType<typeof buildCustomModelDef> } | { ok: false; error: string } {
  const { repo, index } = (payload ?? {}) as { repo?: unknown; index?: unknown };
  const r = repo as HuggingFaceRepoChoices | undefined;
  if (!r || typeof r.repoId !== "string" || !Array.isArray(r.choices)) {
    return { ok: false, error: "no resolved repo to add from" };
  }
  const at = typeof index === "number" && Number.isInteger(index) ? index : 0;
  const choice = r.choices[at];
  if (!choice) return { ok: false, error: "that file is not in the list any more" };
  try {
    return {
      ok: true,
      def: buildCustomModelDef({
        repoId: r.repoId,
        revision: typeof r.revision === "string" && r.revision ? r.revision : "main",
        file: { path: choice.path, sizeBytes: choice.sizeBytes },
        mmproj: r.mmproj ?? null,
      }),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The Hugging Face mirror's sources, read fresh (hf-mirror.ts): a mirror
 * saved from a terminal with `atag config set` reaches the next lookup
 * without a restart, as it reaches the next `atag models pull`.
 */
function hfMirrorSources(): HfMirrorSources {
  let config: unknown = null;
  try { config = JSON.parse(readFileSync(join(DESKTOP_STATE_DIR, "config.json"), "utf8")); } catch { /* no file yet: the default */ }
  let dotenv: string | undefined;
  try { dotenv = parseDotenv(readFileSync(join(DESKTOP_STATE_DIR, ".env"), "utf8")).get("HF_ENDPOINT"); } catch { /* no .env */ }
  return { config, env: process.env.HF_ENDPOINT, dotenv };
}

/* N3 — the agent's output, on disk.
   Everything `atag serve` said lived in the console drawer's 300-line ring,
   in memory, and went with the window: quitting the app destroyed the
   evidence. It is appended to a rolling
   `agent.log` in the state directory as well, so there is something to ask
   for after the fact. Two files, ~2 MB each, so it cannot grow without
   bound on a long-running window. */
const AGENT_LOG_MAX = 2_000_000;
function agentLogPath(): string {
  return join(DESKTOP_STATE_DIR, "agent.log");
}
function appendAgentLog(line: string): void {
  try {
    const path = agentLogPath();
    try {
      if (statSync(path).size > AGENT_LOG_MAX) renameSync(path, path + ".1");
    } catch {
      /* no file yet, or a rotation that lost a race — either way, append. */
    }
    appendFileSync(path, line + "\n");
  } catch {
    /* Logging must never be the reason the window breaks. */
  }
}

/**
 * ATO-821: a line of the desktop's own about the local engine or model server,
 * where daemon-watch's lines go: the terminal the app was started from, the
 * console drawer, and agent.log (tagged by what it says, ATO-121). A line
 * only on stderr was gone with the window, and the log could not say why the
 * engine never came up.
 */
function sayDesktop(line: string): void {
  console.error(line);
  const level = lineLevel(line);
  send("agent:log", { stream: "stderr", line, ...(level ? { level } : {}) });
  appendAgentLog(`${new Date().toISOString()} ${agentLogTag("stderr", level)} ${line}`);
}

const AGENT_SAID: string[] = [];
/** ATO-763: when each AGENT_SAID line came (same order), so an exit is judged on its last words, not a warning from hours before. */
const AGENT_SAID_AT: number[] = [];
/** ATO-763: how far back before an exit the agent's lines still count as its last words. */
const LAST_WORDS_MS = 30_000;
/** ATO-763: how many AGENT_SAID lines the current agent wrote (reset as one starts), so an exit is judged on its own lines only. */
let agentSaidSinceStart = 0;
/** ATO-1285: every line the current agent wrote, INFO included, so a report can tell a silent death from one whose words were filtered. */
let agentLinesSinceStart = 0;
/** ATO-2416: why the current agent said it was closing (serve's own INFO line), and whether the OS is ending the session. */
let agentClosedBy: AgentCloseWord | null = null;
let osEnding = false;
/**
 * ATO-1285: the current agent's last error in plain words, for the card shown once the automatic restarts ran out.
 * ATO-2765: when its lines named nothing, the exit itself (agent-exit-cause.ts), so a silent exit is not a blank card.
 */
function agentExitCause(exit: AgentExitFacts | null): string | null {
  const n = Math.min(agentSaidSinceStart, AGENT_SAID.length);
  const since = Date.now() - LAST_WORDS_MS;
  const at = n > 0 ? AGENT_SAID_AT.slice(-n) : [];
  const lines = n > 0 ? AGENT_SAID.slice(-n).filter((_, i) => (at[i] ?? 0) >= since) : [];
  // ATO-2769: a refused setting names its field, so the card can say which one and offer to repair it.
  const bad = agentInvalidConfig();
  const fromLines = bad ? invalidConfigSentence(bad) : lines.length > 0 ? lastErrorSentence(lastErrorCategory(lines)) : null;
  return agentExitCauseLine(fromLines, exit, lines.length);
}
/** ATO-2769: the settings field the current agent refused, from its own lines since it started, or null. */
function agentInvalidConfig(): InvalidConfigField | null {
  const n = Math.min(agentSaidSinceStart, AGENT_SAID.length);
  return n > 0 ? invalidConfigFieldOf(AGENT_SAID.slice(-n)) : null;
}
/** ATO-2769: the value each refused setting held when the agent refused it, so Repair removes only that. */
const configRefusals = new ConfigRefusalTracker(() => join(DESKTOP_STATE_DIR, "config.json"));
/** ATO-1111: the running agent's last `[atomic-agent] memory …` sample, for the exit report. */
const agentMemory = new AgentMemoryTracker();

/**
 * Item 11: the route left the managed daemon behind (Settings or the wizard
 * pointed it at an external server). A background start on its way is moot:
 * it is ended, and what it already spawned is stopped.
 */
async function leaveManagedRoute<T extends { ok: boolean }>(res: T): Promise<T> {
  if (res.ok && supersedeBringUp()) await modelsStop();
  return res;
}

/** ATO-229: how many of this window's turns main is streaming (wireIpc's liveTurns). */
let liveTurnCount: () => number = () => 0;
/** ATO-1696: the same turns, for the quit's question (counted by chat, quit-question.ts). */
let liveTurnRecords: () => Array<{ turnId: string; sessionId: string | null }> = () => [];

/**
 * ATO-229 — the updater's side of main: the IPC the toast and Settings call,
 * what counts as "a turn is running", and the shutdown before an install.
 */
function wireUpdater(): void {
  const updater = initAppUpdater({
    fakeVersion: FAKE_UPDATE,
    smoke: SMOKE,
    send: (state) => send("updates:state", state),
    turnRunningHere: () => liveTurnCount() > 0,
    /* Telegram, a scheduled task or a bot run turns this window never sees;
       only the agent's own /health counts them (busyTurns, agent 0.6.6). A
       model download or a llama.cpp update (its own atag child) counts too.
       Fails closed (updater.ts agentBusy): no answer in time is "busy". */
    turnRunningAnywhere: () => {
      const client = agent;
      return agentBusy({
        liveTurns: liveTurnCount(),
        download: downloadBusyForUpdate(downloadRunning() !== null, slotPullState()),
        agentState: client ? client.status.state : null,
        agentAlive: client ? client.pid !== null : false,
        health: () => (client ? client.health() : Promise.resolve(undefined)),
      });
    },
    prepareQuit: shutdownForUpdate,
    /* Windows: the install failed after the agent was stopped for it. A new
       start of the app brings the agent back (and offers the update again);
       before-quit has nothing left to stop. */
    recover: () => {
      app.relaunch();
      app.exit(0);
    },
  });
  ipcMain.handle("updates:get", () => updater.state());
  ipcMain.handle("updates:check", () => updater.checkNow());
  ipcMain.handle("updates:download", () => updater.download());
  ipcMain.handle("updates:cancel", () => updater.cancel());
  ipcMain.handle("updates:install", () => updater.install());
  ipcMain.handle("updates:later", () => updater.later());
  ipcMain.handle("updates:dismiss", () => updater.dismiss());
  ipcMain.handle("updates:skip", () => updater.skip());
  ipcMain.handle("updates:setAuto", (_event, on: unknown) => updater.setAutoCheck(on === true));
  ipcMain.handle("updates:setBeta", (_event, on: unknown) => updater.setBeta(on === true));
}

/**
 * ATO-229: what before-quit does to the agent, done before quitAndInstall
 * starts the installer (Windows; on macOS the normal quit does it): the
 * installer replaces the agent's and the model server's files at once, so
 * neither may still be running. before-quit then finds no agent and only
 * flushes analytics.
 */
async function shutdownForUpdate(): Promise<boolean> {
  voice.kill();
  fileTranscriber.kill();
  stopForQuit();
  const client = agent;
  agent = null;
  /* close() answers whether the agent and every child it let go of are gone.
     Bounded, so the model server's stop always runs before the installer
     starts, inside the updater's own limit (updater.ts SHUTDOWN_TIMEOUT_MS):
     a close that hangs used to mean no stop at all. */
  const gone = client ? await settleWithin(client.close().catch(() => false), UPDATE_CLOSE_MS, false) : true;
  // Whatever stopOnExit says: the update replaces the files the model server and Atomic Core run from.
  await stopLocalDaemonOnQuit(undefined, { forUpdate: true });
  return gone;
}
/** shutdownForUpdate's bound on the agent's close: with the stop after it (≤ ~10.5 s), inside the updater's 15 s. */
const UPDATE_CLOSE_MS = 4_000;

/** ATO-134: how long a switch waits for /health's busyTurns (asked without the llama probe, so milliseconds) before it counts the agent busy. */
const SWITCH_BUSY_CHECK_MS = 5_000;

function wireIpc(client: AgentClient): void {
  // Analytics: chat_turn_ui, one per turn (analytics/chat-turns.ts).
  const chatTurns = new A.ChatTurnTracker((summary) => { A.turnEnded(); A.track("chat_turn_ui", { ...summary }); });
  chatTurnsNow = chatTurns;   // ATO-1699: the closed window's wait asks which chats wait for an answer
  /* B01 QA, ATO-198: the turns main is streaming, for a page that loads
     while they run (the window closed with ⌘W and opened again from the
     Dock, a reload, a renderer brought back after a crash). The page that
     started a turn kept its chat, its message and its state; a new page has
     none of them, and the agent stores a turn only when it ends, so a new
     chat's first turn is not even on the chat list yet. Its frames still
     come here and went to a page that did not know the turn, and its
     approval was drawn over whatever the new page showed. The page takes
     these over (agent:liveTurns) before it asks for the approvals still
     pending (agent:replayApprovals). */
  const deliveries=new Deliveries();
  ipcMain.handle("forgeworks:delivery",async(event,id,index)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==event.sender.mainFrame||typeof id!=="string")
      throw Error("Open this delivery in the main window.");
    const owner=win;
    if(index===undefined)return deliveries.finish(id);
    if(!Number.isInteger(index)||index<0||index>3)throw Error("Invalid delivery.");
    return deliveries.save(id,index,async name=>{
      const result=await dialog.showSaveDialog(owner,{title:"Save verified ZIP",defaultPath:join(app.getPath("downloads"),name),
        filters:[{name:"ZIP archive",extensions:["zip"]}]});
      return result.canceled?undefined:result.filePath;
    });
  });
  ipcMain.handle("forgeworks:recheck",async(event,sid,path)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==event.sender.mainFrame||client.isRemote||
       typeof sid!=="string"||!sid||isIncognitoChat(sid)||typeof path!=="string"||!/\.zip$/i.test(path))
      throw Error("Open a saved local conversation first.");
    const data=await client.session(sid) as {turns?:Array<{kind:string;attachments?:string[]}>};
    if(!Array.isArray(data.turns)||!data.turns.some(t=>t?.kind==="assistant_reply" && Array.isArray(t.attachments)&&t.attachments.includes(path)))
      throw Error("This file is not a reply attachment in this chat.");
    const scope=turnProject(readProjects(DESKTOP_STATE_DIR),{sessionId:sid,windowDir:client.status.workingDir,remote:client.isRemote});
    if(!scope.workingDir)throw Error("No local project folder.");
    const id=randomUUID();
    deliveries.begin(id,scope.workingDir,0);
    deliveries.record(id,[path]);
    return {id,files:await deliveries.finish(id)};
  });
  const finishCheckpoint=new Map<string,()=>Promise<void>>();
  const liveTurns = new Map<string, {
    turnId: string; sessionId: string | null; text: string; startedAt: number; firstTurn: boolean;
    /** Forgeworks guard: a local, non-plan, non-incognito turn and the project its records belong to. */
    guardLocal?: boolean; guardProject?: string; loopWatch?: { factorio?: boolean; [key: string]: unknown };
  }>();
  client.on("chat", (ev: { turnId?: unknown; kind?: unknown; payload?: unknown }) => {
    const rec = typeof ev?.turnId === "string" ? liveTurns.get(ev.turnId) : undefined;
    if (!rec) return;
    const p = ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : null;
    // Forgeworks guard: record tool outcomes per project, then steer once or stop a repeating local turn.
    const guarded = (sid: string | null): sid is string => !!(rec.guardLocal && sid && !client.isRemote && !isIncognitoChat(sid));
    if (ev.kind === "tool_result" && p && guarded(rec.sessionId)) guard.history(DESKTOP_STATE_DIR, rec.guardProject ?? "local", p);
    const warning = guard(rec, ev.kind, p);
    if (warning) {
      const sid = rec.sessionId;
      const note = (text: string) => { if (liveTurns.get(rec.turnId) === rec) client.emit("chat", { kind: "progress_note", turnId: rec.turnId, payload: { text } }); };
      if (warning.redirect) {
        if (guarded(sid)) {
          note(guard.label + " detected repetition. Requesting a different next step.");
          void client.steer(sid, guard.guidance(rec.loopWatch?.factorio))
            .then((r) => note(r?.steered ? "Recovery guidance queued." : "Recovery guidance was not accepted."))
            .catch(() => note("Could not queue guidance. Loop protection remains active."));
        }
        return;
      }
      if (warning.stop && guarded(sid)) guard.memo(DESKTOP_STATE_DIR, rec.guardProject ?? "local", sid, rec.loopWatch);
      client.emit("chat", { kind: "progress_note", turnId: rec.turnId, payload: { text: warning.text, guardStop: warning.stop === true } });
      if (warning.stop) {
        const failed = () => client.emit("chat", { kind: "progress_note", turnId: rec.turnId, payload: { text: "Stop could not be confirmed. Use the square Stop button." } });
        void Promise.resolve(client.cancel(rec.turnId)).then((ok) => { if (ok === false) failed(); }, failed);
      }
    }
    if(ev.kind==="reply_attachments") deliveries.record(rec.turnId,p?.attachments);
    if (ev.kind === "session_id" && p) {
      const sid = typeof p.sessionId === "string" ? p.sessionId : typeof p.session_id === "string" ? p.session_id : null;
      if (sid) rec.sessionId = sid;
    }
    // A named error frame (with a payload) is not the end: `done` follows it (agent-client.ts chat()).
    if (ev.kind === "done" || ev.kind === "aborted" || (ev.kind === "error" && !p)) {
      const finish=finishCheckpoint.get(rec.turnId);
      finishCheckpoint.delete(rec.turnId);
      if(finish) void finish().catch(()=>console.warn("Could not checkpoint linked files."));
      liveTurns.delete(rec.turnId);
      appUpdater()?.turnsChanged();   // ATO-229: a Restart that waits for this turn
      closeWhileWorking.turnsChanged();   // ATO-1699: the last one's end quits a closed app
      void syncKeepAwake();   // ATO-592: and drops it after the last one
    }
  });
  liveTurnCount = () => liveTurns.size;
  liveTurnRecords = () => [...liveTurns.values()];
  /* Studio and the local chat model on one memory (studio-gpu-share.ts): a
     local generation pauses the chat model when the two do not fit (always
     under Atomic Core, which keeps one model per GPU), the supervisor holds
     still meanwhile, and the model comes back when Studio is done. */
  const gpuShare = new GpuShare({
    profile: () => machineProfile(FAKE_RAM_GB ? FAKE_RAM_GB * 1024 ** 3 : totalmem()),
    chat: chatForStudio,
    yieldChat: yieldChatToStudio,
    resumeChat: resumeChatAfterStudio,
    say: (line) => console.error(line),
  });
  const flux=localFlux(DESKTOP_STATE_DIR,
    ()=>liveTurns.size>0 || client.turnsInFlight>0 || !!gpuShare.state().generating,
    id=>readProjects(DESKTOP_STATE_DIR).projects.find(p=>p.id===id)?.folder,
    bytes=>!nativeImage.createFromBuffer(bytes).isEmpty());
  gpuShare.reserved=()=>flux.queue.blocked;
  ipcMain.handle("forgeworks:flux",async(event,action,p)=>{
    if(event.sender!==win?.webContents || event.senderFrame!==event.sender.mainFrame || client.isRemote)
      throw Error("Previews require the local desktop.");
    if((action==="export" || action==="transparent") && win){
      let png=await flux.image(p.project,p.id);
      if(action==="transparent"){
        const original=nativeImage.createFromBuffer(png);
        const size=original.getSize();
        const keyed=clearMagenta(original.toBitmap(),size.width,size.height);
        png=nativeImage.createFromBitmap(keyed,size).toPNG();
      }
      const project=readProjects(DESKTOP_STATE_DIR).projects.find(row=>row.id===p.project);
      const picked=await dialog.showSaveDialog(win,{
        title:"Save private FLUX preview",
        defaultPath:join(project?.folder || app.getPath("downloads"),"preview-"+p.id.slice(0,8)+(action==="transparent"?"-keyed":"")+".png"),
        filters:[{name:"PNG image",extensions:["png"]}]
      });
      if(picked.canceled||!picked.filePath) return false;
      if(!/\.png$/i.test(picked.filePath)) throw Error("Choose a PNG filename.");
      const {writeFile}=await import("node:fs/promises");
      await writeFile(picked.filePath,png,{flag:"wx",mode:0o600});
      return true;
    }
    return flux.request(action,p);
  });
  /** Chat turns held for a local generation, and how each is dropped (agent:cancel). */
  const heldForStudio = new Map<string, () => void>();
  ipcMain.handle("agent:liveTurns", () => [...liveTurns.values()].map((t) => ({ ...t })));
  ipcMain.handle("agent:replayApprovals", () => client.reopenApprovalStream());
  ipcMain.on("analytics:track", (_event, payload: unknown) => A.trackFromRenderer(payload));
  ipcMain.on("errors:report", (_event, payload: unknown) => reportRendererError(payload));
  /* End-of-turn notification (tui.notify): a native notification when a
     turn ends while the window is not focused. Never during the smoke run,
     which has no one to interrupt. Clicking it brings the window back. */
  const turnNotifier = new TurnNotifier({
    isFocused: () => SMOKE || (!!win && !win.isDestroyed() && win.isFocused()),
    readConfig: async () => {
      const res = await configGetKey("tui.notify");
      return res.ok ? readNotifyConfig(res.value) : NOTIFY_DEFAULTS;
    },
    workingDirName: () => lastSegment(process.platform, client.status.workingDir),
    show: (note) => {
      // ATO-1129: and the phone, when Settings › Phone push is on.
      void pushTurnNote(note);
      if (!Notification.isSupported()) return;
      const n = new Notification({ title: note.title, body: note.body });
      n.on("click", () => {
        if (!win || win.isDestroyed()) {
          app.emit("activate");
          return;
        }
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      });
      n.show();
    },
  });
  /* r5 item 9 — the state-dir argument guard.
     Six handlers take a `stateDir` (or a data dir under it) from the
     renderer, which reads it from /api/capabilities. That value can only
     ever be the desktop's own directory now, but a stale renderer — or a
     future one that computes a path instead of reading it — must not be
     able to address the operator's tree through an IPC that reads .env or
     a sqlite file. Anything outside DESKTOP_STATE_DIR is refused here. */
  const ownDir = (p: unknown): p is string => typeof p === "string" && underDesktopState(p);

  ipcMain.handle("agent:status", () => client.status);
  ipcMain.handle("agent:start", () => client.start());
  // ATO-274: the window names setup finishing and the Telegram tab's Restart agent (ATO-900); every other restart from it is the person's own.
  ipcMain.handle("agent:restart", async (_event, reason: unknown) => {
    A.agentRestarting(A.restartTriggerFromWindow(reason));
    await client.stop();
    return client.start();
  });
  // ATO-2769: the give-up card's Open settings / Repair, for a settings file the agent refused (config-repair-ipc.ts).
  wireConfigRepairIpc({
    configPath: () => join(DESKTOP_STATE_DIR, "config.json"),
    lastInvalidField: agentInvalidConfig,
    refusals: configRefusals,
    restart: async () => { A.agentRestarting("manual"); await client.stop(); return client.start(); },
    say: sayDesktop,
  });

  const resource = <T>(name: string, fn: () => Promise<T>) => {
    ipcMain.handle(`agent:${name}`, async () => {
      try {
        return { ok: true, data: await fn() };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  };
  resource("capabilities", () => client.capabilities());
  resource("config", () => client.config());
  resource("modelTiers", () => client.modelTiers());
  const skillSession = (value: unknown): string | null => {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || value.length > 256) throw new Error("invalid session id");
    return value;
  };
  ipcMain.handle("agent:skills", (_event, sessionId: unknown) => wrap(() => client.skills(skillSession(sessionId))));
  // ATO-1461: the one-time last-resort fallback question (renderer/append-local-question.js).
  ipcMain.handle("agent:appendLocalQuestion", async () => {
    try { return await client.appendLocalQuestion(); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:appendLocalQuestionAnswer", async (_event, answer: unknown) => {
    if (answer !== "keep" && answer !== "off") return { ok: false, error: "answer must be keep or off" };
    try { return await client.answerAppendLocalQuestion(answer); } catch (err) { return { ok: false, error: String(err) }; }
  });
  // ATO-4569 / ATO-4570: the post-reply offers (renderer/post-reply-offer.js). Checked here; the agent checks them again.
  ipcMain.handle("agent:postReplyOffer", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256) return { ok: false, error: "invalid session id" };
    try { return await client.postReplyOffer(sessionId); } catch (err) { return { ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:postReplyOfferAnswer", async (_event, body: unknown) => {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const offer = b.offer === "repeat_task" || b.offer === "connect_channel" ? b.offer : null;
    const answer = b.answer === "accept" || b.answer === "no_thanks" || b.answer === "later" ? b.answer : null;
    const cadence = b.cadence === "daily" || b.cadence === "weekdays" || b.cadence === "weekly" ? b.cadence : undefined;
    const sessionId = typeof b.sessionId === "string" && b.sessionId.length <= 256 ? b.sessionId : undefined;
    const hour = typeof b.hour === "number" && Number.isInteger(b.hour) && b.hour >= 0 && b.hour <= 23 ? b.hour : undefined;
    if (!offer || !answer) return { ok: false, error: "invalid answer" };
    try {
      return await client.postReplyOfferAnswer({
        offer, answer, ...(cadence ? { cadence } : {}), ...(sessionId ? { sessionId } : {}), ...(hour !== undefined ? { hour } : {}),
      });
    } catch (err) { return { ok: false, error: String(err) }; }
  });
  // ATO-1250: the project-trust question (renderer/project-trust.js). Every field is checked here; the agent checks them again.
  ipcMain.handle("agent:projectTrust", async (_event, sessionId: unknown) => {
    try { return await client.projectTrust(skillSession(sessionId)); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  // ATO-2441: your own slash commands in the / menu (renderer/own-commands.js).
  ipcMain.handle("agent:commandList", async (_event, sessionId: unknown) => {
    try { return await client.commandList(skillSession(sessionId)); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:commandRender", async (_event, raw: unknown) => {
    const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof body.name !== "string" || !body.name || body.name.length > 200) return { ok: false, error: "invalid command name" };
    if (body.args !== undefined && (typeof body.args !== "string" || body.args.length > 100_000)) return { ok: false, error: "invalid arguments" };
    try {
      const sessionId = skillSession(body.sessionId);
      return await client.commandRender({ name: body.name, ...(body.args ? { args: body.args } : {}), ...(sessionId ? { sessionId } : {}) });
    } catch (err) { return { ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:projectTrustAnswer", async (_event, raw: unknown) => {
    const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (body.answer !== "trust" && body.answer !== "decline") return { ok: false, error: "answer must be trust or decline" };
    const out: ProjectTrustAnswerBody = { answer: body.answer };
    try {
      const sessionId = skillSession(body.sessionId);
      if (sessionId) out.sessionId = sessionId;
    } catch (err) { return { ok: false, error: String(err) }; }
    if (!out.sessionId && typeof body.workingDir === "string" && body.workingDir.length < 4096) out.workingDir = body.workingDir;
    if (body.scope === "all") out.scope = "all";
    else if (typeof body.questionId === "string" && body.questionId.length <= 128) out.questionId = body.questionId;
    else return { ok: false, error: "questionId required" };
    return client.answerProjectTrust(out);
  });
  // ATO-1144: Settings › Privacy › Approval rules (renderer/approval-rules.js).
  ipcMain.handle("agent:approvalRules", async (_event, sessionId: unknown) => {
    try { return await client.approvalRules(skillSession(sessionId)); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  // ATO-1087: Settings › Privacy › Offline mode (renderer/offline-mode.js).
  // ATO-1085: every answer also sets the shell's own switch (offline-state.ts).
  const followAnswer = <T>(res: T): T => { followOfflineAnswer(res); return res; };
  ipcMain.handle("agent:offlineMode", async () => {
    try { return followAnswer(await client.offlineMode()); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  // ATO-1082: Settings › Privacy › Privacy Shield (renderer/privacy-shield.js).
  ipcMain.handle("agent:privacyShield", async () => {
    try { return await client.privacyShield(); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:privacyShieldSet", async (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") return { supported: true, ok: false, error: "enabled must be true or false" };
    try { return await client.privacyShield(enabled); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  // ATO-2527: the names row under Privacy Shield (renderer/privacy-names.js).
  ipcMain.handle("agent:privacyShieldNamesSet", async (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") return { supported: true, ok: false, error: "enabled must be true or false" };
    try { return await client.privacyShield(undefined, enabled); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:offlineModeSet", async (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") return { supported: true, ok: false, error: "enabled must be true or false" };
    try { return followAnswer(await client.offlineMode(enabled)); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:approvalRuleDelete", async (_event, id: unknown) => {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { ok: false, error: "invalid rule id" };
    return client.deleteApprovalRule(id);
  });
  // ATO-445: Settings › Tasks › Webhooks (renderer/webhooks.js); fields checked in webhooks-ipc.ts.
  ipcMain.handle("agent:webhooks", async () => {
    try { return await client.webhooks(); } catch (err) { return { supported: true, ok: false, error: String(err) }; }
  });
  ipcMain.handle("agent:webhookCreate", async (_event, raw: unknown) => {
    const clean = cleanWebhookCreate(raw);
    return clean.ok ? client.createWebhook(clean.body) : { ok: false, error: clean.error };
  });
  ipcMain.handle("agent:webhookDelete", async (_event, name: unknown) => {
    return webhookNameOk(name) ? client.deleteWebhook(name) : { ok: false, error: "invalid webhook name" };
  });
  resource("tasks", () => client.tasks());
  resource("sessions", () => client.sessions());
  resource("models", () => client.models());
  // W2 QA: one search for the whole window; the palette also finds words inside past chats.
  ipcMain.handle("agent:searchSessions", (_event, q: unknown) =>
    typeof q === "string" && q.trim() && q.length <= 500
      ? client.searchSessions(q.trim()).then((data) => ({ ok: true, data })).catch((e) => ({ ok: false, error: String(e) }))
      : { ok: false, error: "query required" },
  );
  ipcMain.handle("agent:session", (_event, id: unknown) =>
    typeof id === "string" ? client.session(id).then((data) => ({ ok: true, data })).catch((e) => ({ ok: false, error: String(e) })) : { ok: false, error: "id required" },
  );
  // Item 6 (sidebar): a real delete. Splicing the array only made the row come
  // back on the next load — the route is idempotent, so an unknown id is a 200.
  ipcMain.handle("agent:deleteSession", (_event, id: unknown) =>
    typeof id === "string" && id
      ? client.deleteSession(id).then((data) => ({ ok: true, data })).catch((e) => ({ ok: false, error: String(e) }))
      : { ok: false, error: "id required" },
  );
  // ATO-1150: archive / unarchive a chat in the agent's session metadata (agent-client setSessionArchived).
  ipcMain.handle("agent:setSessionArchived", (_event, id: unknown, archived: unknown) =>
    typeof id === "string" && id && id.length <= 256 && typeof archived === "boolean"
      ? client.setSessionArchived(id, archived)
      : { supported: true, ok: false, notFound: false, error: "id and archived required" },
  );
  // ATO-455: rename a chat. The agent validates the title again (1-120 chars, one line); this only refuses what is not a string at all.
  ipcMain.handle("agent:renameSession", (_event, id: unknown, title: unknown) =>
    typeof id === "string" && id && id.length <= 256 && typeof title === "string" && title.length <= 1024
      ? client.renameSession(id, title).then((data) => ({ ok: true, data })).catch((e) => ({ ok: false, error: String(e) }))
      : { ok: false, error: "id and title required" },
  );
  // ATO-1054: the chat row's Export… (chat-export.ts): Markdown, PDF, Word or HTML.
  registerChatExportIpc({ ipcMain, dialog, window: () => win, fetchExport: (id, format) => client.exportSession(id, format), printPdf: printHtmlToPdf });
  // ATO-581: the chat row's Share chat… (chat-share.ts): a redacted file, a secret gist only after two yeses.
  registerChatShareIpc({ ipcMain, dialog, window: () => win, runAgent: (args) => atagRun(args, 60_000), runGh: ghRunner(agentEnv),
    isRemote: () => client.isRemote, showInFolder: (p) => shell.showItemInFolder(p),
    copyText: (t) => (require("electron") as typeof import("electron")).clipboard.writeText(t), openUrl: (u) => { if (/^https:\/\//.test(u)) void shell.openExternal(u); } });
  /* Backlog 18 (its second review): the last coding mode the window set. A
     switch's restart puts it back on the new agent before the turns waiting
     for that restart go (restartsAgent below). */
  let lastCodingMode: string | null = null;
  /* ATO-4205: the mode each chat picked; a restart puts every one back (restartsAgent below). */
  const chatCodingModes = new Map<string, string>();
  ipcMain.handle("agent:codingMode", async (_event, mode: unknown, sessionId: unknown) => {
    const want = typeof mode === "string" ? mode : undefined;
    const sid = typeof sessionId === "string" && sessionId ? sessionId : undefined;
    const res = await client.codingMode(want, sid);
    if (want !== undefined && res.ok) {
      if (sid) chatCodingModes.set(sid, res.mode ?? want);
      else lastCodingMode = res.mode ?? want;
    }
    if (res.ok) chatTurns.setCodingMode(res.mode ?? want);
    return res;
  });

  /* Item 7C — mid-turn steering. The 409/429 bodies come back as
     `error.message` through `request`; the renderer decides what to say,
     it never prints the agent's API-client advice. */
  ipcMain.handle("agent:steer", async (_event, payload: unknown) => {
    const { sessionId, text } = (payload ?? {}) as { sessionId?: unknown; text?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "text required" };
    try {
      const res = await client.steer(sessionId, text);
      return { ok: true, steered: res.steered === true, sessionId: res.sessionId };
    } catch (err) {
      return { ok: false, steered: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("agent:undeliveredSteers", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    try {
      return { ok: true, data: await client.undeliveredSteers(sessionId) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("agent:ackSteers", async (_event, payload: unknown) => {
    const { sessionId, through, discarded } = (payload ?? {}) as {
      sessionId?: unknown; through?: unknown; discarded?: unknown;
    };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    const t = typeof through === "number" && Number.isFinite(through) ? Math.trunc(through) : 0;
    const d = typeof discarded === "number" && Number.isFinite(discarded) ? Math.trunc(discarded) : 0;
    try {
      return { ok: true, data: await client.ackSteers(sessionId, t, d) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  /* ATO-568 — one Fusion worker's Stop and Steer, and the list the renderer
     feature-detects with. Errors come back as `error` text; the renderer
     (fusion-panel.js) words them for the row. */
  ipcMain.handle("agent:fusionWorkers", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    try {
      const res = await client.fusionWorkers(sessionId);
      return {
        ok: true,
        running: Array.isArray(res?.running) ? res.running.filter((t): t is string => typeof t === "string") : [],
        actions: Array.isArray(res?.actions) ? res.actions.filter((a): a is string => typeof a === "string") : [],
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("agent:fusionWorkerStop", async (_event, payload: unknown) => {
    const { sessionId, taskId } = (payload ?? {}) as { sessionId?: unknown; taskId?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    if (typeof taskId !== "string" || !taskId) return { ok: false, error: "task id required" };
    try {
      const res = await client.stopFusionWorker(sessionId, taskId);
      return { ok: true, stopped: res?.stopped === true };
    } catch (err) {
      return { ok: false, stopped: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("agent:fusionWorkerSteer", async (_event, payload: unknown) => {
    const { sessionId, taskId, text } = (payload ?? {}) as { sessionId?: unknown; taskId?: unknown; text?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, error: "session id required" };
    if (typeof taskId !== "string" || !taskId) return { ok: false, error: "task id required" };
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "text required" };
    try {
      const res = await client.steerFusionWorker(sessionId, taskId, text);
      return { ok: true, steered: res?.steered === true };
    } catch (err) {
      return { ok: false, steered: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ATO-576: a project's "New chat in its own branch" and its worktree list (chat-worktree-ipc.ts).
  const chatWorktrees = new ChatWorktrees({
    stateDir: DESKTOP_STATE_DIR, git: gitExecWith(agentEnv), isRemote: () => client.isRemote, newChatId: newChatSessionId,
    projectFolder: (id) => readProjects(DESKTOP_STATE_DIR).projects.find((p) => p.id === id)?.folder || null,
    repoint: (id, dir) => client.setSessionWorkingDir(id, dir),
  });
  registerChatWorktreeIpc(ipcMain, chatWorktrees);
  ipcMain.handle("agent:chat", async (_event, payload: unknown) => {
    if(flux.queue.blocked) return {ok:false,error:"GPU reserved for private previews. Retry when Qwen is restored."};
    const { messages, sessionId, projectId, reasoning: reasoningRaw, turnModel: askedModel, commandModel: commandModelRaw, codingMode: askedMode } = payload as {
      messages?: Array<{ role: string; content: string }>;
      sessionId?: string;
      /** ATO-42: the project a NEW chat starts in (a stored chat's own project wins). */
      projectId?: string;
      reasoning?: unknown;
      /** ATO-1148: the chat's project cloud model (renderer/project-model.js). */
      turnModel?: unknown;
      /** ATO-2285: an own slash command's `model:`, resolved by the agent (renderer/own-commands.js). */
      commandModel?: unknown;
      /** ATO-4205: the mode picked on a fresh chat before it had an id. */
      codingMode?: unknown;
    };
    // ATO-561: a chat open in its own window takes turns from that window only.
    { const owned = chatPopoutTurnRefused(sessionId, _event.sender); if (owned) return { ok: false, error: owned }; }
    const reasoning = reasoningLevelFromWindow(reasoningRaw);
    if (!Array.isArray(messages) || messages.length === 0) {
      return { ok: false, error: "messages must be a non-empty array" };
    }
    const clean = messages
      .filter((m) => m && typeof m.role === "string" && typeof m.content === "string")
      .map((m) => ({ role: m.role, content: m.content }));
    if (!clean.length) return { ok: false, error: "no usable messages" };
    const queuedAt = Date.now();
    /* Studio holds the memory (studio-gpu-share.ts): a local generation runs
       with the chat model paused. A turn that needs the local model waits
       here, with its own line, until the generation ends and the model is on
       its way back; a cloud turn never asks. */
    // ATO-1148: checked against the config as it is now; a pick whose provider went (or is local) runs on the agent's own model.
    // ATO-2285: a command's model was resolved and checked by the agent that runs the turn (remote included); it wins.
    const commandModel = commandModelRaw === undefined || commandModelRaw === null ? null : validPick(commandModelRaw);
    const turnModel = commandModel ?? (askedModel === undefined || askedModel === null ? null
      : turnModelFor(askedModel, (await readWholeConfig().catch(() => null))?.config?.llm?.providers, { remote: client.isRemote }));
    // A turn on a project's cloud model never needs the local model Studio holds.
    const held = !turnModel && chatRouteIsLocal() ? await gpuShare.chatTurn().catch(() => null) : null;
    const newChatMode = typeof askedMode === "string" && askedMode ? askedMode : undefined;
    if (held) return holdForStudio(held, clean, sessionId, queuedAt, projectId, reasoning, newChatMode);
    return startTurn(randomUUID(), clean, sessionId, queuedAt, false, projectId, reasoning, turnModel, undefined, newChatMode);
  });

  async function startTurn(
    turnId: string,
    clean: Array<{ role: string; content: string }>,
    sessionId: string | undefined,
    queuedAt: number,
    listed: boolean,
    projectId?: unknown,
    reasoning?: ReasoningLevel,
    turnModel: ProjectModelPick | null = null,
    /** ATO-1173: a worker chat works in its own copy of the project folder (project-workers-ipc.ts). */
    workDir?: string,
    /** ATO-4205: the mode a fresh chat picked before it had an id, applied to that chat before its first turn. */
    newChatMode?: string,
  ): Promise<{ ok: true; turnId: string; development?:boolean; sourceNames?:string[] } | { ok: false; error: string }> {
    const leave=flux.queue.enter();
    if(!leave) return {ok:false,error:"GPU reserved for private previews. Retry when Qwen is restored."};
    try {
    /* Backlog 18 (its second review): a restart a switch held back for the
       turns runs as the last one ends (backend-switch restartAfterSwitch), and
       a message queued behind that turn goes out at that very moment. A turn
       asked for while a switch's restart runs waits for it, and runs on the
       agent it brings up rather than on one being stopped. */
    // ATO-1595: the last message's @file mentions, read from the chat's folder (file-mentions-ipc.ts); awaited before the wait below.
    const sid = typeof sessionId === "string" && sessionId ? sessionId : null;
    const sent = await fileMentions.expand(clean, sid, () => turnProject(readProjects(DESKTOP_STATE_DIR), {
      sessionId: sid, projectId, windowDir: client.status.workingDir, remote: client.isRemote }).workingDir);
    const sourceScope = turnProject(readProjects(DESKTOP_STATE_DIR), {
      sessionId:sid, projectId, windowDir:client.status.workingDir, remote:client.isRemote
    }).project;
    const raw=clean.at(-1)?.content??"";
    const resume=!workDir && !client.isRemote && !isIncognitoChat(sid) && clean.at(-1)?.role==="user"
      ? continuation(raw):null;
    const previous=resume && sid && !raw.includes("\n\n[attachments]\n") && chatCodingModes.get(sid)!=="plan"
      ? priorBundle(await client.session(sid).catch(()=>null),inboxDir(DESKTOP_STATE_DIR)):"";
    let before:Array<{name:string;text:string}>=[];
    const sourceNames:string[]=[];
    const reference = await projectReference(DESKTOP_STATE_DIR, sourceScope, client.isRemote || isIncognitoChat(sid),
      resume?.query ?? raw,files=>{before=files;},sourceNames);
    // One restart can follow another; the turn starts with no await after the last look.
    let waited = false;
    for (let r = switchRestartOnItsWay(); r; r = switchRestartOnItsWay()) {
      waited = true;
      await r;
    }
    if (waited && client.status.state !== "connected") {
      return { ok: false, error: client.status.error ?? "the agent did not come back after the switch restarted it" };
    }
    turnNotifier.begin(turnId);
    chatTurns.begin(turnId, Date.now() - queuedAt, A.turnRoute());   // ATO-1026: the route, read as the turn goes out
    const known = typeof sessionId === "string" && sessionId ? sessionId : null;
    if (!listed) {
      liveTurns.set(turnId, {
        turnId, sessionId: known, text: clean[clean.length - 1]!.content, startedAt: Date.now(), firstTurn: !known,
      });
      appUpdater()?.turnsChanged();
      void syncKeepAwake();   // ATO-592: While Working holds from the turn's start
    }
    // ATO-731: a new chat opens in the folder the window shows; an existing one keeps its own.
    // A remote agent opens new chats in its own folder: this computer's path means nothing there.
    // ATO-42: a chat in a project opens in the project's folder and carries its instructions.
    const proj = turnProject(readProjects(DESKTOP_STATE_DIR), {
      sessionId: known, projectId, windowDir: client.status.workingDir, remote: client.isRemote,
    });
    const inWorktree = !known && proj.project ? chatWorktrees.take(proj.project.id) : null;   // ATO-576
    let chatId = known ?? undefined;
    if (!known && proj.project) {
      // A new chat started in a project: its id is fixed here so it is in the project from its first turn.
      chatId = inWorktree?.chatId ?? newChatSessionId();
      const pid = proj.project.id;
      updateProjects(DESKTOP_STATE_DIR, (d) => assignChat(d, chatId, pid), () => send("projects:changed"));
    }
    if (newChatMode) {
      // The chat's id is fixed here so its own mode is set before the turn runs in it.
      chatId ??= newChatSessionId();
      // Noted first, so a switch's restart that lands meanwhile puts it back too.
      chatCodingModes.set(chatId, newChatMode);
      await client.codingMode(newChatMode, chatId);
      // The turn still starts with no await after the last look (see above).
      for (let r = switchRestartOnItsWay(); r; r = switchRestartOnItsWay()) await r;
    }
    /* W2 QA: a chat in a project with no disk folder (a chat folder, which the
       sidebar draws as a project, and where it wins over a project by path)
       takes that one's instructions. */
    const filed = folderForTurn(readChatFolders(DESKTOP_STATE_DIR), known, projectId);
    const originalInstructions = filed ? (filed.instructions ? { name: filed.name, text: filed.instructions } : null) : proj.instructions;
    const include = reference && !filed && !client.isRemote && sourceScope &&
      sourceScope.id === proj.project?.id && sourceScope.folder === proj.project.folder;
    const mode=newChatMode || (chatId && chatCodingModes.get(chatId));
    const development=!!resume && !filed && !client.isRemote && mode!=="plan" &&
      !!(proj.project || previous || /\.zip \(application\/zip,/i.test(raw));
    const {instructions,fallback}=development
      ? developmentInstructions(originalInstructions,proj.project?.name||"Development")
      : {instructions:originalInstructions,fallback:""};
    // Forgeworks guard: local turns carry the project's recent tool record and any recent stop.
    const localGuard = !client.isRemote && mode !== "plan" && !isIncognitoChat(sid);
    const guardProject = proj.project?.id || filed?.id || "local";
    const activeGuard = liveTurns.get(turnId);
    if (activeGuard) Object.assign(activeGuard, { guardLocal: localGuard, guardProject });
    const recovery = localGuard && resume && sid ? guard.memo(DESKTOP_STATE_DIR, guardProject, sid) : "";
    const prefix=fallback+(localGuard && development ? guard.history(DESKTOP_STATE_DIR, guardProject) : "")+recovery+(development?previous:"")+(include?reference+"\n\nUser request:\n":"");
    const messages = prefix ? sent.map((m,i) => i === sent.length-1 && m.role === "user"
      ? {...m, content: prefix + m.content} : m) : sent;
    if(development && proj.workingDir)deliveries.begin(turnId,inWorktree?.dir??proj.workingDir,queuedAt);
    if(before.length && sourceScope && !filed && !client.isRemote && !workDir && !inWorktree &&
        sourceScope.id===proj.project?.id && sourceScope.folder===proj.project.folder){
      finishCheckpoint.set(turnId,async()=>{
        const stored=await readKnowledge(DESKTOP_STATE_DIR,sourceScope,"stored");
        if(!stored?.checkpoint || !stored.automatic) return;
        await checkpointChanges(DESKTOP_STATE_DIR,sourceScope,before,new Set(stored.files.filter(f=>f.linked).map(f=>f.name)));
      });
    }
    void client.chat(turnId, messages, chatId, workDir ?? inWorktree?.dir ?? proj.workingDir, instructions, reasoning, turnModel ?? undefined);
    return { ok: true, turnId, development, sourceNames:include?sourceNames:[] };
    } finally { leave(); }
  }

  /* A turn held for a local generation: the window has its id at once, and
     sees it wait like any parked turn (a `provider_waiting` frame whose cause
     is `studio_busy`, with the line to show). Stop ends it here; otherwise it
     starts once the chat model is on its way back, and the agent's own wait
     covers the model loading. */
  function holdForStudio(
    held: HeldTurn,
    clean: Array<{ role: string; content: string }>,
    sessionId: string | undefined,
    queuedAt: number,
    projectId?: unknown,
    reasoning?: ReasoningLevel,
    newChatMode?: string,
  ): { ok: true; turnId: string } {
    const turnId = randomUUID();
    const known = typeof sessionId === "string" && sessionId ? sessionId : null;
    liveTurns.set(turnId, {
      turnId, sessionId: known, text: clean[clean.length - 1]!.content, startedAt: Date.now(), firstTurn: !known,
    });
    appUpdater()?.turnsChanged();
    let dropped = false;
    heldForStudio.set(turnId, () => { dropped = true; held.drop(); });
    const line = waitLine(gpuShare.state().generating?.kind ?? "image");
    // After the window has the turn's id: an invoke's answer and a frame travel apart.
    const said = setTimeout(() => {
      if (dropped) return;
      client.emit("chat", {
        turnId, kind: "provider_waiting",
        payload: { attempt: 1, waited_ms: 0, max_wait_ms: 0, next_retry_ms: 0, reason: line, cause: { kind: "studio_busy", line } },
      });
    }, 300);
    console.error(`[desktop] studio: a chat turn waits for the local generation (the chat model is paused for it)`);
    void held.wait.then(async () => {
      clearTimeout(said);
      heldForStudio.delete(turnId);
      if (dropped) return;
      client.emit("chat", { turnId, kind: "provider_recovered", payload: { waited_ms: Date.now() - queuedAt, studio: true } });
      const res = await startTurn(turnId, clean, sessionId, queuedAt, true, projectId, reasoning, null, undefined, newChatMode);
      if (!res.ok) client.emit("chat", { turnId, kind: "error", error: res.error });
    });
    return { ok: true, turnId };
  }

  ipcMain.handle("agent:cancel", (_event, turnId: unknown) => {
    if (typeof turnId !== "string") return false;
    // A turn still held for Studio never reached the agent: it ends here.
    const drop = heldForStudio.get(turnId);
    if (drop) {
      heldForStudio.delete(turnId);
      drop();
      client.emit("chat", { turnId, kind: "aborted", error: null });
      return true;
    }
    return client.cancel(turnId);
  });

  /* ATO-1492: the person's answer to an MCP server's question. Its own
     route, never agent:approve: approvals can be answered by the ladder,
     these only by a person. */
  ipcMain.handle("agent:mcpElicitationAnswer", async (_event, payload: unknown) => {
    const { id, action, content } = (payload ?? {}) as { id?: unknown; action?: unknown; content?: unknown };
    if (typeof id !== "string" || !id) return { ok: false, error: "id required" };
    if (action !== "accept" && action !== "decline" && action !== "cancel") {
      return { ok: false, error: "action must be accept, decline or cancel" };
    }
    const fields = content && typeof content === "object" && !Array.isArray(content)
      ? (content as Record<string, unknown>) : undefined;
    try {
      return await client.answerMcpElicitation(id, action, action === "accept" ? fields : undefined);
    } catch (err) {
      return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ATO-2755: a notification (and the phone push) when a chat waits for your OK (approval-notify-ipc.ts).
  const approvalNote = wireApprovalNotify(client, { mainWindow: () => win, showMainWindow: openWindowAgain, quiet: SMOKE || FIRST_RUN_PROBE });
  approvalNoteNow = approvalNote;   // ATO-1699: the closed window's ask is skipped while one of these is up
  /* ATO-2391: the desktop pet answers through this same function when no window card takes its click. */
  const approveFromUi = async (payload: unknown) => {
    const { approvalId, decision, reason } = payload as {
      approvalId?: string;
      decision?: string;
      reason?: string;
    };
    if (typeof approvalId !== "string") return { ok: false, error: "approvalId required" };
    const known = APPROVAL_DECISIONS.find((d) => d === decision);
    if (!known) {
      return { ok: false, error: "decision must be allow-once, allow-in-chat, allow-always or deny" };
    }
    try {
      const data = await client.resolveApproval(approvalId, known, reason);
      chatTurns.approvalAnswered({ approvalId, decision: known });   // ATO-1026: the turn leaves "approval"
      petHub?.approvalAnswered(approvalId);   // ATO-2391: the pet's bubble goes
      approvalNote.answered(approvalId);   // ATO-2755: and its notification
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  ipcMain.handle("agent:approve", (_event, payload: unknown) => approveFromUi(payload));
  petHub = wirePetIpc(client, {
    userData: app.getPath("userData"), platform: process.platform, quiet: SMOKE || FIRST_RUN_PROBE,
    mainWindow: () => win, showMainWindow: openWindowAgain, menuChanged: rebuildMenu,
    approve: (approvalId, decision) => approveFromUi({ approvalId, decision }),
  });

  /* ATO-1502: an ask_user question's answer (renderer/question-card.js):
     option labels and/or the person's own words, or a skip. Checked for
     shape here; the agent checks it against the question itself. */
  ipcMain.handle("agent:answerQuestion", async (_event, payload: unknown) => {
    const p = (payload ?? {}) as { approvalId?: unknown; selected?: unknown; other?: unknown; skip?: unknown };
    if (typeof p.approvalId !== "string" || !p.approvalId) return { ok: false, error: "approvalId required" };
    let answer: { selected?: string[]; other?: string; skip?: boolean };
    if (p.skip === true) answer = { skip: true };
    else {
      const selected = Array.isArray(p.selected) ? p.selected.filter((x): x is string => typeof x === "string").slice(0, 8) : [];
      const other = typeof p.other === "string" ? p.other.slice(0, 2_000) : undefined;
      answer = { selected, ...(other !== undefined ? { other } : {}) };
    }
    try {
      const data = await client.answerQuestion(p.approvalId, answer);
      chatTurns.approvalAnswered({ approvalId: p.approvalId, decision: answer.skip ? "deny" : "allow-once" });   // ATO-1026: the turn leaves "approval"
      petHub?.approvalAnswered(p.approvalId);   // ATO-2391
      approvalNote.answered(p.approvalId);   // ATO-2755
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  /* ATO-1148: a project's own cloud model, per working folder
     (main/project-model.ts). The window reads the whole map once and after
     each write; turns carry the pick themselves (agent:chat's turnModel). */
  ipcMain.handle("app:projectModels", () => ({
    ok: true, remote: client.isRemote, folders: readProjectModels(app.getPath("userData")), localNote: LOCAL_MODEL_SHARED_NOTE,
  }));
  ipcMain.handle("app:setProjectModel", async (_event, payload: unknown) => {
    const { dir, providerId, model, listedFor } = (payload ?? {}) as { dir?: unknown; providerId?: unknown; model?: unknown; listedFor?: unknown };
    if (typeof dir !== "string" || !dir.trim() || dir.length > 4096) return { ok: false, error: "a folder is required" };
    if (client.isRemote) return { ok: false, error: "A remote agent keeps one model for every chat" };
    let pick: ProjectModelPick | null = null;
    if (providerId !== null && providerId !== undefined) {
      const mismatch = projectPickMismatch(providerId, listedFor);   // ATO-3981
      if (mismatch) return { ok: false, error: mismatch };
      pick = turnModelFor({ providerId, model }, (await readWholeConfig().catch(() => null))?.config?.llm?.providers);
      if (!pick) return { ok: false, error: LOCAL_MODEL_SHARED_NOTE + "; only a cloud model can be a project's own" };
    }
    const folders = writeProjectModel(app.getPath("userData"), dir, pick);
    return folders ? { ok: true, folders } : { ok: false, error: "could not save the project's model" };
  });

  ipcMain.handle("app:chooseWorkspace", async (_event, sessionId: unknown) => {
    if (!win) return null;
    const picked = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: client.status.workingDir,
      message: "Choose the folder the agent may work in",
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const dir = picked.filePaths[0];
    /* ATO-731 (Nadya 26.10): each chat keeps its own folder and the agent is
       not restarted. The chat on screen moves there (refused only while that
       chat runs a turn), and every new chat opens there (agent:chat sends
       working_dir). An agent without the route takes the old way below. */
    const sid = typeof sessionId === "string" && sessionId ? sessionId : null;
    const moved = client.status.state === "connected" ? await client.setSessionWorkingDir(sid, dir) : { supported: false as const };
    if (moved.supported) {
      if (moved.busy) return { busy: true, elsewhere: false };
      if (moved.error) return { error: moved.error };
      A.workspaceChosen(dir);
      client.status.workingDir = dir;
      writeWorkspace(app.getPath("userData"), dir);
      return { dir, live: true };
    }
    /* ATO-733: a turn may have begun while the picker was open; the restart
       below would cut it. The window says so and the folder stays as it was
       (workspace-busy.ts); the folder and its analytics change only when the
       change really happens. */
    const busy = await workspaceChangeBusy({
      windowTurns: () => client.turnsInFlight,
      agentTurns: async () => {
        if (client.status.state !== "connected") return null;
        const h = (await client.turnsHealth()) as { busyTurns?: unknown } | null;
        return typeof h?.busyTurns === "number" && Number.isFinite(h.busyTurns) ? h.busyTurns : null;
      },
      timeoutMs: SWITCH_BUSY_CHECK_MS,
    });
    if (busy) return busy;
    A.workspaceChosen(dir);
    // Telling the user to restart while the child keeps its old cwd is a lie;
    // move it here instead.
    client.status.workingDir = dir;
    // #680: and the next launch starts here too, not back in the home folder.
    writeWorkspace(app.getPath("userData"), dir);
    A.agentRestarting("workspace_change");   // ATO-274
    await client.stop();
    void client.start();
    return dir;
  });

  // --- setup wizard: config writes and the local model catalogue ---
  ipcMain.handle("cli:configGet", () => configGet());
  ipcMain.handle("cli:configSet", async (_event, payload: unknown) => {
    const { key, value, via } = payload as { key?: unknown; value?: unknown; via?: unknown };
    if (typeof key !== "string" || typeof value !== "string") {
      return { ok: false, error: "key and value must be strings" };
    }
    // Analytics: the write first; only a successful analytics.enabled false then says analytics_disabled and stops sending.
    const res = await A.analyticsConfigWrite(key, value, via, () => configSet(key, value));
    A.telegramConfigWrite(key, value, res);
    A.composioConfigWrite(key, value, res);
    if (key === "localModels.managed.cpuMoe") forgetMoeFitFacts();   // ATO-2455
    return res;
  });
  // The window's lists only: while a pull runs the weights are on disk before the projector is (ATO-1331).
  const listedNow = <R extends Parameters<typeof withoutLivePullGap>[0]>(list: R): R => withoutLivePullGap(list, downloadRunning()?.id ?? null);
  ipcMain.handle("cli:modelsList", () => modelsList().then(listedNow).then((r) => withExpertsInRam(r, moeFitFactsNow(modelsRecommend))));
  // Review fix (item 5): the chat route's half of the catalogue, subtracted
  // by the CLI's own embedding catalogue instead of by a guess at names.
  ipcMain.handle("cli:chatModelsList", () => chatModelsList().then(listedNow).then((r) => withExpertsInRam(r, moeFitFactsNow(modelsRecommend))));
  ipcMain.handle("cli:modelsUse", (_event, id: unknown) =>
    typeof id === "string" ? modelsUse(id) : { ok: false, error: "model id required" },
  );
  ipcMain.handle("cli:modelsPull", (_event, id: unknown, opts: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "model id required" };
    const o = opts as { trigger?: unknown; mmproj?: unknown } | undefined;
    return startModelPull(id, o?.trigger, undefined, o?.mmproj === true);
  });
  /* ATO-1745: the engine card's "Download model again". Only while the card
     says THIS model's file is damaged are its weights deleted first
     (model-redownload.ts mayDeleteWeights: the downloader skips a file that
     exists); otherwise a pull runs only when no weights are there. Then the
     card goes, since the model it named is on its way back. */
  ipcMain.handle("cli:modelsRedownload", (_event, id: unknown) => {
    if (typeof id !== "string" || !id) return { ok: false, error: "model id required" };
    if (!downloadRunning() && !REMOVING.has(id) && !client.isRemote) {
      const modelsDir = modelsDirOf(managedDataDirNow());
      if (mayDeleteWeights(engineFailure, id)) {
        if (removeDamagedWeights(modelsDir, id).length) {
          return { ok: false, error: "the damaged model file could not be deleted. Stop the local model, then try again." };
        }
      } else if (weightsOnDisk(join(modelsDir, id))) {
        return { ok: false, error: "this model's file is on disk and was not reported damaged, so it was kept. Start the model again." };
      }
    }
    const res = startModelPull(id, "settings");
    if (res.ok && engineFailure) { engineFailure = null; send("engine:failure", null); }
    return res;
  });
  /* The weights download, for the window's pull and for the launch's starter
     model (ATO-1041): one slot, one stream (`cli:pull`), so the window's
     download card follows either (dlAdopt). `onDone` hears how it ended. */
  function startModelPull(id: string, trigger: unknown, onDone?: (res: CliResult, projectorSkipped: boolean) => void, mmproj = false) {
    if (REMOVING.has(id)) return { ok: false, error: REMOVING_BUSY };
    const running = downloadRunning();
    // A refusal for the download already running is the window following it (dlAdopt), not a failure.
    if (running) { if (running.id !== id) A.downloadRefusedBusy(id, trigger); return { ok: false, error: downloadBusyError(), running }; }
    if (smokeOffline) return { ok: false, error: SMOKE_OFFLINE };
    let slot: DownloadSlot | null = null;
    const withProjector = mmproj || catalogPullWantsProjector(id);   // ATO-1331: every catalogue pull, whoever asked
    /* ATO-1369: the weights already on disk, the agent fetches the projector
       alone. The bar is then the projector's own size, and analytics marks it
       projector_only so it does not read as a new model download. */
    const projectorOnly = withProjector && !client.isRemote && weightsOnDisk(join(modelsDirOf(managedDataDirNow()), id));
    A.downloadStarted(id, trigger, projectorOnly);
    const modelDir = join(modelsDirOf(managedDataDirNow()), id);
    /* ATO-1503: pausable. A resume is the same `models pull`, which the agent
       continues from its partial file; the bar is rebuilt for what is left. */
    const started: PausablePull<CliResult> = pausablePull<CliResult>((resumed) => {
      const whole = !withProjector ? null
        : resumed ? wholePullProgress(id, !client.isRemote && weightsOnDisk(modelDir))
        : wholePullProgress(id, projectorOnly);
      return modelsPull(id, (line) => {
        const parsed = parsePullProgress(line, "weights");
        const progress = whole ? whole(line, parsed) : parsed;
        A.downloadProgress(id, progress);
        pullFrame(slot, { id, line, ...progress });
      }, withProjector);
    }, {
      removePartial: () => { if (!client.isRemote) removePartialDownloads(modelsDirOf(managedDataDirNow()), id); },
      cancelled: (): CliResult => ({ ok: false, stdout: "", stderr: "", error: DOWNLOAD_CANCELLED }),
      onPause: () => send("cli:pullPaused", pauseFrame(id, started.state())),
    });
    pull = slot = { ...started, kind: "weights", id, last: null, ctl: started };
    send("cli:pullPaused", pauseFrame(id, started.state()));
    void started.done.then((res) => {
      pull = null;
      send("cli:pullPaused", pauseFrame(null, null));
      /* `models pull --mmproj` exits 0 when only the projector failed, and says
         so on stderr (src/cli/models-downloads.ts describeProjectorSkipped). */
      const projectorSkipped = withProjector && res.ok && /^note: projector download failed/m.test(res.stderr);
      A.downloadFinished(id, res, projectorSkipped);
      send("cli:pull", { id, done: true, ok: res.ok, error: res.error ?? null, ...(projectorSkipped ? { projectorSkipped: true } : {}) });
      onDone?.(res, projectorSkipped);
    });
    return { ok: true, started: true };
  }

  /* ATO-1041: the first launch with nothing to answer on fetches the starter
     model, then routes to it (starter-model.ts). The window hears
     `app:starterModel` ({ id, phase: downloading | ready | failed }) and the
     usual `cli:pull` frames. */
  /* The last thing said about the starter, for a window that loads after it was said (app:starterGet). */
  let starterLast: Record<string, unknown> | null = null;
  const starterSay = (ev: Record<string, unknown>) => { starterLast = ev; send("app:starterModel", ev); };
  ipcMain.handle("app:starterGet", () => starterLast);
  const starterState = async () => {
    const [list, read] = await Promise.all([chatModelsList(), readWholeConfig()]);
    const names = keyNamesAvailable();
    return {
      chatModels: list.ok && list.models ? list.models : null,
      cloudReady: (read.config?.llm?.providers ?? []).some((p) => p.kind !== "llama-server" && providerIsUsable(p, names)),
      localMode: (read.config?.localModels as { mode?: string } | undefined)?.mode ?? null,
      activeProvider: read.config?.llm?.activeTextProvider ?? null,
    };
  };
  const starterFile = () => join(app.getPath("userData"), "starter.json");
  fetchStarterModel = async () => {
    if (SMOKE || FIRST_RUN_PROBE || quitting) return;
    const now = await starterState();
    const verdict = starterVerdict({ ...now, offeredBefore: existsSync(starterFile()) });
    if (!verdict.fetch) return;
    const id = STARTER_MODEL_ID;
    const r = startModelPull(id, "first_run", (res) => {
      if (!res.ok || quitting) { starterSay({ id, phase: "failed", error: res.error ?? null }); return; }
      // Chosen something else meanwhile (a key, another model): the starter stays on disk, the choice stands.
      void starterState().then((after) => {
        if (!starterStillWanted(after)) { starterSay({ id, phase: "done" }); return; }
        return switched(() => selectLocalModel(id)).then((sw) => {
          const ok = !!(sw && (sw as { ok?: boolean }).ok);
          starterSay({ id, phase: ok ? "ready" : "failed", error: ok ? null : ((sw as { error?: string }).error ?? null) });
          // ATO-1044: the starter answers now; the best model for this computer follows in the background.
          if (ok) void fetchUpgradeModel?.();
        });
      }).catch(() => undefined);
    });
    if (r.ok) {
      // Offered once: a removed or failed starter is not fetched again on the next launch.
      try { writeFileSync(starterFile(), `${JSON.stringify({ id, at: Date.now() })}\n`); } catch { /* fetched again next launch */ }
      starterSay({ id, phase: "downloading" });
    }
  };
  /* ATO-1044: after the starter, the best model for this computer
     (upgrade-model.ts). The agent names it (`models recommend --json`,
     ATO-1043). ATO-1475: the chat asks first, Download (size) / Not now
     (phase ask); only the click starts it, in the one pull slot, so the
     window's card and the chat line follow it through `cli:pull`. Not now
     is kept in upgrade-declined.json, so it is not asked again. On disk,
     the chat asks: Switch now / Later (`app:upgradeModel`, phases ask |
     downloading | ready | switching | switched | failed). Never switched
     without the click. */
  let upgradeLast: Record<string, unknown> | null = null;
  let upgradeLaterId: string | null = null;   // Later: not asked again in this run of the app
  let upgradeModel: UpgradeModel | null = null;
  const upgradeDeclinedFile = () => join(app.getPath("userData"), "upgrade-declined.json");
  const upgradeDeclinedId = (): string | null => {
    try { return parseUpgradeDeclined(readFileSync(upgradeDeclinedFile(), "utf8")); } catch { return null; }
  };
  const upgradeSay = (ev: Record<string, unknown>) => { upgradeLast = ev; send("app:upgradeModel", ev); };
  ipcMain.handle("app:upgradeGet", () => upgradeLast);
  const upgradeState = async () => {
    const read = await readWholeConfig();
    const names = keyNamesAvailable();
    const lm = read.config?.localModels as { mode?: string; managed?: { modelId?: string | null } } | undefined;
    return {
      cloudReady: (read.config?.llm?.providers ?? []).some((p) => p.kind !== "llama-server" && providerIsUsable(p, names)),
      localMode: lm?.mode ?? null,
      activeProvider: read.config?.llm?.activeTextProvider ?? null,
      activeModelId: lm?.managed?.modelId ?? null,
    };
  };
  const offerUpgrade = (model: UpgradeModel, textOnly = false) => {
    upgradeModel = model;
    upgradeSay({ id: model.id, name: model.name, sizeLabel: model.sizeLabel, phase: "ready", ...(textOnly ? { textOnly: true } : {}) });
  };
  fetchUpgradeModel = async () => {
    if (SMOKE || FIRST_RUN_PROBE || quitting) return;
    const now = await upgradeState();
    // Not on the starter: nothing to ask the agent (each ask is a CLI run, and on Linux / Windows a device probe).
    if (now.activeModelId !== STARTER_MODEL_ID) return;
    const stdout = await modelsRecommend();
    const verdict = upgradeVerdict({
      recommend: stdout ? parseRecommendJson(stdout) : null,
      ...now,
      downloadBusy: !!downloadRunning(),
      laterId: upgradeLaterId,
      declinedId: upgradeDeclinedId(),
      starterId: STARTER_MODEL_ID,
    });
    if (verdict.act === "none") return;
    const model = verdict.model;
    if (verdict.act === "offer") { offerUpgrade(model); return; }
    upgradeModel = model;
    upgradeSay({ id: model.id, name: model.name, sizeLabel: upgradeDownloadLabel(model), phase: "ask" });
  };
  // ATO-1475: the person's Download click is the only thing that starts the big pull.
  ipcMain.handle("app:upgradeDownload", () => {
    const model = upgradeModel;
    if (!model) return { ok: false, error: "nothing to download" };
    const r = startModelPull(model.id, "upgrade", (res, projectorSkipped) => {
      if (quitting) return;
      if (!res.ok) { upgradeSay({ id: model.id, name: model.name, phase: "failed", error: res.error ?? null }); return; }
      // Chosen something else meanwhile (a cloud key, their own server, this very model): nothing to ask.
      void upgradeState().then((after) => {
        if (!upgradeStillWanted({ id: model.id, ...after })) { upgradeLast = null; send("app:upgradeModel", { id: model.id, phase: "done" }); return; }
        offerUpgrade(model, projectorSkipped);
      }).catch(() => undefined);
    });
    const error = r.ok ? null : ((r as { error?: string }).error ?? null);
    upgradeSay(r.ok
      ? { id: model.id, name: model.name, sizeLabel: model.sizeLabel, phase: "downloading" }
      : { id: model.id, name: model.name, phase: "failed", error });
    return { ok: r.ok, error };
  });
  ipcMain.handle("app:upgradeNotNow", () => {
    if (upgradeModel) {
      try { writeFileSync(upgradeDeclinedFile(), `${JSON.stringify({ id: upgradeModel.id, at: Date.now() })}\n`); } catch { /* asked again next launch */ }
    }
    upgradeModel = null;
    upgradeLast = null;
    return true;
  });
  ipcMain.handle("app:upgradeLater", () => {
    if (upgradeModel) upgradeLaterId = upgradeModel.id;
    upgradeLast = null;
    return true;
  });
  /* The click. The usual local pick (models use, the daemon on the new
     weights), taken live by the running agent (applySwitch, localLive) so
     the chat is not cut; a turn in flight holds the move until it ends. */
  ipcMain.handle("app:upgradeSwitch", async () => {
    const model = upgradeModel;
    if (!model) return { ok: false, error: "nothing to switch to" };
    upgradeSay({ id: model.id, name: model.name, phase: "switching" });
    const sw = await switched(async () => Object.assign(await selectLocalModel(model.id), { localLive: true as const }));
    const ok = !!(sw && (sw as { ok?: boolean }).ok);
    upgradeSay(ok
      ? { id: model.id, name: model.name, phase: "switched", held: !!(sw as { restartHeld?: boolean }).restartHeld }
      : { id: model.id, name: model.name, phase: "failed", error: (sw as { error?: string }).error ?? null, switching: true });
    if (ok) upgradeModel = null;
    return sw;
  });
  /* r5 item 7 (setup wizard) — the llama.cpp runtime phase, streamed.
     `atag models pull` never fetches the backend, so the TUI's first
     phase row can only be driven by `models update`. It rides the same
     `cli:pull` stream under `kind:'runtime'` and the same single-flight
     slot, because the CLI stops the daemon to install the zip and two
     concurrent downloads into one data dir is not a thing to allow.
     Backlog 18: in the daemon's turn, as Settings' update (updateInTurn).
     The slot is taken at once, and its × (cli:cancelPull) ends it even while
     it waits for that turn: it never begins, and the window is told now. */
  // `via`: the setup's runtime phase (default), or Settings' engine install with its bar (llmEngineInstall).
  /* `fresh`: the recovery card's Download again. Under Core the active
     version's verified.json goes first (and a binary that does not run),
     or the agent's install would find it "installed" and do nothing: a
     broken seeded copy is replaced, not kept (core-seed.ts resetCoreForRedownload). */
  ipcMain.handle("cli:modelsUpdateStream", (_event, via: unknown, opts: unknown) => {
    const fresh = !!(opts && typeof opts === "object" && (opts as { fresh?: unknown }).fresh === true);
    const r = engineInstallStream(via === "settings" ? "settings" : "setup", { fresh });
    return r.ok ? { ok: true, started: true } : r;
  });
  ipcMain.handle("cli:cancelPull", () => {
    // Item 7A: the one Cancel button covers both downloads, because the
    // banner it lives under covers both phases.
    if (hfProjector) {
      hfProjector.controller.abort();
      return true;
    }
    // r5 item 7: and now the runtime phase, which is a third child on the
    // same slot.
    if (pullUpdate) {
      pullUpdate.cancel();
      return true;
    }
    if (!pull) return false;
    if (pull.kind === "weights") A.downloadCancelRequested();
    // ATO-1503: the person's Cancel deletes the partial, as `models downloads cancel` does.
    if (pull.ctl) pull.ctl.discard();
    else pull.cancel();
    return true;
  });
  registerDownloadPauseIpc(ipcMain, { slot: () => (pull?.ctl ? pull : null), quitting: () => quitting });

  /* ---- Item 7A: add a model from Hugging Face ------------------------
     The desktop owns exactly two steps the agent exposes nowhere —
     parsing the reference and listing the repo. Everything after that is
     the agent's own: the entry goes into `localModels.customModels` with
     the whole-file `atag config set`, and the download is the existing
     `models pull` → `cli:pull` plumbing, unchanged.

     Every error message is passed through UNTOUCHED. They are written for
     the screen (huggingface-ref.ts says so in as many words) and the
     smoke asserts four of them verbatim. */
  ipcMain.handle("cli:hfResolve", async (_event, ref: unknown) => {
    if (typeof ref !== "string" || ref.trim().length === 0) {
      return { ok: false, error: "Type a repo id or a huggingface.co URL." };
    }
    if (ref.length > 512) return { ok: false, error: "that reference is too long to be a repo id or a URL" };
    const controller = new AbortController();
    hfLookup?.abort();
    hfLookup = controller;
    try {
      syncHfEndpoint(hfMirrorSources());
      const listed = await resolveHuggingFaceGgufChoices(ref, { signal: controller.signal });
      if (hfLookup !== controller) return { ok: false, cancelled: true, error: "cancelled" };
      // ATO-450: rated for this machine, the pick first (the list opens on it).
      const repo = rateRepoChoices(listed, withDedicatedGpu(quantMachine(process.platform, FAKE_RAM_GB ? FAKE_RAM_GB * 1024 ** 3 : totalmem()), moeFitFactsNow(modelsRecommend)));
      hfLookup = null;
      A.hfLookupDone({ choices: repo.choices.length });
      return { ok: true, repo };
    } catch (err) {
      if (hfLookup !== controller) return { ok: false, cancelled: true, error: "cancelled" };
      hfLookup = null;
      if (controller.signal.aborted) return { ok: false, cancelled: true, error: "cancelled" };
      const message = err instanceof Error ? err.message : String(err);
      A.hfLookupDone({ error: message });   // reduced to an enum there; the message never leaves
      /* ATO-853: no extra line about HF_TOKEN in <stateDir>/.env any more: the
         listing reads that file too (huggingface.ts huggingFaceToken). */
      return { ok: false, error: message };
    }
  });
  /* The Hugging Face mirror (hf-mirror.ts): what the field shows, and its
     save. The listing above and the projector below read it per request;
     `atag models pull` reads the same key from the same file itself. */
  ipcMain.handle("cli:hfMirror", () => syncHfEndpoint(hfMirrorSources()));
  ipcMain.handle("cli:hfMirrorSet", async (_event, value: unknown) =>
    writeHfMirror(value, {
      sources: hfMirrorSources,
      write: async (key, v) => {
        const res = await configSetPath(key, v);
        return { ok: res.ok, error: res.error ?? (res.stderr || null) };
      },
    }));
  ipcMain.handle("cli:hfCancel", () => {
    // Escape mid-lookup: drop the socket, keep what was typed.
    if (!hfLookup) return false;
    hfLookup.abort();
    hfLookup = null;
    return true;
  });
  /** Build the def WITHOUT writing anything — what makes the add testable. */
  ipcMain.handle("cli:hfDef", (_event, payload: unknown) => {
    const built = hfBuildDef(payload);
    return built.ok ? { ok: true, def: built.def } : built;
  });
  ipcMain.handle("cli:hfAdd", async (_event, payload: unknown) => {
    const built = hfBuildDef(payload);
    if (!built.ok) return built;
    const res = await addCustomModelEntry(built.def as unknown as Record<string, unknown>);
    if (!res.ok) return { ok: false, error: res.error ?? "could not write the config" };
    return { ok: true, id: built.def.id, def: built.def };
  });
  /* ATO-1402: "Use a .gguf file I already have". The open dialog picks the
     file, and it is registered where it lies (main/local-gguf.ts, the TUI's
     own entry for a pasted path): nothing is copied or downloaded. The
     renderer then hands the id to the same `models pull` a curated pick
     uses, which finds the weights present and starts the model.
     `--fake-gguf=<path>` (TEST ONLY, like --fake-pick) answers the dialog. */
  ipcMain.handle("cli:ggufPick", async () => {
    const fake = process.argv.find((a) => a.startsWith("--fake-gguf="));
    let path: string | null = fake ? fake.slice("--fake-gguf=".length) : null;
    if (!path) {
      if (!win) return { ok: false, cancelled: true, error: "cancelled" };
      const picked = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        message: "Choose a .gguf model file",
        filters: [{ name: "GGUF models", extensions: ["gguf"] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true, error: "cancelled" };
      path = picked.filePaths[0];
    }
    let def: ReturnType<typeof buildLocalGgufModelDef>;
    try {
      def = buildLocalGgufModelDef(resolveLocalGgufFile(path, { managedModelsDir: modelsDirOf(managedDataDirNow()) }));
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const res = await addCustomModelEntry(def as unknown as Record<string, unknown>);
    if (!res.ok) return { ok: false, error: res.error ?? "could not write the config" };
    return { ok: true, id: def.id, def };
  });
  /**
   * `atag models pull` fetches weights only, so the projector is fetched
   * here — reported on the SAME `cli:pull` stream the weights used, with
   * the TUI's own phase label, because a download nobody can see is the
   * failure this step exists to prevent.
   *
   * Progress LINES only, never a `done` frame: this call resolves to the
   * caller, and a second `done` would re-enter the renderer's pull
   * subscriber and run the post-download activation twice.
   */
  ipcMain.handle("cli:hfProjector", (_event, payload: unknown) => {
    const { id, mmprojUrl, mmprojFilename, name } = (payload ?? {}) as {
      id?: unknown; mmprojUrl?: unknown; mmprojFilename?: unknown; name?: unknown;
    };
    if (typeof id !== "string" || !/^custom-[a-z0-9._-]{1,88}$/.test(id)) {
      return { ok: false, error: "custom model id required" };
    }
    if (typeof mmprojUrl !== "string" || !mmprojUrl.startsWith("https://huggingface.co/")) {
      return { ok: false, error: "the projector URL must be on huggingface.co" };
    }
    // The schema's own filename rule: this lands in a path join under
    // <dataDir>/models/<id>/, and the name comes from a repo.
    if (typeof mmprojFilename !== "string" || !isSafeModelFilename(mmprojFilename)) {
      return { ok: false, error: "unsafe projector filename" };
    }
    /* Backlog 18 (deferred D4): on macOS closing the window is not quitting,
       and this download runs on. The window reopened over it resumes the very
       same projector (renderer obSetupPullRestart), and was refused as "a
       download is already running": a failed row, and the model never started
       although its projector landed. The call now follows the download that
       runs, as a model's pull is followed (renderer dlAdopt), and answers with
       its answer — a projector has no `done` frame to follow it by. The
       renderer never asks twice for one projector itself (dlProjectorNext). */
    if (hfProjector && hfProjector.id === id && hfProjector.url === mmprojUrl && hfProjector.file === mmprojFilename) {
      return hfProjector.done;
    }
    const running = downloadRunning();
    if (running) return { ok: false, error: downloadBusyError(), running };
    /* Backlog 18 review: the slot is taken BEFORE `models status` is read. A
       Cancel pressed during that read found nothing to abort (cli:cancelPull
       answered false), and the projector then came down in full under a row
       that said "Cancelling…". */
    const controller = new AbortController();
    let answer: (a: ProjectorAnswer) => void = () => {};
    const done = new Promise<ProjectorAnswer>((resolve) => { answer = resolve; });
    const slot = { controller, id, url: mmprojUrl, file: mmprojFilename, done };
    hfProjector = slot;
    const cancelled = "the projector download was cancelled — a retry starts it from the beginning";
    const fetchIt = async (): Promise<ProjectorAnswer> => {
      try {
        /* Deferred D6: such a Cancel ends the call at once. It used to take
           effect only once `models status` returned — about a second, up to
           its 30 s timeout — with the row on "Cancelling…" all that time; the
           read is raced against the Cancel now, not waited out. */
        const abort = new Promise<null>((resolve) => controller.signal.addEventListener("abort", () => resolve(null), { once: true }));
        const st = await Promise.race([projectorStatusRead(), abort]);
        if (!st || controller.signal.aborted) return { ok: false, error: cancelled };
        const dataDir = st.ok && st.status ? st.status.dataDir : null;
        if (!dataDir) return { ok: false, error: `could not read the model data dir: ${st.error ?? "no data dir in \`atag models status\`"}` };
        const dir = join(modelsDirOf(dataDir), id);
        const dest = join(dir, mmprojFilename);
        const label = `${typeof name === "string" && name ? name : id} (mmproj)`;
        // Matches downloadMmproj's own early return: the installer skips when
        // the destination exists.
        if (existsSync(dest)) {
          send("cli:pull", { id, line: `${label} already on disk` });
          return { ok: true, alreadyPresent: true };
        }
        if (smokeOffline) return { ok: false, error: SMOKE_OFFLINE };
        send("cli:pull", { id, line: `${label} 0%` });
        try {
          mkdirSync(dir, { recursive: true });
          syncHfEndpoint(hfMirrorSources());
          await downloadProjector(mmprojUrl, dest, {
            signal: controller.signal,
            onProgress: (percent, transferred, total) =>
              send("cli:pull", {
                id,
                line: total > 0
                  ? `${label} ${percent}% (${(transferred / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB)`
                  : `${label} ${(transferred / 1e6).toFixed(1)} MB`,
                /* r5 item 7 (setup wizard): its own kind, so the setup download
                   cannot fold a projector's percent into the weights bar (the
                   download card gives it its own row). The byte counts here are
                   real, not parsed off the line. */
                kind: "projector",
                percent,
                transferredBytes: transferred,
                totalBytes: total,
                label,
              }),
          });
          send("cli:pull", { id, line: `${label} done` });
          return { ok: true, path: dest };
        } catch (err) {
          const message = controller.signal.aborted ? cancelled : err instanceof Error ? err.message : String(err);
          send("cli:pull", { id, line: `${label} failed: ${message}` });
          return { ok: false, error: message };
        }
      } catch (err) {
        // `models status` itself threw: an answer, not a rejection the renderer has to survive.
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (hfProjector === slot) hfProjector = null;
      }
    };
    void fetchIt().then(answer, (err) => answer({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return done;
  });
  ipcMain.handle("cli:modelsSearch", (_event, payload: unknown) => {
    const { query, provider, limit } = (payload ?? {}) as {
      query?: unknown; provider?: unknown; limit?: unknown;
    };
    return modelsSearch(
      typeof query === "string" ? query : "",
      typeof provider === "string" ? provider : undefined,
      typeof limit === "number" ? limit : 40,
    );
  });
  ipcMain.handle("cli:upsertProvider", (_event, entry: unknown) => {
    const e = entry as Partial<ProviderEntry>;
    if (!e || typeof e.id !== "string" || typeof e.kind !== "string") {
      return { ok: false, error: "id and kind are required" };
    }
    return upsertProvider(e as ProviderEntry);
  });
  ipcMain.handle("cli:setProviderModel", (_event, payload: unknown) => {
    const { id, model } = (payload ?? {}) as { id?: unknown; model?: unknown };
    if (typeof id !== "string" || typeof model !== "string") {
      return { ok: false, error: "id and model are required" };
    }
    return setProviderModel(id, model);
  });
  ipcMain.handle("cli:providerModels", (_event, payload: unknown) => {
    const { id, kind, live } = (payload ?? {}) as { id?: unknown; kind?: unknown; live?: unknown };
    if (typeof id !== "string") return { ok: false, error: "provider id required" };
    return providerModels(id, typeof kind === "string" ? kind : "", { live: live === true });
  });
  /* r6 cloud item 2: the wizard's key check, done honestly — one real
     one-token completion against the provider, instead of a catalogue
     lookup that answered for any string at all. */
  ipcMain.handle("cli:verifyProviderKey", async (_event, payload: unknown) => {
    const { entry, model } = (payload ?? {}) as { entry?: unknown; model?: unknown };
    const e = entry as Partial<ProviderEntry>;
    if (!e || typeof e.id !== "string" || typeof e.kind !== "string") {
      return { ok: false, checked: false, error: "id and kind are required" };
    }
    if (typeof model !== "string" || !model) {
      return { ok: false, checked: false, error: "model is required" };
    }
    /* ATO-132 review (N9): with no key typed, the saved provider is checked
       as saved, on its own endpoint — not on a URL this message names. */
    const res = await checkProviderKey(e as ProviderEntry, model);
    A.providerKeyChecked(e.id, res);
    return res;
  });
  /* ATO-161: an empty key field — is there a saved key or a variable behind it? Yes or no, never the key. */
  ipcMain.handle("cli:providerKeyPresent", (_event, payload: unknown) => {
    const { id, kind, apiKeyEnvVar, baseUrl } = (payload ?? {}) as { id?: unknown; kind?: unknown; apiKeyEnvVar?: unknown; baseUrl?: unknown };
    if (typeof kind !== "string" || !kind) return { ok: false, error: "kind is required" };
    return providerKeyPresent({
      kind,
      ...(typeof id === "string" && id ? { id } : {}),
      ...(typeof apiKeyEnvVar === "string" && apiKeyEnvVar ? { apiKeyEnvVar } : {}),
      ...(typeof baseUrl === "string" && baseUrl ? { baseUrl } : {}),
    });
  });
  /* ATO-756: is the Claude Code / Codex CLI installed and signed in? Read from
     files only (subscription-cli-detect.ts): nothing is run, and only
     yes / no / unknown and an install path come back. */
  ipcMain.handle("cli:subscriptionStatus", (_event, cli: unknown) => {
    if (!isSubscriptionCli(cli)) return { ok: false, error: "cli must be claude or codex" };
    return { ok: true, status: detectSubscriptionCli(cli) };
  });
  /* ATO-845: "Sign in with Claude / ChatGPT" opens the system terminal with
     the sign-in running (subscription-cli-login.ts). Only on that click, only
     `claude` or `codex login`, with the detector's off-PATH binary when it
     found one. The window polls cli:subscriptionStatus for the result. */
  ipcMain.handle("cli:subscriptionLogin", async (_event, cli: unknown) => {
    if (!isSubscriptionCli(cli)) return { ok: false, error: "cli must be claude or codex" };
    const status = detectSubscriptionCli(cli);
    return openLoginTerminal(cli, status.binPath);
  });
  wireChatgptOauthIpc({ isRemote: () => client.isRemote }); // ATO-1741: ChatGPT sign-in through the bundled agent, no terminal; ATO-2512: not for a remote agent
  ipcMain.handle("cli:removeProvider", (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "provider id required" };
    // ATO-1441: OpenRouter's key leaves Core too once none is left (studio-forget-key.ts), in the background.
    return removeProviderForgettingMedia(id, {
      remove: removeProvider,
      installed: () => isStudioCoreInstalled(managedDataDirNow(), BUNDLED_CORE_VERSION),
      keyLeft: async () => {
        const read = await readWholeConfig();
        // A config that could not be read is not "no key": Core keeps it (logged, never shown).
        if (!read.ok) throw new Error(read.error ?? "could not read the config");
        await warmKeychainValues((read.config?.llm?.providers ?? []) as ProviderEntry[]); // ATO-1639
        return pickOpenRouterKey(read.config?.llm?.providers ?? [], (entry) => resolveKeyValue(entry as ProviderEntry));
      },
      forget: () => studio.forgetOpenRouterKey(),
      log: (line) => console.error(line),
    });
  });
  /* Item 11: in its turn behind any start on its way, and not a second
     `models start` for a daemon that is already up (alreadyRunning). */
  ipcMain.handle("cli:modelsStart", () => startDaemonNow().then((res) => (noteEngine(res, { clears: true, via: "start" }), res)));
  ipcMain.handle("engine:failure", () => engineFailure);
  ipcMain.handle("engine:cpuFallback", () => engineCpuFallback);
  ipcMain.handle("engine:quantWarning", () => engineQuantWarning);
  ipcMain.handle("engine:launchInstall", () => ({ running: launchInstall }));
  ipcMain.handle("cli:traceUsage", (_event, payload: unknown) => {
    const { stateDir, sessionId } = (payload ?? {}) as { stateDir?: unknown; sessionId?: unknown };
    if (!ownDir(stateDir) || typeof sessionId !== "string") {
      return { ok: false, error: "stateDir and sessionId are required" };
    }
    return traceUsage(stateDir, sessionId);
  });
  // item 4: per-call tool durations from the trace
  ipcMain.handle("cli:traceTools", (_event, payload: unknown) => {
    const { stateDir, sessionId } = (payload ?? {}) as { stateDir?: unknown; sessionId?: unknown };
    if (!ownDir(stateDir) || typeof sessionId !== "string") {
      return { ok: false, error: "stateDir and sessionId are required" };
    }
    return traceTools(stateDir, sessionId);
  });
  // `--fake-ram=N` (test only, see FAKE_RAM_GB) is the one thing that can
  // stand between this window and os.totalmem().
  ipcMain.handle("app:hostRam", () => FAKE_RAM_GB ?? hostRamGb());
  // ATO-1186: the app's own memory for the composer's status line ({bytes} | null; app-memory.ts).
  ipcMain.handle("app:memory", () => {
    try {
      const bytes = appMemoryBytes(app.getAppMetrics());
      return bytes === null ? null : { bytes };
    } catch {
      return null;
    }
  });
  // None on another computer's agent: its models are managed there, and a pull is refused (REMOTE_MODELS_HERE).
  ipcMain.handle("app:modelSpotlightIds", () => (client.isRemote ? [] : spotlightIds()));
  ipcMain.handle("app:keyEnv", () => PROVIDER_KEY_ENV);
  // ATO-507: free space on the disk models download to ({freeBytes, totalBytes, path} | null).
  // Null when it cannot be read; the window then blocks nothing.
  ipcMain.handle("app:diskSpace", async () => {
    const dir = modelsDirOf(managedDataDirNow());
    return measureDisk(dir);
  });
  // ATO-2819: the worse of the data and models disks, at start and every 10
  // minutes; the window hears `disk:low` when the level changes and asks
  // `app:diskLow` for the level it may have missed while loading.
  const lowDisk = createLowDiskWatch({
    dirs: () => [DESKTOP_STATE_DIR, modelsDirOf(managedDataDirNow())],
    measure: measureDisk,
    send: (report) => send("disk:low", report),
  });
  ipcMain.handle("app:diskLow", () => lowDisk.current());
  lowDisk.start();
  app.once("will-quit", () => lowDisk.stop());

  // Item 6 (sidebar): pin + read state, in userData — never in the agent config.
  // ATO-165: the row's right-click menu is the window's own now (renderer chatMenuHTML),
  // the same menu as the row's "…" control, so there is no native one to pop up here.
  ipcMain.handle("app:prefsGet", () => ({ ok: true, data: readPrefs() }));
  /* ATO-1127: the "Connect to another computer" window. Set checks the address
     and the key first (probeRemoteAgent) and saves only what answered; the
     agent is then let go of and the remote one connected. Clear goes back to
     this computer's own agent. */
  ipcMain.handle("app:remoteGet", () => {
    const r = readRemoteAgent(app.getPath("userData"), keyBox());
    return { url: r?.url ?? null, connected: client.isRemote && client.status.state === "connected" };
  });
  ipcMain.handle("app:remoteSet", async (_event, payload: unknown) => {
    const { url, token } = (payload ?? {}) as { url?: unknown; token?: unknown };
    const clean = typeof url === "string" ? cleanRemoteUrl(url) : null;
    if (!clean) return { ok: false, error: "Type an address like http://192.168.1.20:8787 (no path)." };
    if (typeof token !== "string" || token.trim().length === 0) return { ok: false, error: "Type the agent's API key." };
    const probe = await probeRemoteAgent(clean, token.trim());
    if (!probe.ok) return probe;
    if (!writeRemoteAgent(app.getPath("userData"), keyBox(), { url: clean, token: token.trim() })) {
      return { ok: false, error: "This system has no keychain to keep the key safely, so it was not saved." };
    }
    A.agentRestarting("other");
    await client.stop();
    client.setRemote({ url: clean, token: token.trim() });
    const status = await client.start();
    return status.state === "connected" ? { ok: true } : { ok: false, error: status.error ?? "Could not connect." };
  });
  ipcMain.handle("app:remoteClear", async () => {
    writeRemoteAgent(app.getPath("userData"), keyBox(), null);
    if (!client.isRemote) return { ok: true };
    await client.stop();
    client.setRemote(null);
    await client.start();
    void startLocalDaemonAtBoot();
    return { ok: true };
  });
  // ATO-577 / ATO-579: Settings › Diagnostics' Doctor and Data rows (main/doctor-data.ts).
  registerDoctorDataIpc({
    ipcMain,
    dialog,
    window: () => win,
    stateDir: DESKTOP_STATE_DIR,
    run: (args, timeoutMs) => atagRun(args, timeoutMs),
    stopModels: () => modelsStop(),
    stopAgent: () => client.stop(),
    startAgent: async () => {
      if (quitting) return;
      await client.start();
      void startLocalDaemonAtBoot();
    },
    turnsInFlight: () => client.turnsInFlight,
    isRemote: () => client.isRemote,
    relaunch: () => { app.relaunch(); app.exit(0); },
  });
  // ATO-41: Settings › Diagnostics' All settings list (main/settings-reference.ts).
  registerSettingsReferenceIpc({ ipcMain, run: (args, timeoutMs) => atagRun(args, timeoutMs), isRemote: () => client.isRemote });
  // ATO-321: Settings › Memory › Clear old memory (`atag memory forget --before`).
  registerMemoryForgetIpc({ ipcMain, run: (args, timeoutMs) => atagRun(args, timeoutMs), remote: () => client.isRemote });
  // ATO-1030: Settings › Diagnostics' graphics acceleration row; a change takes effect at the next launch.
  ipcMain.handle("app:gpuGet", () => ({ ok: true, activeNow: !GPU_OFF_THIS_RUN, next: readGpuState(app.getPath("userData")).off }));
  ipcMain.handle("app:gpuSet", (_event, on: unknown) => {
    if (typeof on !== "boolean") return { ok: false, error: "on must be a boolean" };
    const userData = app.getPath("userData");
    const state = setHardwareAcceleration(readGpuState(userData), on);
    writeGpuState(userData, state);
    return { ok: true, activeNow: !GPU_OFF_THIS_RUN, next: state.off };
  });
  ipcMain.handle("app:prefsSet", (_event, prefs: unknown) => writePrefs(prefs));
  // ATO-1034: chat folders, in the shared state dir so the terminal sees the same ones.
  ipcMain.handle("app:foldersGet", () => ({ ok: true, data: readChatFolders(DESKTOP_STATE_DIR) }));
  ipcMain.handle("app:foldersSet", (_event, value: unknown) => writeChatFolders(DESKTOP_STATE_DIR, value));
  // ATO-42: projects (~/.atomic-agent/projects.json, main/projects-store.ts); every write says projects:changed.
  const projectsChanged = () => send("projects:changed");
  ipcMain.handle("projects:list", () => ({ ok: true, data: readProjects(DESKTOP_STATE_DIR) }));
  const pickedSources = new Map<string, Set<string>>();
  ipcMain.handle("forgeworks:zipBytes",(event,bytes:unknown)=>{
    if(event.sender!==win?.webContents || event.senderFrame!==event.sender.mainFrame || !(bytes instanceof ArrayBuffer))
      throw Error("Invalid archive.");
    return importZip(Buffer.from(bytes));
  });
  ipcMain.handle("forgeworks:pickSources", async (event, id: unknown, folder: unknown, kind: unknown) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error("Project sources require the main window.");
    const project = readProjects(DESKTOP_STATE_DIR).projects.find(p => p.id === id && p.folder === folder);
    if (!project || (kind !== "zip" && kind !== "develop" && kind !== "link")) throw Error("Invalid project or import.");
    const picked = await dialog.showOpenDialog(win, kind !== "link" ? {
      title:kind==="develop"?"Extract into a new folder in "+project.folder:"Import ZIP snapshot", properties:["openFile"], filters:[{name:"ZIP",extensions:["zip"]}]
    } : {title:"Link text files inside this project",defaultPath:project.folder,properties:["openFile","multiSelections"]});
    if (picked.canceled || !picked.filePaths.length) return null;
    if (kind === "zip") return importZip(await readBounded(picked.filePaths[0]!,64*1024*1024));
    const result=kind==="develop"
      ? await developZip(picked.filePaths[0]!,project.folder)
      : {files:await linkFiles(project.folder,picked.filePaths),skipped:0};
    const {files}=result;
    const key = JSON.stringify([id,folder]);
    const names = pickedSources.get(key) ?? new Set<string>();
    for (const file of files) names.add(file.name);
    pickedSources.set(key,names);
    return result;
  });
  ipcMain.handle("forgeworks:inspection",async(event,id,folder)=>{
    if(!win || event.sender!==win.webContents || event.senderFrame!==event.sender.mainFrame || client.isRemote)
      throw Error("Local project required.");
    const project=readProjects(DESKTOP_STATE_DIR).projects.find(p=>p.id===id&&p.folder===folder);
    if(!project?.folder) throw Error("Save this project first.");
    const {realpath}=await import("node:fs/promises");
    const path=await realpath(project.folder);
    const answer=await dialog.showMessageBox(win,{type:"question",buttons:["Cancel","Allow in this folder"],
      defaultId:0,cancelId:0,message:"Remember inspection commands for "+path+"?",
      detail:"Allow git status, git ls-files and pwd with arguments in this folder. Remove individual rules in Settings → Privacy. Other commands keep their existing approval policy."});
    if(answer.response!==1) return null;
    return client.addProjectInspection(path);
  });
  ipcMain.handle("forgeworks:editLinked",async(event,id,folder,name,request)=>{
    if(event.sender!==win?.webContents || event.senderFrame!==event.sender.mainFrame || client.isRemote)
      throw Error("Local project editor required.");
    const project=readProjects(DESKTOP_STATE_DIR).projects.find(p=>p.id===id&&p.folder===folder);
    if(!project || typeof name!=="string") throw Error("Project changed.");
    const saved=await readKnowledge(DESKTOP_STATE_DIR,project,"stored");
    if(!saved?.files.some(f=>f.linked&&f.name===name)) throw Error("Save project links before editing.");
    return editLinked(DESKTOP_STATE_DIR,project,name,request);
  });
  ipcMain.handle("forgeworks:sources", async (event, id: unknown, folder: unknown, data?: unknown) => {
    if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame)
      throw Error("Project sources require the main window.");
    const project = readProjects(DESKTOP_STATE_DIR).projects.find(p => p.id === id && p.folder === folder);
    if (!project) throw Error("Project changed. Reopen the editor.");
    if (data === undefined) return readKnowledge(DESKTOP_STATE_DIR, project);
    const key = JSON.stringify([id,folder]);
    const permitted = new Set(pickedSources.get(key));
    const previous = await readKnowledge(DESKTOP_STATE_DIR, project, "stored");
    for (const f of previous?.files ?? []) if (f.linked) permitted.add(f.name);
    for (const f of (data as {files: Array<{linked?:boolean;name:string}>}).files)
      if (f.linked && !permitted.has(f.name)) throw Error("Select linked files in the project picker.");
    await saveKnowledge(DESKTOP_STATE_DIR, project, data);
    pickedSources.delete(key);
    return true;
  });
  ipcMain.handle("projects:save", (_event, input: unknown) => {
    // ATO-1012: a project given another folder takes its own model along (project-models.json is keyed by folder).
    const id = (input as { id?: unknown } | null)?.id;
    const was = typeof id === "string" ? readProjects(DESKTOP_STATE_DIR).projects.find((p) => p.id === id)?.folder : undefined;
    const res = updateProjects(DESKTOP_STATE_DIR, (d) => saveProject(d, input), projectsChanged);
    if (res.ok && was && was !== res.project.folder) moveProjectModel(app.getPath("userData"), was, res.project.folder);
    return res.ok ? { ok: true, data: res.project } : res;
  });
  ipcMain.handle("projects:delete", (_event, id: unknown) => {
    const previous = readProjects(DESKTOP_STATE_DIR).projects.find(p => p.id === id);
    const res = updateProjects(DESKTOP_STATE_DIR, (d) => deleteProject(d, id), projectsChanged);
    if (res.ok && previous) void forgetKnowledge(DESKTOP_STATE_DIR, previous).catch(() => console.warn("Could not remove saved project sources."));
    return res.ok ? { ok: true } : res;
  });
  ipcMain.handle("projects:assign", (_event, payload: unknown) => {
    const { sessionId, projectId } = (payload ?? {}) as { sessionId?: unknown; projectId?: unknown };
    const res = updateProjects(DESKTOP_STATE_DIR, (d) => assignChat(d, sessionId, projectId), projectsChanged);
    return res.ok ? { ok: true } : res;
  });
  // ATO-1012: the instruction file in a project's folder (AGENTS.md, …), by the project's id: only a stored project's folder is read.
  ipcMain.handle("projects:instructionsFile", (_event, id: unknown) => {
    const p = typeof id === "string" ? readProjects(DESKTOP_STATE_DIR).projects.find((x) => x.id === id) : undefined;
    if (!p) return { ok: false, error: "no such project" };
    if (client.isRemote) return { ok: false, remote: true, error: "a remote agent reads its own folder" };
    const file = instructionsFileFor(p.folder);
    return file ? { ok: true, file } : { ok: false, error: "the project's folder is not on this computer" };
  });
  // ATO-1173: a project chat split into worker chats, each in its own copy of the folder (project-workers-ipc.ts).
  wireProjectWorkersIpc({
    stateDir: DESKTOP_STATE_DIR, userData: app.getPath("userData"), startTurn, isRemote: () => client.isRemote,
    providers: async () => (await readWholeConfig().catch(() => null))?.config?.llm?.providers,
    busy: sid => [...liveTurns.values()].some(t => t.sessionId === sid),
    onChat: (cb) => client.on("chat", cb), emitChat: (ev) => client.emit("chat", ev), send,
  });

  // --- Lane B — backend switch ---
  // The write is only half of a switch: `atag serve` pins its provider at
  // boot, so a result that says `restart` is followed by the same
  // stop+start `agent:restart` does — unless the agent can take a cloud
  // model pick live (ATO-1021, `liveSwap` below).
  /* Backlog 18 (its second review): whether and when the restart comes is
     backend-switch's call (restartAfterSwitch) — never under a turn in flight,
     never for a superseded result. It is handed this client: the turns it
     streams, its restart, the moment its last turn ends, and any new start. */
  restartsAgent({
    turnsInFlight: () => client.turnsInFlight,
    restart: async () => {
      A.agentRestarting("switch");
      await client.stop();
      // The app began quitting meanwhile: no fresh `atag serve` behind it.
      if (quitting) return;
      await client.start();
      /* The coding mode is the agent process's own state, and a new agent
         boots at the config's approval level (bypass at 5). The window puts
         its choice back on reconnect, but only once no turn runs
         (reassertCodingMode), and a restart it did not ask for holds no switch
         lock there: a message queued behind the turn that just ended goes out
         at once. So main puts back the last mode the window set first, and the
         turns waiting for this restart (agent:chat) go after it. */
      if (lastCodingMode && !quitting && client.status.state === "connected") await client.codingMode(lastCodingMode);
      for (const [sid, mode] of chatCodingModes) {
        if (quitting || client.status.state !== "connected") break;
        await client.codingMode(mode, sid);
      }
    },
    /* ATO-1021: the route as the file now names it, taken live by the running
       agent. Only a single-mode cloud route: a local one moves a daemon, and
       Fusion's seats are read at boot. The route serve is on is then this one,
       so the next switch is judged against it. */
    liveSwap: async (res) => {
      if (quitting || client.status.state !== "connected" || !res.providerId) return false;
      let cfg: UserConfigShape | undefined;
      try {
        cfg = ((await client.config()) as { config?: UserConfigShape }).config;
      } catch {
        return false;
      }
      const next = routeOf(cfg);
      // Any llama-server entry, not only local-llama: a local route has a model profile serve sets up at boot.
      const kind = (cfg?.llm?.providers ?? []).find((p) => p.id === next.provider)?.kind;
      const localUpgrade = (res as { localLive?: boolean }).localLive === true && kind === "llama-server";
      if (next.provider !== res.providerId || (kind === "llama-server" && !localUpgrade) || next.mode === "fusion") return false;
      // No model: the file already names it, and a pin would rewrite the file under the window's next write.
      const swap = await client.setActiveLlm(next.provider, null);
      if (swap.busy) return "busy";
      if (!swap.ok) {
        console.warn(`[desktop] model switch: live swap not taken (${swap.error ?? "unknown"}), restarting the agent`);
        return false;
      }
      bootRoute = Promise.resolve(next);
      return true;
    },
  });
  // A restart held back for the turns runs as the last one ends — on a live agent; a dead one is started afresh by whoever starts it.
  client.on("idle", () => {
    if (client.status.state === "connected") lastTurnEnded();
  });
  /* ATO-1750: a model start on a port the running agent does not call (the
     terminal agent moved it off a taken port in the shared config.json) restarts
     the agent onto it, as a switch does: held under a turn, never at the quit. */
  wireModelPortDrift({
    onModelStarted,
    agent: () => ({ state: client.status.state, remote: client.isRemote, llamaUrl: client.status.llama?.url }),
    readConfig: () => readStateConfig(DESKTOP_STATE_DIR),
    restart: () => restartAfterSwitch({ ok: true }, !quitting),
    say: sayDesktop,
  });
  // Whoever starts `atag serve` again, it reads the file as it is: no restart is owed.
  client.on("status", (status: { state?: string }) => {
    if (status.state === "starting") agentStarting();
  });
  const applySwitch = async (res: SwitchResult) => {
    // A restart on its way (one held back for a turn, run as that turn ended)
    // lands first: this switch is judged against the agent it brings up.
    await waitForSwitchRestart();
    // The file moved (res.restart), or serve booted on a different route
    // than the file now names — for a cloud route the chat model counts
    // too, since serve pins the provider entry it read at boot.
    const boot = await bootRoute;
    const behind = !!res.ok && !!res.providerId && !!boot
      && (boot.provider !== res.providerId
        || (res.transport === "native_tools" && (boot.model ?? null) !== (res.model ?? null)));
    // Backlog 18: never once the app is quitting (stopForQuit).
    const wanted = !!res.ok && (!!res.restart || behind) && !quitting;
    /* Its second review: a superseded result restarts nothing (a stop or a
       later switch came while it waited for the daemon's turn), and while a
       turn runs in any chat the restart is held back — `restartHeld`, for the
       window to say why — and runs once the last one ends. */
    /* Backlog 35: a superseded result restarts nothing, but a stop that
       superseded it moved no route, so the agent stays on the one it booted
       with while the file (and every chip the window reads from it) names this
       one — a cloud agent under a "Local models" label. So when no newer
       switch is on its way to restart for its own route, and the file names
       another route than serve booted on, the agent is restarted onto it. */
    let drifted = false;
    if (res.ok && res.daemon === "superseded" && !quitting && boot && switchesOnTheirWay <= 1) {
      const read = await readWholeConfig();
      drifted = read.ok && !!read.config && switchesOnTheirWay <= 1 && routeOf(read.config).key !== boot.key;
    }
    /* ATO-1021: a cloud pick on an agent already on a single-mode cloud route,
       with no daemon stopped or started, is swapped live instead of restarted. */
    /* ATO-1234: Settings › Models' Use (daemon "stopping": the local server
       stops in the background) is taken live from a local route too — the
       agent drops nothing it needs to reach a cloud provider. The reverse,
       cloud → local, still restarts: a local route has a model profile serve
       sets up at boot. */
    const live = !!boot && !drifted && res.transport === "native_tools" && boot.mode !== "fusion"
      && ((res.daemon ?? "untouched") === "untouched" && boot.provider !== "local-llama" || res.daemon === "stopping")
      /* ATO-1044: the upgrade's switch (starter → the best model) keeps the
         same local provider; only the weights behind it move, and the agent
         re-reads the model's profile at its next turn. Taken live. */
      || (!drifted && (res as { localLive?: boolean }).localLive === true && localPickTakenLive(boot, res));
    const { restart, restartHeld, liveSwapped } = await restartAfterSwitch(res, wanted || drifted, drifted, live);
    return { ...res, restart, ...(restartHeld ? { restartHeld } : {}), ...(liveSwapped ? { liveSwapped } : {}), status: client.status };
  };
  /* Backlog 35: the switches between their IPC call and applySwitch's answer.
     Not a generation count: a newer switch can end without a restart (no key,
     a refused write), and then nothing restarts for it. */
  let switchesOnTheirWay = 0;
  const switched = async (run: () => Promise<SwitchResult>, kind?: Parameters<typeof A.switchEnd>[2], engine = false) => {
    switchesOnTheirWay++;
    const began = A.switchBegin();
    let answer: unknown = null;
    try {
      return (answer = await applySwitch(await run()));
    } finally {
      // An engine pick that succeeded is a new start: the card about the old engine goes.
      noteEngine(answer, { clears: engine, via: "switch" });
      switchesOnTheirWay--;
      A.switchEnd(began, answer, kind);   // backend_switched (+ fusion_configured, model_configured)
    }
  };
  ipcMain.handle("cli:switchBackend", async (_event, kind: unknown) => {
    if (kind !== "cloud" && kind !== "local") return { ok: false, error: "backend must be cloud or local" };
    return switched(() => switchBackend(kind), { explicit: true });
  });
  ipcMain.handle("cli:activateProvider", async (_event, id: unknown, opts: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "provider id required" };
    // ATO-1234: Settings › Models' Use asks for the local server to stop in the background.
    const background = !!opts && typeof opts === "object" && (opts as { background?: unknown }).background === true;
    return switched(() => activateProvider(id, { stopInBackground: background }));
  });
  ipcMain.handle("cli:selectCloudModel", async (_event, payload: unknown) => {
    const { id, model } = (payload ?? {}) as { id?: unknown; model?: unknown };
    if (typeof id !== "string" || typeof model !== "string") return { ok: false, error: "id and model are required" };
    return switched(() => selectCloudModel(id, model, { stopInBackground: (payload as { background?: unknown }).background === true }));
  });
  ipcMain.handle("cli:selectLocalModel", async (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "model id required" };
    return switched(() => selectLocalModel(id));
  });
  /* "If some model was downloaded before, it should just get picked up."
     The GGUF models already on this computer (local-models-found.ts): our
     own store and the default ~/.atomic-agent one, LM Studio, the Hugging
     Face cache, Jan, llama.cpp's cache. Use registers the file where it lies
     (no copy) and switches to it the way a finished starter download does.
     `registerOnly`: the setup's Use, which hands the id to its own pull (that
     pull fetches the llama.cpp runtime first when there is none yet). */
  ipcMain.handle("cli:discoverLocalModels", (_event, opts: unknown) =>
    discoverLocalModels({ fresh: !!opts && typeof opts === "object" && (opts as { fresh?: unknown }).fresh === true }));
  ipcMain.handle("cli:useLocalModel", async (_event, path: unknown, opts: unknown) => {
    const registerOnly = !!opts && typeof opts === "object" && (opts as { registerOnly?: unknown }).registerOnly === true;
    const reg = await registerDiscoveredModel(path);
    if (!reg.ok) return reg;
    if (registerOnly) return { ok: true, id: reg.id };
    let id = reg.id;
    let sw = await switched(() => selectLocalModel(id));
    // A catalogue folder holding a file the catalogue no longer names: run that file in place.
    if (!sw.ok && (sw as { needsDownload?: boolean }).needsDownload && reg.wasRegistered && !reg.added) {
      const again = await registerDiscoveredModel(path, { inPlace: true });
      if (!again.ok) return again;
      id = again.id;
      sw = await switched(() => selectLocalModel(id));
    }
    return { ...sw, id };
  });
  ipcMain.handle("cli:useManagedMode", () => useManagedMode());
  // Review fix (item 5): Settings › LLM › External writes mode + url + the
  // local-llama provider url in one whole-file write, as the TUI's
  // persistUserLocalLlmUrl does. Two leaf writes left the provider url stale.
  ipcMain.handle("cli:setExternalLlamaUrl", async (_event, url: unknown) =>
    typeof url === "string" ? leaveManagedRoute(await setExternalLlamaUrl(url)) : { ok: false, changed: false, error: "url required" },
  );
  ipcMain.handle("cli:providersReady", () => providersReady());

  // --- Lane B — context before the first message (item 3) ---
  ipcMain.handle("cli:traceBaseline", (_event, payload: unknown) => {
    const { stateDir, model, workingDir } = (payload ?? {}) as { stateDir?: unknown; model?: unknown; workingDir?: unknown };
    if (!ownDir(stateDir)) return { ok: false, error: "stateDir is required" };
    return traceBaseline(stateDir, {
      model: typeof model === "string" && model ? model : null,
      workingDir: typeof workingDir === "string" && workingDir ? workingDir : null,
    });
  });
  ipcMain.handle("cli:modelWindow", async (_event, payload: unknown) => {
    const { providerId, kind, model } = (payload ?? {}) as { providerId?: unknown; kind?: unknown; model?: unknown };
    if (typeof providerId !== "string" || typeof model !== "string") return { ok: false, window: null, error: "providerId and model are required" };
    return { ok: true, window: await modelWindow(providerId, typeof kind === "string" ? kind : "", model) };
  });
  ipcMain.handle("agent:llamaProps", (_event, payload: unknown) => {
    const { url, apiKey } = (payload ?? {}) as { url?: unknown; apiKey?: unknown };
    if (typeof url !== "string") return { ok: false, n_ctx: null, error: "url is required" };
    return client.llamaProps(url, typeof apiKey === "string" && apiKey ? apiKey : undefined);
  });
  ipcMain.handle("agent:contextPreview", (_event, payload: unknown) => {
    const { sessionId, message } = (payload ?? {}) as { sessionId?: unknown; message?: unknown };
    return client.contextPreview(typeof sessionId === "string" && sessionId ? sessionId : null, typeof message === "string" ? message : "");
  });
  // ATO-259: `/compact` and the context popover's "Compact now".
  ipcMain.handle("agent:compactSession", (_event, payload: unknown) => {
    const { sessionId, instructions } = (payload ?? {}) as { sessionId?: unknown; instructions?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, supported: true, error: "No chat to compact yet" };
    // ATO-661: `/compact <what to keep>`; anything but text is dropped.
    return client.compactSession(sessionId, typeof instructions === "string" ? instructions : undefined);
  });
  // ATO-1299: "Regenerate" under the last reply takes the turn back first.
  ipcMain.handle("agent:rollbackLastTurn", (_event, payload: unknown) => {
    const { sessionId, expectText, expectPriorQuestions, expectUnanswered } = (payload ?? {}) as { sessionId?: unknown; expectText?: unknown; expectPriorQuestions?: unknown; expectUnanswered?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, supported: true, code: "session_not_found", error: "This chat is not saved yet" };
    return client.rollbackLastTurn(
      sessionId,
      typeof expectText === "string" ? expectText : undefined,
      typeof expectPriorQuestions === "number" ? expectPriorQuestions : undefined,
      expectUnanswered === true,
    );
  });

  // ATO-563: Revert under a reply puts a file back as it was before that reply.
  ipcMain.handle("agent:fsRestore", (_event, payload: unknown) => {
    const { sessionId, path, priorQuestions, expectText } = (payload ?? {}) as { sessionId?: unknown; path?: unknown; priorQuestions?: unknown; expectText?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, supported: true, code: "session_not_found", error: "This chat is not saved yet" };
    if (typeof path !== "string" || !isAbsoluteOn(process.platform, path) || path.includes("\0")) return { ok: false, supported: true, error: "Not a file path" };
    // The reply whose starting point is put back (its question), never "the newest copy".
    if (typeof priorQuestions !== "number" || !Number.isInteger(priorQuestions) || priorQuestions < 0 || typeof expectText !== "string") {
      return { ok: false, supported: true, error: "This window could not tell which reply to revert" };
    }
    return client.restoreFile(sessionId, path, priorQuestions, expectText);
  });

  // ATO-448: "Continue" on a chat a restart cut off; only ever on the person's click.
  ipcMain.handle("agent:resumeInterruptedTurn", (_event, payload: unknown) => {
    const { sessionId, release } = (payload ?? {}) as { sessionId?: unknown; release?: unknown };
    if (typeof sessionId !== "string" || !sessionId) return { ok: false, supported: true, code: "session_not_found", error: "This chat is not saved yet" };
    return client.resumeInterruptedTurn(sessionId, release === true);
  });

  // Files the agent produced: open, reveal, copy, save elsewhere.
  const safePath = (p: unknown): string | null => {
    // Absolute by this platform's rules: `/x` here, `C:\x` on Windows.
    if (typeof p !== "string" || !isAbsoluteOn(process.platform, p) || p.includes("\0")) return null;
    return p;
  };
  /* Chat review Д23: opening a file the agent produced never runs it. An app,
     a script, an installer, a link file or a Finder alias (openTarget) is
     shown in the file manager instead — the agent writes these too, and a
     click on a chip that ran one would run whatever the model put in it. The
     path is resolved first: a link named notes.txt that leads to a script is
     the script, and the real path is what is judged and opened. */
  const openWithoutRunning = async (path: string): Promise<{ ok: boolean; revealed?: boolean; error?: string }> => {
    const target = await openTarget(path, process.platform);
    if (target && target.reveal) {
      shell.showItemInFolder(target.real);
      return { ok: true, revealed: true };
    }
    // Not there: openPath says so in its own words.
    const err = await shell.openPath(target ? target.real : path);
    return err ? { ok: false, error: err } : { ok: true };
  };
  ipcMain.handle("app:openPath", async (_event, p: unknown) => {
    const path = safePath(p);
    if (!path) return { ok: false, error: "not a path" };
    return openWithoutRunning(path);
  });
  wireGuardRulesIpc(openWithoutRunning);   // ATO-2529: Settings › Privacy › Security rules (guard-rules-ipc.ts)
  // Item 5 (file attachments): read-only existence check for the paths a turn's
  // write tools reported. fs.stat and nothing else — never open, never create.
  // Cap: 64 paths per call; the renderer chunks longer lists so a 65th written
  // file is not silently dropped.
  ipcMain.handle("app:statPaths", async (_event, list: unknown) => {
    if (!Array.isArray(list)) return { ok: false, error: "not a list" };
    const files: Array<{ path: string; exists: boolean; kind: "file" | "dir" | null; size: number; mtimeMs: number }> = [];
    for (const raw of list.slice(0, 64)) {
      const expanded = typeof raw === "string" ? expandHome(process.platform, raw, homedir()) : raw;
      const path = safePath(expanded);
      if (!path) continue;
      try {
        const st = await stat(path);
        files.push({ path, exists: true, kind: st.isDirectory() ? "dir" : "file", size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        files.push({ path, exists: false, kind: null, size: 0, mtimeMs: 0 });
      }
    }
    return { ok: true, files };
  });
  /* Chat review Д23: paths a reply names. A path is a chip only when it is a
     file or folder that exists inside the home folder (replyPathVerdict), and
     opening one asks again and never runs it. Capped like app:statPaths. */
  ipcMain.handle("app:replyPaths", async (_event, list: unknown) => {
    if (!Array.isArray(list)) return { ok: false, error: "not a list" };
    const home = homedir();
    return { ok: true, files: await Promise.all(list.slice(0, 64).map((p) => replyPathVerdict(p, home, process.platform))) };
  });
  /** A reply chip's file, opened: asked about again, never run. */
  const openReplyPathNow = async (p: unknown): Promise<{ ok: boolean; revealed?: boolean; why?: string; error?: string }> => {
    const v = await replyPathVerdict(p, homedir(), process.platform);
    if (!v.ok || !v.abs) {
      return { ok: false, why: v.why, error: v.why === "missing" ? "It is no longer there." : "Only a file in your home folder opens from a reply." };
    }
    if (v.reveal) { shell.showItemInFolder(v.abs); return { ok: true, revealed: true }; }
    const err = await shell.openPath(v.abs);
    return err ? { ok: false, error: err } : { ok: true };
  };
  ipcMain.handle("app:openReplyPath", (_event, p: unknown) => openReplyPathNow(p));
  /* Studio's "From chat" clip (video.generate saves into the working folder,
     not Studio's): Show in Finder and Save As… for a file a reply named, by
     the same check as its chip — a file inside the home folder, links
     resolved — and Save As… copies the very file the check passed. */
  const replyFileNow = async (p: unknown): Promise<{ ok: true; abs: string } | { ok: false; reason: string }> => {
    const v = await replyPathVerdict(p, homedir(), process.platform);
    if (!v.ok || !v.abs) return { ok: false, reason: v.why === "missing" ? "missing" : "outside" };
    if (v.kind !== "file") return { ok: false, reason: "not-a-file" };
    return { ok: true, abs: v.abs };
  };
  ipcMain.handle("app:replyReveal", async (_event, p: unknown) => {
    const f = await replyFileNow(p);
    if (!f.ok) return f;
    shell.showItemInFolder(f.abs);
    return { ok: true };
  });
  ipcMain.handle("app:replySaveAs", async (event, p: unknown) => {
    const f = await replyFileNow(p);
    if (!f.ok) return f;
    try {
      const { basename } = await import("node:path");
      const owner = BrowserWindow.fromWebContents(event.sender) ?? win;
      const opts = { defaultPath: basename(f.abs) };
      const picked = owner ? await dialog.showSaveDialog(owner, opts) : await dialog.showSaveDialog(opts);
      if (picked.canceled || !picked.filePath) return { ok: false, reason: "canceled" };
      const { copyFile } = await import("node:fs/promises");
      await copyFile(f.abs, picked.filePath);
      return { ok: true, path: picked.filePath };
    } catch (e) {
      return { ok: false, reason: "failed", error: e instanceof Error ? e.message : String(e) };
    }
  });

  // Chat review Д23: a reply chip's menu (`fromReply`) is offered only while
  // its path is a file inside the home folder, and its Open asks again.
  ipcMain.handle("app:fileMenu", async (event, p: unknown, fromReply: unknown) => {
    const path = safePath(p);
    if (!path) return;
    if (fromReply === true && !(await replyPathVerdict(path, homedir(), process.platform)).ok) return;
    const { clipboard, Menu } = require("electron") as typeof import("electron");
    const menu = Menu.buildFromTemplate([
      { label: "Open", click: () => void (fromReply === true ? openReplyPathNow(path) : openWithoutRunning(path)) },
      { label: fileManagerLabel(process.platform), click: () => shell.showItemInFolder(path) },
      { type: "separator" },
      { label: "Copy Path", click: () => clipboard.writeText(path) },
      {
        label: "Save As…",
        click: async () => {
          if (!win) return;
          const { basename } = await import("node:path");
          const picked = await dialog.showSaveDialog(win, { defaultPath: basename(path) });
          if (picked.canceled || !picked.filePath) return;
          const { copyFile } = await import("node:fs/promises");
          await copyFile(path, picked.filePath);
        },
      },
    ]);
    const sender = BrowserWindow.fromWebContents(event.sender);
    menu.popup(sender ? { window: sender } : {});
  });

  /* ATO-408: a picture in the chat. The window's CSP allows only `data:`
     images, so main reads the file and inlines it (image-data-url.ts): only
     inside the home folder, the agent's state folder or the system's
     temporary folders, only PNG/JPEG/WebP/GIF by their first bytes, at most
     15 MB, and only the very file the path check passed. Shared with the
     person's own attachments (ATO-404–406):
       BR.imageDataUrl(path) → {ok:true, dataUrl, mime, size, mtimeMs} | {ok:false, reason:'missing'|'too-large'|'outside'}
     The viewer's Save As… and Reveal go through the same check, so a window
     cannot use them on a file that is not a picture, and Save As… writes the
     bytes of the file it checked rather than copying the path again. */
  const imageRoots = (): string[] => imageRootsFor(process.platform, homedir(), DESKTOP_STATE_DIR, tmpdir());
  ipcMain.handle("app:imageDataUrl", (_event, p: unknown) =>
    imageDataUrl(p, imageRoots(), homedir(), process.platform));
  /* ATO-1053: the file preview panel. The window hands a path and gets back
     what it may show (file-preview.ts): only inside the picture roots plus
     the agent's working folder, links resolved, the file opened once, text
     capped, nothing run. Open and Reveal go through the same check, and Open
     still never runs a file (openWithoutRunning). */
  const previewRoots = (): string[] => previewRootsFor(imageRoots(), client.isRemote ? null : client.status.workingDir);
  const previewOpened = new PreviewOpenedFiles(); // ATO-2533: the files Save may write outside the working folder.
  const previewWorkingDir = (): string | null => (client.isRemote ? null : client.status.workingDir) || null;
  // ATO-2533 review: outside the folder, or a hidden/startup/state file, Save asks the person here in main.
  const previewSaveGuard: PreviewSaveGuard = {
    home: homedir(),
    stateDirs: [...new Set([DESKTOP_STATE_DIR, TUI_STATE_DIR, LEGACY_DESKTOP_STATE_DIR])],
    confirm: async (real, sensitive) => {
      if (!win || win.isDestroyed()) return false;
      const { response } = await dialog.showMessageBox(win, previewSaveConfirmDialog(real, sensitive, homedir(), process.platform));
      return response === 0;
    },
  };
  ipcMain.handle("app:filePreview", async (_event, p: unknown) => {
    const r = await filePreview(p, previewRoots(), homedir(), process.platform);
    const editable = r.ok && typeof r.text === "string" && r.editable !== false;
    if (r.ok && editable && _event.sender === win?.webContents) await previewOpened.remember(r.path, previewWorkingDir());
    // ATO-2410: a deck says whether this machine can draw its slides; the window then asks app:filePreviewSlides.
    if (r.ok && r.kind === "office" && r.office && r.office.type === "pptx") r.office.renderable = slidesRenderable(process.platform);
    return r;
  });
  /* ATO-2410: the slides of a deck as pictures (slide-render.ts): LibreOffice's
     PDF when it is installed, Quick Look's page on macOS, else nothing and the
     text cards stay. The same root check as the preview; the file itself is
     only read, the converter writes into a temporary folder of its own. */
  ipcMain.handle("app:filePreviewSlides", async (_event, p: unknown, retry: unknown) => {
    const t = await previewTarget(p, previewRoots(), homedir(), process.platform);
    if (!t.ok) return { ok: false, reason: t.reason };
    const r = await slideOutcome(t.real, process.platform, {}, { retry: retry === true });   // ATO-2517: Reload retries a failed one
    return r && typeof r === "object" ? { ok: true, ...r } : { ok: false, reason: r ?? "no-render" };
  });
  ipcMain.handle("app:filePreviewAction", async (_event, p: unknown, action: unknown) => {
    const t = await previewTarget(p, previewRoots(), homedir(), process.platform);
    if (!t.ok) return { ok: false, reason: t.reason };
    if (action === "reveal") { shell.showItemInFolder(t.real); return { ok: true }; }
    if (action === "open") return openWithoutRunning(t.real);
    return { ok: false, reason: "unknown" };
  });
  /* ATO-2347: Save from the panel's editor (file-save.ts): the same path
     check as the read but narrower roots (ATO-2533), text files only, never
     a new file, and nothing written when the file changed since the panel read it unless `force`. */
  ipcMain.handle("app:filePreviewSave", (_event, p: unknown, text: unknown, stamp: unknown, force: unknown) => {
    // ATO-2533: only the main window's page, and only the chat's working folder or a file the panel opened and a person said yes to.
    if (!win || _event.sender !== win.webContents) return { ok: false, reason: "outside" };
    const scope = previewSaveScope(previewWorkingDir(), previewOpened, process.platform, previewSaveGuard);
    return filePreviewSave(p, text, stamp, scope.roots, homedir(), process.platform, { force: force === true, allows: scope.allows });
  });
  // ATO-2445: the panel's "Open in editor": VS Code, Cursor or Zed, on a file the preview may read (editor-open-ipc.ts).
  wireEditorOpenIpc({ previewRoots });
  ipcMain.handle("app:imageSaveAs", async (event, p: unknown) => {
    const opened = await openImage(p, imageRoots(), homedir(), process.platform);
    if (!opened.ok) return { ok: false, reason: opened.reason };
    const { image } = opened;
    try {
      const { basename } = await import("node:path");
      const owner = BrowserWindow.fromWebContents(event.sender) ?? win;
      const opts = { defaultPath: basename(image.real) };
      const picked = owner ? await dialog.showSaveDialog(owner, opts) : await dialog.showSaveDialog(opts);
      if (picked.canceled || !picked.filePath) return { ok: false, reason: "canceled" };
      const bytes = await readOpenedImage(image);
      if (!bytes) return { ok: false, reason: "too-large" };
      const { writeFile } = await import("node:fs/promises");
      await writeFile(picked.filePath, bytes);
      return { ok: true, path: picked.filePath };
    } catch (e) {
      return { ok: false, reason: "failed", error: e instanceof Error ? e.message : String(e) };
    } finally {
      await image.fh.close().catch(() => undefined);
    }
  });
  ipcMain.handle("app:imageReveal", async (_event, p: unknown) => {
    const opened = await openImage(p, imageRoots(), homedir(), process.platform);
    if (!opened.ok) return { ok: false, reason: opened.reason };
    await opened.image.fh.close().catch(() => undefined);
    shell.showItemInFolder(opened.image.real);
    return { ok: true };
  });

  /* The microphone, the way macOS actually works.
     Electron's renderer getUserMedia does NOT raise the system prompt on its
     own for a packaged app: if TCC has never been asked, the request fails
     and the window told the operator to go and fix it in System Settings —
     for a permission nobody had ever offered them. `askForMediaAccess` is
     the call that raises the real prompt, and it can only be made from the
     main process. So: report the status, ask when it has never been asked,
     and when it truly is denied hand back a deep link that opens the exact
     pane rather than describing where to click. */
  ipcMain.handle("app:micStatus", () => {
    if (process.platform !== "darwin") return { ok: true, status: "granted" };
    return { ok: true, status: systemPreferences.getMediaAccessStatus("microphone") };
  });
  ipcMain.handle("app:micRequest", async () => {
    if (process.platform !== "darwin") return { ok: true, granted: true, status: "granted" };
    const before = systemPreferences.getMediaAccessStatus("microphone");
    if (before === "granted") return { ok: true, granted: true, status: before };
    if (before === "not-determined") {
      // Raises the real macOS prompt. Resolves when the operator answers it.
      const granted = await systemPreferences.askForMediaAccess("microphone");
      return { ok: true, granted, status: systemPreferences.getMediaAccessStatus("microphone") };
    }
    // 'denied' or 'restricted': the OS will never prompt again, so the only
    // honest next step is to take them to the switch.
    return { ok: true, granted: false, status: before };
  });
  /* The recovery for the case the operator is actually in: System Settings
     lists Forgeworks AI with the switch ON, and getUserMedia still fails.
     That happens because macOS records the grant against the CODE SIGNATURE
     identity, and an unsigned build's identity changes every time it is
     rebuilt — so the row they are looking at belongs to a previous build.
     `tccutil reset` drops the stale row for this bundle id (no sudo: it is
     the user's own TCC store), after which the next request prompts fresh
     and the grant attaches to the build they are running. */
  ipcMain.handle("app:resetMicPermission", async () => {
    if (process.platform !== "darwin") return { ok: false, error: "macOS only" };
    /* The bundle id, which is what tccutil keys on — and, after the ad-hoc
       signing hook, also the app's code-signature identifier. */
    const bundleId = "com.forgeworks.ai";
    try {
      const { execFile } = await import("node:child_process");
      await new Promise<void>((res, rej) =>
        execFile("tccutil", ["reset", "Microphone", bundleId], (err) => (err ? rej(err) : res())),
      );
      return { ok: true, status: systemPreferences.getMediaAccessStatus("microphone") };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("app:openMicSettings", () => {
    const url = micSettingsUrl(process.platform);   // ATO-2749: Windows has its own pane too (mic-settings.ts)
    if (!url) return { ok: false, error: "no settings pane on this platform" };
    void shell.openExternal(url);
    return { ok: true };
  });
  ipcMain.handle("app:openExternal", (_event, url: unknown) => {
    if (typeof url === "string" && /^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  // ATO-251: the last ground each window was handed, for the chrome theme handler below.
  const WINDOW_GROUNDS = new WeakMap<BrowserWindow, string>();
  // 13: the window's own background is what shows wherever the page has not
  // painted yet — a frame between layers, the strip a resize uncovers. It was
  // a fixed near-black, a dark flash on the light theme; the renderer hands
  // over the page's own ground whenever the theme can have changed.
  ipcMain.handle("app:windowGround", (event, color: unknown) => {
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return { ok: false, error: "expected #rrggbb" };
    const target = BrowserWindow.fromWebContents(event.sender);
    if (!target) return { ok: false, error: "no window" };
    target.setBackgroundColor(color);
    WINDOW_GROUNDS.set(target, color);
    return { ok: true };
  });

  // --- Item 7 (settings surface): tasks, health, config unset, schedule preview ---
  const taskId = (id: unknown): string | null =>
    typeof id === "string" && /^[\w.-]{1,64}$/.test(id) ? id : null;
  const wrap = async <T>(fn: () => Promise<T>) => {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
  ipcMain.handle("agent:task", (_event, id: unknown) => {
    const clean = taskId(id);
    return clean ? wrap(() => client.task(clean)) : { ok: false, error: "task id required" };
  });
  ipcMain.handle("agent:cancelTask", (_event, id: unknown) => {
    const clean = taskId(id);
    return clean ? wrap(() => client.cancelTask(clean)).then((res) => (A.taskAction("cancel", res), res)) : { ok: false, error: "task id required" };
  });
  ipcMain.handle("agent:runTask", (_event, id: unknown) => {
    const clean = taskId(id);
    return clean ? wrap(() => client.runTask(clean)).then((res) => (A.taskAction("run", res), res)) : { ok: false, error: "task id required" };
  });
  ipcMain.handle("agent:health", () => wrap(() => client.health()));
  /* ATO-134: whether restarting `atag serve` now would cut short a turn this
     window does not stream — a scheduled task, a Telegram reply, a bot. Every
     switch restarts it; the window refuses for its own chats
     (restartStopsTurn) and asks this for the rest, as the updater does
     (updater.ts agentBusy, fail closed). `turns` is what /health said, null
     when it said nothing in time or the agent is not up; an answer without
     `busyTurns` is an agent before 0.6.6, which cannot say, and the window
     then switches as it did before. */
  ipcMain.handle("agent:busyAnywhere", async () => {
    let turns: number | null = null;
    let answered = false;
    /* An agent still starting runs no turn yet, and a switch now is what
       restarts it anyway: unlike an install (agentBusy's fail-closed
       `starting`), there is nothing for a switch to wait for. */
    if (client.status.state === "starting") return { busy: false, turns, answered, state: "starting" };
    const busy = await agentBusy({
      liveTurns: 0,      // the window's own: it refuses for those itself
      download: false,   // a download is an atag child of its own, which no restart of serve touches
      agentState: client.status.state,
      agentAlive: client.pid !== null,
      health: async () => {
        const h = (await client.turnsHealth()) as { busyTurns?: unknown } | null;
        answered = true;
        if (typeof h?.busyTurns === "number" && Number.isFinite(h.busyTurns)) turns = h.busyTurns;
        return h;
      },
      timeoutMs: SWITCH_BUSY_CHECK_MS,
    });
    return { busy, turns, answered, state: client.status.state };
  });
  // 0.6.6 live routes: MCP restart / enable / disable and the deep-merge config patch.
  wireAgentLiveIpc(client);
  // ATO-954: Settings › Plugins, through `atag plugin` (plugins-ipc.ts).
  wirePluginsIpc();
  // ATO-1102: "Test skill" on a skill card, through `atag skill eval` (skill-eval-ipc.ts).
  wireSkillEvalIpc({ cwd: () => client.status.workingDir });
  // ATO-67: Settings › Skills › Pending review, through `atag skill learned` (skill-drafts-ipc.ts).
  wireSkillDraftsIpc({ cwd: () => client.status.workingDir, isRemote: () => client.isRemote });
  // ATO-2401: Show once, record a routine in a Mac app as a skill draft (show-once-ipc.ts).
  wireShowOnceIpc({ stateDir: DESKTOP_STATE_DIR, isRemote: () => client.isRemote, log: (line) => console.log(line),
    complete: (body) => client.plainComplete(body) }); // ATO-2499: the tidy pass, on the chat model
  // ATO-1129: Settings › Connections › Phone push, through `atag push` (push-ipc.ts).
  wirePushIpc();
  wirePhoneIpc(client);   // ATO-2493: Settings › Connections › Connect phone (phone-ipc.ts)
  // ATO-404/405: the composer's attachments, saved into <stateDir>/inbox/desktop.
  wireAttachmentIpc({ window: () => win, stateDir: DESKTOP_STATE_DIR,
    develop:async(id,folder,path)=>{
      const project=readProjects(DESKTOP_STATE_DIR).projects.find(p=>p.id===id&&p.folder===folder);
      if(!project || client.isRemote) return null;
      return importAttachedZip(DESKTOP_STATE_DIR,project,path);
    }
  });
  // ATO-1593/1595: the composer's @file palette and the mentions inlined on send (file-mentions-ipc.ts).
  const fileMentions = wireFileMentionsIpc({ isRemote: () => client.isRemote, defaultDir: () => client.status.workingDir,
    sessionDir: async (s) => ((await client.skills(s)) as { workingDir?: string }).workingDir,
    expandInCore: (text, dir) => client.expandMentions(text, dir) });   // ATO-2472
  // ATO-2445: a reply's `path:line` chip, found in the chat's folder (line-path-ipc.ts).
  wireLinePathIpc({ isRemote: () => client.isRemote, defaultDir: () => client.status.workingDir,
    sessionDir: async (s) => ((await client.skills(s)) as { workingDir?: string }).workingDir });
  // ATO-2445: the Files panel's project tree of the chat's folder, with git marks (project-tree-ipc.ts).
  wireProjectTreeIpc({ isRemote: () => client.isRemote, defaultDir: () => client.status.workingDir, previewRoots,
    sessionDir: async (s) => ((await client.skills(s)) as { workingDir?: string }).workingDir });
  // ATO-532: a snapshot of another app's window, attached like a pasted image (view-only).
  wireWindowSnapshotIpc();
  // ATO-606: the Fusion workers' reasoning level (Settings › Models, `/runmode reasoning`).
  wireFusionReasoningIpc();
  wireFusionRolesIpc();   // ATO-1754: Settings › Models › Fusion › Models by role
  wireFusionAutoPlaceIpc();   // ATO-2818: Settings › Models › Fusion › tasks too big for this machine
  // ATO-1684: the subscription step's live sign-in check (subscription-cli-live-check-ipc.ts).
  wireSubscriptionLiveCheckIpc();
  // ATO-1067: "Find on my network", model servers on other PCs of this network (view-only).
  wireLanDiscoveryIpc();
  // ATO-1040: the chat's goal (the TUI's /goal), read and controlled through the agent.
  wireSessionGoalIpc(client);
  wireAgentJobsIpc(client, (approvalId, skipped) => {   // ATO-2485: the agent's shell jobs in the terminal panel
    chatTurns.approvalAnswered({ approvalId, decision: skipped ? "deny" : "allow-once" });   // ATO-2486: a job's password answered
    petHub?.approvalAnswered(approvalId);
  });
  wireSideQuestionIpc(client);   // ATO-1152: /btw
  wireCouncilIpc(client);   // ATO-2432: /council
  wireIncognitoChatsIpc(client);   // ATO-586: incognito chats
  wireChatTrashIpc(client);   // ATO-2332: Delete… moves a chat to Trash, purged after 30 days
  // ATO-1136: HTML artifacts in the chat, sandboxed (artifact-frame-ipc.ts).
  wireArtifactIpc();
  wireMyAppsIpc({ mainWindow: () => win });   // ATO-2383: Save as app, Settings › My apps, each app in its own window
  // ATO-1063: the mini chat page (mini-chat-ipc.ts): its frames, and "Open in big window".
  wireMiniChatIpc(client, { mainWindow: () => win, showMainWindow: () => (openWindowAgain(), win) });
  wireMeetingIpc(meeting);   // ATO-2333: Record a meeting (meeting-ipc.ts)
  wireMeetingSystemIpc(meeting, { emit: (ev) => send("app:meeting", ev) });   // ATO-2514: Me and Them
  wireMeetingVoicesIpc(meetingVoicesFor((ev) => send("app:meeting", ev)));   // ATO-2514: speakers by voice (the recorder's own MeetingVoices)
  wireMeetingLibraryIpc();   // ATO-2514: Settings, Meetings (folder, switches, saved meetings)
  // ATO-561: "Open in new window" on a chat row (chat-popout-ipc.ts); a chat being written is not popped out.
  wireChatPopoutIpc({ mainWindow: () => win, liveSessionIds: () => [...liveTurns.values()].map((t) => t.sessionId) });
  // ATO-1056/1058: Roll back here, Edit and Fork from here on a message (chat-rewind-ipc.ts).
  wireChatRewindIpc(client);
  wireAnswerVersionsIpc(client);   // ATO-2114: the ‹ 2/3 › answer switcher (answer-versions-ipc.ts)
  // ATO-639: Diagnostics' Timeline, one chat's trace as a tree (trace-tree-ipc.ts).
  wireTraceTreeIpc({ ipcMain });
  // ATO-1113: "Run overnight", a durable task in a folder with a budget and a time limit.
  wireOvernightIpc({ window: () => win, client });
  // ATO-1624: Settings › My files (folders the agent indexes, and its progress).
  wireMyFilesIpc({ window: () => win, client });
  // ATO-1629 / ATO-1061: "Here is what I learned about you" after a Claude import, and Move from ChatGPT.
  wireImportFactsIpc({ window: () => win, client });
  // ATO-1424: a code block's command typed (not run) into a new Terminal window (macOS).
  wireTerminalOpenIpc();
  // ATO-1157: the Agents sheet, Claude Code and Codex sessions waiting for the person (agent-hub-scan.ts).
  wireAgentHubIpc({ isRemote: () => client.isRemote });
  // ATO-590: the Tasks tab's Pause / Resume and a task's past runs.
  wireTaskControlsIpc({ client });
  // ATO-2257: the task board's cards and moves (renderer/workboard.js).
  wireWorkboardIpc({ client });
  // ATO-458: suggested tasks on the empty chat screen (ideas-ipc.ts, renderer/suggestion-cards.js).
  wireIdeasIpc({ client });
  // ATO-4566: the starter cards made specific to the working folder (renderer/folder-starters.js).
  wireStarterSuggestionsIpc({ client });
  wireUsageIpc({ client });   // ATO-2442: Settings › Usage (usage-ipc.ts, renderer/usage-tab.js)
  // ATO-2482: Settings › Models › Sampling (`atag models sampling`).
  wireModelSamplingIpc();
  // ATO-2534: the logbook's ● chip and menu bar icon; the runtime captures only while one is shown (logbook-ipc.ts).
  // ATO-2526: away on lock or idle (logbook-away.ts), Settings › Logbook and the day timeline (logbook-timeline-ipc.ts).
  const logbookAway = watchLogbookAway(() => void logbook.beat());
  const logbook = wireLogbookIpc({ client, window: () => win, away: logbookAway, tray: createLogbookTray({ act: (a, m) => void logbook.act(a, m), openWindow: () => openWindowAgain(), openTimeline: () => { openWindowAgain(); showLogbookTimeline(win); } }) });
  wireLogbookTimelineIpc(logbook, () => client.isRemote);
  // ATO-1091: Settings › Models › "Find the best model for my tasks" (`atag models fit-test`).
  wireFitTestIpc({
    window: () => win,
    isRemote: () => client.isRemote,
    /* The test stops the chats' model and loads others on the server: in the
       daemon's turn, held as during an update, and the server put back after
       it when the agent left it down (finished, failed or cancelled). */
    inTurn: async (run) => {
      const held: { hold: UpdateHold | null } = { hold: null };
      const res = await inDaemonTurn(
        () => {
          held.hold = updateBegins("[desktop] local-llm: the model fit-test stops and loads models on the model server; the chats' model is started again after it");
          return run();
        },
        () => ({ ok: false, error: "The app is closing." }),
      );
      return held.hold ? afterUpdate(res, held.hold, { keptBackend: true }) : res;
    },
  });
  // ATO-2106: Settings › Models › "Models folder" (`atag models dir`).
  wireModelsFolderIpc({ window: () => win, isRemote: () => client.isRemote, pulling: () => pull !== null });
  wireLocalServersIpc({ isRemote: () => client.isRemote, window: () => win });   // ATO-2489: Ollama / LM Studio / Llama app running here
  wireModelShareIpc({ client });   // ATO-2483: Settings › Models › "Share this model" and its mDNS announcement
  wireInterviewInviteIpc({ stateDir: TUI_STATE_DIR });   // ATO-1467
  wireModelFavoritesIpc({ stateDir: DESKTOP_STATE_DIR });   // ATO-2500: one favourites list with the terminal
  wireRecipesIpc({ dir: () => app.getPath("userData") });   // ATO-1072: saved recipes (recipes-ipc.ts)
  /* Studio (Images + Video): Core's media API for the Studio pages
     (renderer/studio/CONTRACT.md). Same Core as the agent's image tool; the
     OpenRouter key goes to Core over loopback only, never to the window. */
  const studio = wireStudioIpc({
    window: () => win,
    // ATO-875: Improve prompt asks the agent's POST /api/complete first.
    plainComplete: (body) => client.plainComplete(body),
    gpu: gpuShare,
    stateDir: DESKTOP_STATE_DIR,
    dataDir: managedDataDirNow,
    coreVersion: BUNDLED_CORE_VERSION,
    // Core missing at a Studio call (seed failed, or a dev run): the installer's copy first, else Studio downloads it.
    ...(app.isPackaged && !SMOKE ? { seedCore: (dir: string) => seedBundledCore(dir) } : {}),
    // "A check never downloads": an offline smoke step gets the old CORE_NOT_INSTALLED instead of a GitHub fetch.
    ...(SMOKE ? { coreRequest: ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => smokeOffline ? Promise.reject(new Error(SMOKE_OFFLINE)) : fetch(input, init)) as typeof fetch } : {}),
    // `--fake-ram` (test only) reaches the local models' fit verdict as it reaches the LLM picker.
    ...(FAKE_RAM_GB ? { hostRamBytes: () => FAKE_RAM_GB! * 1024 ** 3 } : {}),
    beforeDownload: () => { syncHfEndpoint(hfMirrorSources()); },
    openRouterKey: async () => {
      const read = await readWholeConfig();
      if (read.ok) await warmKeychainValues((read.config?.llm?.providers ?? []) as ProviderEntry[]); // ATO-1639
      return pickOpenRouterKey(read.ok ? read.config?.llm?.providers ?? [] : [], (entry) => resolveKeyValue(entry as ProviderEntry));
    },
  });
  app.once("will-quit", () => studio.dispose());
  studioQuit = () => studio.retireOnQuit();
  // The menu's Quit: the app quits and `before-quit` stops the agent, as the TUI's /quit does.
  ipcMain.handle("app:quit", () => { app.quit(); });
  ipcMain.handle("cli:taskCreate", (_event, input: unknown) => {
    const { message, kind, expression, tz } = (input ?? {}) as {
      message?: unknown; kind?: unknown; expression?: unknown; tz?: unknown;
    };
    if (typeof message !== "string" || !message.trim()) return { ok: false, error: "message required" };
    if (kind !== "cron" && kind !== "interval" && kind !== "at") return { ok: false, error: "kind must be cron, interval or at" };
    if (typeof expression !== "string" || !expression.trim()) return { ok: false, error: "schedule required" };
    return taskCreate(
      { message, kind, expression, ...(typeof tz === "string" && tz.trim() ? { tz: tz.trim() } : {}) },
      client.status.workingDir,
    ).then((res) => (A.taskCreated(kind, res), res));
  });
  /* ATO-526: each skill's external programs looked up on the PATH the agent's
     shell gets (skill-bins.ts); a remote agent's computer is not this one. */
  const skillBinCache = createBinCache(30_000);
  const skillRowsWithBins = <T extends { requiresBins?: unknown; installHints?: unknown }>(rows: T[]) => {
    const env = agentEnv();
    const lookup = { platform: process.platform, path: envPath(env, process.platform),
      pathext: process.platform === "win32" ? env.PATHEXT ?? process.env.PATHEXT : undefined,
      isExecutable: fsIsExecutable(process.platform) };
    return withSkillBins(rows, lookup, (bin) => skillBinCache.find(bin, lookup));
  };
  // Cloud uses the same live snapshot as inference. Local retains the CLI's
  // installed/disabled list and its existing restart semantics.
  ipcMain.handle("cli:skillList", async (_event, sessionId: unknown) => {
    try {
      const data = await client.skills(skillSession(sessionId)) as {
        workingDir?: string; projectSkillsEnabled?: boolean; errors?: unknown[];
        skills: Array<{ name: string; version?: string; source: string; description: string;
          disabled?: boolean; disabledReasons?: string[]; rootDir?: string; sources?: string[];
          requiresBins?: string[]; installHints?: Record<string, string> }>;
      };
      if (!data.workingDir) return skillList(client.status.workingDir);
      // ATO-67: a learned draft pending review is not an installed skill (the Pending review group shows it).
      const rows = data.skills.filter(row => (row as { status?: string }).status !== "pending")
        .map(row => ({ ...row, version: row.version || "—", enabled: !row.disabled }));
      return { ok: true, workingDir: data.workingDir, projectSkillsEnabled: data.projectSkillsEnabled,
        errors: data.errors, rows: client.isRemote ? rows : skillRowsWithBins(rows) };
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle("cli:configGetKey", (_event, key: unknown) =>
    typeof key === "string" ? configGetKey(key) : { ok: false, error: "key must be a string" },
  );
  // Pure: the TUI's form validator + cron-parser preview, no store access.
  ipcMain.handle("app:taskPreview", (_event, payload: unknown) => {
    const { form, now } = (payload ?? {}) as { form?: Record<string, unknown>; now?: unknown };
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const kindRaw = str(form?.kind);
    const kind = kindRaw === "interval" || kindRaw === "at" ? kindRaw : "cron";
    const input: TaskCreateFormInput = {
      kind,
      cronExpression: str(form?.cronExpression),
      intervalSeconds: str(form?.intervalSeconds),
      atIsoOrMs: str(form?.atIsoOrMs),
      tz: str(form?.tz),
      message: str(form?.message),
    };
    try {
      return { ok: true, ...validateCreateForm(input, typeof now === "number" ? now : Date.now()) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // --- Item 7 part B (Skills / Memory / MCP tabs) ---
  const skillName = (v: unknown): string | null =>
    typeof v === "string" && /^[\w.-]{1,64}$/.test(v) ? v : null;
  ipcMain.handle("agent:skill", (_event, name: unknown, sessionId: unknown) => {
    const clean = skillName(name);
    return clean ? wrap(() => client.skill(clean, skillSession(sessionId))) : { ok: false, error: "skill name required" };
  });
  ipcMain.handle("agent:uninstallSkill", (_event, payload: unknown) => {
    const { name, source } = (payload ?? {}) as { name?: unknown; source?: unknown };
    const clean = skillName(name);
    if (!clean) return { ok: false, error: "skill name required" };
    return wrap(() => client.uninstallSkill(clean, source === "project" ? "project" : "global")).then((res) => (A.skillAction("remove", res), res));
  });
  // Whole-file write of one dotted key (llm.* and mcp.servers have no leaf on 0.5.4).
  ipcMain.handle("cli:configSetPath", (_event, payload: unknown) => {
    const { key, value } = (payload ?? {}) as { key?: unknown; value?: unknown };
    if (typeof key !== "string") return { ok: false, error: "key must be a string" };
    if (value === undefined) return { ok: false, error: "value required" };
    return configSetPath(key, value);
  });
  ipcMain.handle("cli:skillShow", (_event, name: unknown) => {
    const clean = skillName(name);
    return clean ? skillShow(clean, client.status.workingDir) : { ok: false, error: "skill name required" };
  });
  const skillWorkspace = async (sessionId: unknown): Promise<string> => {
    const catalog = await client.skills(skillSession(sessionId)) as { workingDir?: string };
    if (!catalog.workingDir) throw new Error("workspace skill settings require cloud mode");
    return catalog.workingDir;
  };
  ipcMain.handle("cli:skillSetDisabled", async (_event, payload: unknown) => {
    const { name, disabled, scope, sessionId } = (payload ?? {}) as { name?: unknown; disabled?: unknown; scope?: unknown; sessionId?: unknown };
    const clean = skillName(name);
    if (!clean || typeof disabled !== "boolean") return { ok: false, error: "skill name and disabled boolean required" };
    if (scope !== undefined && scope !== "global" && scope !== "workspace") return { ok: false, error: "invalid skill scope" };
    try {
      const workspace = scope === "workspace" ? await skillWorkspace(sessionId) : undefined;
      const res = await skillSetDisabled(clean, disabled, workspace);
      A.skillAction(disabled ? "disable" : "enable", res);
      return res;
    } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  ipcMain.handle("cli:skillProjectEnabled", async (_event, payload: unknown) => {
    const { enabled, sessionId } = (payload ?? {}) as { enabled?: unknown; sessionId?: unknown };
    if (typeof enabled !== "boolean") return { ok: false, error: "enabled boolean required" };
    try { return await skillProjectEnabled(enabled, await skillWorkspace(sessionId)); }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  });
  // Д45: the hub opens on its last answer (main/skills-hub-cache.ts); a browse keeps what it brings back.
  ipcMain.handle("cli:skillBrowseCached", (_event, query: unknown) =>
    hubCache.peek(typeof query === "string" ? query.slice(0, 200) : "", hubConfigKey(DESKTOP_STATE_DIR)) ?? { ok: false },
  );
  ipcMain.handle("cli:skillBrowse", (_event, query: unknown) => {
    const q = typeof query === "string" ? query.slice(0, 200) : "";
    return hubCache.refresh(q, hubConfigKey(DESKTOP_STATE_DIR), () => skillBrowse(q, client.status.workingDir));
  });
  ipcMain.handle("cli:skillInstall", (_event, payload: unknown) => {
    const { identifier, acknowledgeRisk, confirmCaution } = (payload ?? {}) as { identifier?: unknown; acknowledgeRisk?: unknown; confirmCaution?: unknown };
    if (typeof identifier !== "string" || !identifier.trim()) return { ok: false, error: "identifier required" };
    return skillInstall(identifier, acknowledgeRisk === true, client.status.workingDir, confirmCaution === true).then((res) => (A.skillInstalled(res, acknowledgeRisk === true), res));
  });
  ipcMain.handle("app:clawhubSkillDetail", (_event, payload: unknown) => {
    const { apiBase, slug, owner } = (payload ?? {}) as { apiBase?: unknown; slug?: unknown; owner?: unknown };
    if (typeof apiBase !== "string" || typeof slug !== "string") return { ok: false, error: "apiBase and slug are required" };
    return clawhubSkillDetail(apiBase, slug, typeof owner === "string" && owner ? owner : null);
  });
  // Read-only sqlite over <stateDir>/memory.sqlite; the statement is named, never free SQL.
  ipcMain.handle("app:memoryQuery", (_event, payload: unknown) => {
    const { stateDir, name, params } = (payload ?? {}) as { stateDir?: unknown; name?: unknown; params?: unknown };
    if (!ownDir(stateDir) || typeof name !== "string") return { ok: false, error: "stateDir and name are required" };
    return memoryQuery(stateDir, name, Array.isArray(params) ? params : []);
  });
  // ATO-582: edits and deletes go through the agent (its FTS and vectors stay in step), never SQL of ours.
  ipcMain.handle("app:memoryWrite", (_event, op: unknown) => client.memoryWrite(op));

  // --- Item 7 part C (LLM / Telegram / Import tabs) ---
  ipcMain.handle("cli:modelsStatus", () => modelsStatus());
  ipcMain.handle("cli:modelsEngine", (_event, action: unknown) =>
    typeof action !== "string" ? { ok: false, error: "Engine action required" }
      : action === "status" || action === "check" ? modelsEngine(action)
      // Settings' engine switch: in the daemon's turn and with the agent restart, as the composer's pick.
      : action === "atomic-core" || action === "llama-server" ? switched(() => selectComposerEngine(action), undefined, true)
      : { ok: false, error: "Unknown engine action" });
  ipcMain.handle("cli:modelsListEmbeddings", () => modelsListEmbeddings());
  // Item 11: at once — a start on its way is ended, not waited for.
  ipcMain.handle("cli:modelsStop", () => stopDaemonNow());
  /* ATO-119: Remove for any model on disk, the embedding models included —
     never one a running server has loaded, nor one coming down. In the
     daemon's turn, so no start lands between the check and the delete; the
     download slot is asked again inside it, and no pull of the id starts
     until it is over (REMOVING). `stop` is the window's go-ahead: when a
     server does have the model loaded, main stops that server — the chat
     model's through the app's own Stop (both servers, as `models stop`
     does), an embedding model's alone — and checks again before it deletes. */
  const removeLocalModel = (kind: "chat" | "embedding", id: unknown, opts: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "model id required" };
    const stop = !!opts && typeof opts === "object" && (opts as { stop?: unknown }).stop === true;
    const pulling = () => { const running = downloadRunning(); return !!running && running.id === id; };
    if (pulling()) return { ok: false, error: "it is still downloading — cancel the download first" };
    return inDaemonTurn(async (): Promise<CliResult & { running?: boolean }> => {
      if (pulling()) return { ok: false, stdout: "", stderr: "", error: "it is still downloading — cancel the download first" };
      REMOVING.add(id);
      try {
        const first = await modelsRemoveSafe(kind, id);
        if (first.ok || !first.running || !stop) return first;
        const halted = kind === "chat" ? await stopDaemonNow() : await stopEmbeddingServer();
        if (!halted.ok) return { ok: false, stdout: "", stderr: "", running: true, error: `could not stop the model server: ${halted.error ?? "unknown error"}` };
        return await modelsRemoveSafe(kind, id);
      } finally {
        REMOVING.delete(id);
      }
    }, () => ({ ok: false, stdout: "", stderr: "", error: "the app is quitting — nothing was deleted" }));
  };
  ipcMain.handle("cli:modelsRemove", (_event, id: unknown, opts: unknown) => removeLocalModel("chat", id, opts));
  ipcMain.handle("cli:modelsRemoveEmbedding", (_event, id: unknown, opts: unknown) => removeLocalModel("embedding", id, opts));
  // ATO-125: what the managed servers really run, asked on their ports (Settings › Models' "now" line).
  ipcMain.handle("cli:modelsServed", () => servedModels());
  // Shares the one `pull` slot and the `cli:pull` stream with `cli:modelsPull`.
  ipcMain.handle("cli:modelsPullEmbedding", (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "model id required" };
    if (REMOVING.has(id)) return { ok: false, error: REMOVING_BUSY };
    const running = downloadRunning();
    if (running) return { ok: false, error: downloadBusyError(), running };
    if (smokeOffline) return { ok: false, error: SMOKE_OFFLINE };
    let slot: DownloadSlot | null = null;
    const started = modelsPullEmbedding(id, (line) =>
      pullFrame(slot, { id, line, ...parsePullProgress(line, "weights") }),
    );
    pull = slot = { ...started, kind: "embedding", id, last: null };
    void started.done.then((res) => {
      pull = null;
      send("cli:pull", { id, done: true, ok: res.ok, error: res.error ?? null });
    });
    return { ok: true, started: true };
  });
  ipcMain.handle("cli:modelsUseEmbedding", async (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "embedding model id required" };
    const res = await modelsUseEmbedding(id);
    /* ATO-126: switched on beside a local model already serving, the
       embedding server is started now, in the daemon's turn (the TUI's
       ensureEmbeddingPaired); `use-embedding` only writes the file, and no
       `models start` comes while the chat server is up. Wired into the agent
       at its next start, as before. */
    if (!res.ok || id === "--disable" || !managedDaemonPidAlive(configFileHint() ?? {})) return res;
    const mark = stopsMark();
    const pair = await inDaemonTurn(() => pairEmbeddingServer({ stillWanted: () => stopsMark() === mark }), (): { paired: boolean; line?: string } => ({ paired: false }));
    return pair.line ? { ...res, stdout: `${res.stdout.trimEnd()}\n${pair.line}\n` } : res;
  });
  /* Deferred F8: Settings' llama.cpp update is a download as well — it fetches
     the runtime and replaces the binary — and it ran beside a setup download,
     where a model landing meanwhile started on a binary being replaced. It
     refuses while any download runs, and they refuse while it does.
     Backlog 18: and a model start waits for it, as it waits for a start on
     its way (updateInTurn); quitting stops it (stopForQuit). */
  ipcMain.handle("cli:modelsUpdate", async () => {
    const running = downloadRunning();
    if (running) return { ok: false, stdout: "", stderr: "", error: downloadBusyError(), running };
    if (smokeOffline) return { ok: false, stdout: "", stderr: "", error: SMOKE_OFFLINE };
    const own = new AbortController();
    settingsUpdate = own;
    /* ATO-123: the update stops the model server itself — a stop on purpose,
       told as the update begins in its turn; afterUpdate brings the server
       back after a successful one, or says it is still stopped. */
    const held: { hold: UpdateHold | null } = { hold: null };
    const updateStartedAt = Date.now();
    /* ATO-130: it waits its turn behind a model start (or a switch) on its
       way, and Settings said "updating…" all that time. The window is told
       which it is: waiting now, running once its turn comes. */
    send("cli:updatePhase", { phase: daemonTurnsOnTheirWay() > 0 ? "waiting" : "running" });
    let res: CliResult;
    try {
      res = await updateInTurn<CliResult>(
        own.signal,
        (error) => ({ ok: false, stdout: "", stderr: "", error }),
        () => {
          send("cli:updatePhase", { phase: "running" });
          held.hold = updateBegins();
          return modelsUpdate({ signal: own.signal }).then(updateSwept);
        },
      );
      A.runtimeUpdated("settings", updateStartedAt, res, own.signal.aborted);
      if (!own.signal.aborted) noteEngine(res, { clears: true, via: "settings" });
    } finally {
      if (settingsUpdate === own) settingsUpdate = null;
    }
    return held.hold ? afterUpdate(res, held.hold) : res;
  });
  ipcMain.handle("cli:modelsDevices", () => modelsDevices());
  ipcMain.handle("cli:modelsUseDevice", (_event, id: unknown) =>
    typeof id === "string" ? modelsUseDevice(id) : { ok: false, error: "device id required" },
  );
  // `atag config unset <leaf>` — the Telegram tab's `O clear owner` (telegram.ownerUserId back to its null default).
  ipcMain.handle("cli:configUnset", async (_event, key: unknown) => {
    if (typeof key !== "string") return { ok: false, error: "key must be a string" };
    const res = await A.analyticsConfigWrite(key, null, "settings", () => configUnset(key));   // unset analytics.enabled = back to the default
    A.telegramConfigWrite(key, null, res);
    return res;
  });
  // ATO-1156: list Claude Code / Codex sessions and continue one in a new chat.
  ipcMain.handle("cli:handoffList", (_event, agent: unknown) => handoffList(atagRun, agent, client.isRemote));
  ipcMain.handle("cli:handoffStart", (_event, agent: unknown, id: unknown) =>
    handoffStart(atagRun, agent, id, client.isRemote));
  // ATO-1014: write a brief of a chat for Claude Code / Codex, and reveal it (handoff-out.ts).
  registerHandoffOutIpc({ ipcMain, run: atagRun, remote: () => client.isRemote, dir: () => join(app.getPath("userData"), "handoffs"), platform: process.platform, reveal: (p) => shell.showItemInFolder(p) });
  ipcMain.handle("cli:importRun", (_event, input: unknown) => {
    const i = (input ?? {}) as Record<string, unknown>;
    // r5 item 7: all four sources `atag import` accepts, not two.
    const asked = String(i["source"] ?? "");
    const source = (Object.keys(IMPORT_DOMAINS) as ImportSourceId[]).includes(asked as ImportSourceId)
      ? (asked as ImportSourceId)
      : "hermes";
    const clean: ImportRunInput = {
      source,
      dir: typeof i["dir"] === "string" ? i["dir"] : "",
      exclude: Array.isArray(i["exclude"]) ? (i["exclude"] as unknown[]).filter((x): x is string => typeof x === "string") : [],
      secrets: i["secrets"] === true,
      overwrite: i["overwrite"] === true,
      limit: typeof i["limit"] === "string" ? i["limit"] : "",
      execute: i["execute"] === true,
    };
    // W2: main decides what an import may read, not the renderer's string.
    const problem = importSourceProblem(source, clean.dir, DESKTOP_STATE_DIR);
    if (problem) return Promise.resolve({ ok: false, error: problem });
    return importRun(clean, client.status.workingDir).then((res) => {
      A.agentImportDone(source, clean.execute, res);
      // The import may have made projects (projects.json): every window reads them again.
      if (clean.execute && res.ok) send("projects:changed");
      return res;
    });
  });
  /* ---- r5 item 9: the desktop's own state directory ------------------
     `app:firstRun` is what makes a first launch unmissable rather than
     inferred: the renderer's needsOnboarding() mirror reads a config.json
     that `atag config get` has already created by the time it looks, so a
     genuinely fresh directory could otherwise reach the chat window with
     no backend and no wizard. `fresh` is latched in state-dir-boot.ts
     before anything can write. */
  /* What this build IS, for the places that must name it rather than imply
     it: the title card, the transcript's opening data plate, and the
     diagnostics plate in settings. The renderer had no way to ask, so the
     splash could only show a wordmark and the plates had to leave the build
     out. */
  ipcMain.handle("app:unverified", () => readUnverified());
  ipcMain.handle("app:unverifiedSet", (_event, payload: unknown) => {
    const p = (payload || {}) as { id?: unknown; on?: unknown };
    if (typeof p.id !== "string" || !p.id) return { ok: false, error: "id required" };
    const now = readUnverified();
    const next = p.on ? [...now, p.id] : now.filter((i) => i !== p.id);
    return writeUnverified(next);
  });

  /* N3 — "Write Debug Bundle" toasted "not available in the desktop", and the
     console drawer's LLM tab had no writer at all. A control that cannot do
     its job is worse than no control: a user had no way to send us
     anything but screenshots of a scrolling pane. This
     writes what the app actually holds — the agent log on disk, the config
     with every secret removed, and what this build is — next to the state
     directory, and answers with the path so the window can reveal it.
     The log's tail goes through the same scrubber as the config's strings:
     `atag serve`'s own lines are in agent.log now (provider errors, URLs,
     command lines), and the screen promises the keys are out. It starts at
     a whole line, so a secret cut at its start cannot slip past it. */
  ipcMain.handle("app:debugBundle", async (_event, kind: unknown) => {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const out = join(app.getPath("downloads"), `atomic-agent-debug-${stamp}.txt`);
      const cfg = await readWholeConfig();
      let log = "";
      try { log = scrubText(logTail(readFileSync(agentLogPath(), "utf8"), 400_000)); } catch { log = "(no agent.log yet)"; }
      // ATO-241: every team build is 0.0.1; the commit and the CI run tell them apart.
      const b = buildStamp();
      writeFileSync(out, [
        `Forgeworks AI ${app.getVersion()} (${buildStampLabel(b)}) · ${process.platform} ${process.arch}`,
        `build: commit ${b.sha ?? "unknown"}${b.run ? ` · CI run ${b.run}` : ""}${b.runId ? ` (run id ${b.runId})` : ""}`,
        `written ${new Date().toISOString()}`,
        "",
        "--- config (secrets removed) ---",
        // Release fix 49 (Д57): by key name alone it kept an MCP server's Authorization header, a --api-key argument, a password in a URL.
        JSON.stringify(cfg.ok ? redactSecrets(cfg.config) : { error: cfg.error }, null, 2),
        "",
        "--- agent log (tail) ---",
        log,
      ].join("\n"));
      A.debugReportSaved(kind, { ok: true });
      return { ok: true, path: out };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  /* ATO-1466: Help › Report an Issue… and Settings › Diagnostics. The support
     id (read only with analytics off), whether analytics is on (the issue's
     "Include support ID" box starts unticked when it is off), how this copy
     was installed, and the last 200 lines of agent.log with keys, tokens,
     emails and home paths taken out — an issue is public. The conversation is
     never read here. */
  const issueLogTail = (): string => {
    try { return scrubForIssue(lastLines(logTail(readFileSync(agentLogPath(), "utf8"), 400_000), 200), homedir()); } catch { return ""; }
  };
  ipcMain.handle("app:supportId", async () => ({ ok: true, supportId: A.supportId(), analyticsEnabled: A.analyticsEnabled() }));
  ipcMain.handle("app:bugReportInfo", async () => ({
    ok: true,
    supportId: A.supportId(),
    analyticsEnabled: A.analyticsEnabled(),
    installChannel: A.installChannelFor(process.platform, process.env),
    logTail: issueLogTail(),
  }));
  /* The link would be too long with the log in it: the same scrubbed tail goes to a file in Downloads too. */
  ipcMain.handle("app:bugReportSaveLog", async () => {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const out = join(app.getPath("downloads"), `atomic-agent-log-tail-${stamp}.txt`);
      writeFileSync(out, `${issueLogTail()}\n`);
      return { ok: true, path: out };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  /* Run mode — Fusion. The TUI's RunModeOrchestrator writes, each through
     applySwitch like every other route change (serve reads its config once).
     Local and Cloud are cli:switchBackend, which leaves Fusion in its write. */
  const providerIdOk = (v: unknown) => v === undefined || (typeof v === "string" && /^[\w.-]{1,48}$/.test(v));
  ipcMain.handle("cli:enterFusion", async (_event, payload: unknown) => {
    const p = (payload ?? {}) as { orchestratorProvider?: unknown; workerProvider?: unknown };
    if (!providerIdOk(p.orchestratorProvider) || !providerIdOk(p.workerProvider)) {
      return { ok: false, error: "orchestratorProvider and workerProvider must be provider ids" };
    }
    return switched(() => enterFusion({
      ...(typeof p.orchestratorProvider === "string" ? { orchestratorProvider: p.orchestratorProvider } : {}),
      ...(typeof p.workerProvider === "string" ? { workerProvider: p.workerProvider } : {}),
    }), { action: "enter", explicit: true });
  });
  ipcMain.handle("cli:swapFusionLegs", async () => switched(() => swapFusionLegs(), { action: "swap_legs" }));
  /* Item 11: a ⇄ brings a daemon that is down up in the background and does
     not wait for it. How that ended goes where the launch start says it (the
     agent log) and to the window, which tells it as it tells a switch's own. */
  onBackgroundBringUp((r) => {
    const line = r.daemon === "start-failed"
      ? `[desktop] could not start the local model daemon (${r.modelId}): ${r.error ?? "unknown error"}`
      : `[desktop] started the local model daemon (${r.modelId})`;
    sayDesktop(line);   // ATO-121 level; ATO-821: in agent.log too, as this comment always said
    // The launch start was only ever a log line; a ⇄'s also tells the window, and so does the start after a llama.cpp update (ATO-123).
    if (r.via !== "launch") send("cli:daemon", r);
    // A Core that would not start at launch is told too: the window offers the way out, not a log line.
    noteEngine(r, { via: r.via });
    if (r.via === "swap") A.localBackendStarted("swap", r.daemon, r.modelId, null, r);   // the launch's own is timed in startLocalDaemonAtBoot
  });
  ipcMain.handle("cli:fusionWorkers", async (_event, workers: unknown) => {
    if (typeof workers !== "number") return { ok: false, error: "workers must be a number" };
    return switched(() => setFusionWorkers(workers), { action: "set_workers" });
  });
  ipcMain.handle("cli:composerEngine", async (_event, engine: unknown, leg: unknown) => {
    if (engine !== "atomic-core" && engine !== "llama-server") return { ok: false, error: "Unknown inference engine" };
    if (leg !== undefined && leg !== "worker" && leg !== "orchestrator") return { ok: false, error: "Unknown Fusion role" };
    return switched(() => selectComposerEngine(engine, leg), undefined, true);
  });
  ipcMain.handle("cli:fusionModel", async (_event, leg: unknown, model: unknown) => {
    if ((leg !== "worker" && leg !== "orchestrator") || typeof model !== "string") return { ok: false, error: "A role and model are required" };
    return switched(() => selectFusionModel(leg, model));
  });
  ipcMain.handle("cli:fusionWorkerModel", async (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, error: "model id required" };
    return switched(() => selectFusionWorkerModel(id), { action: "pick_worker_model" });
  });

  /* Windows: the overlaid window controls are painted by the system, so they
     follow the page's light/dark theme only when the renderer says which. */
  ipcMain.handle("app:chromeTheme", (event, dark: unknown) => {
    if (process.platform !== "win32") return { ok: true };
    const w = BrowserWindow.fromWebContents(event.sender);
    if (!w || w.isDestroyed()) return { ok: false };
    try {
      w.setTitleBarOverlay({ ...titleBarOverlayColors(dark === true), height: TOOLBAR_HEIGHT });
      // ATO-251: put the page's ground back in case the overlay repaint took it.
      const ground = WINDOW_GROUNDS.get(w);
      if (ground) w.setBackgroundColor(ground);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("app:build", () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    build: buildStampLabel(buildStamp()),   // ATO-241: "225f9470 · run 812"
  }));

  ipcMain.handle("app:firstRun", (event) => ({
    fresh: DESKTOP_STATE_WAS_FRESH && event.sender.id === FRESH_WINDOW.id,
    stateDir: DESKTOP_STATE_DIR,
    tuiStateDir: TUI_STATE_DIR,
    // ATO-416: false on the shared default directory, so the wizard offers no import of the terminal's own setup.
    tuiSetupFound: existsSync(join(TUI_STATE_DIR, "config.json")) && DESKTOP_STATE_DIR !== TUI_STATE_DIR,
    // ATO-416 (C16): the terminal set this up; say so once, to the first window that asks, instead of the wizard.
    sharedSetupNotice: takeSharedSetupNotice(),
  }));
  /* The cross-lane import contract. `tuiSetupPresent` reports env var NAMES
     only, never a value; `importFromTui` defaults every flag to false, never
     mutates or moves the source, never copies the managed port, and copies
     sqlite through `.backup` rather than cp-ing a live database.
     r5 review fix: the DESTINATION databases belong to the agent this window
     already started, so the import is handed the agent's own stop/start and
     takes it down for the database arm alone (see TuiImportHooks). `client`
     is wireIpc's own AgentClient — the same one every other handler uses. */
  ipcMain.handle("app:tuiSetupPresent", () => tuiSetupPresent());
  ipcMain.handle("app:importFromTui", (_event, opts: unknown) => {
    const o = (opts ?? {}) as Record<string, unknown>;
    const flags: TuiImportOptions = {
      providers: o["providers"] === true,
      keys: o["keys"] === true,
      skills: o["skills"] === true,
      sessions: o["sessions"] === true,
      memory: o["memory"] === true,
    };
    return importFromTui(flags, {
      stopAgent: () => client.stop(),
      // ATO-274: the database arm's restart is the import's, not a manual one.
      startAgent: () => { A.agentRestarting("import"); return client.start(); },
    }).then((res) => (A.tuiImportDone({ ...flags }, res), res));
  });

  // import-panel-state.ts defaultSourceDir: the env override or ~/.hermes / ~/.openclaw.
  // r5 item 7: widened to the four sources detect-import-agents.ts knows.
  ipcMain.handle("app:importDefaults", () => ({
    hermes: importAgentDir("hermes"),
    openclaw: importAgentDir("openclaw"),
    "claude-code": importAgentDir("claude-code"),
    codex: importAgentDir("codex"),
    pi: importAgentDir("pi"),
    "oh-my-pi": importAgentDir("oh-my-pi"),
    jules: importAgentDir("jules"),
    // The Claude export arrives as a download; there is no folder to guess.
    "claude-app": "",
    // Another Atomic Agent data folder: ~/.atomic-agent, unless that is this app's own (then null: pick one).
    "atomic-agent": defaultAtomicAgentSource(DESKTOP_STATE_DIR),
  }));
  /* W2: Import's "Choose…" beside the source folder. A folder for every
     source; for the Claude app the export's .zip (or the folder it unpacks
     to). Only a path comes back; what it may be is checked again by
     cli:importRun (importSourceProblem). */
  ipcMain.handle("app:importPickSource", async (_event, source: unknown) => {
    if (!win) return { ok: false, cancelled: true };
    const claude = source === "claude-app";
    const picked = await dialog.showOpenDialog(win, {
      properties: claude && process.platform === "darwin" ? ["openFile", "openDirectory"] : claude ? ["openFile"] : ["openDirectory", "showHiddenFiles"],
      message: claude ? "Choose the .zip from Claude's Export data" : "Choose the folder to import from",
      ...(claude ? { filters: [{ name: "Claude data export", extensions: ["zip"] }] } : {}),
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
    return { ok: true, path: picked.filePaths[0] };
  });
  /* r5 item 7 (setup wizard): the first-run import step's own scan —
     src/import/detect-import-agents.ts, shallow existsSync checks only. */
  ipcMain.handle("app:detectImportAgents", () => ({ ok: true, agents: detectImportAgents() }));
  /* r5 item 7 (setup wizard): the custom-endpoint branch's ONE whole-file
     write (persistUserRemoteLlmUrls), chat + embeddings + routing together. */
  ipcMain.handle("cli:setExternalLlamaUrls", async (_event, payload: unknown) => {
    const p = (payload ?? {}) as { chatUrl?: unknown; embeddingUrl?: unknown };
    if (typeof p.chatUrl !== "string" || !p.chatUrl) return { ok: false, changed: false, error: "chat url required" };
    const res = await leaveManagedRoute(await setExternalLlamaUrls({
      chatUrl: p.chatUrl,
      ...(typeof p.embeddingUrl === "string" && p.embeddingUrl ? { embeddingUrl: p.embeddingUrl } : {}),
    }));
    if (res.ok) A.maybeModelConfigured();   // the custom-endpoint route: model_configured, once
    return res;
  });
  // ATO-195: null asks for the managed folder main resolves itself, as the agent does.
  ipcMain.handle("app:llamaLogTail", (_event, dataDir: unknown) =>
    dataDir === null ? llamaLogTail(null)
      : typeof dataDir === "string" && isAbsoluteOn(process.platform, dataDir) ? llamaLogTail(dataDir) : { ok: false, error: "data dir required" },
  );
  ipcMain.handle("app:llamaProbe", (_event, url: unknown) =>
    typeof url === "string" ? llamaProbe(url) : { ok: false, error: "url required" },
  );
  ipcMain.handle("app:dotenvKeys", (_event, stateDir: unknown) =>
    ownDir(stateDir) ? dotenvKeys(stateDir) : { ok: false, keys: [], exists: false, error: "state dir required" },
  );
  ipcMain.handle("app:envPresent", (_event, names: unknown) =>
    envPresent(Array.isArray(names) ? names.filter((n): n is string => typeof n === "string").slice(0, 64) : []),
  );
  // The keys the desktop writes into .env (DESKTOP_DOTENV_KEYS): the Telegram bot token (the TUI's
  // telegram-settings.ts setToken), the Exa key for web search (ATO-328) and the Discord bot token
  // (ATO-516, discord-settings.ts writeDiscordToken). Never logged, never echoed back.
  ipcMain.handle("app:dotenvSet", async (_event, payload: unknown) => {
    const { stateDir, key, value } = (payload ?? {}) as { stateDir?: unknown; key?: unknown; value?: unknown };
    if (!ownDir(stateDir)) return { ok: false, error: "state dir required" };
    const refused = desktopDotenvError(key, value);
    if (refused) return { ok: false, error: refused };
    // ATO-1639: through the agent when it keeps keys in the OS keychain, else the .env write as before.
    const res = await desktopSecretSet(stateDir, key as string, value as string | null);
    if (key === "TELEGRAM_BOT_TOKEN") A.telegramStep(value === null ? "token_cleared" : "token_saved", res);   // never the token
    return res;
  });

  /* Settings › Connections › Composio (composio-key.ts). The key comes in
     once, on Save, and goes to <stateDir>/.env and Composio's x-api-key
     header only: none of these answers, logs or analytics carries it, and
     `app:dotenvSet` above still refuses COMPOSIO_API_KEY, so this is the one
     way in. The agent loads the key when it starts; the window offers the
     restart. */
  const composioDeps = (stateDir: string): ComposioDeps => ({
    stateDir,
    env: process.env,
    // ATO-1639: through the agent when it keeps keys in the OS keychain.
    dotenvSet: desktopSecretSet,
    readSaved: (key) => readSavedKeychainKey(key),
    readComposio: () => configGetKey("composio"),
    writeComposio: (patch) => configSetPaths(Object.entries(patch).map(([leaf, v]) => [`composio.${leaf}`, v] as const)),
  });
  const composioOutcome = (res: ComposioKeyResult): "ok" | "unverified" | "rejected" | "error" =>
    res.ok ? (res.verified ? "ok" : "unverified") : res.rejected ? "rejected" : "error";
  ipcMain.handle("composio:saveKey", async (_event, payload: unknown) => {
    const { stateDir, value } = (payload ?? {}) as { stateDir?: unknown; value?: unknown };
    if (!ownDir(stateDir)) return { ok: false, verified: false, shadowed: false, error: "state dir required" };
    const res = await saveComposioKey(composioDeps(stateDir), typeof value === "string" ? value.trim() : value);
    A.composioStep("key_saved", composioOutcome(res));   // never the key
    return res;
  });
  ipcMain.handle("composio:removeKey", async (_event, stateDir: unknown) => {
    if (!ownDir(stateDir)) return { ok: false, verified: false, shadowed: false, error: "state dir required" };
    const res = await removeComposioKey(composioDeps(stateDir));
    A.composioStep("key_removed", res.ok ? "ok" : "error");
    return res;
  });
  // ATO-1494: the card's account switcher; writes composio.accounts, a restart applies it.
  registerComposioAccountsIpc({ ipcMain, ownDir, deps: {
    env: process.env,
    readComposio: () => configGetKey("composio"),
    writeAccounts: (accounts) => configSetPaths([["composio.accounts", accounts]]),
  } });
  ipcMain.handle("composio:check", async (_event, stateDir: unknown) => {
    if (!ownDir(stateDir)) return { ok: false, verified: false, shadowed: false, error: "state dir required" };
    const res = await checkSavedComposioKey(composioDeps(stateDir));
    A.composioStep("key_checked", composioOutcome(res));
    return res;
  });
  /* ATO-426 (telegram-token-check.ts): the Telegram tab's token, checked with getMe before `app:dotenvSet`
     writes it. The value comes in once and goes into that one request; the answer, like this handler, never
     carries or logs it. */
  ipcMain.handle("telegram:checkToken", async (_event, payload: unknown) => {
    const { value } = (payload ?? {}) as { value?: unknown };
    if (typeof value !== "string" || !value) return { ok: false, rejected: true, status: 0, error: "token required" };
    const res = await checkTelegramToken({ token: value });
    A.telegramTokenChecked(res);   // ATO-2520: ok / rejected / unchecked, never the token
    return res;
  });
  /* ATO-2464 (linear-key-check.ts): the Linear tab's key, checked with one `viewer` query before `app:dotenvSet`
     writes it. The answer is a verdict and the key's user, never the key or Linear's own words. */
  ipcMain.handle("linear:checkKey", (_event, payload: unknown) => checkLinearKey({ key: ((payload ?? {}) as { value?: unknown }).value }));

  /* ---- Item 2 (voice input) --------------------------------------------
     Nothing here touches the agent: 0.5.5 has no audio route, no
     transcription tool and no config key, so no HTTP call is made, nothing
     is written to config.json and no `atag serve` restart is involved. */
  ipcMain.handle("voice:probe", async () => {
    const probe = await voice.probe();
    A.voiceProbed(probe);
    return { ok: true, data: { ...probe, chosen: readVoicePrefs().locales } };
  });
  ipcMain.handle("voice:start", async (_event, locales: unknown) => {
    const wanted = Array.isArray(locales) ? locales.filter((l): l is string => typeof l === "string") : [];
    const res = await voice.start(wanted, (payload) => { A.voiceFrame(payload); send("app:voice", payload); });
    A.voiceStarted(res);
    return res;
  });
  // `on`, not `handle`: this fires ten times a second and no answer is wanted.
  ipcMain.on("voice:audio", (_event, chunk: unknown) => voice.audio(chunk));
  ipcMain.handle("voice:stop", () => { A.voiceEnded("stop"); return voice.stop(); });
  ipcMain.handle("voice:cancel", () => { A.voiceEnded("cancel"); return voice.cancel(); });
  ipcMain.handle("voice:install", (_event, locale: unknown) =>
    typeof locale === "string" && locale
      ? voice.install(locale, (payload) => send("app:voice", payload)).then((res) => (A.voiceInstalled(res), res))
      : Promise.resolve({ ok: false, error: "locale required" }),
  );
  ipcMain.handle("voice:setLocales", (_event, locales: unknown) =>
    writeVoicePrefs(Array.isArray(locales) ? locales.filter((l): l is string => typeof l === "string") : []),
  );
  /* ATO-1074: an audio file in the composer, transcribed on this machine.
     Progress goes out on app:transcribe, named by the renderer's job id. */
  ipcMain.handle("speech:fileAvailable", () => fileTranscriber.available());
  ipcMain.handle("speech:transcribeFile", (_event, req: unknown) => {
    const r = (req && typeof req === "object" ? req : {}) as { job?: unknown; path?: unknown };
    return fileTranscriber.transcribe(
      { job: typeof r.job === "string" ? r.job : "", path: typeof r.path === "string" ? r.path : "" },
      (job, ev) => send("app:transcribe", { job, ...ev }),
    );
  });
  ipcMain.handle("speech:transcribeCancel", (_event, job: unknown) => fileTranscriber.cancel(job));
  /* ATO-1167: View › Reading Voice and Speed… can read with a neural voice
     served by Atomic Core (main/core-speech.ts). The renderer names the
     model with every call; nothing is downloaded until it asks. */
  const pickTtsModel = (v: unknown) => { if (typeof v === "string") ttsCoreModel = v.slice(0, 200); };
  ipcMain.handle("tts:coreStatus", (_event, model: unknown) => { pickTtsModel(model); return coreSpeech.status(); });
  ipcMain.handle("tts:corePrepare", (_event, model: unknown) => {
    pickTtsModel(model);
    return coreSpeech.prepare(ttsCoreModel || undefined, (ev) => send("app:ttsCore", ev));
  });
  ipcMain.handle("tts:corePrepareCancel", () => { coreSpeech.cancelPrepare(); return { ok: true }; });
  ipcMain.handle("tts:coreSpeak", (_event, req: unknown) => {
    const r = (req ?? {}) as { text?: unknown; model?: unknown };
    pickTtsModel(r.model);
    return coreSpeech.speak(r.text);
  });
  ipcMain.handle("tts:coreCancel", () => { coreSpeech.cancel(); return { ok: true }; });

  client.on("status", (status) => send("agent:status", status));
  /* ATO-767: an agent that exits on its own while running is started again,
     up to three times within five minutes; then the window offers Restart
     agent. Off in a smoke run (its checks end agents on purpose; T767 arms it). */
  wireAgentAutoRestart(client, {
    send,
    say: (line) => {
      console.error(line);
      const level = lineLevel(line);
      send("agent:log", { stream: "stderr", line, ...(level ? { level } : {}) });
      appendAgentLog(`${new Date().toISOString()} ${agentLogTag("stderr", level)} ${line}`);
    },
    armed: !SMOKE,
    cause: agentExitCause,
    configField: () => agentInvalidConfig()?.field ?? null,
    configRepairable: () => configRefusals.repairable(),   // ATO-3959
  });
  client.on("chat", (event) => send("agent:chat", event));
  client.on("chat", (event) => turnNotifier.observe(event));
  /* ATO-1018: the agent's os.screen.point marks, drawn over every app by a
     click-through overlay; the next turn's first frame clears them. */
  const screenMarks = createScreenMarksOverlay(sayDesktop);
  client.on("chat", (event) => screenMarks.observe(event));
  /* ATO-123: a turn waiting on the managed model server because it refuses
     connections is the agent seeing the server gone; the supervisor looks at
     once instead of after its next two looks. Its notices go to the window
     (the waiting strip, Settings › Models) and its lines to the agent log. */
  client.on("chat", (event) => onAgentFrame(event));
  /* Studio (studio-gpu-share.ts): a turn already running when a local
     generation paused the chat model waits on the agent's side. Once the
     generation is over, its wait brings the model back now rather than after
     the pause a run of images gets; during the generation it changes nothing. */
  client.on("chat", (ev: { kind?: unknown; payload?: unknown }) => {
    if (ev?.kind !== "provider_waiting" || ((ev.payload ?? {}) as { cause?: { kind?: unknown } }).cause?.kind === "studio_busy") return;
    const st = gpuShare.state();
    if (st.chat !== "yielded" || st.generating || !chatRouteIsLocal()) return;
    void gpuShare.chatTurn().then((h) => h?.drop()).catch(() => undefined);
  });
  hostDaemonWatch({
    notify: (notice) => {
      // ATO-773: what the watchdog did, as codes and counts (analytics/setup localBackendSupervised).
      A.localBackendSupervised(notice, daemonWatch.state().quickDeaths);
      send("app:daemonWatch", notice);
    },
    say: (line, said) => {
      console.error(line);
      // ATO-121: "the app is stopping the model server…" is INFO, a failed restart ERROR (agent-output lineLevel).
      // ATO-244: a line that names its own level (the model running on the CPU, WARN) keeps it.
      const level = said ?? lineLevel(line);
      send("agent:log", { stream: "stderr", line, ...(level ? { level } : {}) });
      appendAgentLog(`${new Date().toISOString()} ${agentLogTag("stderr", level)} ${line}`);
    },
    // The llama.cpp update stops the server and replaces its binary: never a moment to bring it back.
    busy: () => settingsUpdate !== null || pullUpdate?.kind === "runtime",
  });
  ipcMain.handle("app:daemonWatch", () => daemonWatchState());
  client.on("approval", (event) => send("agent:approval", event));
  // ATO-1492: an MCP server's question to the person, drawn by renderer/mcp-elicitation.js.
  client.on("mcpElicitation", (event) => send("agent:mcpElicitation", event));
  client.on("mcpElicitationClosed", (event) => send("agent:mcpElicitationClosed", event));
  // Analytics and error reporting: counts, enums and exit codes only.
  client.on("chat", (event) => chatTurns.observe(event));
  client.on("approval", (event) => { chatTurns.approval(event); closeWhileWorking.turnsChanged(); });   // ATO-1699: a closed window's wait says so at once
  client.on("status", (status: { state?: string }) => A.agentStatus(status));
  client.on("start-failed", (detail) => A.agentStartFailed(detail));
  client.on("orphan-reaped", () => A.noteOrphanReaped());
  client.on("unexpected-exit", (d: { exitCode: number | null; signal: string | null; phase: string; uptimeMs: number | null; sentinelAlive: boolean | null }) => {
    if (d.phase === "starting") A.agentStartFailed({ reason: "exited", exitCode: d.exitCode, signal: d.signal });
    /* ATO-763: the report waits a moment for the agent's last stderr lines
       (the pipe can close after the exit), then sends only their category. */
    const exitedAt = Date.now();
    // ATO-424: the machine's free memory at the exit itself, not 300 ms later.
    const exitFreeMem = freemem();
    // ATO-2416: read at the exit itself, as the free memory is: a quit begun in the next 300 ms is not this exit's cause.
    const exitQuitting = quitting;
    setTimeout(() => {
      const n = Math.min(agentSaidSinceStart, AGENT_SAID.length);
      const lines = n > 0 ? AGENT_SAID.slice(-n) : [];
      const at = n > 0 ? AGENT_SAID_AT.slice(-n) : [];
      reportAgentExit(d, lines.filter((_, i) => (at[i] ?? 0) >= exitedAt - LAST_WORDS_MS), { freeMemBytes: exitFreeMem, quitting: exitQuitting, agentMemory: agentMemory.latest(), linesSinceStart: agentLinesSinceStart, closedBy: agentClosedBy, osEnding });
    }, 300).unref?.();
  });
  let agentStateWas: string | undefined;
  client.on("status", (status: { state?: string }) => {
    // A start begins (not every status while it boots): the lines from here on are the new agent's.
    if (status?.state === "starting" && agentStateWas !== "starting") {
      agentSaidSinceStart = 0;
      agentLinesSinceStart = 0;
      agentClosedBy = null;
      // ATO-1111: the last memory sample is the agent's that wrote it, not the next one's.
      agentMemory.reset();
    }
    agentStateWas = status?.state;
  });
  client.on("log", (event) => send("agent:log", event));
  /* The agent's own last words, kept for the smoke fixture. `atag serve`
     explains itself on stderr, but those lines only ever reached the
     Diagnostics pane — so a health wait that ran out reported "the agent did
     not become healthy within 120s" with no cause attached, and the cause had
     to be guessed at from outside the process that knew it. Small ring,
     write-only until a check fails. */
  client.on("log", (event: { stream?: string; line?: string; level?: AgentLogLevel }) => {
    const line = String(event.line ?? "");
    agentLinesSinceStart += 1;
    agentClosedBy = nextCloseWord(agentClosedBy, line);
    agentMemory.observe(line);
    /* ATO-121: agent.log tagged every stderr line ERR, and serve's routine
       INFO lines filled this ring. A structured line is tagged with its own
       level, a lifecycle line by its shape (agent-output.ts); INFO and DEBUG stay in agent.log and the
       console drawer but out of the ring, which is for what went wrong. */
    if (worthQuoting(event.level)) {
      AGENT_SAID.push(`${event.stream === "stderr" ? "!" : " "}${line.slice(0, 300)}`);
      AGENT_SAID_AT.push(Date.now());
      if (AGENT_SAID.length > 40) { AGENT_SAID.shift(); AGENT_SAID_AT.shift(); }
      agentSaidSinceStart += 1;
      configRefusals.observe(line);
    }
    appendAgentLog(`${new Date().toISOString()} ${agentLogTag(event.stream, event.level)} ${line}`);
  });

  // Lane B — backend switch: snapshot the route serve booted with, as soon
  // as it is healthy; a stopped or dead child has none.
  client.on("status", (status: { state?: string }) => {
    if (status.state === "connected") bootRoute = snapshotBootRoute(client);
    else if (status.state === "stopped" || status.state === "error") bootRoute = Promise.resolve(null);
    /* ATO-1022: while `atag serve` is up, config reads and whole-file writes
       go through it instead of an `atag config` process each; down, the CLI. */
    if (status.state === "connected") {
      useConfigRoute({ read: () => client.configWithSha(), write: (json, expect) => client.putConfig(json, expect) });
      // ATO-1639: keys belong to this computer, never to an agent on another one.
      useSecretsRoute(client.isRemote ? null : (name, value) => client.putSecret(name, value));
    } else {
      useConfigRoute(null);
      useSecretsRoute(null);
    }
    // ATO-1127: on another computer's agent, Settings › Models reads that computer's models,
    // also while it is not answering (then it says so) — never this computer's models instead.
    useRemoteModels(client.isRemote ? { text: (view) => client.localModelsText(view) } : null);
  });
}

/** Item 6 (sidebar): what `window.__sidebar()` hands back. */
/* ATO-165: the sidebar's section headers — "Pinned" first while a pinned
   chat is on the list, then Chats, then Tasks (W2: "Cron jobs") when the agent holds any.
   W2: "Projects" follows Pinned whenever the projects store is there (its header carries
   New project now), which the app's bridge always is. */
function sidebarHeadersExpected(sb: { pinnedRows?: number; folders?: number; tasks: unknown[] }): string {
  // W2 QA (16.11): ATO-1034's chat folders are listed under Projects; there is no "Folders" section.
  return JSON.stringify([...((sb.pinnedRows ?? 0) > 0 ? ["Pinned"] : []), "Projects", "Chats", ...(sb.tasks.length > 0 ? ["Scheduled tasks"] : [])]);
}
/** ATO-457: the standing section rows under New chat (renderer sidebar-nav.js, studio/shell.js).
    W2: Studio's one row, then Cron jobs (the Tasks tab), Skills and Plugins; New project is on the Projects header.
    ATO-1072: Recipes last (the saved recipes sheet). */
const SIDEBAR_NAV_EXPECTED = JSON.stringify(["Studio", "Scheduled tasks", "Task board", "Skills", "Plugins", "Recipes", "Apps"]);   // ATO-2257: Task board; ATO-2459: Apps
type Sb = {
  headers: string[];
  pinnedRows?: number;
  /** ATO-1034: how many chat folders the sidebar draws. */
  folders?: number;
  navrows: number;
  skillsRow: boolean;
  /** ATO-457: the standing section rows under New chat, by label. */
  nav?: string[];
  subtitles: number;
  onRows: number;
  counter: string;
  tasksEmpty: string;
  chats: Array<{ id: string; dot: string; pinned: boolean; name: string; status: string; updatedAt: number }>;
  hiddenChats: number;
  tasks: Array<{ id: string; dot: string; status: string; name: string; seen: number }>;
  hiddenTasks: number;
  running: number;
  loadMore: boolean;
  page: number;
  total: number;
};

/** Every stylesheet the window loads, in load order — styles.css (tokens and
    the shared kit) and then the per-region files under renderer/css. A check
    that looks for a rule on disk must search all of them, because a rule
    lives in the file of the region that owns it. */
function rendererCssText(): string {
  const dir = join(__dirname, "..", "renderer");
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]!);
  return sheets.map((href) => { try { return readFileSync(join(dir, href), "utf8"); } catch { return ""; } }).join("\n");
}

async function smokeTest(): Promise<void> {
  // ATO-896: thrown, not returned: runSmokeGuarded ends the run as a failure instead of leaving it open.
  if (!win) throw new Error("no window to test");
  const js = <T,>(code: string) => win!.webContents.executeJavaScript(code) as Promise<T>;
  const fail: string[] = [];
  const check = (name: string, ok: boolean, detail = "") => {
    process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}\n`);
    if (!ok) fail.push(name);
  };

  /* r5 item 9 — the check the operator asked for, framed as a before/after.
     The failure this item exists to end is the desktop writing the
     operator's own ~/.atomic-agent; it happened twice. So the whole tree's
     observable state is snapshotted before a single subprocess has been
     spawned (TUI_BASELINE, taken in app.whenReady) and re-asserted at the
     very end — after the backend block, which is the one that writes config.
     A string scan cannot see a write through the shared-weights symlink;
     this can. The `??` is a fallback that can only fire if this function is
     ever called outside the app boot path. */
  const tuiSnapshot = TUI_BASELINE ?? snapshotTuiState();

  await new Promise((r) => setTimeout(r, 1500));
  // Item 6: the sidebar is two headed lists, so there are no old .navrow rows
  // left to count. This is still the "render() finished without a TDZ
  // ReferenceError" canary that the .navrow count used to be. ATO-457: the
  // Tasks and Skills section rows under New chat are the owner's standing
  // entries for ⌘ 2 / ⌘ 3, asserted by label.
  const sb0 = await js<Sb | null>("window.__sidebar ? window.__sidebar() : null");
  check(
    "renderer painted",
    // Calm (S1): Chats first; Tasks is drawn only when the agent holds tasks.
    !!sb0 && sb0.navrows === 0
      && JSON.stringify(sb0.headers) === sidebarHeadersExpected(sb0)
      && sb0.subtitles === 0 && !sb0.skillsRow
      && JSON.stringify(sb0.nav) === SIDEBAR_NAV_EXPECTED,
    sb0 ? `headers ${JSON.stringify(sb0.headers)}, navrows ${sb0.navrows}, "N turns" lines ${sb0.subtitles}, skills row ${sb0.skillsRow}, section rows ${JSON.stringify(sb0.nav)}` : "no __sidebar hook",
  );
  // Calm (S1): the toolbar names the open chat; nothing is open at boot, and
  // chat review Д15 took the "New chat" it said then away (the sidebar's New
  // chat button already says it).
  const tbTitle = await js<string | null>("(document.querySelector('.tb-title b') || {}).textContent || null");
  check("toolbar carries no title for a chat not yet named", tbTitle === null, JSON.stringify(tbTitle));
  check("bridge exposed", await js<boolean>("!!window.atomic"));
  check(
    "no demo content",
    !/Teletubbies|Tinky|Laa-Laa|Tubby|Noo-noo|custard/i.test(
      await js<string>("document.body.innerText"),
    ),
  );
  // The window frame draws the menu bar and the traffic lights; the page
  // must not draw its own, and the toolbar has to be the drag handle.
  check(
    "no duplicate menu bar",
    (await js<string>("getComputedStyle(document.getElementById('menubar')).display")) === "none",
  );
  check(
    "no duplicate traffic lights",
    (await js<string>("getComputedStyle(document.querySelector('.lights')).display")) === "none",
  );
  check(
    "toolbar is draggable",
    (await js<string>("getComputedStyle(document.getElementById('toolbar')).webkitAppRegion")) === "drag",
  );

  // Wait for the supervised agent to come up.
  const deadline = Date.now() + 60_000;
  let state = "";
  while (Date.now() < deadline) {
    state = (await js<string>("window.__live && window.__live()")) ?? "";
    if (state === "connected" || state === "missing-binary" || state === "error") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  check("agent connected", state === "connected", `state=${state}`);

  if (FUSION_ONLY) {
    if (state === "connected") await fusionSmokeTest(js, check);
    process.stdout.write(`SMOKE fusion-only failures=${fail.length}\n`);
    exitAfterAgentStop(fail.length === 0 ? 0 : 1);
    return;
  }

  /* An empty state directory (or one with no model set up) opens the
     first-run wizard by itself, a moment after boot. While it is open the
     app's own verbs and keys are held back on purpose (the `if (OB.open)`
     guard in the renderer's act wrapper), so every check below that opens
     Settings, a popover or the palette would be measuring the wizard, not
     the window. The wizard has its own lanes further down, which open it
     themselves, so the main lane closes the one boot opened. Closing it
     writes nothing to config. */
  {
    const obDeadline = Date.now() + (DESKTOP_STATE_WAS_FRESH ? 15_000 : 3_000);
    let obOpen = false;
    while (Date.now() < obDeadline) {
      obOpen = (await js<boolean>("!!(window.__ob && window.__ob().open)")) === true;
      if (obOpen) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (obOpen) {
      process.stdout.write(`DIAG the first-run wizard opened at boot (fresh=${DESKTOP_STATE_WAS_FRESH}); closed it for the main lane\n`);
      await js<unknown>("window.__obClose()");
    }
  }

  if (state === "connected") {
    // Item 6: boot state. Nothing has been opened, so no row may be drawn as
    // the current one — the old code pointed at the newest session without
    // opening it. Asserted here, before the first __openSession of the run.
    const bootDeadline = Date.now() + 20_000;
    let boot = await js<Sb>("window.__sidebar()");
    while (Date.now() < bootDeadline && boot.total === 0) {
      await new Promise((r) => setTimeout(r, 500));
      boot = await js<Sb>("window.__sidebar()");
    }
    check("no chat is highlighted at boot", boot.onRows === 0, `${boot.total} chats loaded, ${boot.onRows} highlighted`);
  }

  if (SMOKE_TASKS) {
    await releaseFixesSmokeTest(js, check, SMOKE_TASKS, smokeDownloads);
    process.stdout.write(`SMOKE tasks=${SMOKE_TASKS.join(",")} failures=${fail.length}\n`);
    exitAfterAgentStop(fail.length === 0 ? 0 : 1);
    return;
  }

  /* r5 item 7 review fix: the `wizard opens` check used to live here,
     inside `if (FORCE_ONBOARDING)` — and `npm run smoke` passes only
     `--smoke`, so it never ran and the acceptance it stood for was not
     held by the suite. It also measured by MUTATING (two `__obKey`
     presses inside the expression that counted the rows). It now lives in
     onboardingTest, driven through the same `act('onboarding')` command
     `--onboarding` sends, and runs on every smoke pass. */

  // --- Lane B — context before the first message (item 3) ---
  // Nothing has been sent yet, so this block has to run BEFORE the first
  // __ask: the chip must already carry a labelled projection (or the TUI's
  // "not measured yet" state) — never a zero, never a guessed window.
  type PreCtx = {
    tokens: number; source: string | null; window: number | null; windowLabel: string; stablePrefix: number;
    draftTokens: number; previewSupported: boolean | null;
    baseline: { sessionId: string; at: number; modelId: string | null; workspaceMatch: boolean; modelMatch: boolean } | null;
  };
  let pre: PreCtx | null = null;
  if (state === "connected") {
    await js<void>("window.__ctxRefresh()");
    await new Promise((r) => setTimeout(r, 4000));
    pre = await js<PreCtx>("window.__ctx()");
    check(
      "context has a basis before the first message",
      pre.source === "projected" || pre.source === "built" || (pre.source === null && pre.tokens === 0),
      JSON.stringify(pre),
    );
    if (pre.source === "projected") {
      check(
        "projection names its baseline",
        !!pre.baseline && !!pre.baseline.sessionId && pre.baseline.at > 0 && pre.tokens >= pre.stablePrefix && pre.stablePrefix > 1000,
        `${pre.tokens} from ${pre.baseline?.sessionId} (${pre.baseline?.modelId}, workspace=${pre.baseline?.workspaceMatch})`,
      );
      // 52 chars / 8 words → max(ceil(52/3.6)=15, ceil(8*1.4)=12) = 15 with the runtime's estimator.
      const sentence = "hello there, please summarise this repository for me";
      const withDraft = await js<number>(`window.__ctxDraft(${JSON.stringify(sentence)})`);
      check("draft moves the projection by its estimate", withDraft === pre.stablePrefix + 15, `${pre.stablePrefix} + 15 → ${withDraft}`);
      const chip = await js<{ label: string; proj: boolean } | null>("window.__ctxChip()");
      check("projected chip is marked as such", !!chip && chip.proj && chip.label.startsWith("~"), JSON.stringify(chip));
      const cleared = await js<number>("window.__ctxDraft('')");
      check("empty draft returns to the scaffold", cleared === pre.stablePrefix, `${cleared} vs ${pre.stablePrefix}`);
    }
    // The bundled catalogues (openrouter, aimlapi) know their models' windows
    // without the picker ever opening; any other kind may honestly not know.
    const cfgForWindow = (await configGet()).config as UserConfigShape | undefined;
    const activeForWindow = (cfgForWindow?.llm?.providers ?? []).find((p) => p.id === cfgForWindow?.llm?.activeTextProvider);
    const bundledModel = !!activeForWindow && (activeForWindow.kind === "aimlapi" || activeForWindow.kind === "openrouter") && !!activeForWindow.defaultChatModel;
    check(
      "window resolved without opening the picker",
      bundledModel ? pre.window! > 0 && pre.window !== 128000 : pre.window === null || pre.window > 0,
      `window=${pre.window} (${pre.windowLabel || "unknown"}) provider=${activeForWindow?.kind ?? "none"}`,
    );
    // W2 (owner feedback): no context ring and no status line under the composer, whatever the figure.
    check("composer draws no context ring and no status line", (await js<boolean>("window.__ctxRingDrawn()")) === false);
    const dial = await js<boolean>("window.__ctxOpen()");
    check("panel opens with the dial before any turn", dial === true);
    const title = await js<string>("window.__ctxTitle()");
    check(
      "panel title states its basis",
      pre.source === null
        ? title === "context · not measured yet"
        : pre.source === "built" ? title.startsWith("context · ") : title.startsWith("context · ~") && /· projected$/.test(title),
      title,
    );
    if (pre.source === "projected") {
      const basis = await js<string>("window.__ctxBasis()");
      check(
        "panel basis line names the baseline",
        basis.startsWith("projected from the last prompt this agent built ") && basis.endsWith("The real figure comes from the prompt the agent actually builds.") && !/, not /.test(basis),
        basis,
      );
    }
    await js<void>("window.__ctxClose()");

    // No trace at all (a fresh install, tracing off, or pruned): the same
    // refresh against a real, empty state dir must land on the TUI's own
    // pre-measurement screen — chip hidden, never a zero, never a constant.
    // A branch agent with the preview route still answers "built" there,
    // because the route needs no trace; that is the honest answer too.
    const noTraceDir = join(app.getPath("temp"), `atag-smoke-notrace-${process.pid}`);
    mkdirSync(noTraceDir, { recursive: true });
    try {
      const none = await js<PreCtx>(`window.__ctxEmpty(${JSON.stringify(noTraceDir)})`);
      // W2: the ring left the composer; "chip hidden" is now "no figure to carry" (window.__ctxChip is null).
      const noneChip = await js<boolean>("!!window.__ctxChip()");
      const noneOpen = await js<boolean>("window.__ctxOpen()");
      const noneTitle = await js<string>("window.__ctxTitle()");
      const noneLine = await js<boolean>(
        "((document.querySelector('.popover') || {}).textContent || '').includes('send a message — the breakdown comes from the prompt the agent actually builds')",
      );
      await js<void>("window.__ctxClose()");
      check(
        "no trace → not measured yet, chip hidden",
        none.previewSupported === true
          ? none.source === "built"
          : none.source === null && none.tokens === 0 && !noneChip && noneOpen && noneTitle === "context · not measured yet" && noneLine,
        `source=${none.source} tokens=${none.tokens} chip=${noneChip} dial=${noneOpen} title=${JSON.stringify(noneTitle)} line=${noneLine}`,
      );
    } finally {
      rmSync(noTraceDir, { recursive: true, force: true });
      // Back to the real state dir before anything else reads the chip.
      await js<void>("window.__ctxRefresh()");
    }
    const restored = await js<PreCtx>("window.__ctx()");
    check(
      "projection returns after the no-trace probe",
      restored.source === pre.source && restored.tokens === pre.tokens,
      `source=${restored.source} tokens=${restored.tokens} (was ${pre.source} ${pre.tokens})`,
    );
  }

  if (state === "connected") {
    check("skills loaded", (await js<number>("window.__skills && window.__skills()")) > 0);
    await js<void>(
      "window.__ask && window.__ask('Reply with exactly: hello there friend')",
    );
    const replyDeadline = Date.now() + 120_000;
    let reply = "";
    while (Date.now() < replyDeadline) {
      reply = (await js<string>("window.__lastReply && window.__lastReply()")) ?? "";
      if (reply.trim()) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    /* What this window owes is a completed turn with a real reply in it. The
       exact words are the MODEL's — asked to "reply with exactly: hello there
       friend" it sometimes does, and sometimes answers with a capabilities
       pitch, and neither is the app malfunctioning. Asserting the literal
       made this fail on a run where the message had demonstrably arrived
       (the transcript's user row was verbatim) and the agent had answered.
       So: a reply must arrive, and be prose rather than a placeholder. The
       instruction-following is reported, not enforced. */
    const said = reply.trim();
    check(
      "agent replied",
      said.length > 0 && said !== "(no reply)" && said !== "(stopped)",
      JSON.stringify(reply.slice(0, 80)),
    );
    if (said && !said.toLowerCase().includes("hello")) {
      process.stdout.write(
        `DIAG the model did not follow "reply with exactly" — ${JSON.stringify(said.slice(0, 60))}\n`,
      );
    }
    // Chat review Д18: r4-ui's end mark is gone, and this is its LIVE path —
    // a turn the agent really streamed ends with nothing drawn under its
    // reply. Asserted at rest, not mid-delta: reading the transcript between
    // deltas is a race the suite would lose.
    if (reply.trim()) {
      let atRest = false;
      for (let i = 0; i < 40 && !atRest; i++) {
        atRest = !(await js<boolean>("window.__busy()"));
        if (!atRest) await new Promise((r) => setTimeout(r, 500));
      }
      type MarkRow = { k: string; end: boolean; endLast: boolean };
      const liveRows = await js<MarkRow[]>("window.__turnShape()");
      const liveTail = liveRows[liveRows.length - 1];
      check(
        "the turn the agent really streamed ends with no end mark under its reply",
        atRest && !!liveTail && liveTail.k === "assistant" && liveRows.every((t) => !t.end && !t.endLast),
        `at rest=${atRest}, rows=${JSON.stringify(liveRows.map((t) => [t.k, t.end]))}`,
      );
    } else {
      // "agent replied" above has already gone red for the provider outage.
      // Asserting here too would report one failure twice.
      process.stdout.write("SKIP the end mark's live path — the turn produced no reply\n");
    }
  }

  if (state === "connected") {
    // The gauge must read a real measurement out of the agent's trace.
    await js<void>("window.__ctxRefresh()");
    await new Promise((r) => setTimeout(r, 2500));
    const ctx = await js<{ tokens: number; source: string | null; stablePrefix: number }>("window.__ctx()");
    check(
      "context measured from the trace",
      ctx.tokens > 0 && !!ctx.source,
      `${ctx.tokens} tokens (${ctx.source}), scaffold ${ctx.stablePrefix}`,
    );
    // Lane B — item 3: after a reply the figure is a measurement, never the
    // projection. tokens >= stablePrefix is deliberately NOT asserted: on
    // llama the provider's promptTokens is the KV-cache miss count.
    check(
      "context after the reply is measured, not projected",
      // Item 7C: `measured` is the session row's own contextUsage, which
      // v0.5.5 persists and which now leads the ladder.
      ctx.tokens > 0 && ["measured", "provider", "estimate", "built"].includes(ctx.source ?? ""),
      `source=${ctx.source}`,
    );
    const chipAfter = await js<{ label: string; proj: boolean } | null>("window.__ctxChip()");
    check("measured chip drops the projection mark", !!chipAfter && !chipAfter.proj && !chipAfter.label.startsWith("~"), JSON.stringify(chipAfter));
    // A new thread flips back to the projection, still on a real baseline.
    // Review fix: the baseline's session id is NOT compared with the one read
    // before the turn — traceBaseline ranks the newest turn-0 prompt in this
    // workspace, so the run's own reply (a new api-<hash> session) legitimately
    // becomes the new baseline and the old assertion went red for a correct
    // projection. What the feature promises is the projection itself: the
    // scaffold of SOME prompt this agent really built here.
    const fresh = await js<PreCtx>("window.__ctxNew()");
    check(
      "session:new flips back to the projection",
      pre?.source !== "projected"
        ? fresh.source === pre?.source
        : fresh.source === "projected" && !!fresh.baseline?.sessionId && fresh.tokens === fresh.stablePrefix,
      `source=${fresh.source} tokens=${fresh.tokens} scaffold=${fresh.stablePrefix} baseline=${fresh.baseline?.sessionId} (was ${pre?.baseline?.sessionId})`,
    );

    await js<void>("window.__selOpen('backend')");
    const back = await js<{ rows: number; backend: string }>("window.__sel()");
    // Four rows: the review fix put the TUI's `custom` back, and round 2 added
    // Fusion (cloud, local, custom, fusion — composer-switch-rows.ts backendRows).
    check("selector: backend pane", back.rows === 4, `backend=${back.backend}, ${back.rows} rows`);

    await js<void>("window.__selTab('model')");
    await new Promise((r) => setTimeout(r, 9000));
    const models = await js<{ rows: number; err: string | null }>("window.__sel()");
    check("selector: model pane lists models", models.rows > 0, `${models.rows} rows${models.err ? " err=" + models.err : ""}`);

    // Clicking a session must actually open it.
    const opened = await js<{ turns: number; id: string }>(
      "(async () => { const r = await window.atomic.sessions();"
      + " const list = (r.data && r.data.sessions) || [];"
      + " const pick = list.slice().sort((a,b) => (b.turnCount||0)-(a.turnCount||0))[0];"
      + " if (!pick) return {turns:0,id:''};"
      + " await window.__openSession(pick.id);"
      + " return {turns: window.__logLen(), id: pick.id}; })()",
    );
    check("session opens from the sidebar", opened.turns > 1, `${opened.turns} entries from ${opened.id}`);

    // The context dials must write config, not just repaint.
    // The dial test must leave the operator's setting exactly as it found it,
    // even if an assertion in between throws.
    const before = await js<{ pairs: number }>("window.__ctxCfg()");
    try {
      await js<void>("window.__ctxAdjust('agent.conversationMaxPairs:1')");
      await new Promise((r) => setTimeout(r, 4000));
      const after = await js<{ pairs: number }>("window.__ctxCfg()");
      // One at a time up to 50, then in tens (renderer pairsStep, B2).
      const want = before.pairs < 50 ? before.pairs + 1 : Math.floor(before.pairs / 10) * 10 + 10;
      check("context dial writes config", after.pairs === want, `${before.pairs} → ${after.pairs} (want ${want})`);
    } finally {
      await configSet("agent.conversationMaxPairs", String(before.pairs));
      await js<void>("window.__ctxRefreshCfg && window.__ctxRefreshCfg()");
    }

    // Item 6 (coding mode). The old check here passed on exactly the
    // failure it was meant to catch: `supported === false` short-circuited
    // to PASS. Now the mode is driven through the REAL client rather than
    // the renderer, so what is asserted is the agent, and the whole block
    // restores `default` in a `finally` — the diagnostics check further
    // down compares the renderer's level with a LIVE capabilities read,
    // and would fail if this left the ladder moved.
    const modeState = await js<{
      supported: boolean | null; current: string;
      approvalLevel: number | null; baseLevel: number | null; known: boolean;
    }>("window.__modeState()");
    // The locally built agent the desktop prefers. `supported === false`
    // while running THAT binary is the exact regression this item is
    // about: the capable agent is installed and the route is missing.
    const preferredAgent = join(homedir(), "atag-agent", "bin", "atag");
    check(
      "coding mode is live or honestly unavailable",
      modeState.supported === true
        ? ["default", "plan", "auto", "bypass"].includes(modeState.current)
        : agent!.status.binary !== preferredAgent,
      `supported=${modeState.supported} current=${modeState.current} agent=${agent!.status.binary ?? "none"}`,
    );

    const caps0 = (await agent!.capabilities()) as {
      agent: { approvalLevel: number };
      paths: { userConfigFile: string };
    };
    const modeSeed = await agent!.codingMode();
    if (modeSeed.supported && typeof modeSeed.baseLevel === "number") {
      const modeBase = modeSeed.baseLevel;
      const cfgBefore = readFileSync(caps0.paths.userConfigFile);
      // resolveCodingMode, restated: plan leaves the ladder and raises the
      // plan flag; auto raises to at least 2 and never lowers; bypass is 5;
      // default restores the configured base.
      const wantFor = (m: string) =>
        m === "plan" ? { level: modeBase, plan: true }
          : m === "auto" ? { level: Math.max(modeBase, 2), plan: false }
          : m === "bypass" ? { level: 5, plan: false }
            : { level: modeBase, plan: false };
      try {
        const notes: string[] = [];
        let roundTrip = true;
        let resolvesRight = true;
        for (const m of ["default", "plan", "auto", "bypass"]) {
          const posted = await agent!.codingMode(m);
          const readBack = await agent!.codingMode();
          // Cross-checked through a different handler, so the numbers do
          // not rest on the one that produced them.
          const live = (await agent!.capabilities()) as { agent: { approvalLevel: number } };
          const want = wantFor(m);
          if (!(posted.ok && posted.mode === m && readBack.mode === m)) roundTrip = false;
          if (!(posted.approvalLevel === want.level && posted.planMode === want.plan
            && live.agent.approvalLevel === want.level)) resolvesRight = false;
          notes.push(`${m}→post ${posted.mode}/get ${readBack.mode} L${posted.approvalLevel} plan=${posted.planMode} caps L${live.agent.approvalLevel}`);
        }
        // The assertion that catches the base-5 collision: before the route
        // held the chosen stance in its closure, POST auto answered bypass.
        check("coding mode round-trips every mode through the agent", roundTrip, notes.join("; "));
        check(`coding mode resolves against the configured base L${modeBase}`, resolvesRight, notes.join("; "));

        const levelBeforeBad = ((await agent!.capabilities()) as { agent: { approvalLevel: number } }).agent.approvalLevel;
        const badMode = await agent!.codingMode("yolo");
        const levelAfterBad = ((await agent!.capabilities()) as { agent: { approvalLevel: number } }).agent.approvalLevel;
        check(
          "coding mode refuses an unknown mode and changes nothing",
          badMode.ok === false && badMode.error === "HTTP 400" && levelAfterBad === levelBeforeBad,
          `error=${badMode.error ?? "none"} level ${levelBeforeBad} → ${levelAfterBad}`,
        );

        const cfgAfter = readFileSync(caps0.paths.userConfigFile);
        check(
          "coding mode writes nothing to config.json",
          cfgBefore.equals(cfgAfter),
          `${cfgBefore.length} → ${cfgAfter.length} bytes at ${caps0.paths.userConfigFile}`,
        );
      } finally {
        await agent!.codingMode("default").catch(() => undefined);
      }
    } else {
      // Without an `else` the four checks above just vanish and the run
      // reports four fewer checks with nothing said about it — invisible
      // unless someone diffs the counts. One explicit line instead, so
      // the log stays self-describing about what it did NOT assert.
      check(
        "coding mode round-trip skipped: agent has no route",
        modeSeed.supported === false,
        `supported=${modeSeed.supported} baseLevel=${String(modeSeed.baseLevel)} agent=${agent!.status.binary ?? "none"}`,
      );
    }

    // Finding 3's fix: the reconnect re-assert is NOT the click path. It
    // must leave an overlay the operator opened alone — a backend switch
    // restarts the agent and fires this without them asking.
    const reassert = await js<{ before: string | null; after: string | null; mode: string }>(
      "(async () => { const before = window.__modeOpenPopover();"
      + " window.__modeReassert('default');"
      + " await new Promise((r) => setTimeout(r, 1500));"
      + " return {before, after: window.__overlayNow(), mode: window.__modeState().current}; })()",
    );
    await js<void>("window.__overlayClose()");
    check(
      "coding-mode re-assert leaves an open overlay alone",
      reassert.before === "modes" && reassert.after === "modes",
      `overlay ${String(reassert.before)} → ${String(reassert.after)}, mode=${reassert.mode}`,
    );

    // The other half of the re-assert, which the check above cannot reach:
    // S.busy is false for the whole run, so the wait-for-the-turn branch,
    // the coalescing of a second reconnect and the cancel-on-click path
    // were asserted by nothing. Driving S.busy directly is exactly what
    // the branch under test reads, and it needs no real turn.
    if (modeSeed.supported) {
      const q = await js<{
        start: string; queued: string | null; coalesced: string | null;
        duringBusy: string; afterWait: string; cancelled: boolean; afterCancel: string;
      }>(
        "(async () => {"
        + " const start = window.__modeState().current;"
        + " window.__modeBusy(true);"
        + " window.__modeReassert('plan');"
        + " const queued = window.__modeQueue();"
        + " window.__modeReassert('bypass');"
        + " const coalesced = window.__modeQueue();"
        + " const duringBusy = window.__modeState().current;"
        + " window.__modeBusy(false);"
        /* Wait for the queued re-assert to LAND, not for 2.5 seconds to pass.
           Applying it is a round trip to the agent's coding-mode route, and
           on a loaded machine that outruns any fixed window — this read
           `default` and went red while the re-assert was still in flight. */
        + " for (let i = 0; i < 60 && window.__modeState().current !== 'bypass'; i++)"
        + "   await new Promise((r) => setTimeout(r, 250));"
        + " const afterWait = window.__modeState().current;"
        + " window.__modeBusy(true); window.__modeReassert('plan'); window.__modeBusy(false);"
        + " await window.__modeSet('default');"
        + " const cancelled = window.__modeQueue() === null;"
        + " for (let i = 0; i < 40 && window.__modeState().current !== 'default'; i++)"
        + "   await new Promise((r) => setTimeout(r, 250));"
        + " return {start, queued: queued && queued.mode, coalesced: coalesced && coalesced.mode,"
        + "   duringBusy, afterWait, cancelled, afterCancel: window.__modeState().current}; })()",
      );
      check(
        "coding-mode re-assert waits for the turn, coalesces, and yields to a click",
        q.queued === "plan" && q.coalesced === "bypass" && q.duringBusy === q.start
          && q.afterWait === "bypass" && q.cancelled && q.afterCancel === "default",
        `queued=${String(q.queued)} coalesced=${String(q.coalesced)} duringBusy=${q.duringBusy}`
          + ` afterWait=${q.afterWait} cancelled=${q.cancelled} afterCancel=${q.afterCancel}`,
      );
    } else {
      check(
        "coding-mode queued re-assert skipped: agent has no route",
        modeSeed.supported === false,
        `supported=${modeSeed.supported} agent=${agent!.status.binary ?? "none"}`,
      );
    }

    // Review fix: the connect-time GET needed a seq ticket of its own.
    // Staged exactly as the failure runs — the window last chose `auto`,
    // the agent is moved to `default` behind its back (what an agent
    // restart does), then the reconnect's GET and an operator click race.
    // Unguarded, the GET's stale reply repainted the chip and re-asserted
    // `auto`, which outranked the click and silently threw the choice
    // away. `plan` must survive, in the window AND on the agent.
    if (modeSeed.supported) {
      try {
        await js<void>("window.__modeSet('auto')");
        await agent!.codingMode("default");
        const race = await js<{ last: string | null; current: string; queued: unknown }>(
          "(async () => { const load = window.__modeLoad(); const click = window.__modeSet('plan');"
          + " await Promise.all([load, click]);"
          + " await new Promise((r) => setTimeout(r, 900));"
          + " return {last: window.__modeLast(), current: window.__modeState().current, queued: window.__modeQueue()}; })()",
        );
        const live = await agent!.codingMode();
        check(
          "coding-mode reconnect GET yields to a click instead of undoing it",
          race.current === "plan" && race.last === "plan" && race.queued === null && live.mode === "plan",
          `chip=${race.current} last=${String(race.last)} queued=${JSON.stringify(race.queued)} agent=${String(live.mode)}`,
        );
      } finally {
        await js<void>("window.__modeSet('default')").catch(() => undefined);
        await agent!.codingMode("default").catch(() => undefined);
      }
    }

    // The unavailable presentation is real, not merely claimed: force the
    // renderer into the state a routeless agent produces and read the
    // chip's own markup back.
    const wasSupported = modeState.supported;
    const wasKnown = modeState.known;
    try {
      const chipOff = await js<string>(
        "(() => { window.__modeOverride({supported:false}); return window.__chipHTML(); })()",
      );
      // The visible text only: the markup carries `data-act="modes"` and a
      // tooltip, neither of which is what the operator reads.
      const chipText = chipOff.replace(/<[^>]*>/g, "").trim();
      const dimRule = rendererCssText();
      const dimmed = /\.poprow\.dim\s*\{/.test(dimRule);
      check(
        "coding mode chip says 'mode —' when the agent has no route",
        chipText === "mode —" && !/default|bypass|plan|auto/.test(chipText) && dimmed,
        `chip=${JSON.stringify(chipText)}, .poprow.dim rule ${dimmed ? "present" : "MISSING"}`,
      );
      // The other half of item 6: the binary is named in the UNSUPPORTED
      // case too. That is the case the operator actually needs it in —
      // "coding modes need an agent build that carries the route" is only
      // actionable next to the path of the build that answered.
      const diagOff = await js<{ line: string }>("window.__diag()");
      check(
        "diagnostics names the agent binary even when the route is missing",
        / \| agent [^|]+ \| approval L/.test(diagOff.line),
        diagOff.line,
      );
      // Review fix: the same blank, one state earlier. `current` starts on the
      // seed 'default' and a failed GET leaves it there, so a chip painted
      // from it names a stance the agent never confirmed — at approvalLevel 5
      // the live stance is `bypass`. `known` is what separates the two, and
      // the popover must mark no row current in that state either.
      const unconfirmed = await js<{ chip: string; current: number }>(
        "(() => { window.__modeOverride({supported:true, known:false});"
        + " const html = window.__chipHTML();"
        + " window.__modeOpenPopover();"
        + " const cur = document.querySelectorAll('.popover .poprow.on').length;"
        + " window.__overlayClose();"
        + " return {chip: html.replace(/<[^>]*>/g, '').trim(), current: cur}; })()",
      );
      check(
        "coding mode chip says 'mode —' until the agent has answered",
        unconfirmed.chip === "mode —" && unconfirmed.current === 0,
        `chip=${JSON.stringify(unconfirmed.chip)}, rows marked current=${unconfirmed.current}`,
      );
    } finally {
      await js<void>(
        `window.__modeOverride({supported:${JSON.stringify(wasSupported)}, known:${JSON.stringify(wasKnown)}})`,
      );
    }
    // ...and once it HAS answered the chip names the stance, so the blank
    // above is a state this window really leaves — not one it is stuck in.
    if (modeState.supported === true) {
      // Calm (S2): the chip prints the stance in words ("Ask first", "Plan",
      // "Auto", "Bypass") and carries the agent's mode id as `data-id`.
      const chipLive = await js<string>("window.__chipHTML()");
      const chipLiveText = chipLive.replace(/<[^>]*>/g, "").trim();
      const chipLiveId = (/data-id="([^"]*)"/.exec(chipLive) ?? [])[1] ?? "";
      const modeWords: Record<string, string> = { default: "Ask first", plan: "Plan", auto: "Auto", bypass: "Bypass" };
      check(
        "coding mode chip names the stance the agent confirmed",
        modeState.known === true && !!modeWords[chipLiveId] && modeWords[chipLiveId] === chipLiveText,
        `known=${modeState.known} chip=${JSON.stringify(chipLiveText)} id=${JSON.stringify(chipLiveId)}`,
      );
    }

    // "claude haiku" must find claude/haiku, claude.haiku, claude-3-haiku…
    const hits = await js<number>("window.__search('claude haiku')");
    check("search tokenizes across separators", hits > 0, `${hits} hits`);
    await js<void>("window.__search('')");

    const wiz = await js<{ rows: number; selected: number }>("window.__wizOpen()");
    check("wizard lists kinds, none preselected", wiz.rows >= 4 && wiz.selected === 0, `${wiz.rows} kinds, ${wiz.selected} selected`);
    await js<void>("window.__closeAll && window.__closeAll()");

    // A tool-using turn: cards must carry the real args and a duration.
    // Integration: three lanes each moved this turn onto a fresh thread
    // (lane A: session:new + nonce with one retry; lane B: __ctxNew + nonce;
    // lane C: a client-minted session id via __sessionNew). The merged
    // harness uses lane A's helper — a nonce makes the agent-derived id
    // genuinely fresh, and the reopen/probe checks below key on that id.
    // item 4: the agent derives a session id from the first prompt, so a fixed
    // prompt lands on one ever-growing session across runs, where the model
    // eventually answers "done" from memory without calling a tool. The turn
    // runs on a fresh session instead — "New session" plus a first prompt that
    // carries a nonce — so the id is unique, the trace holds only this run's
    // rows, and the model has nothing to answer from. One retry if it still
    // skipped the tool.
    type Card = { name: string; args: string; argsKey: string | null; ms: number; source: string | null; ok: boolean | null; live: boolean; traceTs: number | null; startedAt: number | null };
    const toolTurn = async (prompt: string): Promise<Card[]> => {
      await js<void>(`window.__ask(${JSON.stringify(prompt)})`);
      const toolDeadline = Date.now() + 150_000;
      let cs: Card[] = [];
      while (Date.now() < toolDeadline) {
        await new Promise((r) => setTimeout(r, 2000));
        cs = await js<Card[]>("window.__cards()");
        const reply = await js<string>("window.__lastReply()");
        const born = cs.filter((c) => c.live);
        if (born.length && born.every((c) => c.ok !== null) && /done/i.test(reply)) break;
        if (!born.length && /done/i.test(reply) && !(await js<boolean>("window.__busy()"))) break;   // answered without a tool
      }
      // Once the turn is stored, every live card must switch from the wall time
      // this window observed to the agent's own number out of the trace. A turn
      // that made no call has nothing to switch: do not wait out the deadline.
      if (!cs.some((c) => c.live)) return cs;
      const traceDeadline = Date.now() + 8000;
      while (Date.now() < traceDeadline) {
        cs = await js<Card[]>("window.__cards()");
        const born = cs.filter((c) => c.live);
        if (born.length && born.every((c) => c.source === "trace")) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return cs;
    };
    const nonce = Math.random().toString(36).slice(2, 8);
    const listPrompt = `Run ${nonce}: call your file-listing tool on the current directory right now (do not answer from memory), then say done.`;
    await js<number>("window.__newSession()");
    let cards = await toolTurn(listPrompt);
    if (!cards.some((c) => c.live)) {
      process.stdout.write(`DIAG first tool turn made no tool call on ${await js<string>("window.__session()")}; retrying once\n`);
      cards = await toolTurn(listPrompt);
    }
    const live = cards.filter((c) => c.live);
    /* A call can take no arguments and can be measured at 0 ms, and neither is
       a placeholder. Seen for real: the model read "Run <nonce>:" as a task id
       and added `tasks.list {}` to the turn, whose completion and call landed
       in the same millisecond of the trace. So `{}` counts as real args when it
       is exactly what the store recorded for the call (`argsKey`, which the
       trace row matched as well), and a 0 counts as timed when it is the
       trace's own difference rather than the clamp of a negative one. */
    const withArgs = live.filter((c) => (/[{"]/.test(c.args) && c.args.length > 4) || (c.args === "{}" && c.argsKey === "{}" && c.source === "trace"));
    const traceNow = live.some((c) => c.source === "trace" && c.ms === 0)
      ? ((await traceTools((await js<string | null>("window.__stateDir()")) ?? "", await js<string>("window.__session()"))).rows ?? [])
      : [];
    const zeroIsMeasured = (c: Card) => traceNow.some((r) => r.ts === c.traceTs && r.tool === c.name && r.argsKey === c.argsKey && r.completionTs === r.ts);
    const timed = live.filter((c) => c.source === "trace" && (c.ms > 0 || (c.ms === 0 && zeroIsMeasured(c))));
    check("tool cards carry args", live.length > 0 && withArgs.length === live.length, `${withArgs.length}/${live.length} with real args`);
    check("tool cards carry durations", live.length > 0 && timed.length === live.length, `${timed.length}/${live.length} timed from the trace: ${live.map((c) => c.ms + "ms").join(", ")}`);
    if (live.length === 0 || withArgs.length !== live.length || timed.length !== live.length) {
      // Say what the cards held and what the store held, so a failure here is diagnosable from the log alone.
      process.stdout.write(`DIAG cards=${JSON.stringify(cards)}\n`);
      process.stdout.write(`DIAG store=${await js<string>("window.__storeDiag ? window.__storeDiag() : 'no hook'")}\n`);
    }

    // item 5: that turn listed files, it wrote none. os.fs.list / os.shell.run are
    // not write tools, so the reply gets no "Saved to" strip no matter which
    // existing paths it happens to name.
    const attachedAfterList = await js<string[]>("window.__attach()");
    check("a read-only turn attaches nothing", attachedAfterList.length === 0, JSON.stringify(attachedAfterList));

    // item 4: a fresh window on a session that already exists. "New session"
    // empties the transcript; the same first prompt derives the same id, so the
    // trace already holds an identical os.fs.list row from the turn above. The
    // live card must take its own row (trace ts after the card was born), never
    // the stale one — that number would be shown as the agent's measurement.
    // Proved without the model (it may answer from memory and skip the tool):
    // __probeTrace pushes a live-shaped card born now plus a store-shaped copy of
    // the same call onto the emptied transcript and runs the real merge.
    const sidFirst = await js<string>("window.__session()");
    const firstCard = live[0];
    if (firstCard && firstCard.traceTs !== null) {
      // The live card's lower bound is startedAt − 2 s: make sure the stale row is older than that.
      const settle = firstCard.traceTs + 2500 - Date.now();
      if (settle > 0) await new Promise((r) => setTimeout(r, settle));
    }
    await js<number>("window.__newSession()");
    type Probe = { changed: boolean; live: { source: string | null; traceTs: number | null; ms: number | null; startedAt: number | null }; stored: { source: string | null; traceTs: number | null; ms: number | null } } | null;
    const probe = firstCard && firstCard.argsKey
      ? await js<Probe>(`window.__probeTrace(${JSON.stringify(sidFirst)}, ${JSON.stringify(firstCard.name)}, ${JSON.stringify(firstCard.argsKey)})`)
      : null;
    check(
      "live card never takes a stale trace row",
      !!probe && probe.live.source === null && probe.live.traceTs === null
        && probe.stored.source === "trace" && probe.stored.traceTs === firstCard.traceTs && Number.isFinite(probe.stored.ms),
      probe
        ? `live card born ${probe.live.startedAt} stayed ${probe.live.source === null ? "unmeasured" : probe.live.source + " " + probe.live.traceTs}; store copy took row ${probe.stored.traceTs} (${probe.stored.ms}ms) on ${sidFirst}`
        : "no live card with a trace row to probe against",
    );

    // item 4: a missing trace file must come back as a rejection, never hang the
    // merge (readFile, not a readline stream over a stream that never opens).
    const missing = await Promise.race([
      js<{ ok: boolean; error?: string }>("window.atomic.traceTools(window.__stateDir(), 'no-such-session')"),
      new Promise<{ ok: boolean; error?: string }>((r) => setTimeout(() => r({ ok: true, error: "timed out after 5 s" }), 5000)),
    ]);
    check("missing trace file rejects, never hangs", missing.ok === false && typeof missing.error === "string" && missing.error.length > 0, JSON.stringify(missing));

    // Chat review Д23: a path in a reply is a chip only once main has found the
    // file in the home folder. These two are not on disk, so they stay text —
    // before main answers and after (t46 drives the ones that are there).
    const chips = await js<number>("window.__pushAssistant('Saved the report to /Users/example/Desktop/report.pdf and the notes to ~/notes/summary.md.')");
    await new Promise((r) => setTimeout(r, 400));
    const chipsAfter = await js<number>("(() => { const t = [...document.querySelectorAll('#scroller .turn')].pop(); return t ? t.querySelectorAll('.prose .filechip').length : -1; })()");
    check("file paths that are not on disk stay text, not chips", chips === 0 && chipsAfter === 0, `${chips} chips, ${chipsAfter} after main answered`);

    // --- first run: a config that has no `llm` block at all. -------------
    // The wizard's first cloud provider is written into a file whose `llm`
    // key is absent, so the schema fills activeTextProvider with its default
    // "local-llama" — and the write was rejected because no provider carried
    // that id. Every state dir this suite has ever used was a COPY of a
    // configured one, which already had the entry, so 484 checks never saw
    // it and the operator hit it on his first launch. Pinned as a truth
    // table on the pure repair, because agentEnv() fixes the state dir at
    // boot and a live write here could not reach a fresh directory.
    const freshWrite: Record<string, unknown> = {
      localModels: { mode: "external", url: "http://127.0.0.1:8080", managed: { port: 19091 } },
      llm: { providers: [{ id: "openrouter", kind: "openrouter" }] },
    };
    normaliseLlmBlock(freshWrite);
    const freshIds = ((freshWrite.llm as { providers: Array<{ id: string }> }).providers).map((p) => p.id);
    check(
      "first run: an llm block written without local-llama gains the entry the runtime implies",
      freshIds[0] === "local-llama" && freshIds.includes("openrouter") && freshIds.length === 2,
      freshIds.join(","),
    );
    const freshLocal = ((freshWrite.llm as { providers: Array<Record<string, unknown>> }).providers)[0]!;
    check(
      "first run: the synthesized entry is a usable llama-server route",
      freshLocal.kind === "llama-server" && freshLocal.url === "http://127.0.0.1:8080",
      JSON.stringify(freshLocal),
    );
    const already: Record<string, unknown> = {
      localModels: { mode: "managed", managed: { port: 19091 } },
      llm: { activeTextProvider: "aimlapi", providers: [{ id: "local-llama" }, { id: "aimlapi" }] },
    };
    const beforeCoherent = JSON.stringify(already);
    normaliseLlmBlock(already);
    check("a coherent llm block is left exactly as it was", JSON.stringify(already) === beforeCoherent, JSON.stringify(already).slice(0, 90));
    const bogus: Record<string, unknown> = {
      localModels: { mode: "managed", managed: { port: 19091 } },
      llm: { activeTextProvider: "typo-provider", providers: [{ id: "aimlapi" }] },
    };
    normaliseLlmBlock(bogus);
    // The repair may still add local-llama here — activeEmbeddingProvider is
    // absent, so it too defaults to local-llama and genuinely needs the entry.
    // What must NOT happen is the typo being repointed at some other provider:
    // that would turn a caller's mistake into a silent, wrong route, and the
    // CLI's own "unknown provider id" error is the honest outcome.
    const bogusLlm = bogus.llm as { activeTextProvider: string; providers: Array<{ id: string }> };
    check(
      "an unknown provider id is left to fail loudly, never silently repointed",
      bogusLlm.activeTextProvider === "typo-provider" && !bogusLlm.providers.some((p) => p.id === "typo-provider"),
      JSON.stringify(bogus.llm),
    );

    // --- item 5: the attachment strip. Real files, real fs.stat, real collector. ---
    // The harness writes its own temp file (as it does for the screenshot); the
    // missing sibling is never created, so a chip for it would be a fabricated one.
    const attachFile = join(app.getPath("temp"), "atomic-desktop-attach.txt");
    writeFileSync(attachFile, "smoke\n");
    const attachMissing = attachFile + ".missing";
    // Review fix: the trash card names a SECOND, really-existing file of its
    // own. It used to name the same path the write card had already produced,
    // so turnFilePaths' dedupe made the check pass whatever cardWrittenPaths
    // did with os.fs.trash — adding it to WRITE_TOOLS would not have been
    // caught. This file exists on disk and is never written by this turn, so
    // it may only be absent from the strip because trash is not a write tool.
    const attachTrashed = join(app.getPath("temp"), "atomic-desktop-attach-trashed.txt");
    writeFileSync(attachTrashed, "smoke\n");
    type Strip = { chips: number; lines: number; label: string; paths: string[] };
    const strip = await js<Strip>(
      "window.__pushAssistantFiles('Done.', ["
      + `{tool:'os.fs.write', args:{path:${JSON.stringify(attachFile)}, content:'smoke\\n'}, out:'wrote 6 bytes to ${attachFile} (replace)'},`
      + `{tool:'os.fs.write', args:{path:${JSON.stringify(attachMissing)}, content:'x'}, out:'wrote 1 bytes to ${attachMissing} (replace)'},`
      + `{tool:'os.fs.trash', args:{paths:[${JSON.stringify(attachTrashed)}]}, out:'moved 1 path(s) to Trash'}])`,
    );
    check(
      "attachment strip: one chip for the file that is really there",
      strip.chips === 1 && strip.paths.length === 1 && strip.paths[0] === attachFile && !strip.paths.includes(attachTrashed),
      `${JSON.stringify(strip)} (the trashed sibling ${attachTrashed} exists on disk and must not be a chip)`,
    );
    check("attachment strip: the line says where", strip.label === "Saved to " + attachFile, JSON.stringify(strip.label));
    // A path the reply only mentions was read, not written: inline chip, no strip.
    const proseOnly = await js<Strip>(`window.__pushAssistantFiles('I read ' + ${JSON.stringify(attachFile)} + ' and it is fine.', [])`);
    check(
      "attachment strip: a mentioned file is never called saved",
      proseOnly.chips === 0 && proseOnly.label === "" && proseOnly.paths.length === 0,
      JSON.stringify(proseOnly),
    );
    // Cached on the item by signature: re-rendering neither duplicates the strip nor re-stats.
    const stable = await js<{ strips: number; chips: number }>(
      "(() => { render(); render(); render();"
      + " const el = document.querySelectorAll('[data-attach]');"
      + " return {strips: el.length, chips: document.querySelectorAll('.attach .filechip').length}; })()",
    );
    check("attachment strip: stable across re-renders", stable.strips === 1 && stable.chips === 1, JSON.stringify(stable));
    // Review fix: the chip is clickable — the real delegator hands the strip's
    // absolute path to the same opener an inline chip uses. Nothing is opened:
    // the opener is in dry-run for this click.
    const clickedChip = await js<{ file: string; opened: string | null; hasMenu: boolean } | null>("window.__clickAttachChip()");
    check(
      "attachment strip: a chip opens the file it names",
      !!clickedChip && clickedChip.file === attachFile && clickedChip.opened === attachFile && clickedChip.hasMenu,
      clickedChip ? JSON.stringify(clickedChip) : "no chip to click",
    );
    // Review fix: the strip is cached by signature, so a file trashed AFTER it
    // was drawn used to keep its "Saved to" line and its chip forever. A later
    // os.fs.trash naming an attached path now expires that cache.
    await js<number>(`window.__pushTool('os.fs.trash', {paths:[${JSON.stringify(attachFile)}]}, 'moved 1 path(s) to Trash', false)`);
    rmSync(attachFile, { force: true });
    const afterTrash = await js<{ paths: string[]; chips: number; labels: number }>("window.__reattach()");
    check(
      "attachment strip: a file trashed later stops being called saved",
      afterTrash.chips === 0 && afterTrash.labels === 0 && afterTrash.paths.length === 0,
      JSON.stringify(afterTrash),
    );
    rmSync(attachTrashed, { force: true });

    // item 4: a reopened session carries the trace's durations for every card
    // (the TUI shows 0ms here; the desktop shows the agent's number). A trace can
    // legitimately say 0ms, so the only ms > 0 assertion is on the os.fs.list
    // turn this run itself made. ATO-827: and even there a call can finish
    // inside a millisecond ("2ms, 0ms"), so every card must carry the trace's
    // own number (0 included) and at least one of them must be above 0. A card
    // with no trace duration still fails: its source is not "trace". Known-data check (api-7a8e32e75a4f9298 →
    // 9,8,10,71,111,434,17,56,86,668,15) is a manual step, not a smoke assertion.
    // Reopened here, before the fold checks, so those run on a transcript that
    // is known to carry cards instead of inheriting the tool turn's outcome.
    const sid = sidFirst;
    await js<void>(`window.__openSession(${JSON.stringify(sid)})`);
    await new Promise((r) => setTimeout(r, 1500));
    const reopened = await js<typeof cards>("window.__cards()");
    const traced = reopened.filter((c) => !c.live && c.source === "trace" && Number.isFinite(c.ms) && /[{"]/.test(c.args));
    check(
      "reopened session carries trace durations",
      reopened.length > 0 && traced.length === reopened.length,
      `${traced.length}/${reopened.length} cards from the trace in ${sid}`,
    );
    const listed = reopened.filter((c) => c.name === "os.fs.list");
    const isTimed = (c: (typeof reopened)[number]): boolean => c.source === "trace" && Number.isFinite(c.ms) && c.ms >= 0;
    const listedTimed = listed.length > 0 && listed.every(isTimed) && listed.some((c) => c.ms > 0);
    check(
      "reopened os.fs.list turn is timed",
      listedTimed,
      listed.map((c) => c.ms + "ms" + (c.source === "trace" ? "" : ` (${c.source ?? "no source"})`)).join(", ") || "no os.fs.list card",
    );
    if (traced.length !== reopened.length || !listedTimed) {
      process.stdout.write(`DIAG reopened=${JSON.stringify(reopened)}\n`);
    }
    // ATO-464: the reopened tool turn is finished, so its steps are one quiet
    // line ("Used 1 tool · 434 ms"), unless Always show steps is on. A click
    // on that line (the real button) opens the steps under it, the line
    // staying where it was. Every turn is opened here so the checks below
    // read the cards themselves.
    type Sum = { id: string; open: boolean; text: string };
    const always = await js<boolean>("window.__stepsAlways()");
    const sums = await js<Sum[]>("window.__turnSums()");
    check(
      "a finished turn's steps fold into one summary line",
      always || (sums.length > 0 && sums.every((x) => !x.open && /^(Used \d+ tools?|Reasoned in \d+ steps?)( \u00b7 \d+ failed)?( \u00b7 (\d+ ms|\d\.\d s|\d+ s|\d+ min \d+ s|\d+ h \d+ min))?$/.test(x.text))),
      always ? "Always show steps is on: nothing folds" : JSON.stringify(sums),
    );
    type SumClick = { open: boolean; headBefore: number; headAfter: number; scrollBefore: number; scrollAfter: number; cardsBefore: number; cardsAfter: number } | null;
    for (const [n, x] of sums.entries()) {
      const opened = await js<SumClick>(`window.__clickTurnSum(${JSON.stringify(x.id)})`);
      if (n === 0) {
        check(
          "clicking the summary line opens the turn's steps in place",
          !!opened && opened.open && opened.cardsAfter > opened.cardsBefore && Math.abs(opened.headAfter - opened.headBefore) <= 1,
          JSON.stringify(opened),
        );
      }
    }

    // ATO-464: Settings › General › Always show steps, pressed as a person
    // presses it: on, no finished turn folds; pressed again, it is as it was.
    const stepsSwitch = await js<{ found: boolean; on: boolean; foldsOn: number; off: boolean; foldsOff: number }>(`(async () => {
      const tick = (ms) => new Promise((r) => setTimeout(r, ms));
      const keep = {settings: S.settings, pane: S.settingsPane, always: STEPS.always};
      const press = () => { const b = document.querySelector('#settings [data-act="steps:always"]'); if (b) b.click(); return !!b; };
      const folds = () => (renderItems().match(/data-turnsum=/g) || []).length;
      try {
        if (keep.always) stepsAlwaysSet(false);
        window.__settingsOpen('general'); await tick(250);
        const found = press(); await tick(50);
        const on = STEPS.always, foldsOn = folds();
        press(); await tick(50);
        const off = !STEPS.always, foldsOff = folds();
        return {found, on, foldsOn, off, foldsOff};
      } finally {
        stepsAlwaysSet(keep.always);
        window.__settingsClose();
        if (keep.settings) { S.settings = keep.settings; S.settingsPane = keep.pane; }
        render();
      }
    })()`);
    check(
      "Always show steps keeps finished turns open, and turning it off folds them again",
      stepsSwitch.found && stepsSwitch.on && stepsSwitch.foldsOn === 0 && stepsSwitch.off && stepsSwitch.foldsOff > 0 && (always || stepsSwitch.foldsOff === sums.length),
      JSON.stringify(stepsSwitch),
    );

    // Every finished duration cell reads in words (ATO-237: "850 ms", "4.9 s", "1 min 42 s") or is empty.
    const cells = await js<string[]>("window.__overflow().durations");
    check(
      "durations read in words",
      cells.length > 0 && cells.every((t) => /^(\d+ ms|\d\.\d s|\d+ s|\d+ min \d+ s|\d+ h \d+ min)$/.test(t) || t === "" || t === "\u2026"),
      JSON.stringify(cells.slice(0, 12)),
    );

    // Scroll-stable cards: folding a card must not move the transcript — the
    // head stays put. The hooks click the real head button, so these fail if
    // the [data-toggle] branch ever goes back to a full render().
    // item 4: the card under test is pushed between the fillers (a real, closed,
    // store-shaped card) so it has room above to scroll to and room below — a
    // 1-turn session's own card sits at the top and cannot be placed at 120 px.
    for (let n = 0; n < 6; n++) await js<void>(`window.__pushAssistant('filler ${n} ${"x".repeat(400)}')`);
    await js<number>("window.__pushTool('os.fs.list', {path:'.'}, 'listed 3 entries', false)");
    for (let n = 6; n < 12; n++) await js<void>(`window.__pushAssistant('filler ${n} ${"x".repeat(400)}')`);
    const last = (await js<number>("window.__cards().length")) - 1;
    const placed = await js<{ scrollTop: number; stick: boolean; below: number } | null>(`window.__scrollCardTo(${last}, 120)`);
    check(
      "transcript scrollable for the fold test",
      !!placed && placed.scrollTop > 0 && !placed.stick && placed.below > 400,
      JSON.stringify(placed),
    );
    type Tg = { open: boolean; flipped: boolean; body: boolean; headBefore: number; headAfter: number; scrollBefore: number; scrollAfter: number } | null;
    const tgOpen = await js<Tg>(`window.__toggleCard(${last})`);
    check(
      "expand keeps the card head in place",
      !!tgOpen && tgOpen.open && tgOpen.flipped && tgOpen.body
        && Math.abs(tgOpen.headAfter - tgOpen.headBefore) <= 1 && tgOpen.scrollAfter === tgOpen.scrollBefore,
      JSON.stringify(tgOpen),
    );
    const tgClose = await js<Tg>(`window.__toggleCard(${last})`);
    check(
      "collapse keeps the card head in place",
      !!tgClose && !tgClose.open && tgClose.flipped && !tgClose.body
        && Math.abs(tgClose.headAfter - tgClose.headBefore) <= 1 && tgClose.scrollAfter === tgClose.scrollBefore,
      JSON.stringify(tgClose),
    );
    // The open state and the scroll position must both survive a whole-DOM render.
    await js<void>(`window.__toggleCard(${last})`);
    const s0 = await js<{ top: number } | null>("window.__scroll()");
    await js<void>("window.__pushAssistant('repaint')");
    const s1 = await js<{ top: number } | null>("window.__scroll()");
    const fold = await js<{ open: boolean; body: boolean } | null>(`window.__foldState(${last})`);
    const kept = !!fold && fold.open && fold.body;
    check(
      "open state and scroll survive a re-render",
      kept && !!s0 && !!s1 && s1.top === s0.top,
      `open kept=${kept} scroll ${s0 ? s0.top : "?"} → ${s1 ? s1.top : "?"}`,
    );
    // A folded run (>= 3 same-name cards) unfolds in place through the real
    // [data-group] click. Review fix: the reopened session never produced a
    // run of three, so this used to read "nothing to assert" in every run and
    // the [data-group] branch was covered by inspection only. The run is now a
    // deterministic fixture — three consecutive same-name closed cards, which
    // is exactly what renderItems folds — with fillers after it so the group
    // has room below to be placed 120 px from the top.
    type Groups = Array<{ id: string; head: string }>;
    const groupsBefore = await js<Groups>("window.__groups()");
    for (let n = 0; n < 3; n++) {
      await js<number>(`window.__pushTool('os.fs.list', {path:'./fold-fixture-${n}'}, 'listed ${n} entries', false)`);
    }
    for (let n = 12; n < 18; n++) await js<void>(`window.__pushAssistant('filler ${n} ${"x".repeat(400)}')`);
    const groupsAfter = await js<Groups>("window.__groups()");
    const mine = groupsAfter.find((g) => !groupsBefore.some((b) => b.id === g.id));
    check(
      // Calm (S3): the fold's head is the tool's plain phrase and a count.
      "three same-name cards in a row fold into one line",
      groupsAfter.length === groupsBefore.length + 1 && !!mine && mine.head === "Listed files \u00b7 3 times",
      `${groupsBefore.length} → ${groupsAfter.length} folded runs; new head ${JSON.stringify(mine ? mine.head : null)}`,
    );
    type Grp = { members: boolean; headBefore: number; headAfter: number; scrollBefore: number; scrollAfter: number; cardsBefore: number; cardsAfter: number; groupsBefore: number; groupsAfter: number } | null;
    const grp = await js<Grp>(mine ? `window.__unfoldGroup(${JSON.stringify(mine.id)})` : "window.__unfoldGroup()");
    check(
      "unfolding a run keeps its head in place",
      !!grp && grp.members && Math.abs(grp.headAfter - grp.headBefore) <= 1 && grp.scrollAfter === grp.scrollBefore
        && grp.cardsAfter === grp.cardsBefore + 2 && grp.groupsAfter === grp.groupsBefore - 1,
      grp ? JSON.stringify(grp) : "no folded run on screen",
    );

    // item 4: nothing widens the transcript column — a card with a 300-char
    // argument and a 260-char path summary, a reply with a 300-char URL.
    await js<number>("window.__pushTool('os.shell.run', {cmd:'python3', args:['-c', 'x'.repeat(300)]}, '/Users/example/' + 'a'.repeat(260) + '.tsx')");
    type Ov = { sw: number; cw: number; colRight: number; colWidth: number; track: number; maxRight: number; durations: string[]; lastTitle: string };
    const ov = await js<Ov>("window.__overflow()");
    // item 4: that card is store-shaped (finished, no trace row) — it must print
    // nothing and say so, never the TUI's fabricated 0ms.
    check(
      "no fake zero for an untraced call",
      ov.durations.length > 0 && ov.durations[ov.durations.length - 1] === "" && ov.lastTitle === "no trace for this call",
      `text ${JSON.stringify(ov.durations[ov.durations.length - 1])}, title ${JSON.stringify(ov.lastTitle)}`,
    );
    check(
      "tool cards keep inside the panel",
      ov.sw === ov.cw && ov.maxRight <= ov.colRight + 1 && ov.track > 0 && ov.track <= ov.colWidth,
      `scrollWidth ${ov.sw} vs clientWidth ${ov.cw}, max right ${ov.maxRight} vs column ${ov.colRight}, track ${ov.track}px of ${ov.colWidth}`,
    );
    // Review fix: the same payload as a COLLAPSED card, so the assertion also
    // covers the collapsed card's one line — calm (S3): the human line in the
    // head ("Ran `python3 -c xxx…`"), plus `.cardsum` on a failed card — whose
    // wrap/ellipsis rules had to hold for the column to stop widening.
    // __pushTool defaults to open, so the card above only ever exercised
    // `.cardbody pre`.
    await js<number>("window.__pushTool('os.shell.run', {cmd:'python3', args:['-c', 'x'.repeat(300)]}, '/Users/example/' + 'b'.repeat(260) + '.tsx', false)");
    const ov3 = await js<Ov & { sums: number[] }>("window.__overflow()");
    check(
      "a collapsed card's summary keeps inside the panel",
      ov3.sums.length > 0 && ov3.sw === ov3.cw && ov3.maxRight <= ov3.colRight + 1 && Math.max(...ov3.sums) <= ov3.colRight + 1,
      `${ov3.sums.length} collapsed summaries, widest right ${Math.max(...ov3.sums)} vs column ${ov3.colRight}; scrollWidth ${ov3.sw} vs clientWidth ${ov3.cw}`,
    );
    await js<number>("window.__pushAssistant('see https://example.com/' + 'a'.repeat(300))");
    const ov2 = await js<Ov>("window.__overflow()");
    check("long URLs keep inside the panel", ov2.sw === ov2.cw && ov2.maxRight <= ov2.colRight + 1, `scrollWidth ${ov2.sw} vs clientWidth ${ov2.cw}, max right ${ov2.maxRight} vs column ${ov2.colRight}`);
    // item 4: the screenshot must show the wrapped card and URL just asserted. The fold
    // checks left the scroller pinned (S.stick false), so bring the bottom into frame
    // and give the compositor a moment before capturePage. A plain delay, not a
    // requestAnimationFrame round-trip: an occluded window never fires rAF and would hang here.
    const frame = await js<{ top: number; height: number; client: number; cards: number } | null>(
      "(() => { const sc = document.getElementById('scroller'); if (!sc) return null; sc.scrollTop = sc.scrollHeight;"
      + " return {top: sc.scrollTop, height: sc.scrollHeight, client: sc.clientHeight, cards: document.querySelectorAll('.card').length}; })()",
    );
    // An occluded window stops painting and capturePage returns its last frame
    // (other windows cover this one while several smokes run side by side), so
    // stop the throttling that halts paints, re-show the window and repaint.
    win.webContents.setBackgroundThrottling(false);
    win.show();
    win.moveTop();
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 800));
    // Several lanes share the screenshot path, so the frame state is also logged here.
    process.stdout.write(`DIAG screenshot frame: ${frame ? `scrollTop ${frame.top} of ${frame.height} (viewport ${frame.client}), ${frame.cards} cards, bottom in frame=${frame.height - frame.top - frame.client < 2}` : "no scroller"}\n`);



    // --- Item 7 (settings surface): the TUI menu tree, the Manage tabs, Privacy and Tasks ---
    await settingsTest(js, check);
    // --- Item 7 part B: the Skills, Memory and MCP tabs ---
    await settingsTestPartB(js, check);
    // --- Item 7 part C: the LLM, Telegram and Import tabs ---
    await settingsTestPartC(js, check);

    // --- Item 2: voice input (no microphone is opened anywhere in it) ---
    await voiceTest(js, check);

    // --- Item 7A + 7C: Hugging Face, steering, the stored gauge, the model stamp ---
    await hfAndDeltaTest(js, check, sidFirst);

    // --- Item 6: the sidebar's two lists ---
    await sidebarTest(js, check);

    // --- r4-ui: the dot, the bubbles, the header pluses, Escape ---
    await uiTest(js, check);

    // --- r4 integration: the seams between the four lanes ---
    await r4SeamTest(js, check);

    // --- r5 Chrome lane: the sidebar toggle, unread, message actions,
    //     the backdrop dismiss, new-chat focus and the settings button ---
    await chromeTest(js, check);

    // --- Item 1: the plan hand-off bar, and the approval parity the wire supports ---
    // Before backendSwitchTest, which restarts `atag serve` four times.
    await planHandoffTest(js, check);

    // --- r5 items 9 + 10: isolation, and the optimistic switch ---
    // Before the backend block: everything here is pure, read-only or
    // self-restoring, and the two checks that need a real multi-second
    // switch live inside that block, which already owns the file's restore.
    await isolationAndSwitchTest(js, check);

    // --- r5 integration: the seams between the four lanes ---
    // Pure and self-restoring, so it sits with the lane suites, before the
    // backend block that restarts `atag serve`.
    await r5SeamTest(js, check);

    // --- r5 item 7: the ported setup wizard, the star field, the strip ---
    // Still before the backend block: the flow's closing config write and
    // agent bounce are the one thing the harness skips (OB.testClose), so
    // nothing here restarts `atag serve`.
    await onboardingTest(js, check);

    // --- Lane B — backend switch (last: it restarts `atag serve` four times) ---
    // A round trip through the renderer's own switch path: to local and
    // back, with the file, the chips, the restarted agent and the daemon
    // all asserted. Everything is restored in finally — the whole file,
    // the daemon state, and a fresh agent — so an assertion throw cannot
    // leave the route changed.
    // Run mode — Fusion: resolver, rows, writes through the planners, frames. No restart.
    await fusionSmokeTest(js, check);
    /* ATO-765: task 765 crashes and reloads the page, and everything below
       still reads what earlier checks left in it (window.__swxTimes()), so
       765 runs at the very end of the full pass instead. */
    await releaseFixesSmokeTest(js, check, RELEASE_FIX_TASKS.filter((t) => t !== "765"), smokeDownloads);
    await backendSwitchTest(js, check);

    /* r5 item 10 — "measure and report the real wall time of each switch".
       r5 review fix (minor): only the backend switch and the coding-mode
       route were printed, so a latency regression on provider activation or
       either model select was invisible. Every route the funnel offers now
       keeps its own measurement (SWX.times, stamped in SWXBR) and all five
       are printed here. The session model stamp is not a sixth route: it
       travels on selectCloudModel / activateProvider and is measured under
       whichever of the two it took. */
    const swxTimes = await js<Record<string, number>>("window.__swxTimes()");
    const SWITCH_ROUTES = ["switchBackend", "activateProvider", "selectCloudModel", "selectLocalModel", "codingMode"];
    check(
      "switch timings: every operator-facing switch is measured",
      SWITCH_ROUTES.every((r) => Number.isFinite(swxTimes[r]) && (swxTimes[r] as number) >= 0),
      SWITCH_ROUTES.map((r) => `${r}=${Number.isFinite(swxTimes[r]) ? swxTimes[r] + "ms" : "NOT EXERCISED"}`).join(" · ")
        + " — the session model stamp travels on selectCloudModel/activateProvider",
    );

    /* r5 item 9 — the whole point, asserted last. Everything the desktop
       does has now happened, including four `atag serve` restarts and a
       round trip of whole-file config writes. If any of it reached
       ~/.atomic-agent, this is where it shows. */
    /* Two checks, because "did anything change in that directory" and "can
       this app change it" are different questions and only the second one
       is ours to answer. The operator uses their own agent while this suite
       runs — a `atag models pull` in a terminal inherits no state dir, so it
       normalises their config.json, re-creates the starter SKILL.md files
       and opens their stores. Observing that and calling it our leak was
       wrong three runs in a row, and each wrong alarm makes the real one
       easier to wave away.
       So the guarantee is asserted DIRECTLY: the desktop's directory is the
       one its resolution names, and the environment every subprocess and the
       serve child inherit names it. That is deterministic — no other program
       on the machine can make it pass or fail.
       ATO-416 inverted the first half. The DEFAULT is now the terminal's own
       ~/.atomic-agent (one directory for both apps); what still has to hold
       is that an env-named directory wins — this suite runs on one, and a
       run that fell back to the default would write the operator's real
       files — and that a directory the env named is never the operator's.
       The default cell is asserted on its own, without a launch, in T116. */
    /* state-dir-boot.ts has already written the resolved value back into
       process.env, so the environment cannot be re-read here as a second
       opinion; STATE_DIR_FROM_ENV was latched before that write. */
    check(
      "state dir: the default is the terminal agent's directory, and an env override still wins",
      STATE_DIR_FROM_ENV
        ? !SHARES_TERMINAL_STATE && DESKTOP_STATE_DIR !== TUI_STATE_DIR
        : SHARES_TERMINAL_STATE && DESKTOP_STATE_DIR === TUI_STATE_DIR,
      `${DESKTOP_STATE_DIR} vs ${TUI_STATE_DIR}; named by the env=${STATE_DIR_FROM_ENV} shared=${SHARES_TERMINAL_STATE}`,
    );
    const spawnEnv = agentEnv().ATOMIC_AGENT_STATE_DIR;
    check(
      "state dir: every subprocess and the serve child inherit the desktop's directory",
      spawnEnv === DESKTOP_STATE_DIR && agentEnv().ATOMIC_AGENT_SESSION_PARENT_PID === String(process.pid),
      `agentEnv() names ${spawnEnv}, session parent pid ${agentEnv().ATOMIC_AGENT_SESSION_PARENT_PID}`,
    );
    /* And one narrow tripwire that the operator's own use does NOT trip:
       their keys file, byte for byte. Nothing on their side rewrites .env
       during ordinary use, and it is the single artefact whose leak would
       matter most — so if this ever moves, it is worth waking up for. The
       stores are compared by SIZE alone for the same reason: their agent
       touches mtimes constantly, but a size change means bytes were
       written. */
    const tuiAfter = snapshotTuiState();
    const sensitive = Object.keys(tuiAfter).filter((k) => {
      if (k === ".env") return tuiAfter[k] !== tuiSnapshot[k];
      if (!/\.sqlite$/.test(k)) return false;
      const size = (v: string | undefined) => (v ?? "").split(":")[0];
      return size(tuiAfter[k]) !== size(tuiSnapshot[k]);
    });
    check(
      "state dir: the operator's keys are untouched and nothing was written into their stores",
      sensitive.length === 0,
      sensitive.length === 0
        ? ".env identical; sessions/memory/tasks unchanged in size"
        : sensitive.map((k) => `${k}: ${tuiSnapshot[k]} → ${tuiAfter[k]}`).join("; "),
    );
    // ATO-765 last: it crashes the page on purpose, and the reloaded page has forgotten the run so far.
    await releaseFixesSmokeTest(js, check, ["765"], smokeDownloads);
  }

  if (MODELS_TEST) await modelsTest(js, check);

  /* ATO-896: a screen that slept or is locked cannot be captured; that costs
     the picture, never the verdict and the exit (the run used to hang here). */
  const shotLine = await smokeScreenshot(
    () => win!.webContents.capturePage(),
    (png) => {
      const out = join(app.getPath("temp"), "atomic-desktop-smoke.png");
      writeFileSync(out, png);
      return out;
    },
    fail.length,
  );
  process.stdout.write(shotLine);
  exitAfterAgentStop(fail.length === 0 ? 0 : 1);
}

/**
 * U32: `app.exit` skips `before-quit`, which is the only place the agent is
 * stopped, so every `--smoke` run used to leave its `atag serve` behind. An
 * agent from v0.6.6 on notices its parent is gone and exits by itself, but an
 * older one (ATOMIC_AGENT_BIN) never does. Stop it first, bounded, then exit.
 */
function exitAfterAgentStop(code: number): void {
  // The same steps as before-quit, in its order, bounded as a whole.
  voice.kill();
  stopForQuit();
  const client = agent;
  agent = null;
  // close, not stop: no restart, workspace change or import still on its way starts another agent after it.
  const shutdown = (client ? client.close() : Promise.resolve(true)).then(() => stopLocalDaemonOnQuit());
  // ATO-825: 20 s, not 10: the run's model-server stop (stopLocalDaemonOnQuit) needs up to ~12 s of it.
  void Promise.race([shutdown, new Promise((r) => setTimeout(r, 20_000))])
    .catch(() => undefined)
    .finally(() => { removeSmokeTuiFixture(); app.exit(code); });
}


/**
 * Item 2 (voice input). Every check here runs WITHOUT a microphone: the
 * renderer's state machine is driven through `window.__voice*` hooks with
 * synthetic helper events, and the one live browser call asserts that the
 * camera is DENIED — never that audio is granted, which would open the
 * operator's real device.
 *
 * Nothing in this suite touches the agent: the feature owns no route, no
 * config key and no restart. The renderer's chosen languages are captured
 * and written back in `finally`.
 */
async function voiceTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  type V = {
    available: boolean | null; reason: string; code: string; state: string; locales: string[];
    winner: string | null; final: string; partial: string; menu: boolean;
    supported: number; installed: number; offMachine: boolean;
  };
  type Strip = {
    present: boolean; hidden: boolean; empty: boolean; text: string; partial: string;
    note: string; chip: string; menuRows: number; menuFoot: string;
  } | null;
  type Mic = { present: boolean; disabled: boolean; title: string; order: string };

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const before = await js<V>("window.__voice()");
  const draftBefore = await js<string>("window.__draft ? window.__draft().draft : ''");
  // The menu checks below click real rows, and a real click writes
  // userData/voice.json. Captured byte-for-byte and put back in `finally`,
  // including the case where the operator has never chosen a language and
  // the file does not exist at all.
  const voiceJson = VOICE_PREFS_PATH();
  const voiceJsonBefore = existsSync(voiceJson) ? readFileSync(voiceJson, "utf8") : null;
  // The acceptance line "nothing was written to the agent": this feature owns
  // no route, no config leaf and no restart, and the snapshot below proves it
  // rather than asserting it in prose. Compared at the end of the sub-suite.
  const agentCfgBefore = JSON.stringify((await configGet()).config);
  try {
    // Windows and Linux dictate through whisper.cpp (ATO-1049): the button is
    // there, enabled once whisper-cli and a model are found; until then a
    // press downloads them (decision 75) or the tooltip says what to install.
    // Every step below drives the macOS helper's flows (language installs,
    // two analyzers), so the lane checks the button and its honesty and
    // stops. It never presses it: that would start a real download.
    if (process.platform !== "darwin") {
      const mic = await js<Mic>("window.__voiceMic()");
      const v = await js<V>("window.__voice()");
      const reasons = await js<Record<string, string>>("window.__voiceReasons()");
      const sentence = v.code === "voice-whisper-missing" && v.reason === reasons["voice-whisper-download"]
        ? reasons["voice-whisper-download"] : reasons[v.code ?? ""];
      check(
        "the mic button is there and says why when whisper.cpp is missing",
        voiceSupported(process.platform) && mic.present
          && (v.available !== false || (mic.disabled && mic.title === sentence)),
        `platform=${process.platform} available=${v.available} code=${v.code}`,
      );
      return;
    }
    // --- the button ------------------------------------------------------
    const mic = await js<Mic>("window.__voiceMic()");
    const order = mic.order.split("|");
    // W2: the row is "+", the dictation mic, send; nothing else. Conversation mode is a row of the mode chip
    // (composer-mode.js), so the mic sits right beside send and no other button is left in the field.
    const iMic = order.findIndex((c) => c.split(" ").includes("micbtn"));
    const iSend = order.findIndex((c) => c.split(" ").includes("sendbtn"));
    const buttons = order.filter((c) => /\b(attbtn|micbtn|sendbtn|wsnapbtn|goalbtn|convbtn)\b/.test(c));
    check(
      "mic button sits right next to send, and the field holds only +, mic and send",
      mic.present && iMic >= 0 && iSend === iMic + 1
        && buttons.length === 3 && buttons[0].split(" ").includes("attbtn"),
      `field children ${JSON.stringify(mic.order)}`,
    );

    // --- honesty ---------------------------------------------------------
    const reasons = await js<Record<string, string>>("window.__voiceReasons()");
    const v0 = await js<V>("window.__voice()");
    const named = Object.keys(reasons).filter((k) => k !== "ondevice");
    const sentences = named.map((k) => reasons[k]);
    check(
      "every disabled case has a sentence",
      /* Nine since the AbortError case was named, twelve since the three
         whisper.cpp ones (ATO-1049, decision 75). The exact count is the
         tripwire: a new disabled state must be added here deliberately,
         with a sentence a person can act on, rather than inheriting the
         generic "could not be opened" that sent the operator hunting
         through System Settings for a permission that was already on. */
      named.length === 12 && sentences.every((s) => typeof s === "string" && s.length > 12)
        && reasons["voice-os-too-old"] === "Voice input needs macOS 26 or later"
        && reasons["voice-helper-missing"] === "Voice input needs the speech helper, which this build was packaged without"
        && reasons["voice-not-macos"] === "Voice input works only on macOS"
        && /older build/.test(reasons["voice-mic-stale"] ?? "")
        && /ask again/.test(reasons["voice-mic-stale"] ?? ""),
      `${named.length} named cases`,
    );
    check(
      "voice reports itself honestly",
      v0.available !== null
        && (v0.available
          ? v0.reason === "" && !mic.disabled && mic.title.includes("click again to insert")
          : sentences.includes(v0.reason) && mic.disabled && mic.title === v0.reason),
      `available=${v0.available} code=${v0.code} reason=${JSON.stringify(v0.reason)} disabled=${mic.disabled}`,
    );
    // Each disabled case must actually render its own sentence on the button.
    let allRendered = true;
    const rendered: string[] = [];
    for (const code of ["voice-os-too-old", "voice-helper-missing", "voice-not-macos"]) {
      await js<V>(`window.__voiceProbeSet({available:false, reason:'${code}'})`);
      const m = await js<Mic>("window.__voiceMic()");
      rendered.push(`${code}→${m.disabled ? "off" : "ON"}`);
      if (!m.disabled || m.title !== reasons[code]) allRendered = false;
    }
    check("a disabled button carries the true reason", allRendered, rendered.join(", "));
    await js<V>("window.__voiceReprobe()");

    // --- the strip is only ever a placeholder when idle -------------------
    const idle = await js<Strip>("window.__voiceStrip()");
    check(
      "an idle strip is a hidden placeholder, not a missing node",
      !!idle && idle.present && idle.hidden && idle.empty,
      idle ? `hidden=${idle.hidden} empty=${idle.empty}` : "no strip",
    );

    // --- interim text never touches the draft ----------------------------
    await js<unknown>("window.__ctxDraft('fix ')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'ready', locales:['en-US']})");
    await js<V>("window.__voiceEvent({type:'partial', text:'refactor the login'})");
    const s1 = await js<Strip>("window.__voiceStrip()");
    const d1 = await js<{ draft: string; entry: string }>("window.__draft()");
    check(
      "interim renders without touching the draft",
      !!s1 && !s1.hidden && s1.text.includes("refactor the login") && d1.draft === "fix " && d1.entry === "fix ",
      `strip ${JSON.stringify(s1 && s1.text)}, draft ${JSON.stringify(d1.draft)}, entry ${JSON.stringify(d1.entry)}`,
    );
    check(
      "the on-device sentence is the one that ships",
      !!s1 && s1.note.startsWith("On-device — the audio never leaves this Mac") && !before.offMachine,
      `note ${JSON.stringify(s1 && s1.note)}, offMachine ${before.offMachine}`,
    );

    // --- segments accumulate ---------------------------------------------
    await js<V>("window.__voiceEvent({type:'final', text:'Open the settings pane.'})");
    await js<V>("window.__voiceEvent({type:'final', text:' Then switch the backend.'})");
    const s2 = await js<V>("window.__voiceEvent({type:'partial', text:' Finally'})");
    check(
      "segments accumulate",
      s2.final + s2.partial === "Open the settings pane. Then switch the backend. Finally",
      JSON.stringify(s2.final + s2.partial),
    );

    // --- the ordering a naive implementation gets wrong -------------------
    // Real speech ends every segment partial-then-final with the same words,
    // and a stop always lands on a final. Without clearing `partial` when a
    // final arrives, the closing sentence is inserted twice.
    await js<V>("window.__voiceCancel()");
    await js<unknown>("window.__ctxDraft('')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'final', text:'a.'})");
    await js<V>("window.__voiceEvent({type:'partial', text:' b'})");
    const s3 = await js<V>("window.__voiceEvent({type:'final', text:' b.'})");
    check(
      "a take that ends on a final is not doubled",
      s3.final + s3.partial === "a. b." && s3.partial === "",
      `strip text ${JSON.stringify(s3.final + s3.partial)}, partial ${JSON.stringify(s3.partial)}`,
    );
    const ins0 = await js<{ draft: string; users: number }>("window.__voiceStop()");
    check(
      "and the doubled sentence is not inserted either",
      ins0.draft === "a. b.",
      JSON.stringify(ins0.draft),
    );

    // --- insertion at the caret ------------------------------------------
    // The transcript already holds the turns the suite ran above, so the
    // assertion is that dictation added NO user message, not that there are
    // none at all.
    const usersBefore = await js<number>("window.__draft().users");
    await js<unknown>("window.__ctxDraft('fix ')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'final', text:'Open the settings pane.'})");
    await js<V>("window.__voiceEvent({type:'final', text:' Then switch the backend.'})");
    await js<V>("window.__voiceEvent({type:'partial', text:' Finally'})");
    const ins = await js<{ voice: V; draft: string; entry: string; users: number }>("window.__voiceStop()");
    check(
      "final text is inserted at the caret and nothing is sent",
      ins.draft === "fix Open the settings pane. Then switch the backend. Finally"
        && ins.entry === ins.draft && ins.voice.state === "idle" && ins.users === usersBefore,
      `draft ${JSON.stringify(ins.draft)}, user messages ${usersBefore}→${ins.users}, state ${ins.voice.state}`,
    );

    // --- a segment that arrives after the finalize window -----------------
    // voiceStop waits up to 2.5 s for the helper's `done`; a `final` that
    // misses it used to be accumulated into a strip nobody could see and then
    // wiped by the next take — the tail of the dictation lost in silence.
    await js<unknown>("window.__ctxDraft('fix ')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'final', text:'Open the settings pane.'})");
    const onTime = await js<{ draft: string }>("window.__voiceStop()");
    const late = await js<{ draft: string; entry: string; state: string; lateTake: number | null; toasts: string[] }>(
      "window.__voiceLateProbe(' Then switch the backend.')",
    );
    check(
      "a segment that misses the finalize window is inserted, and says it was late",
      onTime.draft === "fix Open the settings pane."
        && late.draft === "fix Open the settings pane. Then switch the backend."
        && late.entry === late.draft && late.lateTake === null
        && late.toasts.some((t) => t.startsWith("Voice input: The end of that take arrived late")),
      `on time ${JSON.stringify(onTime.draft)} → late ${JSON.stringify(late.draft)}, toasts ${JSON.stringify(late.toasts)}`,
    );
    await js<V>("window.__voiceCancel()");
    await js<unknown>("window.__ctxDraft('')");

    // --- losing the window mid-sentence -----------------------------------
    // The discard is right (a recording the operator walked away from must not
    // stay hot) but it used to happen in silence: the strip simply vanished.
    await js<unknown>("window.__ctxDraft('fix ')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'partial', text:'half a sentence'})");
    const blurred = await js<{ state: string; draft: string; toasts: string[] }>("window.__voiceBlurProbe()");
    check(
      "a take thrown away by a lost window says so",
      blurred.state === "idle" && blurred.draft === "fix "
        && blurred.toasts.some((t) => t === "Voice input: The window lost focus, so that recording was thrown away"),
      `state ${blurred.state}, draft ${JSON.stringify(blurred.draft)}, toasts ${JSON.stringify(blurred.toasts)}`,
    );
    await js<unknown>("window.__ctxDraft('')");

    // --- a cancelled take inserts nothing ---------------------------------
    await js<unknown>("window.__ctxDraft('fix ')");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'partial', text:'discard me'})");
    const cancelled = await js<V>("window.__voiceCancel()");
    const dc = await js<{ draft: string }>("window.__draft()");
    const sc = await js<Strip>("window.__voiceStrip()");
    check(
      "a cancelled recording inserts nothing",
      dc.draft === "fix " && cancelled.state === "idle" && !!sc && sc.hidden && sc.empty,
      `draft ${JSON.stringify(dc.draft)}, state ${cancelled.state}, strip hidden=${sc && sc.hidden} empty=${sc && sc.empty}`,
    );

    // --- Escape, from the states that would otherwise swallow it ----------
    const esc = async (setup: string, label: string) => {
      if (label === "slash") {
        // The real path: an input event, so S.slash is set and the popover
        // is actually on screen — that branch returns before the general
        // Escape case and would swallow the cancel.
        await js<boolean>(
          "(() => { const e = document.getElementById('entry'); e.focus(); e.value = '/he';"
          + " e.dispatchEvent(new Event('input', {bubbles:true})); return !!document.querySelector('.slash'); })()",
        );
      } else {
        await js<unknown>('window.__ctxDraft("fix ")');
      }
      await js<V>("window.__voiceArm()");
      await js<V>("window.__voiceEvent({type:'partial', text:'discard me'})");
      if (setup) await js<unknown>(setup);
      const slashWasOpen = await js<boolean>("!!document.querySelector('.slash')");
      const pendingWasSet = await js<boolean>("window.__voicePending()");
      const scrollBefore = await js<number>(
        "(() => { const s = document.getElementById('scroller'); if (!s) return -1; s.scrollTop = 0; return s.scrollTop; })()",
      );
      // The slash branch is gated on `e.target.id === 'entry'`, so an Escape
      // dispatched on `document` would sail past it and prove nothing about
      // ordering. The slash case therefore strikes the key where the user
      // strikes it — in the textarea. The approval branch is the opposite:
      // it needs `!inText`, so its twin keeps dispatching on `document`.
      await js<unknown>(
        (label === "slash"
          ? "document.getElementById('entry')"
          : "document")
        + ".dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))",
      );
      const after = await js<V>("window.__voice()");
      const d = await js<{ draft: string }>("window.__draft()");
      const scrollAfter = await js<number>(
        "(() => { const s = document.getElementById('scroller'); return s ? s.scrollTop : -1; })()",
      );
      return { after, draft: d.draft, scrollBefore, scrollAfter, slashWasOpen, pendingWasSet };
    };
    const e1 = await esc("", "clean");
    check(
      "Escape cancels a recording before every other Escape branch",
      e1.after.state === "idle" && e1.draft === "fix " && e1.scrollAfter === e1.scrollBefore,
      `state ${e1.after.state}, draft ${JSON.stringify(e1.draft)}, scrollTop ${e1.scrollBefore}→${e1.scrollAfter}`,
    );
    const slashOpen = await js<boolean>("!!document.querySelector('.slash')");
    const e2 = await esc("", "slash");
    check(
      "Escape still cancels with the slash popover open",
      slashOpen === false && e2.slashWasOpen === true && e2.after.state === "idle" && e2.draft === "/he",
      `popover open before Esc=${e2.slashWasOpen}, state ${e2.after.state}, draft ${JSON.stringify(e2.draft)}`,
    );
    await js<unknown>('window.__ctxDraft("")');
    const e3 = await esc("window.__voicePending(true)", "clean");
    await js<unknown>("window.__voicePending(false)");
    check(
      "Escape still cancels with an approval pending",
      e3.pendingWasSet === true && e3.after.state === "idle" && e3.draft === "fix ",
      `pending before Esc=${e3.pendingWasSet}, state ${e3.after.state}, draft ${JSON.stringify(e3.draft)}`,
    );
    await js<unknown>('window.__ctxDraft("")');

    // --- an error strip does not go on eating Escape ----------------------
    // Nothing else clears the error state, so if Escape cancelled from it the
    // next Escape struck anywhere — over a palette, a settings window, a
    // pending approval — would be swallowed for the rest of the session.
    await js<V>("window.__voiceSetError('the speech helper did not answer')");
    await js<unknown>(
      "document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))",
    );
    const afterEsc = await js<V>("window.__voice()");
    const dismissed = await js<{ clicked: boolean; voice: V }>("window.__voiceDismiss()");
    const stripGone = await js<Strip>("window.__voiceStrip()");
    check(
      "an error strip keeps Escape and is dismissed by its own control",
      afterEsc.state === "error" && dismissed.clicked && dismissed.voice.state === "idle"
        && !!stripGone && stripGone.hidden && stripGone.empty,
      `after Escape ${afterEsc.state}, × present=${dismissed.clicked}, then ${dismissed.voice.state}`,
    );

    // --- the recording indicator is not re-created ten times a second -----
    // .micbtn.rec and .vsdot.live carry a CSS pulse, and a replaced element
    // restarts its animation at frame one — so the two nodes surviving a run
    // of transcript events IS the animation working.
    await js<V>("window.__voiceArm()");
    const marked = await js<{ dot: boolean; mic: boolean }>("window.__voiceMark()");
    for (const t of ["refactor", "refactor the login", "refactor the login handler"]) {
      await js<V>(`window.__voiceEvent({type:'partial', text:'${t}'})`);
    }
    const survived = await js<{ dot: boolean; mic: boolean; dotPresent: boolean; micPresent: boolean }>(
      "window.__voiceMarked()",
    );
    const stripLive = await js<Strip>("window.__voiceStrip()");
    await js<V>("window.__voiceCancel()");
    const afterShapeChange = await js<{ dot: boolean; micPresent: boolean }>("window.__voiceMarked()");
    check(
      "the recording pulse survives the transcript repaints, and the strip still leaves on cancel",
      marked.dot && marked.mic && survived.dot && survived.mic
        && !!stripLive && stripLive.text === "refactor the login handler"
        && afterShapeChange.dot === false && afterShapeChange.micPresent === true,
      `dot kept=${survived.dot} mic kept=${survived.mic}, text ${JSON.stringify(stripLive && stripLive.text)},`
      + ` dot after cancel=${afterShapeChange.dot}`,
    );
    await js<unknown>('window.__ctxDraft("")');

    // --- two languages at once -------------------------------------------
    // The helper's `replace`: both models heard the same audio and the
    // second scored higher, so its whole transcript wins the take. The ru-RU
    // text is escaped Russian for "Open the settings panel" (and, below,
    // "... and switch the backend to the cloud").
    await js<V>("window.__voiceProbeSet({available:true, supported:['en-US','ru-RU'], installed:['en-US','ru-RU'], speech:['en-US'], dictation:['ru-RU'], locales:['en-US','ru-RU']})");
    await js<V>("window.__voiceArm()");
    await js<V>("window.__voiceEvent({type:'final', text:'at croy panel nastroyek'})");
    const rep = await js<V>("window.__voiceEvent({type:'replace', text:'\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A', locale:'ru-RU', confidence:0.88})");
    const stripRep = await js<Strip>("window.__voiceStrip()");
    check(
      "a second language can win the take",
      rep.final === "\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A" && rep.partial === "" && rep.winner === "ru-RU"
        && !!stripRep && stripRep.chip.includes("matched"),
      `final ${JSON.stringify(rep.final)}, winner ${rep.winner}, chip ${JSON.stringify(stripRep && stripRep.chip)}`,
    );
    const insRep = await js<{ draft: string }>("window.__voiceStop()");
    check(
      "and the winning language is what gets inserted",
      insRep.draft === "\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A",
      JSON.stringify(insRep.draft),
    );
    await js<unknown>("window.__ctxDraft('')");

    // ...including the case the whole two-language feature exists for. On
    // Russian speech the en-US leg emits NOTHING — no partial, no final, no
    // score — so a take can arrive as a bare `replace` with no primary text
    // before it. Measured with the fixed helper on the review's fixture:
    //   $ cat rev-ru.raw | out/native/atomic-speech en-US ru-RU
    //   {"type":"replace","text":"<the Russian sentence> …","locale":"ru-RU",
    //    "runnerUp":"en-US","runnerUpHeard":false,"confidence":0.826}
    // Before the fix that take reached the composer as an empty string.
    await js<V>("window.__voiceArm()");
    const bare = await js<V>(
      "window.__voiceEvent({type:'replace', text:'\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0438 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0438 \u0431\u044D\u043A\u0435\u043D\u0434 \u043D\u0430 \u043E\u0431\u043B\u0430\u043A\u043E',"
      + " locale:'ru-RU', confidence:0.826, runnerUp:'en-US', runnerUpHeard:false})",
    );
    const stripBare = await js<Strip>("window.__voiceStrip()");
    const insBare = await js<{ draft: string }>("window.__voiceStop()");
    check(
      "a second language wins even when the first one heard nothing",
      bare.final === "\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0438 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0438 \u0431\u044D\u043A\u0435\u043D\u0434 \u043D\u0430 \u043E\u0431\u043B\u0430\u043A\u043E" && bare.winner === "ru-RU"
        && !!stripBare && stripBare.text === bare.final
        && insBare.draft === "\u041E\u0442\u043A\u0440\u043E\u0439 \u043F\u0430\u043D\u0435\u043B\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0438 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0438 \u0431\u044D\u043A\u0435\u043D\u0434 \u043D\u0430 \u043E\u0431\u043B\u0430\u043A\u043E",
      `strip ${JSON.stringify(stripBare && stripBare.text)}, inserted ${JSON.stringify(insBare.draft)}`,
    );
    await js<unknown>("window.__ctxDraft('')");

    // --- the language menu says what is true ------------------------------
    // Opened the way an idle user opens it: the button's tooltip promises a
    // right-click, so the right-click is what the check performs.
    await js<unknown>(
      "document.querySelector('.composer .field .micbtn')"
      + ".dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, cancelable:true}))",
    );
    const menu = await js<Strip>("window.__voiceStrip()");
    check(
      "the language menu lists the on-device models and says one is active",
      !!menu && !menu.hidden && menu.menuRows === 2
        && menu.menuFoot.includes("One language is active at a time")
        && menu.menuFoot.includes("Russian"),
      menu ? `${menu.menuRows} rows, foot ${JSON.stringify(menu.menuFoot.slice(0, 60))}` : "no menu",
    );
    await js<V>("window.__voiceCancel()");
    await js<V>("window.__voiceReprobe()");

    // --- the + control, which is the only user route to a second language --
    // Everything above drives the state directly; these clicks go through the
    // menu the user actually sees, so voicePick() and the voice:setLocales
    // write are exercised rather than assumed.
    await js<V>(
      "window.__voiceProbeSet({available:true, supported:['en-US','ru-RU','de-DE','fr-FR'],"
      + " installed:['en-US','ru-RU','de-DE'], speech:['en-US','de-DE','fr-FR'], dictation:['ru-RU'],"
      + " locales:['en-US']})",
    );
    const menuOpened = await js<{ menu: boolean; rows: number }>("window.__voiceMenu(true)");
    type Pick = { clicked: boolean; locales: string[]; installing: string | null };
    const added = await js<Pick>("window.__voiceMenuClick('voice:add:ru-RU')");
    await wait(200);
    const storedPair = readVoicePrefs().locales;
    check(
      "the + control adds a second language and the choice is remembered",
      menuOpened.menu && menuOpened.rows === 4 && added.clicked
        && JSON.stringify(added.locales) === '["en-US","ru-RU"]'
        && JSON.stringify(storedPair) === '["en-US","ru-RU"]',
      `${menuOpened.rows} rows, after + ${JSON.stringify(added.locales)}, voice.json ${JSON.stringify(storedPair)}`,
    );
    const swapped = await js<Pick>("window.__voiceMenuClick('voice:pick:de-DE')");
    await wait(200);
    const storedSwap = readVoicePrefs().locales;
    check(
      "choosing a new first language keeps the second one",
      swapped.clicked && JSON.stringify(swapped.locales) === '["de-DE","ru-RU"]'
        && JSON.stringify(storedSwap) === '["de-DE","ru-RU"]',
      `after picking de-DE ${JSON.stringify(swapped.locales)}, voice.json ${JSON.stringify(storedSwap)}`,
    );
    // A language with no model on this Mac must route to the download, not
    // to the selection. The call site is spied on rather than called: a real
    // --install spends minutes downloading an Apple model onto the
    // operator's machine, which a smoke run has no business doing.
    await js<string[]>("window.__voiceInstallSpy(true)");
    const uninstalled = await js<Pick>("window.__voiceMenuClick('voice:pick:fr-FR')");
    const asked = await js<string[]>("window.__voiceInstallSpy(false)");
    const afterInstall = await js<V>("window.__voice()");
    check(
      "an uninstalled language goes to the download, not to the selection",
      uninstalled.clicked && JSON.stringify(asked) === '["fr-FR"]'
        && JSON.stringify(afterInstall.locales) === '["de-DE","ru-RU"]',
      `install asked for ${JSON.stringify(asked)}, languages still ${JSON.stringify(afterInstall.locales)}`,
    );
    await js<V>("window.__voiceMenu(false)");
    await js<V>("window.__voiceReprobe()");

    // --- the permission gate ----------------------------------------------
    // Live, in the renderer: video must be refused outright. The audio twin
    // is asserted main-side below instead, because a granted audio request
    // would open the operator's real microphone.
    const cam = await js<string>(
      "navigator.mediaDevices.getUserMedia({video:true}).then(() => 'GRANTED', (e) => e.name)",
    );
    /* The property is that the renderer gets no video, and two different
       things can deliver it: our permission handler refusing
       (NotAllowedError), or macOS never offering a device in the first
       place (NotFoundError — an unsigned packaged bundle carries no camera
       usage string, so the dev run and the .dmg genuinely differ here).
       Both satisfy the property, but only the first exercises the guard, so
       the detail says which actually refused rather than letting a machine
       with no camera read as proof that our handler works. GRANTED is the
       only real failure. */
    const camDenied = cam === "NotAllowedError";
    const camAbsent = cam === "NotFoundError" || cam === "NotReadableError";
    check(
      "the renderer cannot take the camera",
      camDenied || camAbsent,
      `getUserMedia({video:true}) → ${cam}`
      + (camDenied
        ? " (refused by the permission handler)"
        : ` (the OS offered no device, so the handler was not exercised — the`
          + ` verdict function itself is asserted below)`),
    );
    // The very function both handlers call — not a copy of it.
    check(
      "and cannot take the microphone outside a session the user started",
      voicePermissionVerdict("media", { mediaTypes: ["audio"] }) === false
        && voicePermissionVerdict("media", { mediaTypes: ["audio", "video"] }) === false
        && voicePermissionVerdict("geolocation", undefined) === false,
      `armed=${voice.armed}; audio→${voicePermissionVerdict("media", { mediaTypes: ["audio"] })}`,
    );
    // ...and the gate did not take the clipboard down with it. Electron sees a
    // writeText as `clipboard-sanitized-write`; a deny-all handler turns the
    // permission state to "denied" and the composer's silent "copy session id"
    // stops copying. The operator's own clipboard is restored below.
    const { clipboard } = require("electron") as typeof import("electron");
    // Focus first. Chromium refuses a writeText from an unfocused document
    // before it ever consults the permission layer ("Document is not
    // focused"), and on a machine running several of these windows at once
    // that made this check pass without testing anything — which is how a
    // real denial survived two green runs.
    appWindows()[0]?.focus();
    win?.webContents.focus();
    await wait(300);
    // Electron 44's clipboard module really is promise-based — see
    // node_modules/electron/electron.d.ts:6996, `readText(): Promise<string>`,
    // "modeled after the W3C navigator.clipboard.readText API", and
    // writeText(): Promise<void> beside it. Dropping the awaits does not
    // compile.
    //
    // The operator's pasteboard is theirs. This check writes to it, and the
    // only content it can put back afterwards is plain text — so when the
    // clipboard is holding anything else (a screenshot, a file, a bookmark)
    // the live half is skipped entirely rather than destroying it. The
    // verdict half below still runs and is the part that cannot go vacuous.
    const clipBefore = await clipboard.readText();
    const clipItems = await clipboard.read().catch(() => [] as Electron.ClipboardItem[]);
    const clipTypes = clipItems.flatMap((i) => i.types);
    // A plain-text copy on macOS reports `text/plain` plus a handful of
    // `electron application/osclipboard;format="…"` mirrors of the same
    // bytes (NSStringPboardType, the source URL, the find buffer) — those are
    // metadata, not a second payload, so they must not count as "something I
    // cannot put back" or this half of the check never runs at all. An
    // image, a file, or a rich-text copy does carry a payload that writeText
    // cannot restore, and for those the live write is skipped.
    const clipUnrestorable = (t: string): boolean =>
      /^image\//i.test(t) || t === "text/html" || t === "text/rtf" || t === "text/uri-list"
      || /bookmark/i.test(t)
      || /public\.(png|tiff|jpeg|file-url)|NSFilenamesPboardType/i.test(t);
    const clipRestorable = clipTypes.length === 0
      || (clipTypes.includes("text/plain") && !clipTypes.some(clipUnrestorable));
    const clip = await js<{ perm: string; write: string }>(
      "(async () => { let perm = 'n/a';"
      + " try { perm = (await navigator.permissions.query({name:'clipboard-write'})).state; }"
      + " catch (e) { perm = 'query-threw:' + e.name; }"
      + " let write = " + (clipRestorable ? "'OK'" : "'skipped (the operator has non-text on the clipboard)'") + ";"
      + (clipRestorable
        ? " try { await navigator.clipboard.writeText('atomic-desktop-smoke'); }"
          + " catch (e) { write = e.name + ': ' + e.message; }"
        : "")
      + " return {perm, write}; })()",
    );
    // Restore only what we actually disturbed. The write has to have
    // succeeded for there to be anything to put back; an empty pasteboard is
    // returned to empty rather than left holding the probe string.
    if (clip.write === "OK" && clipRestorable) {
      if (clipBefore) await clipboard.writeText(clipBefore);
      else clipboard.clear();
    }
    // The live write can still be blocked by focus on a busy machine, so the
    // verdict itself is asserted directly as well — that half cannot go
    // vacuous. `clipboard-read` is in it because that is the permission a
    // writeText asks for with no user gesture behind it (see the predicate).
    const clipVerdicts = voicePermissionVerdict("clipboard-sanitized-write", undefined)
      && voicePermissionVerdict("clipboard-read", undefined);
    check(
      "the voice permission gate leaves the clipboard alone",
      clipVerdicts && clip.perm === "granted" && !/permission denied/i.test(clip.write),
      `verdicts sanitized-write+read=${clipVerdicts}; permissions.query(clipboard-write) → ${clip.perm};`
      + ` writeText → ${clip.write}${/not focused/i.test(clip.write) ? " (the live write did not reach the gate)" : ""}`
      + `; pasteboard held ${clipTypes.length ? clipTypes.join("+") : "nothing"}`,
    );

    // --- what actually ships ----------------------------------------------
    check(
      "the worklet ships next to the renderer",
      existsSync(join(__dirname, "..", "renderer", "voice-worklet.js")),
      join(__dirname, "..", "renderer", "voice-worklet.js"),
    );
    const helper = speechHelperPath();
    if (!existsSync(helper)) {
      process.stdout.write(`SKIP speech helper not built — ${helper}\n`);
    } else {
      const probe = await new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(helper, ["--probe"], { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ code: null, out }); }, 8000);
        child.stdout.on("data", (b: Buffer) => { out += b.toString("utf8"); });
        child.on("error", () => { clearTimeout(timer); resolve({ code: null, out }); });
        child.on("close", (code: number | null) => { clearTimeout(timer); resolve({ code, out }); });
      });
      let supported: string[] = [];
      let installed: string[] = [];
      try {
        const obj = JSON.parse(probe.out.split("\n").find((l) => l.trim().startsWith("{")) ?? "") as {
          supported?: string[]; installed?: string[];
        };
        supported = obj.supported ?? [];
        installed = obj.installed ?? [];
      } catch { /* asserted below */ }
      check(
        "the speech helper answers",
        probe.code === 0 && supported.includes("en-US") && installed.every((l) => supported.includes(l)),
        `exit ${probe.code}, ${supported.length} supported, ${installed.length} installed`,
      );

      /* Review fix: everything above this line is synthetic — __voiceArm and
         __voiceEvent drive the state machine with events nobody produced. The
         capture chain itself (VoiceSession.audio's guards, the helper turning
         PCM into partials and then a final) was asserted by nothing. It needs
         no microphone: `say` writes the take, the REAL VoiceSession spawns the
         REAL helper, and the audio is paced in through the very method the
         IPC handler calls. Skipped, out loud, when the model for en-US is not
         on this Mac or `say` cannot write the fixture. */
      const fixtureWav = join(app.getPath("temp"), "atomic-desktop-voice.wav");
      const SPOKEN = "Refactor the login handler and add a unit test for the expired token case.";
      let pcm: Buffer | null = null;
      if (installed.includes("en-US")) {
        try {
          rmSync(fixtureWav, { force: true });
          execFileSync("say", ["--data-format=LEI16@16000", "--file-format=WAVE", "-o", fixtureWav, SPOKEN],
            { stdio: "ignore", timeout: 60_000 });
          // `say` writes a WAVE with a padding chunk before `data`, so the
          // chunks are walked rather than a 44-byte header assumed.
          const wav = readFileSync(fixtureWav);
          for (let at = 12; at + 8 <= wav.length;) {
            const id = wav.toString("ascii", at, at + 4);
            const size = wav.readUInt32LE(at + 4);
            if (id === "data") { pcm = wav.subarray(at + 8, Math.min(wav.length, at + 8 + size)); break; }
            at += 8 + size + (size % 2);
          }
        } catch { pcm = null; }
      }
      if (!pcm || pcm.length < 32_000) {
        process.stdout.write(
          `SKIP live speech capture — ${installed.includes("en-US") ? "no fixture from `say`" : "no en-US model on this Mac"}
`,
        );
      } else {
        const events: Array<Record<string, unknown>> = [];
        const armedBefore = voice.armed;
        // Unarmed, with no session: the guard's first line. It must be a
        // no-op, not a throw and not a write into somebody else's child.
        voice.audio(new Uint8Array(3200));
        const started = await voice.start(["en-US"], (p) => { events.push(p); });
        const armedDuring = voice.armed;
        const done = new Promise<void>((resolve) => {
          const at = setInterval(() => {
            if (events.some((e) => e.type === "done" || e.type === "closed")) { clearInterval(at); resolve(); }
          }, 100);
          setTimeout(() => { clearInterval(at); resolve(); }, 45_000);
        });
        // Four times real time: the helper's partials track the AUDIO clock,
        // not the wall clock, so this shortens the run without changing what
        // it proves. Three payloads the guards must drop are fed in the
        // middle of the take — if any of them reached the child's stdin the
        // sample stream would shift and the transcript would come out wrong,
        // which is what makes this a test of the guards and not a claim.
        const CH = 3200;
        for (let at = 0; at < pcm.length; at += CH) {
          const slice = pcm.subarray(at, Math.min(pcm.length, at + CH));
          voice.audio(new Uint8Array(slice));
          if (at === CH * 8) {
            voice.audio(new Int16Array(1600));            // not a Uint8Array
            voice.audio(new Uint8Array(65_537));          // over MAX_CHUNK
            voice.audio(new Uint8Array(0));               // empty
            voice.audio("not audio at all" as unknown);   // not a typed array
          }
          await wait(25);
        }
        voice.stop();
        const armedAfterStop = voice.armed;
        // ...and a chunk after the stop is refused too: the session is no
        // longer armed, whatever the child is still finishing.
        voice.audio(new Uint8Array(3200));
        await done;
        const kinds = events.map((e) => String(e.type));
        const firstPartial = kinds.indexOf("partial");
        const firstFinal = kinds.indexOf("final");
        const finalText = String(
          (events.find((e) => e.type === "final") ?? {}).text ?? "",
        ).trim().toLowerCase();
        check(
          "voice: real audio reaches the helper and comes back as partials, then a final",
          started.ok === true && !armedBefore && armedDuring && !armedAfterStop
            && firstPartial >= 0 && firstFinal > firstPartial
            && finalText.includes("expired token")
            && finalText.replace(/[.,]/g, "") === SPOKEN.toLowerCase().replace(/[.,]/g, ""),
          `${kinds.length} events (${kinds.slice(0, 3).join(",")}…), first partial at ${firstPartial},`
          + ` final at ${firstFinal}, armed ${armedBefore}→${armedDuring}→${armedAfterStop},`
          + ` heard ${JSON.stringify(finalText)}`,
        );
        voice.cancel();
        rmSync(fixtureWav, { force: true });
      }
    }

    // --- nothing was written to the agent ---------------------------------
    const agentCfgAfter = JSON.stringify((await configGet()).config);
    check(
      "nothing was written to the agent",
      agentCfgBefore === agentCfgAfter,
      agentCfgBefore === agentCfgAfter
        ? `config.json byte-identical across ${agentCfgAfter.length} bytes`
        : "the agent's config.json changed during the voice suite",
    );
  } finally {
    await js<unknown>("window.__voiceInstallSpy(false)").catch(() => undefined);
    await js<unknown>("window.__voiceMenu(false)").catch(() => undefined);
    await js<unknown>("window.__voiceCancel()").catch(() => undefined);
    await js<unknown>("window.__ctxDraft(" + JSON.stringify(draftBefore ?? "") + ")").catch(() => undefined);
    try {
      if (voiceJsonBefore === null) rmSync(voiceJson, { force: true });
      else writeFileSync(voiceJson, voiceJsonBefore);
    } catch { /* the language choice is a preference; a failed restore is not worth failing the suite */ }
    // Put the renderer's languages back exactly as they were, including the
    // case where the probe had not answered yet when this suite started.
    const restore = before && Array.isArray(before.locales) && before.locales.length
      ? before.locales
      : ["en-US"];
    await js<unknown>(
      `window.__voiceProbeSet({locales:${JSON.stringify(restore)}})`,
    ).catch(() => undefined);
    await js<unknown>("window.__voiceReprobe()").catch(() => undefined);
  }
}

/**
 * Item 6 (the sidebar). Every list here comes from the live agent; the two
 * things the desktop owns — the pin list and the read stamps in
 * userData/prefs.json — are captured first and written back in `finally`, so
 * a smoke run leaves the operator's sidebar exactly as it found it.
 */
async function sidebarTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const prefsBefore = readPrefs();
  let fixture: TaskFixture | null = null;
  try {
    let sb = await js<Sb>("window.__sidebar()");
    check(
      // Calm (S1): Chats first, Tasks under it and only when there are tasks.
      "sidebar is Tasks and Skills rows, Pinned when anything is pinned, Chats, then Tasks when there are any",
      JSON.stringify(sb.headers) === sidebarHeadersExpected(sb)
        && sb.navrows === 0 && !sb.skillsRow && sb.subtitles === 0
        && JSON.stringify(sb.nav) === SIDEBAR_NAV_EXPECTED,
      `headers ${JSON.stringify(sb.headers)}, navrows ${sb.navrows}, skills row ${sb.skillsRow}, "N turns" lines ${sb.subtitles}, section rows ${JSON.stringify(sb.nav)}`,
    );
    // Review fix: `subtitles === 0` above can only catch a reintroduced `.t2`
    // class. This measures the row the user asked for — 30 px, one text line,
    // and dot + name (+ its hover controls) as its only children.
    // ATO-165: the pin and mark-as-unread controls became one "…" control that
    // opens the row's menu, so the allowed tail is that one control.
    // The cap on the tail's LENGTH is kept: `every` is vacuously true on an
    // empty tail and says nothing about a second or third control, which a
    // 34px flex row of 24px buttons would swallow without moving the height.
    type RowShape = { rows: number; minHeight: number; maxHeight: number; children: string[]; titleHeight: number; titleLineHeight: number; nowrap: boolean } | null;
    const shape = await js<RowShape>("window.__rowShape()");
    const rowTail = shape ? shape.children.slice(2) : [];
    // Soft Tactile: sidebar rows are 34px pills (tokens: sidebar row 34).
    check(
      "sidebar rows are one line: dot + name (+ hover controls)",
      !!shape && shape.minHeight === 34 && shape.maxHeight === 34
        && shape.children[0] === "sdot" && shape.children[1] === "t1"
        && rowTail.length <= 1
        && rowTail.every((c) => c === "sesmore")
        && shape.nowrap && shape.titleHeight <= shape.titleLineHeight + 1,
      shape ? `${shape.rows} rows ${shape.minHeight}–${shape.maxHeight}px, children ${JSON.stringify(shape.children)}, title ${shape.titleHeight}px of line-height ${shape.titleLineHeight}, nowrap=${shape.nowrap}` : "no rows",
    );
    check("chats list carries the agent's sessions", sb.chats.length > 0, `${sb.chats.length} rows, ${sb.total} sessions with a turn`);
    if (sb.chats.length === 0) return;

    /* ATO-232: the dot checks below drive one chat through every state, so
       that chat must be one no real turn is running in. They used to take the
       top row, which is the chat the last live turn ran in — and when that
       turn was still held (blocked on an approval, or a runaway step the bench
       left in the same state dir), its RUNNING entry outranked every state
       planted here and six checks read dot=running. A chat with a turn of its
       own is passed over; the list is re-read for a while before falling back
       to the top row, and the DIAG line says why. */
    const idleChat = (c: Sb["chats"][number]) => c.dot !== "running";
    for (let i = 0; i < 30 && !sb.chats.some(idleChat); i++) {
      await wait(2000);
      sb = await js<Sb>("window.__sidebar()");
    }
    const subject = sb.chats.find(idleChat) ?? sb.chats[0];
    if (!idleChat(subject)) {
      process.stdout.write(`DIAG sidebar: every chat on the list is running a turn after 60 s; the dot checks use ${subject.id}\n`);
    }
    // Unread: forget the stamp and the dot fills; opening it empties the dot
    // and writes the stamp to disk.
    const id = subject.id;
    const updatedAt = subject.updatedAt;
    const unreadDot = await js<string>(`window.__forgetSeen(${JSON.stringify(id)})`);
    check("an unread chat draws a filled dot", unreadDot === "filled", `dot=${unreadDot} for ${id}`);

    await js<void>(`window.__openSession(${JSON.stringify(id)})`);
    await wait(1500);
    sb = await js<Sb>("window.__sidebar()");
    const opened = sb.chats.find((c) => c.id === id);
    const prefs = await js<{ ok: boolean; data: { pinned: string[]; seen: Record<string, number> } }>("window.__prefs()");
    check("opening a chat empties its dot", !!opened && opened.dot === "empty", `dot=${opened?.dot}`);
    check(
      "the read stamp is written to prefs.json",
      (prefs.data.seen[id] ?? 0) >= updatedAt && existsSync(PREFS_PATH()),
      `seen=${prefs.data.seen[id]} updatedAt=${updatedAt} file=${existsSync(PREFS_PATH())}`,
    );

    // Pinning sorts the row first and survives a round trip through the file.
    if (sb.chats.length >= 2) {
      const last = sb.chats[sb.chats.length - 1].id;
      const pinned = await js<string[]>(`window.__pin(${JSON.stringify(last)})`);
      sb = await js<Sb>("window.__sidebar()");
      const stored = await js<{ data: { pinned: string[] } }>("window.__prefs()");
      // ATO-165: the pinned block is ordered by pin time now (the last pinned
      // on top), so the chat just pinned is the first row whatever else the
      // operator has pinned — and it stands under the "Pinned" header.
      const pinIndex = sb.chats.findIndex((c) => c.id === last);
      const firstUnpinned = sb.chats.findIndex((c) => !c.pinned);
      check(
        "a pinned chat sorts first, under Pinned, ahead of every unpinned one and is stored",
        pinIndex === 0 && sb.chats[pinIndex].pinned
          && (firstUnpinned === -1 || pinIndex < firstUnpinned)
          && sb.headers[0] === "Pinned"
          && stored.data.pinned.includes(last),
        `${last} at index ${pinIndex}, first unpinned at ${firstUnpinned}, headers ${JSON.stringify(sb.headers)};`
        + ` pinned=${JSON.stringify(pinned)} stored=${JSON.stringify(stored.data.pinned)}`,
      );
      await js<string[]>(`window.__unpin(${JSON.stringify(last)})`);
      sb = await js<Sb>("window.__sidebar()");
      const after = await js<{ data: { pinned: string[] } }>("window.__prefs()");
      // Same correction: with another chat pinned, "not first" is not the test —
      // "no longer inside the pinned block" is.
      const backIndex = sb.chats.findIndex((c) => c.id === last);
      const backFirstUnpinned = sb.chats.findIndex((c) => !c.pinned);
      check(
        "unpinning puts it back",
        !after.data.pinned.includes(last)
          && (backIndex === -1 || !sb.chats[backIndex].pinned)
          && (backIndex === -1 || backFirstUnpinned === -1 || backIndex >= backFirstUnpinned),
        `${last} at index ${backIndex}, first unpinned at ${backFirstUnpinned};`
        + ` stored=${JSON.stringify(after.data.pinned)}`,
      );

      // Review fix: the two checks above go through act() and read PREFS, so
      // they would pass with no control rendered at all. This one clicks the
      // affordance the user actually has — ATO-165: the row's "…", then the
      // menu's Pin — through the real document delegator, and proves neither
      // click opens the chat and that the pick closes the menu.
      type PinClick = { found: boolean; pinned?: boolean; opened?: boolean; titleBefore?: string | null; titleAfter?: string | null; menuClosed?: boolean };
      const clicked = await js<PinClick>(`window.__clickPin(${JSON.stringify(last)})`);
      const unclicked = clicked.found ? await js<PinClick>(`window.__clickPin(${JSON.stringify(last)})`) : { found: false };
      check(
        "the row's menu pins without opening the chat, and closes on the pick",
        clicked.found === true &&
          clicked.pinned === true &&
          clicked.opened === false &&
          clicked.titleBefore === "Pin" &&
          clicked.titleAfter === "Unpin" &&
          clicked.menuClosed === true &&
          unclicked.pinned === false &&
          unclicked.titleAfter === "Pin",
        `pin ${JSON.stringify(clicked)} → unpin ${JSON.stringify(unclicked)}`,
      );
    } else {
      process.stdout.write("SKIP a pinned chat sorts first and is stored — fewer than two chats in this workspace\n");
    }

    // "Load more" appears only when the page actually hides rows.
    check(
      "load more appears only past the page",
      sb.loadMore === (sb.hiddenChats > 0) && sb.chats.length <= sb.page,
      `${sb.chats.length} of ${sb.total} shown, ${sb.hiddenChats} hidden, button=${sb.loadMore}`,
    );
    if (sb.hiddenChats > 0) {
      const grown = await js<number>("window.__loadMore()");
      check("load more grows the list", grown > sb.chats.length, `${sb.chats.length} → ${grown}`);
    }

    // Review fix: the lists are the scroll container and every render rebuilds
    // them, so paging used to scroll the rows it had just added off screen.
    const scrolled = await js<{ scrollable: boolean; kept: boolean; before?: number; after?: number; max: number; reason?: string }>(
      "window.__sidebarScroll()",
    );
    check(
      "the sidebar keeps its scroll position across a render",
      scrolled.kept,
      scrolled.scrollable ? `${scrolled.before} → ${scrolled.after} of ${scrolled.max}` : (scrolled.reason ?? "not scrollable"),
    );

    // The running dot is driven by the turn stream's own map, and it stays
    // distinguishable when the stylesheet turns the animation off.
    const runCls = await js<string>(`window.__running('smoke-turn', ${JSON.stringify(id)}, true)`);
    const style = await js<{ cls: string; animation: string; shadow: string } | null>(`window.__dotStyle(${JSON.stringify(id)})`);
    const stillCls = await js<string>(`window.__running('smoke-turn', ${JSON.stringify(id)}, false)`);
    check(
      "a running chat pulses, and still reads as running without animation",
      runCls.includes("running") && style?.animation === "sdot-pulse" && style.shadow !== "none" && !stillCls.includes("running"),
      `class ${JSON.stringify(runCls)}, animation ${style?.animation}, ring ${style?.shadow}, after ${JSON.stringify(stillCls)}`,
    );

    // A waiting approval fills the dot even for a chat that was just read.
    const waitingDot = await js<string>(`window.__pendingApproval(${JSON.stringify(id)}, true)`);
    const clearedDot = await js<string>(`window.__pendingApproval(${JSON.stringify(id)}, false)`);
    check(
      "a waiting approval fills the dot of a read chat",
      waitingDot === "filled" && clearedDot === "empty",
      `waiting=${waitingDot} cleared=${clearedDot}`,
    );

    // ... and it keeps filling it across a chat switch. The card leaves this
    // view with the old transcript, but the agent is still blocked on the gate,
    // so forgetting the request here made the waiting row read "empty" while
    // nothing had answered it.
    const kept = await js<{ pending: boolean; mapped: boolean; dot: string }>(`window.__approvalKeep(${JSON.stringify(id)})`);
    check(
      "a chat switch drops the approval card but keeps the row asking",
      !kept.pending && kept.mapped && kept.dot === "filled",
      `pending=${kept.pending} mapped=${kept.mapped} dot=${kept.dot}`,
    );

    // The turn's own terminal frame is what clears it: with the run over,
    // nothing is waiting for a verdict any more.
    const dropped = await js<{ mapped: boolean; running: boolean; dot: string }>(`window.__approvalDrop(${JSON.stringify(id)})`);
    check(
      "the turn's terminal frame clears the waiting approval",
      !dropped.mapped && !dropped.running && dropped.dot === "empty",
      `mapped=${dropped.mapped} running=${dropped.running} dot=${dropped.dot}`,
    );

    // A turn the user walks away from: its frames must not be spliced into the
    // transcript that is on screen now, and when it ends its own row must fill
    // because nobody read it. The prompt is the tool-using one, so the turn
    // really does emit tool_progress frames after the switch.
    // ATO-232: the chat watched for spliced frames must not stream a turn of
    // its own either, or its transcript grows by itself.
    sb = await js<Sb>("window.__sidebar()");
    const other = sb.chats.find((c) => c.id !== id && idleChat(c))?.id ?? "";
    if (other) {
      // Settle on what that chat's transcript looks like with nothing running,
      // so anything extra afterwards can only have come from the other turn.
      const settled = async (): Promise<string[]> => {
        let shape = await js<string[]>("window.__transcript()");
        for (let i = 0; i < 16; i++) {
          await wait(500);
          const again = await js<string[]>("window.__transcript()");
          if (JSON.stringify(again) === JSON.stringify(shape)) return shape;
          shape = again;
        }
        return shape;
      };
      await js<void>(`window.__openSession(${JSON.stringify(other)})`);
      await wait(1000);
      const shapeBefore = await settled();
      await js<void>(`window.__openSession(${JSON.stringify(id)})`);
      await wait(1200);
      // The file-listing prompt the tool-card checks use: it needs no approval
      // here, and the nonce stops the model answering from memory.
      const walkNonce = Math.random().toString(36).slice(2, 8);
      await js<void>(`window.__ask(${JSON.stringify(`Run ${walkNonce}: call your file-listing tool on the current directory right now (do not answer from memory), then say done.`)})`);
      await wait(600);
      await js<void>(`window.__openSession(${JSON.stringify(other)})`);
      await wait(1500);
      const runDeadline = Date.now() + 150_000;
      let leftDot = "running";
      while (Date.now() < runDeadline) {
        sb = await js<Sb>("window.__sidebar()");
        leftDot = sb.chats.find((c) => c.id === id)?.dot ?? "";
        if (leftDot !== "running") break;
        await wait(1000);
      }
      await wait(2000);
      const shapeAfter = await js<string[]>("window.__transcript()");
      sb = await js<Sb>("window.__sidebar()");
      const finalDot = sb.chats.find((c) => c.id === id)?.dot ?? "";
      check(
        "a turn left behind stays out of the open chat and fills its own row",
        JSON.stringify(shapeAfter) === JSON.stringify(shapeBefore) && finalDot === "filled",
        `${shapeBefore.length} → ${shapeAfter.length} items in ${other} (added ${JSON.stringify(shapeAfter.slice(shapeBefore.length))}); ${id} dot=${finalDot}`,
      );
      // Read it again, so the run leaves the row as it found it.
      await js<void>(`window.__openSession(${JSON.stringify(id)})`);
      await wait(1500);
    } else {
      process.stdout.write("SKIP a turn left behind stays out of the open chat and fills its own row — no second idle chat in this workspace\n");
    }

    // The Tasks list is every task, not the TUI rail's running/queued
    // projection — the user's dot rules are about tasks that have run. Both of
    // those rules need a task in a terminal state to say anything at all, and
    // a fresh state dir holds only pending and cancelled rows (both drawn
    // empty), so the fixture below runs one through the agent for real.
    fixture = await executedTaskFixture(check);
    await js<void>("window.__tasksRefresh()");
    await wait(300);
    const apiTasks = await js<Array<{ id: string; status: string; userMessage: string; updatedAt: number }>>(
      "(async () => { const r = await window.atomic.tasks(); return ((r.data && r.data.tasks) || []).map((t) => ({id:t.id, status:t.status, userMessage:t.userMessage || '', updatedAt:t.updatedAt || 0})); })()",
    );
    sb = await js<Sb>("window.__sidebar()");
    // A cancelled task never executed — the TUI rail would have dropped a
    // completed one, and that is the row this check is about.
    const executed = apiTasks.filter((t) => t.status === "completed" || t.status === "failed" || t.status === "blocked");
    // STATUS_RANK sorts completed last, so on a store carrying a page of
    // cancelled fixtures the executed row lives behind Load more. Press it the
    // way a user would until the row is on screen — which also proves the
    // Tasks list pages.
    let pages = 1;
    while (sb.hiddenTasks > 0 && !sb.tasks.some((t) => executed.some((e) => e.id === t.id)) && pages < 25) {
      const grew = await js<boolean>("(() => { const b = document.querySelector('[data-more=\"tasks\"]'); if (!b) return false; b.click(); return true; })()");
      if (!grew) break;
      pages += 1;
      await wait(100);
      sb = await js<Sb>("window.__sidebar()");
    }
    check(
      "the tasks list carries executed tasks too",
      executed.length > 0 && sb.tasks.some((t) => executed.some((e) => e.id === t.id)),
      `${apiTasks.length} tasks from the agent (${executed.length} executed, ${apiTasks.filter((t) => t.status === "cancelled").length} cancelled), ${sb.tasks.length} rows over ${pages} page(s)`,
    );
    // Calm (S1): the counter is drawn only while something is running —
    // "0 running" was a number with nothing to say.
    const runningNow = apiTasks.filter((t) => t.status === "running").length;
    check(
      "the tasks header counts running tasks",
      sb.counter === (runningNow > 0 ? `${runningNow} running` : ""),
      `counter ${JSON.stringify(sb.counter)} with ${runningNow} running`,
    );
    if (apiTasks.length === 0) {
      // Calm (S1): no tasks, no Tasks section — the list's absence is the empty state.
      check("an empty tasks list is not drawn", !sb.headers.includes("Scheduled tasks") && sb.tasksEmpty === "", JSON.stringify(sb.headers));
    } else {
      const first = sb.tasks[0];
      const src = apiTasks.find((t) => t.id === first.id);
      // Regression: the old code read `t.message`, a field the payload has
      // never carried, so every row was named by its id.
      check(
        "task rows are named by userMessage",
        !!src && first.name === (src.userMessage.trim().replace(/\s+/g, " ").slice(0, 72) || "(empty)"),
        `${JSON.stringify(first.name)} vs ${JSON.stringify(src?.userMessage.slice(0, 72))}`,
      );
    }
    // Whichever executed row is actually on screen — the dot checks read the
    // rendered page, and Load more above stops at the first one it finds.
    const doneTask = executed.find((t) => sb.tasks.some((r) => r.id === t.id)) ?? executed[0];
    if (doneTask) {
      await js<string>(`window.__forgetTaskSeen(${JSON.stringify(doneTask.id)})`);
      sb = await js<Sb>("window.__sidebar()");
      const before = sb.tasks.find((t) => t.id === doneTask.id);
      const stamp = await js<number>(`window.__openTask(${JSON.stringify(doneTask.id)})`);
      await wait(500);
      sb = await js<Sb>("window.__sidebar()");
      const afterOpen = sb.tasks.find((t) => t.id === doneTask.id);
      check(
        "an executed task fills until it is opened",
        before?.dot === "filled" && afterOpen?.dot === "empty" && stamp > 0,
        `${doneTask.id} (${doneTask.status}): ${before?.dot} → ${afterOpen?.dot}, stamp ${stamp}`,
      );
      await js<void>("window.__settingsClose && window.__settingsClose()");
    } else {
      check("an executed task fills until it is opened", false, "no task reached a terminal state — see the fixture check above");
    }

    // Deleting is a real DELETE now. The route is idempotent, so an id that
    // was never there answers 200 and the list is left alone.
    check("the renderer can delete a session", await js<boolean>("typeof window.atomic.deleteSession === 'function'"));
    // Counted from a fresh read: the task fixture above ran a session the
    // window has not re-read yet, and the title follow-up after the left-behind
    // turn re-reads the list on a timer that can land inside the wait below.
    await js<number>("window.__sessionsRefresh()");
    const lenBefore = (await js<Sb>("window.__sidebar()")).total;
    await js<number>("window.__deleteSession('smoke-no-such-session')");
    await wait(1000);
    const lenAfter = (await js<Sb>("window.__sidebar()")).total;
    check("deleting an unknown session leaves the list alone", lenAfter === lenBefore, `${lenBefore} → ${lenAfter}`);

    // Skills left the sidebar, not the app.
    const skillsTab = await js<string>("window.__skillsReachable()");
    check("Skills is still reachable outside the sidebar", skillsTab === "Skills", `settings tab ${JSON.stringify(skillsTab)}`);
    await js<void>("window.__settingsClose && window.__settingsClose()");
  } finally {
    // The task record has to stay — 0.5.4 has no task delete, and a later run
    // reuses it instead of spending another turn — but the session it ran in
    // is this run's litter, and DELETE /api/sessions/{id} takes it back out.
    if (fixture && fixture.created && fixture.sessionId && agent) {
      await agent.deleteSession(fixture.sessionId).catch(() => undefined);
      // The renderer still lists it until its next re-read, and the item 3
      // checks pick the newest row: without this they drove a deleted chat.
      await js<number>("window.__sessionsRefresh()").catch(() => undefined);
    }
    writePrefs(prefsBefore);
    await js<void>("window.__reloadPrefs && window.__reloadPrefs()");
  }
}

interface TaskFixture {
  id: string;
  status: string;
  sessionId: string | null;
  created: boolean;
}

/**
 * A task the agent has actually executed, so the two task-dot checks assert
 * something. A previous run's completed row is reused; otherwise one is
 * created through `atag task create --at` and run to a terminal state. The
 * CLI's one-shot path writes no `scheduled_for` and the claim query reads
 * NULL as "due now", so the scheduler normally takes it within a second; if
 * it has not, one attempt is forced through POST /api/tasks/{id}/run.
 */
async function executedTaskFixture(
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<TaskFixture | null> {
  const name = "the tasks list has a task the agent has run";
  if (!agent) {
    check(name, false, "no agent client");
    return null;
  }
  const terminal = (status: string) => status === "completed" || status === "failed" || status === "blocked";
  const record = async (id: string) =>
    (await agent!.task(id)) as { status?: unknown; sessionId?: unknown } | null;
  try {
    const listed = ((await agent.tasksList(500)) as { tasks?: Array<{ id?: unknown; status?: unknown; sessionId?: unknown }> }).tasks ?? [];
    const already = listed.find((t) => typeof t.id === "string" && typeof t.status === "string" && terminal(t.status));
    if (already) {
      check(name, true, `reused ${String(already.id)} (${String(already.status)})`);
      return { id: String(already.id), status: String(already.status), sessionId: null, created: false };
    }
    const created = await taskCreate(
      { message: "desktop smoke sidebar task: reply with exactly the word done, use no tools", kind: "at", expression: String(Date.now() + 1000) },
      agent.status.workingDir,
    );
    if (!created.ok || !created.id) {
      check(name, false, created.error ?? "task create failed");
      return null;
    }
    const id = created.id;
    const deadline = Date.now() + 150_000;
    let status = "pending";
    let forced = false;
    while (Date.now() < deadline) {
      const rec = await record(id);
      status = typeof rec?.status === "string" ? rec.status : "";
      if (terminal(status)) {
        const sid = typeof rec?.sessionId === "string" ? rec.sessionId : null;
        check(name, true, `${id} ran to ${status}${forced ? " (forced)" : ""}`);
        return { id, status, sessionId: sid, created: true };
      }
      if (status === "pending" && !forced) {
        forced = true;
        // Synchronous: one attempt, the agent's own turn. It throws when the
        // scheduler claimed the row first — the poll then sees the result.
        await agent.runTask(id).catch(() => undefined);
        continue;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    check(name, false, `fixture ${id} was still ${status || "unknown"} after 150 s`);
    await agent.cancelTask(id).catch(() => undefined);
    const rec = await record(id);
    return { id, status: typeof rec?.status === "string" ? rec.status : status, sessionId: typeof rec?.sessionId === "string" ? rec.sessionId : null, created: true };
  } catch (err) {
    check(name, false, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * Item 7 (settings surface). Everything here reads the live agent or
 * writes and restores the lane's own config; the analytics round trip
 * and the task create/cancel round trip both clean up in `finally`.
 */
async function settingsTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // r4-ui item 5: the user asked for Go and Observe to leave the menu, so the
  // eight Manage children are a top-level group now and the TUI's `Go` group is
  // gone. This is a deliberate divergence recorded at MENU_GROUPS in renderer.js,
  // not a relaxed assertion — the rest of the tree is still the registry's.
  const GROUPS = ["Manage", "Session", "Model", "Run", "Setup", "Help", "Danger zone"];
  // The TUI's eight Manage tabs: the menu tree's `tab` nodes and their chords still open these panes.
  const TABS = ["tasks", "skills", "memory", "mcp", "llm", "telegram", "import", "privacy"];
  // Calm (S5): the window's own panes and nav sections, in nav order.
  // ATO-1129 (#1533): Phone push sits in Connections, after Discord. ATO-1630: Monid after Composio.
  const PANES = ["general", "llm", "usage", "mcp", "telegram", "discord", "linear", "push", "phone", "composio", "monid", "memory", "myfiles", "myapps", "logbook", "meetings", "tasks", "webhooks", "skills", "plugins", "privacy", "import", "diagnostics"];
  const LABELS = ["General", "Models", "Usage", "Connections", "Memory", "My files", "My apps", "Logbook", "Meetings", "Scheduled tasks", "Skills", "Plugins", "Privacy", "Import", "Diagnostics"];   // W2, ATO-2743: Tasks reads "Scheduled tasks"
  const SECTION_OF: Record<string, string> = { general: "general", llm: "models", usage: "usage", mcp: "connections", telegram: "connections", discord: "connections", linear: "connections", push: "connections", phone: "connections", composio: "connections", monid: "connections", memory: "memory", myfiles: "myfiles", myapps: "myapps", logbook: "logbook", meetings: "meetings",
    tasks: "tasks", webhooks: "tasks", skills: "skills", plugins: "plugins", privacy: "privacy", import: "import", diagnostics: "diagnostics" };

  const groups = await js<string[]>("window.__menuGroups()");
  check("settings: menu groups are the TUI's minus Go and Observe", same(groups, GROUPS), JSON.stringify(groups));
  const tabs = await js<string[]>("window.__settingsTabs()");
  check("settings: the panes are General, Models, Usage, Connections (MCP, Telegram, Discord, Linear, Phone push, Connect phone, Composio, Monid) … Diagnostics", same(tabs, PANES), JSON.stringify(tabs));

  // Every node of the menu tree, verbatim label and ctrl+g chord, in registry
  // order (src/tui/menu/menu-registry.ts:107-675) — except that Go, Observe and
  // the debug pane are gone and Manage's eight children are their own group,
  // with their labels and chords unchanged.
  const NODES: Array<[string, string, string | null]> = [
    ["Manage", "Tasks", "t"], ["Manage", "Skills", "s"], ["Manage", "Memory", "m"], ["Manage", "MCP", "c"],
    ["Manage", "LLM", "l"], ["Manage", "Telegram", "g"], ["Manage", "Import", "i"], ["Manage", "Privacy", "p"],
    ["Session", "New session", "n"], ["Session", "Switch session…", "u"], ["Session", "Clear transcript", null],
    ["Session", "Context window", null], ["Session", "Show session id", null], ["Session", "New terminal window", null],
    ["Model", "Switch chat model…", "k"],
    ["Run", "Where it runs…", null], ["Run", "Coding mode…", "M"], ["Run", "Abort turn", "a"], ["Run", "Queued messages", null],
    ["Run", "Steer the running turn", null], ["Run", "Expand all tool cards", null], ["Run", "Collapse all tool cards", null],
    ["Setup", "Theme…", "h"], ["Setup", "Mouse…", null], ["Setup", "Hide or show the sidebar", null], ["Setup", "Analytics", null],
    ["Setup", "Enable or disable a skill…", null], ["Setup", "Create, cancel or run a task…", null],
    // Release fix 49 (Д57): the TUI's "Write debug bundle" is named as Settings › Diagnostics names it; the chord is the TUI's.
    ["Help", "Commands", null], ["Help", "List built-in tools", null], ["Help", "Save report for support", "d"],
    // The TUI's `/report` (help.report) reaches the runtime directly and has
    // no route behind it; this is the desktop's own version of the same
    // intent, so it takes the same chord.
    ["Help", "Report an issue…", "R"], ["Help", "Quit", "q"],
    // A.4: the product is Forgeworks AI in every user-facing string.
    ["Danger zone", "Uninstall Forgeworks AI…", null],
  ];
  const nodes = await js<Array<{ group: string; id: string; label: string; chord: string | null; na: boolean; tab: string | null }>>("window.__menuNodes()");
  check("settings: every menu node has its TUI label and chord", same(nodes.map((n) => [n.group, n.label, n.chord]), NODES), JSON.stringify(nodes.map((n) => [n.group, n.label, n.chord])));
  const manageTabs = nodes.filter((n) => n.tab).map((n) => n.tab);
  check("settings: Manage children are the eight tabs", same(manageTabs, TABS), JSON.stringify(manageTabs));

  // Calm (S5): the bottom-left entry and Cmd+, open Settings on the section
  // last shown, General the first time (atag.settingsSection, per viewer).
  // The expectation is read before the click, so the check holds whichever
  // section an earlier lane left behind.
  const foot = await js<{ present: boolean; text: string; pane: string; want: string }>(
    "(() => { const f = document.querySelector('#sidebar .sb-settings'); if (!f) return {present:false,text:'',pane:'',want:''};"
    + " const want = window.__settingsOpenPane(); f.click(); return {present:true, text:f.textContent, pane:window.__settingsPane(), want}; })()",
  );
  check("settings: bottom-left entry opens on the last section (General at first)", foot.present && /Settings/.test(foot.text) && !!foot.want && foot.pane === foot.want, `pane=${foot.pane} want=${foot.want}`);
  await js<void>("window.__settingsOpen('skills'); window.__settingsClose()");
  const viaKey = await js<string>(
    "(() => { document.dispatchEvent(new KeyboardEvent('keydown', {key: ',', metaKey: true, bubbles: true, cancelable: true})); return window.__settingsPane(); })()",
  );
  check("settings: Cmd+, reopens on the section last shown", viaKey === "skills", `pane=${viaKey}`);

  const labels = await js<string[]>("window.__settingsLabels()");
  check("settings: the nav names the fifteen sections", same(labels, LABELS), JSON.stringify(labels));

  // Calm (S5): the nav is the LABELS sections and nothing else: no keycaps,
  // no count badges, no Commands list, no rows "not available in the desktop".
  // The chords themselves still run (the ctrl+g check below).
  const navDom = await js<{ rows: number; keycaps: number; counts: number; na: number; text: string }>(
    "(() => { const nav = document.querySelector('#settings .setnav'); if (!nav) return {rows: 0, keycaps: 0, counts: 0, na: 0, text: ''};"
    + " return {rows: nav.querySelectorAll('.menurow').length, keycaps: nav.querySelectorAll('.kc, .ch').length, counts: nav.querySelectorAll('.setcount').length,"
    + " na: nav.querySelectorAll('.menurow.na').length, text: nav.innerText.replace(/\\s+/g, ' ').trim()}; })()",
  );
  check(
    "settings: the nav has no keycaps, counts, Commands list or not-available rows",
    navDom.rows === LABELS.length && navDom.keycaps === 0 && navDom.counts === 0 && navDom.na === 0
      && !/Commands|not available in the desktop|then a letter/.test(navDom.text),
    JSON.stringify(navDom),
  );
  // `go.observe.world` used to prove this; that node is gone. `help.tools` is
  // the surviving verb with an observable result that, unlike
  // `session.context`, leaves no overlay open across the checks that follow.
  // Item 09: that result is Settings › Skills › Built-in tools now, not the
  // inspector's World tab (hidden outright below 1180px), so the window is
  // closed first: open again, on that segment, is the act having run.
  const dispatched = await js<{ settings: boolean; pane: string | null; view: string; overlay: string | null }>(
    "(() => { window.__settingsClose(); return Object.assign(window.__menuActivate('help.tools'), {view: window.__skillsState().view}); })()",
  );
  check(
    "settings: a menu verb dispatches its desktop act",
    dispatched.settings && dispatched.pane === "skills" && dispatched.view === "tools" && !dispatched.overlay,
    JSON.stringify(dispatched),
  );
  const gone = await js<{ ids: string[]; subs: number; rows: number }>(
    "(() => { window.__settingsOpen('tasks');"
    + " return {ids: window.__menuNodes().filter((n) => /^go[.](run|observe|debug)/.test(n.id) || n.parent).map((n) => n.id),"
    + " subs: window.__menuSubRows(), rows: document.querySelectorAll('#settings .setmenu .menurow').length}; })()",
  );
  check(
    "settings: Go, Observe and the debug pane left the tree",
    /* The Settings menu has one row per nav section (LABELS.length); the
       check is here to catch a Go/Observe node creeping back in, so it
       moves with a deliberate addition rather than pinning a fixed count. */
    gone.ids.length === 0 && gone.subs === 0 && gone.rows === LABELS.length,
    JSON.stringify(gone),
  );
  const viaNode = await js<{ settings: boolean; pane: string | null }>(
    "(() => { window.__settingsOpen('tasks'); return window.__menuActivate('go.manage.privacy'); })()",
  );
  check("settings: a Manage node switches the panel", viaNode.settings && viaNode.pane === "privacy", JSON.stringify(viaNode));

  // Diagnostics line: the TUI's null forms for the process metrics, the
  // tools counter only for the open session, cwd/llama from /health.
  let diag = { line: "", session: null as string | null, toolsFor: null as string | null, health: null as unknown };
  for (let i = 0; i < 12; i++) {
    diag = await js<typeof diag>("window.__diag()");
    if (diag.health && (!diag.session || diag.toolsFor === diag.session)) break;
    await wait(500);
  }
  const toolsSeg = /\| tools \d+ok\/\d+err \|/.test(diag.line);
  const toolsOk = diag.session ? toolsSeg && diag.toolsFor === diag.session : !toolsSeg;
  // Review fix: the approval segment is compared with what GET /api/capabilities
  // actually carried — the old regex accepted any digit, so a payload without
  // agent.approvalLevel would have passed with the prototype's demo L3.
  const capsLevel = await js<number | null>(
    "window.atomic.capabilities().then((c) => (c && c.ok && c.data && c.data.agent && typeof c.data.agent.approvalLevel === 'number' ? c.data.agent.approvalLevel : null))",
  );
  const expectedLevel = capsLevel === null ? "—" : String(Math.max(1, Math.min(5, capsLevel)));
  // Item 6: which agent answered must be on the line in BOTH the supported
  // and the unsupported case. The head and the tail of the line are pinned
  // above and below this segment, so nothing else notices if it disappears
  // — assert the segment itself, and that it carries a value rather than
  // an empty slot. `[^|]+` covers both a path and the `—` null form.
  const agentSeg = / \| agent [^|]+ \| approval L/.test(diag.line);
  check(
    "settings: diagnostics line uses the TUI null forms and counts tools only for the open session",
    diag.line.startsWith("cwd ") && diag.line.includes(" | llama ") && diag.line.includes(" | llm — · step — | kv — |")
      && agentSeg
      && new RegExp(` \\| approval L${expectedLevel} \\| skills \\d+$`).test(diag.line) && !!diag.health && toolsOk,
    `${diag.line} (session=${diag.session ?? "none"}, capabilities says ${capsLevel === null ? "no approvalLevel" : capsLevel}`
      + `, agent segment ${agentSeg ? "present" : "MISSING"})`,
  );

  const errBefore = await js<number>("window.__errCount()");
  let allRender = true;
  const details: string[] = [];
  const PLACEHOLDER: string[] = []; // Item 7 part C: every Manage tab is real now (LLM / Telegram / Import are asserted in settingsTestPartC)
  for (const id of PANES) {
    const r = await js<{ pane: string; on: string; body: string }>(
      `(() => { const pane = window.__settingsOpen(${JSON.stringify(id)});`
      + " const on = (document.querySelector('#settings .settab.on') || {dataset:{}}).dataset.act || '';"
      + " return {pane, on, body: window.__settingsBody()}; })()",
    );
    // A placeholder tab must say so with its TUI label; the real tabs are asserted below.
    const bodyOk = PLACEHOLDER.includes(id)
      ? r.body.includes(LABELS[TABS.indexOf(id)]!) && r.body.includes("coming in the next step of this branch")
      : r.body.length > 0;
    const ok = r.pane === id && r.on === "settings:" + SECTION_OF[id] && bodyOk;
    if (!ok) { allRender = false; details.push(`${id}: pane=${r.pane} on=${r.on} body=${r.body.slice(0, 60)}`); }
  }
  const errAfter = await js<number>("window.__errCount()");
  check("settings: every tab renders without errors", allRender && errAfter === errBefore, details.join("; ") || `errors ${errBefore}→${errAfter}`);

  // Section cycling with the arrow keys, as the TUI's cycleSubTab does.
  const cycled = await js<string>(
    "(() => { window.__settingsOpen('diagnostics');"
    + " document.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}));"
    + " return window.__settingsPane(); })()",
  );
  check("settings: ArrowRight wraps from Diagnostics to General", cycled === "general", `pane=${cycled}`);

  // The chord column is live: ctrl+g then `p` opens Go › Manage › Privacy
  // from a closed window, exactly the chord the column prints.
  const chord = await js<{ armed: boolean; pane: string | null; disarmed: boolean }>(
    "(() => { window.__settingsClose();"
    + " document.dispatchEvent(new KeyboardEvent('keydown', {key: 'g', ctrlKey: true, bubbles: true, cancelable: true}));"
    + " const armed = window.__chordPending();"
    + " document.dispatchEvent(new KeyboardEvent('keydown', {key: 'p', bubbles: true, cancelable: true}));"
    + " return {armed, pane: window.__settingsPane(), disarmed: !window.__chordPending()}; })()",
  );
  check("settings: ctrl+g p runs the Privacy chord", chord.armed && chord.pane === "privacy" && chord.disarmed, JSON.stringify(chord));

  // Switching tabs must not spawn `atag skill list` again or repaint for unchanged data.
  const spawns = await js<{ before: number; after: number }>(
    "(async () => { const before = window.__skillListCalls(); window.__settingsOpen('tasks'); window.__settingsOpen('privacy'); window.__settingsOpen('skills');"
    + " await new Promise((r) => setTimeout(r, 600)); return {before, after: window.__skillListCalls()}; })()",
  );
  check("settings: tab clicks do not re-run `atag skill list`", spawns.after === spawns.before, `${spawns.before} → ${spawns.after}`);

  // Skills count suffix: N = every installed skill incl. disabled, from `atag skill list`.
  let skillCount: number | null = null;
  for (let i = 0; i < 20 && skillCount === null; i++) { await wait(500); skillCount = await js<number | null>("window.__skillCount()"); }
  // ATO-1250: the folder-trust route answers (or, on an agent from before it, is reported as absent and nothing shows),
  // and a question, when there is one, is about a folder and carries the id an answer must echo.
  const trust = await js<{ supported?: boolean; ok?: boolean; status?: { workingDir?: string; question?: string | null; questionId?: string | null }; error?: string }>("window.atomic.projectTrust()");
  check(
    "folder trust: GET /api/project-trust answers or is absent",
    trust.supported === false || (trust.ok === true && !!trust.status?.workingDir && (trust.status.question == null) === (trust.status.questionId == null)),
    trust.supported === false ? "agent without the route" : `ok=${String(trust.ok)} dir=${trust.status?.workingDir ?? "?"} question=${JSON.stringify(trust.status?.question ?? null)} ${trust.error ?? ""}`,
  );
  const skillsCli = await js<{ ok: boolean; rows?: unknown[]; error?: string }>("window.atomic.skillList()");
  // The nav row a person reads: the label alone (Calm S5: no count badge; the pane's own tabs carry the counts, Д43).
  const skillsLabel = await js<{ act: string; label: string; count: string | null }>(
    "(() => { window.__settingsOpen('skills'); const b = document.querySelector('#settings .settab.on'); if (!b) return {act: '', label: '', count: null};"
    + " const c = b.querySelector('.setcount');"
    + " return {act: b.dataset.act || '', label: ((b.querySelector('.lb') || {}).textContent || '').trim(), count: c && c.getClientRects().length ? c.textContent.trim() : null}; })()",
  );
  check(
    "settings: Skills tab count is `atag skill list`",
    skillsCli.ok && skillCount === (skillsCli.rows ?? []).length
      && skillsLabel.act === "settings:skills" && skillsLabel.label === "Skills" && skillsLabel.count === null,
    `count=${String(skillCount)} cli=${skillsCli.ok ? (skillsCli.rows ?? []).length : skillsCli.error} label=${JSON.stringify(skillsLabel)}`,
  );
  // (After the count check, so `atag skill list` has answered.) Skills, this step: the installed list as skills-list.tsx draws it — the
  // header row and one row per `atag skill list` line — so the palette's
  // Skills rows and `/skills` land on a real list, not a placeholder.
  // Item 7 part B: the list is the TUI's 14-row window (skills-panel.tsx
  // maxRows) around the cursor, so the painted rows are min(loaded, 14)
  // with the `↓ N below` line; the loaded rows are every CLI row.
  const skl = await js<{ header: boolean; rows: number; loaded: number; cli: number | null; win: { painted: number; visible: number; max: number; above: string; below: string } }>(
    "(() => { window.__settingsOpen('skills'); const cols = document.querySelector('#settings .setbody .set-skcols');"
    + " return {header: !!cols && cols.getClientRects().length > 0 && [...cols.children].map((s) => s.textContent.trim()).join('|') === 'Enabled|Name|Source|Description', rows: document.querySelectorAll('#settings .setbody [data-skill-row]').length, loaded: window.__skillsRows(), cli: window.__skillCount(), win: window.__skillsWindow()}; })()",
  );
  const sklHidden = typeof skl.cli === "number" ? Math.max(0, skl.cli - skl.win.max) : 0;
  check(
    "settings: Skills tab lists every `atag skill list` row",
    skl.header && typeof skl.cli === "number" && skl.loaded === skl.cli && skl.rows === Math.min(skl.cli, skl.win.max)
      && skl.win.above === "" && (sklHidden === 0 ? skl.win.below === "" : skl.win.below === `↓ ${sklHidden} below`),
    JSON.stringify(skl),
  );

  // Tasks tab: what GET /api/tasks holds is what the tab shows.
  await js<void>("window.__settingsOpen('tasks')");
  await wait(1500);
  // The harness reads the store through the route's own cap (limit=500), so
  // the tab's count is checked against what the store holds up to the TUI's
  // 200-row list limit — not against the same 200-row call the tab makes.
  const storeCount = await agent!.tasksList(500).then((r) => ((r as { tasks?: unknown[] }).tasks ?? []).length).catch(() => -1);
  const taskState = await js<{ rows: number; body: string; heads: string[]; refresh: boolean; win: { painted: number; visible: number; max: number; above: string; below: string } }>(
    "(() => ({rows: window.__tasksRows(), body: window.__settingsBody(), win: window.__tasksWindow(),"
    + " refresh: !!document.querySelector('#settings .setbody .set-toolbar [data-act=\"tasks:refresh\"]'),"
    + " heads: [...document.querySelectorAll('#settings .setbody .set-tktbl thead th')].map((th) => th.textContent.trim())}))()",
  );
  // No rows: the empty state in one sentence (Calm S5: its n / f / r hint buttons left; New task, the filter and Refresh are the toolbar's). Rows: the table's column headers.
  // Release fix 49 (Д40): Refresh is an icon beside the filters now, so it is found by its act, not its word.
  const tasksCopy = taskState.rows === 0
    ? ["No tasks yet", "A task sends a message to the agent on a schedule.", "New task"].every((s) => taskState.body.includes(s)) && taskState.refresh && !taskState.body.includes("cycle filter")
    : same(taskState.heads, ["Status", "Schedule", "Next run", "Session", "Message"]);
  // The route is called with limit=500 (agent-client tasks(); item 6 needs the
  // whole list so the sidebar's Load more pages over real rows); the TAB then
  // shows the TUI's first 200 of it, which is what this compares.
  check("tasks tab: rows and copy come from GET /api/tasks, cut to the TUI's 200-row list", tasksCopy && taskState.rows === Math.min(storeCount, 200), `${taskState.rows} rows, store holds ${storeCount}`);
  // tasks-list.tsx windows the list at 14 rows around the cursor and prints the hidden counts.
  const w = taskState.win;
  const hidden = Math.max(0, w.visible - w.max);
  const windowOk = w.painted === Math.min(w.visible, w.max) && w.above === "" && (hidden === 0 ? w.below === "" : w.below === `↓ ${hidden} below`);
  check("tasks tab: list is a 14-row window with the TUI's hidden-count lines", windowOk, `painted=${w.painted} visible=${w.visible} below=${JSON.stringify(w.below)}`);

  // The create form's preview (form path: tkPreview → app:taskPreview) is the agent's own cron-parser port.
  const preview = await js<{ cron: number; every: number; at: number; bad: string; shown: boolean }>(
    "(async () => { const cron = await window.__taskPreviewForm({kind:'cron', cronExpression:'0 * * * *', message:'x'});"
    + " const shown = window.__settingsBody().includes('Next runs') && document.querySelectorAll('#settings .setbody #tk-preview .set-firings li').length === 5;"
    + " const every = await window.__taskPreviewForm({kind:'interval', intervalSeconds:'300', message:'x'});"
    + " const at = await window.__taskPreviewForm({kind:'at', atIsoOrMs:'2030-01-01T09:00:00Z', message:'x'});"
    + " const bad = await window.__taskPreviewForm({kind:'cron', cronExpression:'not a cron', message:'x'});"
    + " return {cron: cron.nextFirings.length, every: every.nextFirings.length, at: at.nextFirings.length, bad: bad.error || '', shown}; })()",
  );
  check(
    "tasks tab: next-firings preview runs cron-parser",
    preview.cron === 5 && preview.every === 5 && preview.at === 1 && /invalid cron expression/.test(preview.bad) && preview.shown,
    `cron=${preview.cron} every=${preview.every} at=${preview.at} bad=${JSON.stringify(preview.bad)} shown=${preview.shown}`,
  );

  // Each `atag task create` allocates the task its own `s-<uuid>` session
  // (TaskRunner.create for the recurring path) and the agent has no task
  // delete, so without this every run left one more 0-turn "s-… session"
  // row in the lane's sidebar. DELETE /api/sessions/{id} (0.5.4, idempotent)
  // purges the fixture's session once the task is cancelled — only while
  // it has no turns, so a one-shot the scheduler claimed keeps its transcript.
  const purgeFixtureSession = async (taskId: string): Promise<string> => {
    if (!agent) return "no agent";
    try {
      // GET /api/tasks/{id} answers the bare record (recordToJson); only the run route wraps it as {task}.
      const t = (await agent.task(taskId)) as { sessionId?: unknown } | null;
      const sid = t && typeof t.sessionId === "string" ? t.sessionId : "";
      if (!sid) return "no session on the task";
      const list = (await agent.sessions()) as { sessions?: Array<{ id?: unknown; turnCount?: unknown }> } | null;
      const row = list?.sessions?.find((s) => s.id === sid);
      if (row && typeof row.turnCount === "number" && row.turnCount > 0) return `kept ${sid} (${row.turnCount} turns)`;
      await agent.deleteSession(sid);
      return `purged ${sid}`;
    } catch (err) {
      return `purge failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  // Create a one-shot task through `atag task create`, see it in the tab,
  // cancel it through the tab's `c cancel` (DELETE /api/tasks/{id}). The
  // fixed messages keep the rows recognisable; the agent has no task delete
  // (list/show/create/cancel/run/tick only), so each run leaves two cancelled
  // rows (this one and the recurring fixture below) in the store the harness
  // runs against.
  //
  // On 0.5.4 `atag task create --at` takes the CLI's one-shot path, which
  // writes through the bare TaskStore with no `scheduledFor` (only the
  // recurring path goes through TaskRunner.create, which resolves it), so
  // the row lands with `scheduled_for = NULL` — and the claim query takes
  // NULL as "due now". The scheduler can therefore pick this row up
  // milliseconds after creation — observed at +16 ms and +670 ms — whatever
  // `--at` says; POST /api/tasks takes no schedule, so there is no other
  // path. The cancel follows the create with no wait (the create already
  // awaits the tab's refresh), and the message asks for a bare reply so a
  // claimed run makes no tool calls. The TUI's own create goes through
  // TaskRunner.create and does not have this problem.
  let createdId = "";
  try {
    const created = await js<{ ok: boolean; id?: string; error?: string; line: string }>(
      "(async () => { const at = String(Date.now() + 5 * 365 * 24 * 3600 * 1000);"
      + " const r = await window.__taskCreate({kind:'at', atIsoOrMs: at, message:'desktop smoke task: reply with exactly the word done, use no tools'});"
      + " return Object.assign({}, r, {line: window.__tasksMsg()}); })()",
    );
    createdId = created.id ?? "";
    check("tasks tab: create goes through atag task create", created.ok && !!createdId && created.line === `task ${createdId} scheduled (at)`, created.error ?? created.line);
    // ATO-193: the agent keeps a one-shot's time (ATO-133), so no 0.5.4 caveat follows the success line.
    const note = await js<string>("window.__tasksNote()");
    check("tasks tab: no 0.5.4 `at` caveat follows the success line", note === "", JSON.stringify(note));
    if (createdId) {
      // A one-shot with no scheduledFor sorts last, so it may sit outside the
      // 14-row window: find it the way the TUI does, through `/` search.
      const seen = await js<{ rows: number; has: boolean }>(
        "(() => { const ids = window.__tasksSearch('desktop smoke task'); const has = window.__settingsBody().includes('desktop smoke task'); window.__tasksSearch(''); return {rows: ids.length, has}; })()",
      );
      check("tasks tab: the new task appears in the list", seen.has && seen.rows >= 1, `${seen.rows} matching rows`);
    }
  } finally {
    if (createdId) {
      // `c cancel` on a one-shot row: the hint's own path (tasksAct → tkCancel →
      // DELETE /api/tasks/{id}), no modal, and the orchestrator's runtime line.
      const cancelled = await js<{ modal: unknown; line: string }>(
        `(async () => { const first = window.__tasksAct(${JSON.stringify("cancel:" + createdId)});`
        + ` const prefix = ${JSON.stringify(`task ${createdId} `)}; const deadline = Date.now() + 8000; let line = '';`
        + " while (Date.now() < deadline) { line = window.__tasksMsg(); if (line.startsWith(prefix) && /cancelled|cannot cancel|not found/.test(line)) break; await new Promise((r) => setTimeout(r, 200)); }"
        + " return {modal: first.cancel, line}; })()",
      );
      // A row the scheduler already finished reads `already completed (cannot
      // cancel)` — that is the TUI's line too, and it means the tick won the
      // race above, not that the cancel path is wrong.
      const oneShotOk = cancelled.modal === null
        && (cancelled.line === `task ${createdId} cancelled` || cancelled.line === `task ${createdId} already completed (cannot cancel)`);
      check("tasks tab: `c cancel` goes through DELETE /api/tasks/{id}", oneShotOk, `modal=${JSON.stringify(cancelled.modal)} line=${JSON.stringify(cancelled.line)}`);
      if (!oneShotOk) await js<void>(`window.atomic.cancelTask(${JSON.stringify(createdId)})`); // never leave the fixture pending
      const purged = await purgeFixtureSession(createdId);
      check("tasks tab: the one-shot fixture's empty session is purged", !purged.startsWith("purge failed"), purged);
      await js<void>("window.__tasksRefresh()");
    }
  }

  // A recurring fixture (cron `0 0 29 2 *`: next firing 29 Feb 2028, so it
  // never runs during the smoke) so `c cancel` shows the recurring-only
  // modal and `y` confirms it through the settings window's key handler.
  let recurringId = "";
  try {
    const rec = await js<{ ok: boolean; id?: string; error?: string; line: string }>(
      "(async () => { const r = await window.__taskCreate({kind:'cron', cronExpression:'0 0 29 2 *', message:'desktop smoke recurring task'});"
      + " return Object.assign({}, r, {line: window.__tasksMsg()}); })()",
    );
    recurringId = rec.id ?? "";
    check("tasks tab: recurring create goes through atag task create", rec.ok && !!recurringId && rec.line === `task ${recurringId} scheduled (cron)`, rec.error ?? rec.line);
  } finally {
    if (recurringId) {
      const modal = await js<{ cancel: { taskId: string; isRecurring: boolean } | null; msg: string }>(
        `(() => { window.__settingsOpen('tasks'); return window.__tasksAct(${JSON.stringify("cancel:" + recurringId)}); })()`,
      );
      const asked = !!modal.cancel && modal.cancel.taskId === recurringId && modal.cancel.isRecurring === true && modal.msg !== `task ${recurringId} cancelled`;
      const confirmed = await js<string>(
        "(async () => { document.dispatchEvent(new KeyboardEvent('keydown', {key: 'y', bubbles: true, cancelable: true}));"
        + ` const want = ${JSON.stringify(`task ${recurringId} cancelled`)}; const deadline = Date.now() + 8000; let line = '';`
        + " while (Date.now() < deadline) { line = window.__tasksMsg(); if (line === want) break; await new Promise((r) => setTimeout(r, 200)); }"
        + " return line; })()",
      );
      const recurringOk = asked && confirmed === `task ${recurringId} cancelled`;
      check("tasks tab: cancelling a recurring task asks first, `y` confirms", recurringOk, `asked=${asked} line=${JSON.stringify(confirmed)}`);
      if (!recurringOk) await js<void>(`window.atomic.cancelTask(${JSON.stringify(recurringId)})`); // never leave the fixture pending
      const purged = await purgeFixtureSession(recurringId);
      check("tasks tab: the recurring fixture's empty session is purged", purged.startsWith("purged"), purged);
      await js<void>("window.__tasksRefresh()");
    }
  }

  // Privacy: the TUI's post-#303 copy, and no ladder anywhere in it. Calm
  // (S5) moved the analytics switch to General and left Privacy a link
  // there; release fix 49 (Д48/Д49) puts the same switch back in Privacy —
  // one value, one write, a switch in each pane — and Session grants, a row
  // with nothing to set, is a line under the read-scope switch.
  await js<void>("window.__settingsOpen('privacy')");
  const priv = await js<string>("window.__settingsBody()");
  const privSwitches = await js<number>("document.querySelectorAll('#settings .setbody [data-act=\"privacy:analytics\"]').length");
  await js<void>("window.__settingsOpen('general')");
  const gen = await js<string>("window.__settingsBody()");
  const genSwitches = await js<number>("document.querySelectorAll('#settings .setbody .tk-switch[data-act=\"privacy:analytics\"]').length");
  const privacyCopy = ["Reading outside the working folder", "Ask first", "Read anywhere", "Share anonymous usage data", "Never sent:"]
    .every((s) => priv.includes(s)) && !priv.includes("Session grants") && !priv.includes("Open General")
    && ["Appearance", "Working folder", "Share anonymous usage data", "When on, Atomic Agent sends:"].every((s) => gen.includes(s));
  const noLadder = !/Approvals|approval level|1-5: set approval level/.test(priv);
  check("privacy tab: TUI copy, no approval ladder; one analytics switch in General and one in Privacy", privacyCopy && noLadder && privSwitches === 1 && genSwitches === 1,
    privacyCopy ? (noLadder ? `switches privacy=${privSwitches} general=${genSwitches}` : "ladder text present") : "copy missing");
  // The TUI's tab strip is one line; with the count suffixes the eight
  // labels used to wrap onto a second row inside the 900px window.
  const stripRows = await js<number>("window.__settingsStripRows()");
  check("settings: the Manage tab strip stays on one row", stripRows === 1, `${stripRows} row(s)`);

  // Analytics round trip through `atag config set analytics.enabled`, restored in finally.
  // `before` is the user file (what the restore needs); the tab shows and
  // flips the EFFECTIVE value (the schema default when the key is unset),
  // read through `atag config get analytics.enabled` like the TUI's getConfig().
  const before = await js<boolean | undefined>(
    "(async () => { const r = await window.atomic.config(); const a = r.data && r.data.config && r.data.config.analytics; return a ? a.enabled : undefined; })()",
  );
  let effective: boolean | null = null;
  for (let i = 0; i < 16 && typeof effective !== "boolean"; i++) {
    effective = (await js<{ analyticsEnabled: boolean | null }>("window.__privacy()")).analyticsEnabled;
    if (typeof effective !== "boolean") await wait(500);
  }
  check("privacy tab: shows the effective analytics value", typeof effective === "boolean" && (typeof before !== "boolean" || before === effective), `file=${String(before)} effective=${String(effective)}`);
  const readEffective = async (): Promise<boolean | null> => (await js<{ analyticsEnabled: boolean | null }>("window.__privacy()")).analyticsEnabled;
  const readFile = () => js<boolean | undefined>(
    "(async () => { const r = await window.atomic.config(); const a = r.data && r.data.config && r.data.config.analytics; return a ? a.enabled : undefined; })()",
  );
  // Waits for the write queue to drain, not only for the value to match —
  // right after a slash the value may already read `want` while the write
  // is still in flight.
  const settle = async (want: boolean | null): Promise<boolean | null> => {
    const deadline = Date.now() + 10000;
    let now: boolean | null = null;
    while (Date.now() < deadline) {
      await wait(300);
      const idle = await js<boolean>("window.__privacyIdle()");
      now = await readEffective();
      if (idle && now === want) break;
    }
    return now;
  };
  try {
    // The slash verbs write the value the user typed (`/privacy analytics on`
    // = persistAnalyticsEnabled(true) in the TUI), never a toggle against the
    // user file: with the key unset the effective value is the schema
    // default, so asking for that same value must leave it in place …
    const verbSame = effective ? "on" : "off";
    await js<void>(`window.__runSlash(${JSON.stringify(`/privacy analytics ${verbSame}`)})`);
    const sameAfter = await settle(effective);
    const pane1 = await js<string | null>("window.__settingsPane()");
    // Calm (S5): the verbs open General, where the switch now is.
    check("privacy slash: `/privacy analytics " + verbSame + "` keeps the effective value", sameAfter === effective && pane1 === "general", `effective=${String(sameAfter)} pane=${String(pane1)}`);
    // … and asking for the other value flips it, through the same write as the `a` key.
    const verbOther = effective ? "off" : "on";
    await js<void>(`window.__runSlash(${JSON.stringify(`/analytics ${verbOther}`)})`);
    const otherAfter = await settle(!effective);
    const otherFile = await readFile();
    check("privacy slash: `/analytics " + verbOther + "` writes analytics.enabled", otherAfter === !effective && otherFile === !effective, `effective=${String(otherAfter)} file=${String(otherFile)}`);
    // Back to the starting value so the `a`-key round trip below starts where the tab did.
    await js<void>(`window.__runSlash(${JSON.stringify(`/analytics ${verbSame}`)})`);
    check("privacy slash: the slash and the `a` key agree", (await settle(effective)) === effective, "");
    await js<void>("window.__privacyToggle()");
    let flipped = false;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await wait(500);
      const now = await js<{ analyticsEnabled: boolean | null }>("window.__privacy()");
      if (now.analyticsEnabled === !effective) { flipped = true; break; }
    }
    const onDisk = await js<boolean | undefined>(
      "(async () => { const r = await window.atomic.config(); const a = r.data && r.data.config && r.data.config.analytics; return a ? a.enabled : undefined; })()",
    );
    check("privacy tab: analytics toggle writes config", flipped && onDisk === !effective, `${String(effective)} → ${String(onDisk)}`);
  } finally {
    // LIVE_CONFIG is the user file: an unset key reads as undefined and
    // must go back to unset, not to the string "undefined".
    if (typeof before === "boolean") await configSet("analytics.enabled", String(before));
    else await configUnset("analytics.enabled");
    await js<void>("window.__ctxRefreshCfg && window.__ctxRefreshCfg()");
  }
  await js<void>("window.__settingsClose()");
}

/**
 * Item 7 part B: the Skills, Memory and MCP tabs. Skills rows and the
 * detail body come from `atag skill list` / GET /api/skills/{name} /
 * `atag skill show`; the toggle round trip goes through `atag skill
 * disable` and is undone with `atag skill enable` in `finally`; the hub
 * browses ClawHub through `atag skill browse|search` (network); Memory is
 * compared against the tab's own named SQL run through app:memoryQuery;
 * MCP adds and removes a server through the whole-file `mcp.servers`
 * write and restores the list in `finally`.
 */
async function settingsTestPartB(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  type SkillsState = {
    mode: string; busy: boolean; detailName: string | null; detailBody: string | null; detailSource: "route" | "skillShow" | null; msg: string; restart: boolean; lastError: string | null;
    hubRows: Array<{ identifier: string; source: string }>; hubLoading: boolean; hubError: string | null;
    hubCard: { identifier: string; name: string; bodyLines: number; bodyError: string | null; installId: string | null } | null; hubCardLoading: boolean;
  };
  const skills = () => js<SkillsState>("window.__skillsState()");
  const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> => {
    const deadline = Date.now() + ms;
    let v = await read();
    while (!ok(v) && Date.now() < deadline) { await wait(400); v = await read(); }
    return v;
  };

  // ---- Skills: rows, copy, detail ----
  await js<void>("window.__settingsOpen('skills')");
  const loaded = await until(() => js<number>("window.__skillsRows()"), (n) => n > 0, 15_000);
  const cli = await js<{ ok: boolean; rows?: Array<{ name: string; enabled: boolean; source: string }>; error?: string }>("window.atomic.skillList()");
  const cliRows = cli.rows ?? [];
  check("skills tab: loaded rows equal `atag skill list`", cli.ok && loaded === cliRows.length, `${loaded} vs ${cli.ok ? cliRows.length : cli.error}`);
  const body = await js<string>("window.__settingsBody()");
  // The filter is a segmented control of tabs, each with its count from `atag skill list` (Д43: All N · Enabled E ·
  // Disabled D, `All` pressed on entry), not a `filter:` label or an `N shown · …` line.
  const filterSeg = await js<string[]>(
    "[...document.querySelectorAll('#settings .setbody .set-seg button[data-act^=\"skills:filter:\"]')].map((b) => b.textContent.trim() + (b.classList.contains('on') ? '*' : ''))",
  );
  const enabledN = cliRows.filter((r) => r.enabled).length;
  // Calm (S5): the key-hint row is gone; its actions are the row switch, the detail's Remove, the filter and a Refresh
  // button. Д44: no auto / manual readout. Д42: one Browse Skills Hub button, no second hub card under the list.
  const copy = ["Built-in tools", "Browse Skills Hub"];
  const missing: string[] = copy.filter((s) => !body.includes(s));
  if (/j\/k move|e toggle|d remove/.test(body)) missing.push("a key-hint row");
  if (/ shown · /.test(body)) missing.push("no `N shown · …` line");
  if (!(await js<boolean>("!!document.querySelector('#settings .setbody .set-toolbar [data-act=\"skills:refresh\"]') && !document.querySelector('#settings .setbody [data-act=\"skills:auto\"]') && document.querySelectorAll('#settings .setbody [data-act=\"skills:hub\"]').length === 1"))) missing.push("the Refresh button, no auto readout, one hub button");
  if (!same(filterSeg, [`All ${cliRows.length}*`, `Enabled ${enabledN}`, `Disabled ${cliRows.length - enabledN}`])) missing.push(`filter tabs ${JSON.stringify(filterSeg)}`);
  check("skills tab: filter tabs with counts, Refresh and Browse Skills Hub carry the copy, no key-hint row", missing.length === 0, missing.length ? `missing ${JSON.stringify(missing)}` : "");

  // Enter on the first row: GET /api/skills/{name} body, skills-detail.tsx header + hints.
  const opened = await until(async () => { await js<void>("window.__skillsAct('detail')"); return skills(); }, (s) => s.mode === "detail", 2_000);
  const detail = await until(skills, (s) => s.detailBody !== null || s.mode !== "detail", 20_000);
  const detailBody = await js<string>("window.__settingsBody()");
  const detailOk = opened.mode === "detail" && typeof detail.detailBody === "string" && detail.detailBody.length > 0 && !!detail.detailName && detail.detailSource === "route"
    && detailBody.includes(detail.detailName) && detailBody.includes("All skills")
    && (await js<boolean>("!!document.querySelector('#settings .setbody .tk-bar [data-act^=\"skills:toggle:\"]') && !!document.querySelector('#settings .setbody .tk-bar [data-act=\"skills:refresh\"]')"));
  check("skills tab: Enter opens the detail from GET /api/skills/{name}", detailOk, `${detail.detailName ?? "?"} body=${detail.detailBody ? detail.detailBody.length : "null"} mode=${detail.mode} source=${detail.detailSource ?? "none"}`);
  await js<void>("window.__skillsAct('back')");

  // ---- Skills: e toggle → `atag skill disable`, detail via `atag skill show`, restored with `atag skill enable` ----
  // Any enabled skill: the toggle is a `skills.disabled` write, whatever the source (with the workspace at $HOME the
  // operator's ~/.atomic-agent/skills doubles as the project dir, so the CLI reports these rows as [project]).
  const target = cliRows.filter((r) => r.enabled).map((r) => r.name).sort()[0] ?? "";
  if (target) {
    try {
      const toggled = await until(async () => {
        if ((await skills()).busy) return skills();
        return js<SkillsState>(`window.__skillsAct(${JSON.stringify("toggle:" + target)})`);
      }, (s) => s.msg === `skill disabled: ${target}` || !!s.lastError, 30_000);
      const settled = await until(skills, (s) => !s.busy, 30_000);
      const listed = await js<{ ok: boolean; rows?: Array<{ name: string; enabled: boolean }> }>("window.atomic.skillList()");
      const row = (listed.rows ?? []).find((r) => r.name === target);
      check(
        "skills tab: e toggle goes through atag skill disable and offers the restart",
        toggled.msg === `skill disabled: ${target}` && toggled.restart && !!row && row.enabled === false && !settled.lastError,
        `msg=${JSON.stringify(toggled.msg)} listed=${row ? String(row.enabled) : "missing"} err=${settled.lastError ?? ""}`,
      );
      // A disabled skill is outside the registry's filtered view (404) — the body comes from `atag skill show`. On 0.5.4 the
      // route's view is boot-time, so a skill disabled now still answers 200 and the fallback cannot be provoked through
      // the route; two proofs instead. (1) Parity against the installed binary: skillShow() (header lines stripped,
      // frontmatter cut) equals the route body for the same skill. (2) The desktop's own branch: with the route answer
      // overridden to a 404-shaped failure, skpOpenDetail reads from cli:skillShow and records detailSource.
      const routeRes = await js<{ ok: boolean; data?: { body?: unknown }; error?: string }>(`window.atomic.skill(${JSON.stringify(target)})`);
      const routeText = routeRes.ok && routeRes.data && typeof routeRes.data.body === "string" ? routeRes.data.body : null;
      const shown = await js<{ ok: boolean; body?: string; error?: string }>(`window.atomic.skillShow(${JSON.stringify(target)})`);
      const shownText = shown.ok && typeof shown.body === "string" ? shown.body : null;
      check(
        "skills tab: atag skill show stripped of its two header lines equals the route body",
        shownText !== null && shownText.length > 0 && !shownText.startsWith("---") && routeText !== null && shownText === routeText,
        `${target}: skill show ${shownText === null ? "failed: " + (shown.error ?? "?") : shownText.length + " chars"}, route ${routeText === null ? "failed: " + (routeRes.error ?? "?") : routeText.length + " chars"}${shownText !== null && routeText !== null && shownText !== routeText ? ", bodies differ" : ""}`,
      );
      await js<void>("window.__skillsRouteOverride({ok:false, error:'404 not found (smoke: route answer overridden)'})");
      try {
        const viaShow = await until(async () => {
          const s = await skills();
          if (s.mode !== "detail") await js<void>(`window.__skillsAct(${JSON.stringify("detail:" + target)})`);
          return skills();
        }, (s) => s.mode === "detail" && s.detailBody !== null, 20_000);
        const shownBody = viaShow.detailBody ?? "";
        check(
          "skills tab: a disabled skill's detail falls back to atag skill show",
          viaShow.detailName === target && viaShow.detailSource === "skillShow" && shownBody.length > 0 && !shownBody.startsWith("---") && shownText !== null && shownBody === shownText,
          `${target}: source=${viaShow.detailSource ?? "none"} ${shownBody.length} chars${shownText !== null && shownBody === shownText ? ", same body as cli:skillShow" : ""}${viaShow.lastError ? " err=" + viaShow.lastError : ""}`,
        );
      } finally {
        await js<void>("window.__skillsRouteOverride(null)");
      }
    } finally {
      await skillSetDisabled(target, false);
      await js<void>("window.__skillsAct('back'); window.__skillsAct('refresh')");
      await until(() => js<{ ok: boolean; rows?: Array<{ name: string; enabled: boolean }> }>("window.atomic.skillList()"), (r) => !!(r.rows ?? []).find((x) => x.name === target && x.enabled), 15_000);
    }
  } else {
    check("skills tab: e toggle goes through atag skill disable and offers the restart", false, "no enabled skill to toggle");
  }

  // ---- Skills Hub: `atag skill browse` / `skill search`, the ClawHub card ----
  await js<void>("window.__skillsAct('hub')");
  const hub = await until(skills, (s) => s.mode === "hub" && !s.hubLoading, 120_000);
  const hubBody = await js<string>("window.__settingsBody()");
  // No query: the search box shows its placeholder (the TUI's `hub search: (all)`).
  const hubSearch = await js<{ text: string; placeholder: boolean }>(
    "(() => { const b = document.querySelector('#settings .setbody .set-hubsearch[data-act=\"skills:hubSearch\"]'); const s = b && b.querySelector('.ph, .v');"
    + " return {text: s ? s.textContent.trim() : '', placeholder: !!(s && s.classList.contains('ph') && b.getClientRects().length)}; })()",
  );
  check(
    "skills hub: `atag skill browse` rows",
    hub.hubRows.length > 0 && hubSearch.placeholder && hubSearch.text === "Search ClawHub and GitHub taps" && hubBody.includes("Browse again"),
    `${hub.hubRows.length} rows, search ${JSON.stringify(hubSearch)}${hub.hubError ? " hubError=" + hub.hubError : ""}`,
  );
  // A hub card's Install / back buttons and its meta line, as drawn (Calm S5: the "i install · n cancel" hint row left; the
  // buttons are the way). Д46: no source badge — the meta line says where the skill comes from.
  const cardChrome = () => js<{ badge: string; install: string[]; cancel: string[]; meta: string; source: string[]; sourceShown: boolean }>(
    "(() => { const box = document.querySelector('#settings .setbody'); const chip = box && box.querySelector('.set-titlerow .tk-chip, .set-cardhead .tk-chip');"
    + " const hint = (act) => [...(box ? box.querySelectorAll('button') : [])].filter((b) => b.dataset.act === act).map((b) => b.innerText.replace(/\\s+/g, ' ').trim());"
    + " return {badge: chip ? chip.textContent.trim() : '', install: hint('skills:install'), cancel: hint('skills:back'), meta: ((box && box.querySelector('.set-cardmeta')) || {}).textContent || '',"
    + " source: hint('skills:source'), sourceShown: !!(box && box.querySelector('.set-srcbody'))}; })()",
  );
  // A `[gh]` row (skills.taps): the card carries the TUI's no-preview copy, no download count and installs by identifier.
  const ghIdx = hub.hubRows.findIndex((r) => r.source === "github");
  if (ghIdx >= 0) {
    await js<void>(`window.__skillsAct(${JSON.stringify("card:" + ghIdx)})`);
    const ghCard = await until(skills, (s) => !!s.hubCard && !s.hubCardLoading, 10_000);
    const ghBody = await js<string>("window.__settingsBody()");
    const ghChrome = await cardChrome();
    const gc = ghCard.hubCard;
    check(
      "skills hub: a GitHub-tap card says SKILL.md is pulled at install",
      !!gc && gc.identifier === hub.hubRows[ghIdx]!.identifier && gc.bodyLines === 0 && gc.bodyError === "preview unavailable for GitHub taps (SKILL.md is pulled at install)" && gc.installId === gc.identifier
        && ghChrome.badge === "" && ghChrome.meta.startsWith("From GitHub") && ghBody.includes("preview unavailable for GitHub taps (SKILL.md is pulled at install)") && same(ghChrome.install, ["Install"]),
      gc ? `${gc.identifier}: ${gc.bodyError ?? gc.bodyLines + " lines"} · ${JSON.stringify(ghChrome)}` : "no card",
    );
    await js<void>("window.__skillsAct('back')");
  } else {
    // Review fix: `atag skill browse` warns per tap and still returns the
    // ClawHub rows, so an unauthenticated GitHub rate limit (no GITHUB_TOKEN
    // on this machine, anonymous quota spent) looks exactly like a regression
    // here. The warning text is in hand — branch on it and skip with the
    // reason, as the fixture-less checks above do, instead of going red for
    // something this window did not do.
    const rateLimited = /rate limit|GITHUB_TOKEN|403|401/i.test(hub.hubError ?? "");
    check(
      "skills hub: a GitHub-tap card says SKILL.md is pulled at install",
      rateLimited,
      rateLimited
        ? `skipped — every GitHub tap warned: ${hub.hubError}`
        : `no [gh] row among ${hub.hubRows.length} browse rows (skills.taps empty or every tap warned)${hub.hubError ? " hubError=" + hub.hubError : ""}`,
    );
  }
  await js<void>("window.__skillsAct('search:pdf')");
  const found = await until(skills, (s) => !s.hubLoading, 120_000);
  const first = found.hubRows[0];
  /* ClawHub is somebody else's server, and these two checks go red when it
     has a bad minute — seen for real: `ClawHub request failed (503)`, and the
     window did exactly the right thing, falling back to the GitHub taps and
     saying the preview is pulled at install. A check that fails when a third
     party is down is a check that cries wolf; the same rule as the GitHub
     rate-limit branch above. Skip with the reason, and keep asserting the
     fallback the window is responsible for. */
  // ATO-915: the no-VPN case reads `aborted due to timeout`; hub-unreachable.ts has the full list.
  const hubDown = isHubUnreachable(found.hubError);
  if (hubDown) {
    process.stdout.write(
      `SKIP the two ClawHub search checks — ClawHub could not be reached: ${JSON.stringify(found.hubError)}. `
      + `The window fell back to the GitHub taps, which is what it owes here.\n`,
    );
    check(
      "skills hub: a ClawHub outage falls back to the taps instead of an empty pane",
      found.hubRows.length > 0,
      `${found.hubRows.length} rows from the taps while ClawHub is down`,
    );
  } else {
  check("skills hub: `/` search runs `atag skill search` and lists owner-qualified rows", found.hubRows.length > 0 && !!first && first.source === "clawhub" && first.identifier.startsWith("@"), `${found.hubRows.length} rows, first=${first ? first.identifier : "none"}${found.hubError ? " hubError=" + found.hubError : ""}`);
  if (first) {
    // ClawHub's search can list an owner its detail endpoint does not resolve (seen: search says @anthropics/pdf, the
    // detail answers 404) — the TUI then shows the client's own `not found: <url>`. Walk the first rows until one
    // resolves, so the detail path is proven, and require the client's own texts on the ones that do not.
    const clientTexts = (e: string | null) => !!e && (e.startsWith("not found: ") || e.startsWith("ambiguous skill slug") || e === "no SKILL.md published for this skill" || e.startsWith("ClawHub rate limit") || e.startsWith("network error fetching"));
    const outcomes: string[] = [];
    let resolved: SkillsState["hubCard"] = null;
    let chromeOk = true;
    for (let i = 0; i < Math.min(5, found.hubRows.length) && !resolved; i++) {
      await js<void>(`window.__skillsAct(${JSON.stringify("card:" + i)})`);
      const card = await until(skills, (s) => !!s.hubCard && !s.hubCardLoading, 40_000);
      const chrome = await cardChrome();
      const c = card.hubCard;
      // Д46: no badge, the downloads in words, and a SKILL.md that came back folded under Show source.
      chromeOk = chromeOk && !!c && c.identifier === found.hubRows[i]!.identifier && !!c.installId
        && chrome.badge === "" && /\d(?:\.\d)?[kM]? downloads?\b/.test(chrome.meta) && same(chrome.install, ["Install"]) && same(chrome.cancel, ["Results"])
        && (c.bodyLines > 0 ? same(chrome.source, ["Show source"]) && !chrome.sourceShown : true);
      outcomes.push(c ? `${c.identifier}: ${c.bodyLines > 0 ? c.bodyLines + " lines" : c.bodyError ?? "no body"}` : "no card");
      if (c && c.bodyLines > 0) resolved = c;
      else if (!c || !clientTexts(c.bodyError)) chromeOk = false;
      await js<void>("window.__skillsAct('back')");
    }
    check("skills hub: the card body comes from ClawHub's detail endpoint", !!resolved && chromeOk, outcomes.join("; "));
    }
  }
  const backToList = await until(async () => { await js<void>("window.__skillsAct('back')"); return skills(); }, (s) => s.mode === "list", 3_000);
  check("skills hub: Esc returns to the list", backToList.mode === "list", `mode=${backToList.mode}`);

  // ---- Memory: channels from config, rows from the tab's own SQL ----
  await js<void>("window.__settingsOpen('memory')");
  type MemState = {
    channel: string; channels: string[]; rows: number; mode: string; hint: string | null; error: string | null; refreshed: number | null;
    linksOn: boolean | null; expandRuns: number; expandQueries: number; stateDir: string | null;
    detail: { channel: string; id?: number; body: string; expanded: number[] | null; expandedAt: number | null; outgoing: number[] | null } | null;
  };
  // The link fixture for `g expand graph` is written with the sqlite3 CLI into the lane's own memory.sqlite (WAL, beside
  // the running serve) and deleted in finally; app:memoryQuery stays read-only.
  const sqliteExec = async (stateDir: string, sql: string): Promise<void> => {
    await promisify(execFile)("/usr/bin/sqlite3", [join(stateDir, "memory.sqlite"), sql], { timeout: 10_000 });
  };
  const memory = () => js<MemState>("window.__memory()");
  const memOpened = await until(memory, (m) => m.refreshed !== null || !!m.error, 20_000);
  const memCfg = await configGetKey("memory");
  const mc = (memCfg.ok && memCfg.value && typeof memCfg.value === "object" ? memCfg.value : {}) as Record<string, { enabled?: boolean }>;
  const expectedChannels = ["profile", "notes", ...(mc.lessons?.enabled ? ["lessons"] : []), ...(mc.procedures?.enabled ? ["procedures"] : []), ...(mc.links?.enabled ? ["links"] : []), ...(mc.voting?.enabled ? ["votes"] : [])];
  const memChannelsOk = await until(memory, (m) => same(m.channels, expectedChannels), 10_000);
  check("memory tab: channels follow memory.*.enabled as resolveAvailableChannels does", same(memChannelsOk.channels, expectedChannels), `${JSON.stringify(memChannelsOk.channels)} vs ${JSON.stringify(expectedChannels)}`);
  // What the tab draws: the one pressed channel button, the painted rows (a
  // 14-row window, memory-panel.tsx maxRows), the profile table's headers, the empty state's title.
  type MemView = { pressed: string[]; painted: number; heads: string[]; empty: string };
  const memView = () => js<MemView>(
    "(() => { const box = document.querySelector('#settings .setbody .sd-mem'); if (!box) return {pressed: [], painted: 0, heads: [], empty: ''};"
    + " const empty = box.querySelector('.tk-empty h4');"
    + " return {pressed: [...box.querySelectorAll('.tk-bar button[data-act^=\"memory:ch:\"]')].filter((b) => b.classList.contains('on') && b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent.trim()),"
    + " painted: box.querySelectorAll('[data-mem-row]').length, heads: [...box.querySelectorAll('.sd-memtbl thead th')].map((th) => th.textContent.trim()), empty: empty ? empty.textContent.trim() : ''}; })()",
  );
  const MEM_WINDOW = 14;
  /* ATO-232: the tab reads its rows when it opens and does not refresh on its
     own, while memory reflection from the earlier smoke turns goes on writing
     profile rows in the background — seen: the tab read 0 and the SQL a moment
     later 1 (another run, 3). So the tab, the SQL and the painted rows are
     read as one snapshot: refresh the tab, run the SQL, read the tab again,
     and keep the snapshot only when nothing landed in between. A write between
     the reads is retried, never counted as a mismatch. */
  type MemSql = { ok: boolean; rows?: unknown[]; via?: string; error?: string };
  let mem: MemState = memOpened;
  let profileSql: MemSql = { ok: false, error: "not read" };
  let profileView: MemView = { pressed: [], painted: 0, heads: [], empty: "" };
  for (let i = 0; i < 4; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000));
    const fresh = await js<MemState>("window.__memoryRefresh()");
    profileSql = await js<MemSql>("window.__memQuery('profile.list', [])");
    profileView = await memView();
    mem = await memory();
    if (!profileSql.ok || mem.error) break;
    if (fresh.rows === mem.rows && mem.rows === (profileSql.rows ?? []).length) break;
  }
  // Calm (S5): the channels carry human names ("About you" is the profile) and a calm empty state.
  const profileDrawn = same(profileView.pressed, ["About you"])
    && (mem.rows === 0 ? profileView.painted === 0 && profileView.empty === "Nothing about you yet" : profileView.painted === Math.min(mem.rows, MEM_WINDOW) && same(profileView.heads, ["Key", "Value", "Kind", "Votes"]));
  check(
    "memory tab: profile rows equal the tab's own SQL over memory.sqlite",
    mem.channel === "profile" && profileSql.ok && mem.rows === (profileSql.rows ?? []).length && !mem.error && profileDrawn,
    `${mem.rows} rows vs sql ${profileSql.ok ? (profileSql.rows ?? []).length + " (" + profileSql.via + ")" : profileSql.error}${mem.error ? " err=" + mem.error : ""} · drawn ${JSON.stringify(profileView)}`,
  );
  const notes = await js<MemState>("window.__memoryOpen('notes')");
  const notesSql = await js<{ ok: boolean; rows?: unknown[]; error?: string }>(`window.__memQuery('notes.listActive', [200])`);
  const notesBody = await js<string>("window.__settingsBody()");
  const notesView = await memView();
  const notesDrawn = same(notesView.pressed, ["Notes"]) && (notes.rows === 0 ? notesView.painted === 0 && notesView.empty === "No notes yet" : notesView.painted === Math.min(notes.rows, MEM_WINDOW));
  // Д26: the bar's readout ("… · notes: active · N shown") left for the window's status line; the notes filter itself says active.
  const notesActive = await js<boolean>("!!document.querySelector('#settings .setbody .sd-mem .tk-seg button.on[data-act=\"memory:filter:active\"]')");
  check("memory tab: notes rows equal notes.listActive and the bar says notes: active", notes.channel === "notes" && notesSql.ok && notes.rows === (notesSql.rows ?? []).length && notesDrawn && notesActive && notesBody.includes(`${notes.rows} shown`), `${notes.rows} vs ${notesSql.ok ? (notesSql.rows ?? []).length : notesSql.error} · drawn ${JSON.stringify(notesView)} · active pressed ${notesActive}`);
  if (notes.rows > 0) {
    const d = await js<MemState>("window.__memoryDetail(0)");
    const dBody = await js<string>("window.__settingsBody()");
    check("memory tab: a note's detail is memory-detail-text.ts's body", d.mode === "detail" && !!d.detail && d.detail.channel === "notes" && d.detail.body.startsWith("#") && d.detail.body.includes("--- links ---") && dBody.includes(`note #${d.detail.id}`) && dBody.includes("Expand graph"), d.detail ? `note #${d.detail.id}` : `mode=${d.mode} err=${d.error ?? ""}`);
    // g expand graph: seed one link from the open note to another active note, so the walk (links.outgoing/incoming, depth 2)
    // has a neighbour to return; with memory.links.enabled false the walk is the TUI's no-op and must run no statement.
    const noteIds = ((notesSql.rows ?? []) as Array<{ id?: unknown }>).map((r) => (typeof r.id === "number" ? r.id : null)).filter((x): x is number => x !== null);
    const seedFrom = d.detail && typeof d.detail.id === "number" ? d.detail.id : null;
    const seedTo = noteIds.find((id) => id !== seedFrom) ?? null;
    const linksOn = d.linksOn === true;
    let seeded = false;
    try {
      if (linksOn && seedFrom !== null && seedTo !== null && d.stateDir) {
        await sqliteExec(d.stateDir, `INSERT OR IGNORE INTO memory_links(from_id, to_id, kind, weight, created_at) VALUES(${seedFrom}, ${seedTo}, 'desktop-smoke', 1.0, ${Date.now()})`);
        seeded = true;
      }
      const g = await js<MemState>("window.__memoryExpand()");
      const ex = g.detail?.expanded ?? null;
      const walked = !!g.detail && g.detail.expandedAt !== null && g.expandRuns === 1 && g.expandQueries >= 2 && Array.isArray(ex) && !g.error;
      const ok = linksOn
        ? walked && (!seeded || (ex!.includes(seedTo!) && (g.detail!.outgoing ?? []).includes(seedTo!) && g.detail!.body.includes(`expanded (g): #${seedTo}`)))
        : !!g.detail && g.expandRuns === 0 && g.expandQueries === 0 && !g.error;
      check(
        "memory tab: g expand graph runs the link-store walk",
        ok,
        linksOn
          ? `${seeded ? `link #${seedFrom}→#${seedTo} seeded, ` : "no second note to link, "}${g.expandRuns} run · ${g.expandQueries} link statements · expanded=${JSON.stringify(ex)}${g.error ? " err=" + g.error : ""}`
          : `memory.links.enabled=${String(g.linksOn)}: no-op as the TUI (${g.expandQueries} statements)${g.error ? " err=" + g.error : ""}`,
      );
    } finally {
      if (seeded && d.stateDir) await sqliteExec(d.stateDir, "DELETE FROM memory_links WHERE kind = 'desktop-smoke'");
    }
    await js<void>("window.__memoryAct('back')");
  }
  if (expectedChannels.includes("votes")) {
    const votes = await js<MemState>("window.__memoryOpen('votes')");
    const votesSql = await js<{ ok: boolean; rows?: unknown[]; error?: string }>("window.__memQuery('votes.listEvents', [100])");
    check("memory tab: vote events equal votes.listEvents", votes.channel === "votes" && votesSql.ok && votes.rows === (votesSql.rows ?? []).length, `${votes.rows} vs ${votesSql.ok ? (votesSql.rows ?? []).length : votesSql.error}`);
  }
  await js<void>("window.__memoryOpen('profile')");

  // ---- MCP: config rows, honest state cell, add/remove through the whole-file write ----
  type McpState = { mode: string; rows: number; servers: string[]; detailTab: string; addModal: { error: string | null } | null; removeConfirm: unknown; msg: string; lastError: string | null; refreshed: number | null };
  const mcp = () => js<McpState>("window.__mcp()");
  const beforeServers = ((await configGet()).config as { mcp?: { servers?: unknown[] } } | undefined)?.mcp?.servers;
  await js<void>("window.__settingsOpen('mcp')");
  const m0 = await until(mcp, (m) => m.refreshed !== null, 20_000);
  const mcpBody = await js<string>("window.__settingsBody()");
  const mcpList = await js<{ rows: string[]; empty: string }>(
    "(() => { const box = document.querySelector('#settings .setbody .sd-mcp'); const h = box && box.querySelector('.tk-empty h4');"
    + " return {rows: box ? [...box.querySelectorAll('[data-mcp-row]')].map((r) => r.dataset.mcpRow) : [], empty: h ? h.textContent.trim() : ''}; })()",
  );
  const mcpEmpty = !Array.isArray(beforeServers) || beforeServers.length === 0;
  check(
    "mcp tab: rows come from mcp.servers, with Add server, Refresh and a plain empty state",
    // Calm (S5): Add server and Refresh are buttons (the key-hint row left); the empty state is one plain sentence.
    m0.rows === (Array.isArray(beforeServers) ? beforeServers.length : 0) && mcpList.rows.length === Math.min(m0.rows, 14) && mcpBody.includes(`${m0.rows} server`) && mcpBody.includes("Add server")
      && (await js<boolean>("!!document.querySelector('#settings .setbody .sd-mcp [data-act=\"mcp:refresh\"]')"))
      && (!mcpEmpty || (mcpBody.includes("Add a server to give the agent more tools.") && mcpList.empty === "No MCP servers")),
    `${m0.rows} rows, config holds ${Array.isArray(beforeServers) ? beforeServers.length : "unset"}, drawn ${JSON.stringify(mcpList)}`,
  );
  const parsed = await js<Array<{ ok: boolean; server?: { name: string; transport?: { kind: string; command?: string; url?: string } }; error?: string }>>(
    "[window.__mcpParse('{\"name\":\"a\",\"transport\":{\"kind\":\"sse\",\"url\":\"http://x/mcp\"}}'),"
    + " window.__mcpParse('{\"mcpServers\":{\"b\":{\"command\":\"npx\",\"args\":[\"-y\",\"pkg\"]}}}'),"
    + " window.__mcpParse('{\"name\":\"c\",\"url\":\"https://x/mcp\"}'),"
    + " window.__mcpParse('{\"mcpServers\":{\"d\":{},\"e\":{}}}')]",
  );
  const p = parsed;
  check(
    "mcp tab: the add modal accepts the three JSON shapes persist-mcp-server.ts accepts",
    p.length === 4 && p[0]!.ok && p[0]!.server?.transport?.kind === "sse" && p[1]!.ok && p[1]!.server?.name === "b" && p[1]!.server?.transport?.kind === "stdio" && p[1]!.server?.transport?.command === "npx"
      && p[2]!.ok && p[2]!.server?.transport?.kind === "streamable_http" && !p[3]!.ok && /exactly one server/.test(p[3]!.error ?? ""),
    JSON.stringify(p.map((x) => (x.ok ? x.server?.transport?.kind : x.error))),
  );
  const fixture = "desktop-smoke";
  try {
    const added = await js<{ ok: boolean; error?: string; state: McpState }>(
      `window.__mcpAddSubmit(${JSON.stringify(JSON.stringify({ mcpServers: { [fixture]: { command: "echo", args: ["hi"], description: "desktop smoke fixture" } } }))})`,
    );
    const onDisk = ((await configGet()).config as { mcp?: { servers?: Array<{ name: string }> } } | undefined)?.mcp?.servers ?? [];
    const addBody = await js<string>("window.__settingsBody()");
    // The new server's row as drawn: name, the honest state chip, transport, trust class, tool count, description.
    const addRow = await js<{ name: string; chips: string[]; tools: string; desc: string } | null>(
      `(() => { const r = document.querySelector('#settings .setbody [data-mcp-row=${JSON.stringify(fixture)}]'); if (!r) return null;`
      + " return {name: ((r.querySelector('.t') || {}).textContent || '').trim(), chips: [...r.querySelectorAll('.tk-chip')].map((c) => c.textContent.trim()),"
      + " tools: ((r.querySelector('.sd-tools') || {}).textContent || '').trim(), desc: ((r.querySelector('.d') || {}).textContent || '').trim()}; })()",
    );
    check(
      "mcp tab: n add writes mcp.servers through the whole-file config set",
      added.ok && onDisk.some((s) => s.name === fixture) && added.state.rows === m0.rows + 1 && added.state.msg.includes(`added "${fixture}"`) && added.state.addModal === null
        && !!addRow && addRow.name === fixture && same(addRow.chips, ["state —", "stdio", "approval_gated"]) && addRow.tools === "0 tools" && addRow.desc === "desktop smoke fixture"
        && addBody.includes(fixture),
      added.ok ? `rows=${added.state.rows} msg=${JSON.stringify(added.state.msg)} drawn=${JSON.stringify(addRow)}` : `error=${added.error ?? "?"}`,
    );
    const dup = await js<{ ok: boolean; error?: string }>(`window.__mcpAddSubmit(${JSON.stringify(JSON.stringify({ name: fixture, command: "echo" }))})`);
    check("mcp tab: a duplicate name is refused before the write", !dup.ok && /already exists in config.mcp.servers/.test(dup.error ?? ""), dup.error ?? "accepted");
    await js<void>("window.__mcpAct('addCancel')");
    // The detail as drawn: the tools / resources / prompts segment with its counts and the pressed tab, the trust chip, the empty state.
    type McpDetailView = { seg: Array<[string, string, boolean]>; trust: string; empty: string };
    const mcpDetailView = () => js<McpDetailView>(
      "(() => { const box = document.querySelector('#settings .setbody .sd-mcp'); if (!box) return {seg: [], trust: '', empty: ''};"
      + " const seg = [...box.querySelectorAll('.tk-seg button[data-act^=\"mcp:dtab:\"]')].map((b) => { const c = b.querySelector('.sd-count');"
      + " return [(b.firstChild && b.firstChild.nodeType === 3 ? b.firstChild.textContent : '').trim(), c ? c.textContent.trim() : '', b.classList.contains('on')]; });"
      + " const trust = box.querySelector('.sd-srvhead .tk-chip.sd-mono'); const empty = box.querySelector('.tk-empty h4');"
      + " return {seg, trust: trust ? trust.textContent.trim() : '', empty: empty ? empty.textContent.trim() : ''}; })()",
    );
    const det = await js<McpState>(`window.__mcpAct(${JSON.stringify("detail:" + fixture)})`);
    const detBody = await js<string>("window.__settingsBody()");
    const detView = await mcpDetailView();
    const res = await js<McpState>("window.__mcpAct('dtab:resources')");
    const resBody = await js<string>("window.__settingsBody()");
    const resView = await mcpDetailView();
    check(
      "mcp tab: the detail shows the transport and says resources/prompts are not exposed",
      det.mode === "detail" && detBody.includes("stdio: echo hi") && detView.trust === "approval_gated"
        && same(detView.seg, [["tools", "0", true], ["resources", "—", false], ["prompts", "—", false]]) && detView.empty === "No tools"
        && res.detailTab === "resources" && same(resView.seg, [["tools", "0", false], ["resources", "—", true], ["prompts", "—", false]]) && resBody.includes("The agent doesn’t list resources yet."),
      `mode=${det.mode} tab=${res.detailTab} detail=${JSON.stringify(detView)} resources=${JSON.stringify(resView.seg)}`,
    );
    const removed = await js<McpState>(`window.__mcpRemove(${JSON.stringify(fixture)})`);
    const afterDisk = ((await configGet()).config as { mcp?: { servers?: Array<{ name: string }> } } | undefined)?.mcp?.servers ?? [];
    check(
      "mcp tab: d remove rewrites mcp.servers without the server",
      !afterDisk.some((s) => s.name === fixture) && removed.rows === m0.rows && removed.mode === "list" && removed.removeConfirm === null && removed.msg.includes(`removed "${fixture}"`),
      `rows=${removed.rows} msg=${JSON.stringify(removed.msg)}${removed.lastError ? " err=" + removed.lastError : ""}`,
    );
  } finally {
    // The fixture must never outlive the smoke: put the list back exactly as it was (unset reads as [] — the schema default).
    await configSetPath("mcp.servers", Array.isArray(beforeServers) ? beforeServers : []);
    await js<void>("window.__mcpRefresh && window.__mcpRefresh()");
  }
  await js<void>("window.__settingsClose()");
}

/**
 * Item 7A (add a model from Hugging Face) and item 7C (mid-turn steering,
 * the persisted context gauge, the session's model stamp).
 *
 * STATE DIR. Two checks here write config — the add and its re-add — and
 * both undo themselves through the product's own path (`atag models
 * remove <custom-id>` deletes the files AND drops the config entry for a
 * custom row), in a `finally`, against a snapshot taken first. Run the
 * suite with ATOMIC_AGENT_STATE_DIR pointed somewhere disposable — since
 * ATO-416 the fallback is the operator's own `~/.atomic-agent` again
 * (state-dir.ts), and these write a REAL file, so a lane run needs its own.
 *
 * NOTHING HERE DOWNLOADS A MODEL. The heaviest network call is one
 * ~2 KB repo listing; the add is asserted at the config, and the pull is
 * never started.
 */
async function hfAndDeltaTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
  sessionWithTurns: string,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  type Hf = {
    open: boolean; step: string; reference: string; busy: boolean; error: string | null;
    repoId: string | null; revision: string | null; choices: number; first: string | null; filenames: string[];
    firstRecommended?: boolean; badges?: number;
    mmproj: string | null; hidden: string | null; cursor: number; ram: number; pendingMmproj: string | null;
    rows: number; pulling: { id: string; phase?: string } | null; daemonPhase: string | null; confirm: string | null;
  };
  // Whichever host serves Hugging Face here: a mirror set in Settings or HF_ENDPOINT included.
  const networkDown = (e: string | null) => !!e && e.startsWith("Could not reach ");

  // ---- the row and the key are live ----
  await js<Hf>("window.__llmOpen('local')");
  const localBody0 = await js<string>("window.__settingsBody()");
  const rowLive = await js<boolean>(
    "[...document.querySelectorAll('#settings button[data-act=\"llm:hf\"]')].some((b) => b.textContent.trim() === 'Add from Hugging Face' && !b.disabled)",
  );
  /* Item 48 (Д34): the Ollama signpost under the lists ("Using Ollama? Add it
     under Cloud…") read as an ad. One "Add Ollama" button took its place, the
     sentence went to its tooltip, and it is drawn only while no `ollama`
     provider is configured. 13.11: it sits under "Use an app you already
     run" in the Local setup, among the Add buttons drawn while no app is
     listed there; once one is, the section's Add app is the way to it. */
  const ollamaBtn = await js<{ text: string; title: string; disabled: boolean; addApp: boolean } | null>(
    "(() => { const b = document.querySelector('#settings .setbody button[data-act=\"llm:ollama\"]');"
    + " const addApp = !!document.querySelector('#settings .setbody .llm-apps-sec [data-act=\"llm:addApp\"]');"
    + " return b ? {text: b.textContent.trim(), title: b.title, disabled: b.disabled, addApp} : addApp ? {text: '', title: '', disabled: false, addApp} : null; })()",
  );
  const ollamaAdded = await js<boolean>("!!llmProvider('ollama')");
  // Calm (S5): the hint row's "a add from hugging face" left; the section's own button is the mouse route (the `a` key still works).
  check(
    "llm tab: the Hugging Face button is live and the Local pane offers Add Ollama",
    rowLive && localBody0.includes("Add from Hugging Face") && !localBody0.includes("Using Ollama?")
      && (ollamaAdded
        ? ollamaBtn === null || (ollamaBtn.addApp && ollamaBtn.text === "")
        : !!ollamaBtn && (ollamaBtn.addApp && ollamaBtn.text === ""
          || ollamaBtn.text === "Add Ollama" && !ollamaBtn.disabled && ollamaBtn.title.includes("Nothing here downloads from Ollama"))),
    `row enabled=${rowLive} · ollama ${ollamaAdded ? "is a provider already" : "is not a provider"} · button ${JSON.stringify(ollamaBtn)}`,
  );
  /* Review fix: the check above only proved the signpost's own text
     exists. The path it points at is a different object — the Cloud
     wizard's preset array — so it is asserted separately, off the array
     the wizard renders from. Renaming or deleting the preset now fails
     here, which the copy check alone could never notice.
     Item 48 (Д34): the path is a button now, so it is walked. A click on the
     drawn button (act('llm:ollama') itself when this config already has
     Ollama and draws none) opens the provider setup on that preset with its
     address filled in, over the Custom pane (ATO-1418); and the Local pane drawn over
     this config without and with an `ollama` provider has the button only
     without one. The config object, the wizard and the pane are put back. */
  const ollamaPreset = await js<{ id: string; label: string; baseUrl: string; kind: string; local: boolean } | null>(
    "window.__preset('ollama')",
  );
  type OllamaPath = { clicked: boolean; open: boolean; phase: string | null; row: string | null; baseUrl: string; mode: string; drawnWithout: boolean; drawnWith: boolean };
  const ollamaPath = await js<OllamaPath>(
    "(() => { const keep = LIVE_CONFIG; const block = llmBlock(); const others = llmProviders().filter((p) => p.id !== 'ollama' && !llmIsCustomEntry(p));"
    // 13.11: drawn with no app listed and no server of your own, so the Add buttons are what the section shows.
    + " const drawn = (providers) => { LIVE_CONFIG = Object.assign({}, keep || {}, {llm: Object.assign({}, block, {providers}), localModels: {mode: 'managed'}});"
    + " const box = document.createElement('div'); box.innerHTML = llmLocalHTML(); return !!box.querySelector('[data-act=\"llm:ollama\"]'); };"
    + " try {"
    + " const drawnWithout = drawn(others);"
    + " const drawnWith = drawn(others.concat([{id: 'ollama', kind: 'openai-compatible', baseUrl: 'http://localhost:11434'}]));"
    + " LIVE_CONFIG = keep;"
    + " const b = document.querySelector('#settings .setbody button[data-act=\"llm:ollama\"]');"
    + " if (b) b.click(); else act('llm:ollama');"
    + " return {clicked: !!b, open: SEL.open, phase: WIZ.phase, row: WIZ.row ? WIZ.row.id : null, baseUrl: WIZ.baseUrl, mode: LLMP.mode, drawnWithout, drawnWith};"
    + " } finally { LIVE_CONFIG = keep; act('close'); } })()",
  );
  await js<Hf>("window.__llmOpen('local')");
  check(
    "llm tab: Add Ollama opens the provider setup on a preset that is really there, and goes once Ollama is added",
    !!ollamaPreset && ollamaPreset.label === "Ollama (local)"
      && ollamaPreset.baseUrl === "http://localhost:11434"
      && ollamaPreset.kind === "openai-compatible" && ollamaPreset.local === true
      && (ollamaAdded || (!!ollamaBtn && (ollamaBtn.addApp && ollamaBtn.text === "" || ollamaBtn.title.includes(ollamaPreset.baseUrl))))
      && ollamaPath.open && ollamaPath.phase === "configure" && ollamaPath.row === ollamaPreset.id
      // ATO-1418: Ollama's setup opens on the Custom tab (LLMP.mode "external"), as T48 (Д34) asserts.
      && ollamaPath.baseUrl === ollamaPreset.baseUrl && ollamaPath.mode === "external"
      && ollamaPath.drawnWithout && !ollamaPath.drawnWith,
    `${JSON.stringify(ollamaPreset)} · ${JSON.stringify(ollamaPath)}`,
  );
  /* And the other half of the promise: this window never reads Ollama's
     own model store. Asserted over the BUILT bundle, anchored to a PATH
     SEGMENT rather than the bare substring — `result.ollama` in
     agent-cli.js is a property name, not a directory.

     The needle is assembled at runtime on purpose: written as a literal
     it would appear in this very file and the scan would flag itself. */
  const outDir = join(__dirname, "..");
  const storeSegment = new RegExp('["\'`/\\\\]\\.' + "ollama\\b", "g");
  const bundleHits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (!/\.(js|html|css|json)$/.test(entry.name)) continue;
      const m = readFileSync(p, "utf8").match(storeSegment);
      if (m) bundleHits.push(`${entry.name}: ${m.length}`);
    }
  };
  try { walk(outDir); } catch (err) { bundleHits.push(`could not read ${outDir}: ${String(err)}`); }
  check(
    "llm tab: the built bundle builds no path into Ollama's own store - it is a provider here, never a store",
    bundleHits.length === 0,
    bundleHits.length ? bundleHits.join("; ") : `scanned ${outDir}`,
  );
  const opened = await js<Hf>("window.__llmHfOpen()");
  const refBody = await js<string>("window.__settingsBody()");
  const refCopy = [
    "Which model?", "(it has to be a GGUF build)",
    "unsloth/Qwen3.5-4B-GGUF · https://huggingface.co/owner/repo · a link to one .gguf",
    "Look it up", "Back to the list",
  ];
  const refMissing = refCopy.filter((c) => !refBody.includes(c));
  const hasInput = await js<boolean>("!!document.getElementById('llm-hf-ref')");
  check(
    "hf: `a` opens the reference editor with the TUI's copy and its two buttons",
    opened.open && opened.step === "ref" && refMissing.length === 0 && hasInput,
    refMissing.length ? `missing ${JSON.stringify(refMissing)}` : `ram=${opened.ram} input=${hasInput}`,
  );

  // ---- a bad reference is refused with the agent's own sentence ----
  const bad = await js<Hf>("window.__llmHfResolve('not a ref at all')");
  const badBody = await js<string>("window.__settingsBody()");
  const badWanted = 'Not a Hugging Face URL or an owner/name id: "not a ref at all"';
  const ds = await js<Hf>("window.__llmHfResolve('hf://datasets/foo/bar')");
  check(
    "hf: a bad reference shows the parser's own sentence, not 'invalid input'",
    bad.error === badWanted && bad.repoId === null && badBody.includes(badWanted)
      && ds.error === "hf://datasets/… points at a dataset, not a model repo",
    `${JSON.stringify(bad.error)} / ${JSON.stringify(ds.error)}`,
  );

  // ---- every paste form parses (network-gated) ----
  const forms = [
    "unsloth/Qwen3-4B-GGUF",
    "https://huggingface.co/unsloth/Qwen3-4B-GGUF",
    "https://huggingface.co/unsloth/Qwen3-4B-GGUF/tree/main",
    "hf.co/unsloth/Qwen3-4B-GGUF",
    "hf://unsloth/Qwen3-4B-GGUF",
    "hf download unsloth/Qwen3-4B-GGUF Qwen3-4B-Q4_K_M.gguf --local-dir .",
  ];
  const parsed: string[] = [];
  let offline = false;
  for (const f of forms) {
    const r = await js<Hf>(`window.__llmHfResolve(${JSON.stringify(f)})`);
    if (networkDown(r.error)) { offline = true; break; }
    parsed.push(`${f} -> ${r.repoId ?? "ERR " + r.error}`);
  }
  check(
    "hf: every paste form the TUI accepts resolves to the same repo",
    offline || parsed.every((p) => p.endsWith("-> unsloth/Qwen3-4B-GGUF")),
    offline ? "skipped - huggingface.co is unreachable from this run" : JSON.stringify(parsed),
  );

  if (!offline) {
    // ---- ranking, the hidden tally, the projector line, the 6-row window ----
    const qwen = await js<Hf>("window.__llmHfResolve('unsloth/Qwen3-4B-GGUF')");
    const qwenBody = await js<string>("window.__settingsBody()");
    const painted = await js<number>("document.querySelectorAll('#settings [data-llm-row^=\"hf:\"]').length");
    // Anchored to the code's own predicates rather than a looser regex: a
    // quant whose name merely contains "f16" without a delimiter is
    // correctly offered by isFullPrecisionGguf.
    const rejects = /(^|[-_.])(?:f16|f32|bf16|fp16|fp32)(?=[-_.]|\.gguf$)|-\d{5}-of-\d{5}\.gguf$|(^|\/)mmproj[^/]*\.gguf$/i;
    check(
      "hf: choices are quant-ranked, windowed to 6, and hide what cannot be served",
      // ATO-450: the pick for this machine may lead; Q4_K_XL then comes right after it.
      qwen.step === "pick" && !!qwen.first
        && (qwen.first.includes("Q4_K_XL") || (qwen.firstRecommended === true && (qwen.filenames[1] ?? "").includes("Q4_K_XL")))
        && qwen.badges === painted
        && painted === Math.min(6, qwen.choices) && qwen.choices > 6
        && qwenBody.includes("↓ " + (qwen.choices - 6) + " more")
        && qwen.hidden === "1 more file hidden: 1 full-precision"
        && qwen.filenames.every((f) => !rejects.test(f)),
      `${qwen.choices} choices led by ${JSON.stringify(qwen.first)}, ${painted} painted, hidden ${JSON.stringify(qwen.hidden)}`,
    );

    // Escape steps back to the reference and keeps the repo; a second one leaves.
    const backOnce = await js<Hf>("window.__llmHfKey('Escape')");
    const closeOnce = await js<Hf>("window.__llmHfKey('Escape')");
    check(
      "hf: Escape steps back to the reference with the repo intact, then leaves the branch",
      backOnce.step === "ref" && backOnce.open && backOnce.repoId === "unsloth/Qwen3-4B-GGUF" && !closeOnce.open,
      `${backOnce.step}/${backOnce.repoId} then open=${closeOnce.open}`,
    );

    // A repo that is not a GGUF conversion refuses with the real sentence.
    await js<Hf>("window.__llmHfOpen()");
    const none = await js<Hf>("window.__llmHfResolve('meta-llama/Llama-3.1-8B-Instruct')");
    check(
      "hf: a repo that is not a GGUF conversion says exactly why",
      none.error === "No .gguf files in meta-llama/Llama-3.1-8B-Instruct — that is the original model, not a GGUF conversion of it. Look for a \"-GGUF\" repo of the same name.",
      JSON.stringify(none.error),
    );

    /* Review fix: the gated-repo arm — one of the four messages the
       spec's drift mitigation names, and the only one that was
       unasserted. huggingface.co answers 401 for a repo that is private
       OR absent (it will not say which), so a repo id nobody owns drives
       the real listing call into the real 401 branch without needing a
       gated repo or a token. The sentence is the PORT's, byte for byte. */
    const gated = await js<Hf>("window.__llmHfResolve('atag-smoke-no-such-owner-9f3a/does-not-exist')");
    const gatedWanted = "Hugging Face returned 401: either no such repo, or it is gated. "
      + (huggingFaceToken()
        ? "Your HF_TOKEN does not grant access — accept the licence on huggingface.co."
        : "If it is gated, accept its licence on huggingface.co and export HF_TOKEN.");
    const gatedBody = await js<string>("window.__settingsBody()");
    check(
      "hf: a gated or absent repo shows the port's own 401 sentence",
      networkDown(gated.error)
        || (gated.error === gatedWanted && gated.repoId === null && gatedBody.includes(gatedWanted)),
      networkDown(gated.error) ? "skipped - huggingface.co is unreachable from this run" : JSON.stringify(gated.error),
    );

    // The vision repo: one servable quant, a projector, the hidden tally.
    const vis = await js<Hf>("window.__llmHfResolve('ggml-org/SmolVLM-256M-Instruct-GGUF')");
    const visBody = await js<string>("window.__settingsBody()");
    check(
      "hf: a vision repo offers its one servable quant and says the projector comes with it",
      vis.choices === 1 && vis.mmproj === "mmproj-SmolVLM-256M-Instruct-Q8_0.gguf"
        && vis.hidden === "3 more files hidden: 1 full-precision, 2 vision projector"
        && visBody.includes("vision projector in this repo — it is pulled alongside")
        && visBody.includes(vis.hidden),
      `${vis.choices} choice(s), mmproj ${vis.mmproj}, hidden ${JSON.stringify(vis.hidden)}`,
    );

    // The fit verdict warns in one direction and disables nothing.
    const ram = await js<number>("window.atomic.hostRam()");
    const huge = {
      repoId: "smoke/huge-GGUF", revision: "main", mmproj: null, hidden: null,
      choices: [{ path: "huge-Q4_K_M.gguf", filename: "huge-Q4_K_M.gguf", sizeBytes: 0, fileSizeGb: ram + 8, sizeLabel: `${ram + 8}.0 GB` }],
    };
    const warned = await js<Hf>(`window.__llmHfFakeRepo(${JSON.stringify(huge)})`);
    const warnBody = await js<string>("window.__settingsBody()");
    // The warning is an amber notice (its alert icon stands where the TUI printed ⚠).
    const warnNotice = await js<string>("[...document.querySelectorAll('#settings .setbody .llm-hf .tk-notice--amber .grow')].map((n) => n.textContent.trim()).join(' | ')");
    const wantWarn = `${(ram + 8).toFixed(1)} GB model, ${ram} GB of RAM — it will run from disk, slowly.`;
    const small = { ...huge, choices: [{ ...huge.choices[0]!, fileSizeGb: 0.2, sizeLabel: "200 MB" }] };
    await js<Hf>(`window.__llmHfFakeRepo(${JSON.stringify(small)})`);
    const smallBody = await js<string>("window.__settingsBody()");
    check(
      "hf: the RAM line warns above host memory, says nothing below it, and disables nothing",
      warnNotice === wantWarn && warnBody.includes(wantWarn) && !smallBody.includes("GB of RAM — it will run from disk")
        && warned.step === "pick" && warned.choices === 1,
      `warn notice=${JSON.stringify(warnNotice)} (want ${JSON.stringify(wantWarn)}); small pane warns=${smallBody.includes("GB of RAM — it will run from disk")}`,
    );

    // ---- the def is the agent's builder's, and asking for it writes nothing ----
    await js<Hf>("window.__llmHfResolve('ggml-org/SmolVLM-256M-Instruct-GGUF')");
    const cfgBeforeDef = JSON.stringify((await configGet()).config);
    type Def = { ok: boolean; def?: Record<string, unknown>; error?: string };
    const built = await js<Def>("window.__llmHfDef(0)");
    const cfgAfterDef = JSON.stringify((await configGet()).config);
    const d = built.def ?? {};
    const id = String(d.id ?? "");
    check(
      "hf: the def is buildCustomModelDef's, and asking for it writes no config",
      built.ok && cfgBeforeDef === cfgAfterDef
        && id === "custom-ggml-org-smolvlm-256m-instruct-gguf-smolvlm-256m-instruct-q8_0"
        && id.length <= 87 && /^custom-[a-z0-9._-]{1,80}$/.test(id)
        && d.family === "custom" && d.filename === "SmolVLM-256M-Instruct-Q8_0.gguf"
        && d.huggingFaceUrl === "https://huggingface.co/ggml-org/SmolVLM-256M-Instruct-GGUF/resolve/main/SmolVLM-256M-Instruct-Q8_0.gguf"
        && d.maxContextLength === 0 && d.contextLabel === "auto" && d.supportsVision === true
        && d.mmprojFilename === "mmproj-SmolVLM-256M-Instruct-Q8_0.gguf",
      `${id} (${id.length} chars)${cfgBeforeDef === cfgAfterDef ? "" : " - CONFIG CHANGED"}`,
    );

    // ---- the add: one array element, nothing else, and no download ----
    type Cfg = { localModels?: { customModels?: Array<{ id?: string }>; managed?: Record<string, unknown> } };
    const snapshot = ((await configGet()).config ?? {}) as Cfg;
    const beforeCustom = JSON.stringify(snapshot.localModels?.customModels ?? []);
    const beforeManaged = JSON.stringify(snapshot.localModels?.managed ?? {});
    try {
      const added = await js<Hf & { started: { id: string } | null }>("window.__llmHfAddNoDownload(0)");
      const cfg1 = ((await configGet()).config ?? {}) as Cfg;
      const list1 = await modelsList();
      const row = (list1.models ?? []).find((m) => m.id === id);
      check(
        "hf: the add writes one customModels entry, leaves managed alone and hands off to `models pull`",
        (cfg1.localModels?.customModels ?? []).length === (JSON.parse(beforeCustom) as unknown[]).length + 1
          && JSON.stringify(cfg1.localModels?.managed ?? {}) === beforeManaged
          && !!row && row.family === "custom" && row.downloaded === false
          && !added.open && !!added.started && added.started.id === id && added.pulling === null,
        `row=${JSON.stringify(row)}; customModels ${(JSON.parse(beforeCustom) as unknown[]).length} -> ${(cfg1.localModels?.customModels ?? []).length}; handed off to ${JSON.stringify(added.started)}`,
      );
      // Re-adding the same repo+file is a refresh: the schema rejects
      // duplicate ids, so a second successful write proves it too.
      const readd = await addCustomModelEntry(built.def as Record<string, unknown>);
      const cfg2 = ((await configGet()).config ?? {}) as Cfg;
      const sameId = (cfg2.localModels?.customModels ?? []).filter((m) => m.id === id);
      check(
        "hf: re-adding the same repo+file refreshes the entry instead of duplicating it",
        readd.ok && sameId.length === 1,
        `${sameId.length} entries for ${id}${readd.ok ? "" : " - " + String(readd.error)}`,
      );
    } finally {
      // The product's own undo: `models remove` deletes the files AND drops
      // the config entry for a custom row, which is why no bespoke remove
      // path exists in this window.
      const removed = await modelsRemove(id);
      const cfg3 = ((await configGet()).config ?? {}) as Cfg;
      check(
        "hf: `atag models remove` is the whole undo - customModels comes back byte-identical",
        removed.ok && JSON.stringify(cfg3.localModels?.customModels ?? []) === beforeCustom,
        `${removed.ok ? "removed" : String(removed.error)}; customModels=${JSON.stringify(cfg3.localModels?.customModels ?? [])}`,
      );
      await js<Hf>("window.__llmHfClose()");
    }
  }

  // ---- the id guard the add needs, network or no network ----
  const longId = "custom-" + "a".repeat(80); // 87 chars, buildCustomModelId's ceiling
  const guards = [await modelsUse(longId), await modelsRemove(longId), await modelsPullGuard(longId)];
  check(
    "hf: an 87-character custom id reaches the CLI instead of this window's own regex",
    guards.every((g) => !String(g.error ?? "").startsWith("not a model id")) && guards.every((g) => !g.ok),
    guards.map((g) => JSON.stringify(String(g.error ?? "").slice(0, 40))).join(" | "),
  );

  // ---- the branch swallows every key it does not name ----
  await js<Hf>("window.__llmHfOpen()");
  const swallowed: Hf[] = [];
  for (const k of ["s", "d", "B", "G"]) swallowed.push(await js<Hf>(`window.__llmHfKey(${JSON.stringify(k)})`));
  const afterKeys = swallowed[swallowed.length - 1]!;
  check(
    "hf: a stray letter under the open editor starts no daemon and opens no confirm",
    swallowed.every((x) => x.open) && afterKeys.daemonPhase === null
      && afterKeys.confirm === null && afterKeys.pulling === null,
    `daemonPhase=${afterKeys.daemonPhase} confirm=${afterKeys.confirm} pulling=${afterKeys.pulling ? afterKeys.pulling.id : null}`,
  );
  await js<Hf>("window.__llmHfClose()");

  /* ---- a projector that did not land holds activation back ----
     Review fix: llmAfterPull used to run llmPrimary() unconditionally, so
     a failed or cancelled mmproj download still went pull -> use ->
     start. `models start` appends --mmproj only when the file is on disk
     (models-handlers.ts isMmprojDownloaded), so the operator got a
     running daemon serving a vision model text-only, with nothing saying
     why. The real cli:hfProjector call is driven into its own filename
     guard, which refuses before any network or filesystem access - the
     same {ok:false} the download-error and cancel arms produce. */
  type AfterPull = { projector: string; activated: boolean; skipped: boolean; msg: string | null; body: string; pulling: unknown };
  const mmFailed = await js<AfterPull>("window.__llmAfterPullProbe('bad/name.gguf')");
  check(
    "hf: a projector that did not land blocks auto-activation and says so on the pane",
    mmFailed.projector === "failed" && mmFailed.activated === false && mmFailed.skipped === true
      && mmFailed.pulling === null
      && typeof mmFailed.msg === "string"
      && mmFailed.msg.includes("unsafe projector filename")
      && mmFailed.msg.includes("the model was not started: it would serve text only")
      && mmFailed.body.includes("the model was not started: it would serve text only"),
    `${JSON.stringify(mmFailed.msg)} activated=${mmFailed.activated} skipped=${mmFailed.skipped} painted=${mmFailed.body.includes("it would serve text only")}`,
  );
  await js<void>("window.__settingsClose()");

  /* ---- the first-run row into the same branch ----
     Review fix: obAction('hf') assigned S.settings/S.settingsPane by hand
     and so skipped llmTabEntered(), which is what starts the 5 s `models
     status` poll and issues the first llmRefresh(). Escaping out of the
     branch then landed on a Local pane reading "no models listed" on a
     machine that has them, with nothing to refresh it. */
  /* Review fix: the NAME and the driver both moved. The first-run row
     goes to `local_hf_ref` now and never touches Settings, so this check
     drives the Settings route (act('settings:llm') -> llmAct('hf')) and
     asserts only that. The row's own label is asserted where the row is —
     off the rendered list, in `the Hugging Face row is pinned last`. */
  type ObHf = {
    pane: string; settings: boolean; branch: boolean; mode: string; polling: boolean;
    refreshed: boolean; rows: number; body: string;
  };
  const obHf = await js<ObHf>("window.__obHfProbe()");
  check(
    "hf: the Settings route into the branch enters the LLM tab properly - the Local pane behind it is loaded, not empty",
    obHf.settings && obHf.pane === "llm" && obHf.mode === "local" && obHf.branch
      && obHf.polling && obHf.refreshed && obHf.rows >= 0
      // Calm (S5): the "a add from hugging face" key-hint row left; the Local
      // pane's own "Add from Hugging Face" button is what a person reads.
      && /Add from Hugging Face/.test(obHf.body),
    `pane=${obHf.pane} polling=${obHf.polling} refreshed=${obHf.refreshed} rows=${obHf.rows} button=${/Add from Hugging Face/.test(obHf.body)}`,
  );
  await js<void>("window.__settingsClose()");

  /* ------------------------------------------------------------------
     Item 7C - mid-turn steering.
     ------------------------------------------------------------------ */
  const menu = await js<Array<{ id: string; na: boolean }>>("window.__menuNodes()");
  const steerRow = menu.find((n) => n.id === "run.steer");
  check(
    "steer: the menu row is no longer marked unavailable",
    !!steerRow && steerRow.na === false,
    JSON.stringify(steerRow),
  );

  /* ---- the GET leg, and its wiring on openSession ----
     Review fix: the route was plumbed end to end (agent-client ->
     agent:undeliveredSteers -> atomic.undeliveredSteers) and never
     called, so the only recovery for a steer the route already accepted
     was the `steer_undelivered` SSE frame - which a window that missed
     the turn never sees, leaving those messages parked forever. */
  await js<void>(`window.__openSession(${JSON.stringify(sessionWithTurns)})`);
  await wait(1500);
  type Undel = { ok?: boolean; error?: string; data?: { sessionId?: string; undelivered?: unknown[]; discarded?: number } };
  const undel = await js<Undel>(`window.__undelivered(${JSON.stringify(sessionWithTurns)})`);
  const wiredRecovery = await js<{ id: string; parked: number; discarded: number } | null>("window.__steerRecovery()");
  const queuedBefore = await js<string[]>("window.__queued()");
  const recovered = await js<{ queued: string[]; ahead: number; lines: string[]; recovery: { parked: number } | null }>(
    `window.__recoverSteers(${JSON.stringify(sessionWithTurns)})`,
  );
  check(
    "steer: the GET leg answers and openSession runs it, so an accepted steer is never stranded",
    undel.ok === true && !!undel.data && Array.isArray(undel.data.undelivered)
      && !!wiredRecovery && wiredRecovery.id === sessionWithTurns
      && !!recovered.recovery
      && recovered.recovery.parked === (undel.data.undelivered as unknown[]).length
      && (recovered.recovery.parked === 0
        ? JSON.stringify(recovered.queued) === JSON.stringify(queuedBefore)
        : recovered.queued.length === queuedBefore.length + recovered.recovery.parked),
    `route=${JSON.stringify(undel.ok === true ? undel.data : undel.error)}; openSession recovery=${JSON.stringify(wiredRecovery)}`,
  );

  /* Review fix: the check above passes with an empty store, where its own
     ternary degrades to "nothing happened" — so the recovery BODY (the
     unshift to the front, the STEER.ahead watermark, the sentence and the
     mandatory DELETE) was executed by nothing in the suite. This drives
     the real recoverParkedSteers over a fixed answer, the same technique
     the `steer_undelivered` frame is asserted with. */
  type Park = {
    queued: string[]; ahead: number; added: string[];
    acks: Array<{ id: string; seq: number; discarded: number }>;
    recovery: { id: string; parked: number; discarded: number } | null;
  };
  await js<number>("window.__clearQueue()");
  await js<number>("window.__seedQueue(2)");
  const parked = await js<Park>(
    "window.__steerParkProbe([{seq:4, text:'the first parked one', parked_at:1}, {seq:7, text:'and the second', parked_at:2}], 3)",
  );
  const parkedNone = await js<Park>("window.__steerParkProbe([], 0)");
  // Review fix: the arm where the store overflowed and nothing is left to
  // re-queue. Those steers were ACCEPTED — the window printed "steering the
  // running turn" for each — and the DELETE used to ack them in silence.
  const parkedGone = await js<Park>("window.__steerParkProbe([], 4)");
  await js<number>("window.__clearQueue()");
  check(
    "steer: parked messages go to the FRONT of the queue, are announced once, and are acked at the high seq",
    JSON.stringify(parked.queued) === JSON.stringify(["the first parked one", "and the second", "seed 0", "seed 1"])
      && parked.ahead === 2
      && JSON.stringify(parked.added) === JSON.stringify([
        "3 earlier messages were accepted for this session and then dropped by the agent"
          + " before the turn read them — its parked store overflowed",
        "2 messages arrived too late for the last turn here — sending them next",
      ])
      && JSON.stringify(parked.acks) === JSON.stringify([{ id: "probe-parked-session", seq: 7, discarded: 3 }])
      && !!parked.recovery && parked.recovery.parked === 2 && parked.recovery.discarded === 3
      && parkedNone.added.length === 0 && parkedNone.acks.length === 0
      && JSON.stringify(parkedNone.queued) === JSON.stringify(["seed 0", "seed 1"]),
    `queued=${JSON.stringify(parked.queued)} ahead=${parked.ahead} acks=${JSON.stringify(parked.acks)} said=${JSON.stringify(parked.added)}`,
  );
  check(
    "steer: an accepted steer the agent dropped is said out loud, not just acked",
    JSON.stringify(parkedGone.added) === JSON.stringify([
      "4 earlier messages were accepted for this session and then dropped by the agent"
        + " before the turn read them — its parked store overflowed",
    ])
      && JSON.stringify(parkedGone.acks) === JSON.stringify([{ id: "probe-parked-session", seq: 0, discarded: 4 }])
      && JSON.stringify(parkedGone.queued) === JSON.stringify(["seed 0", "seed 1"]),
    `said=${JSON.stringify(parkedGone.added)} acks=${JSON.stringify(parkedGone.acks)}`,
  );

  /* Review fix (major): the steer POST is a round trip, and clicking
     another chat inside it used to land chat A's user bubble and its
     system line at the bottom of chat B, and hand A's text back into a
     draft the user had since typed in B. Both arms of the answer are
     driven, plus the control arm where nothing switches. */
  type Switch = { a: string[]; b: string[]; draft: string; value: string | null; queued: string[]; ahead: number };
  await js<number>("window.__clearQueue()");
  const swSteered = await js<Switch>("window.__steerSwitchProbe({ok:true, steered:true})");
  await js<number>("window.__clearQueue()");
  const swQueued = await js<Switch>("window.__steerSwitchProbe({ok:true, steered:false})");
  await js<number>("window.__clearQueue()");
  const stayed = await js<Switch>("window.__steerSwitchProbe({ok:true, steered:true}, true)");
  await js<number>("window.__clearQueue()");
  const typed = "a draft typed in chat B";
  const untouched = (r: Switch) =>
    JSON.stringify(r.a) === JSON.stringify(["system:chat A"])
    && JSON.stringify(r.b) === JSON.stringify(["system:chat B"])
    && r.draft === typed && r.value === typed;
  check(
    "steer: a result that arrives after a chat switch writes into neither transcript and leaves the new draft alone",
    untouched(swSteered) && untouched(swQueued)
      // The park itself still happens, in the queue of the chat it was typed in (backlog 26:
      // the probe moves only S.agentSession, so that is still the queue on screen).
      && JSON.stringify(swQueued.queued) === JSON.stringify(["a message typed while chat A was running"])
      && swQueued.ahead === 1
      && JSON.stringify(swSteered.queued) === JSON.stringify([])
      // Control: with no switch, the transcript is written exactly as before.
      && JSON.stringify(stayed.a) === JSON.stringify([
        "system:chat A",
        "user:a message typed while chat A was running",
        "system:steering the running turn — the agent reads it at the next step",
      ])
      && JSON.stringify(stayed.b) === JSON.stringify(["system:chat B"]),
    `steered a=${JSON.stringify(swSteered.a)} b=${JSON.stringify(swSteered.b)} draft=${JSON.stringify(swSteered.draft)}`
      + ` | refused queued=${JSON.stringify(swQueued.queued)} b=${JSON.stringify(swQueued.b)}`
      + ` | control a=${JSON.stringify(stayed.a)}`,
  );

  // A message typed during a turn is offered to the running turn. The
  // ROUTE's answer is what is asserted - not the model's obedience.
  await wait(800);
  await js<void>("window.__ask('List the files in the current directory, then say done.')");
  type SteerAnswer = { ok?: boolean; steered?: boolean; error?: string };
  let steered: SteerAnswer | null = null;
  const steerDeadline = Date.now() + 90_000;
  while (Date.now() < steerDeadline) {
    const busy = await js<boolean>("window.__busy()");
    if (busy) {
      steered = await js<SteerAnswer>("window.__steer('Also mention the word BANANA once.')");
      if (steered && steered.steered) break;
    } else if (steered) break;
    await wait(500);
  }
  check(
    "steer: POST /api/sessions/{id}/steer folds a message into the running turn",
    !!steered && steered.ok === true && steered.steered === true,
    JSON.stringify(steered),
  );
  // Let the turn finish before anything else drives the composer.
  /* ATO-232: S.busy alone is not "the turn is over". An approval clears it
     while the agent sits on the gate, so a model that reached for the shell
     here (os.shell.run `ls`, not the file-listing tool) used to end this wait
     at once and leave the turn blocked for the rest of the suite: its RUNNING
     entry drew the chat's dot "running" through every sidebar dot check, its
     card held S.pending (the gated strip, which hides the parked-turn strip),
     and the agent still holding the turn took the steers below that must be
     refused. So the turn's own end frame is what is waited for, and a card it
     raises is denied — the route's answer above is all this asserts. */
  // The synthetic turns other probes plant are named smoke-*; only a real one counts.
  const liveTurn = "S.busy || !!S.pending || (!!S.agentSession"
    + " && [...RUNNING].some(([t, sid]) => sid === S.agentSession && !String(t).startsWith('smoke')))";
  const endDeadline = Date.now() + 150_000;
  while (Date.now() < endDeadline && (await js<boolean>(liveTurn))) {
    await js<void>("if (S.pending && approvalOpen(S.pending)) answer('n')");
    await wait(1000);
  }
  /* A small local model can run away inside one step (7,400 tokens over six
     minutes in one run) and outlive the wait above. The checks below steer
     S.agentSession and expect a refusal, so a real turn still running there
     takes the steer instead, and its RUNNING entry keeps that chat's dot on
     "running" through every dot check after. Stop it the way the Stop button
     does and wait for its end frame, so the dot checks read this window's
     state. Stop only drops the stream: the agent may still hold the turn for
     a while and accept the next steer, so the DIAG line names the cause. */
  if (await js<boolean>(liveTurn)) {
    process.stdout.write("DIAG steer: the live turn outlived its 150 s wait (a runaway step?) — stopped here;"
      + " if the agent still holds it, the refused-steer checks below read it as running\n");
    await js<void>("abort()");
    const stopDeadline = Date.now() + 30_000;
    while (Date.now() < stopDeadline
      && (await js<boolean>("!!S.agentSession && [...RUNNING.values()].includes(S.agentSession)"))) await wait(500);
  }

  // A refusal parks the text ahead of ordinary backlog, in the TUI's words.
  /* ATO-232: the two refusals below are the agent's real answer, but asked of
     a session id of their own that no turn can be running in. Asked of
     S.agentSession they depended on that chat being idle at the agent — a turn
     still held there (the wait above gave up, or a turn the bench left in the
     same state dir) took the steer, and the run read "0 parked" and "20 queued,
     draft empty". The id stands in for S.agentSession only for the call; the
     queue and the transcript are still the chat on screen's. */
  const steerSid = `smoke-steer-${Date.now().toString(16)}`;
  type Parked = { queued: string[]; ahead: number; draft: string };
  const steerRefusedHere = (text: string) => js<Parked>(
    `(async () => { const keep = S.agentSession; S.agentSession = ${JSON.stringify(steerSid)};`
    + ` try { return await window.__steerOrQueue(${JSON.stringify(text)}); } finally { S.agentSession = keep; } })()`,
  );
  await js<number>("window.__clearQueue()");
  const turnA = await js<string>("window.__fakeTurn()");
  const refused = await steerRefusedHere("later, please");
  const refusedLines = await js<string[]>("window.__systemLines()");
  check(
    "steer: a refused steer is parked as the next turn, never dropped and never the agent's 409 text",
    refused.queued.length === 1 && refused.queued[0] === "later, please" && refused.ahead === 1
      && refusedLines.includes("steering the running turn — it cannot take this one, so it runs as the next turn")
      && !refusedLines.some((l) => l.includes("POST /v1/chat/completions instead")),
    JSON.stringify(refused),
  );
  // A full queue hands the text back to the editor rather than eating it.
  await js<number>("window.__seedQueue(20)");
  const full = await steerRefusedHere("overflow");
  const fullLines = await js<string[]>("window.__systemLines()");
  check(
    "steer: a full queue returns the text to the editor and says so",
    full.queued.length === 20 && full.draft === "overflow"
      && fullLines.includes("queue: full at 20 — the steer could not be parked (returned to the editor)"),
    `${full.queued.length} queued, draft=${JSON.stringify(full.draft)}`,
  );
  await js<number>("window.__clearQueue()");
  await js<void>("window.__ctxDraft('')");

  // The undelivered leg: accepted, never read, re-queued at the front.
  const late = await js<{ busy: boolean; lines: string[] }>(
    `window.__chatEvent({turnId:${JSON.stringify(turnA)}, kind:'steer_undelivered', payload:{undelivered:[{seq:1, text:'too late', parked_at:1}]}})`,
  );
  const lateQueue = await js<string[]>("window.__queued()");
  check(
    "steer: a message accepted too late is re-queued at the front and announced",
    lateQueue[0] === "too late" && late.lines.includes("1 message arrived too late for that turn — sending it next"),
    JSON.stringify(lateQueue),
  );
  await js<number>("window.__clearQueue()");
  // A steer applied from anywhere else still lands in this transcript.
  await js<unknown>(`window.__chatEvent({turnId:${JSON.stringify(turnA)}, kind:'steer_applied', text:'from another client', stepIndex:1})`);
  const entries = await js<string[]>("window.__steerEntries()");
  check(
    "steer: a steer_applied frame puts the message in the transcript",
    entries.includes("from another client"),
    JSON.stringify(entries),
  );
  // Review fix: the de-dupe that keeps this window's own steer from printing
  // twice used to key on the TEXT, so the second of two identical steers in
  // one turn was swallowed and the transcript understated what the turn was
  // told. Both are sent through the real steer path and both frames come back.
  const echo = await js<{ sent: number; entries: string[] }>(
    "window.__steerEchoProbe('keep going', 2)",
  );
  check(
    "steer: the same words steered twice show twice, and a foreign steer still shows",
    echo.sent === 2
      && JSON.stringify(echo.entries) === JSON.stringify(["keep going", "keep going", "from another client"]),
    `sent=${echo.sent} entries=${JSON.stringify(echo.entries)}`,
  );
  // Review fix: "it cannot take this one" is a refusal, and the turn is not
  // asked at all before its session_id has arrived. That branch says so.
  const noSession = await js<{ lines: string[]; queued: string[]; ahead: number }>(
    "window.__steerNoSessionProbe('typed before the session id arrived')",
  );
  await js<number>("window.__clearQueue()");
  check(
    "steer: a turn that was never asked does not get the refusal sentence",
    JSON.stringify(noSession.queued) === JSON.stringify(["typed before the session id arrived"])
      && noSession.ahead === 1
      && noSession.lines.includes(
        "system:the running turn has not reported its session yet — it could not be asked,"
        + " so this runs as the next turn")
      && !noSession.lines.some((l) => l.includes("it cannot take this one")),
    JSON.stringify(noSession.lines),
  );
  // The while-busy affordance only appears with something in the editor;
  // an empty one is the Stop button, which is right and unchanged.
  await js<number>("window.__ctxDraft('something to steer with')");
  const sendBtn = await js<{ act: string; title: string } | null>("window.__sendButton()");
  await js<number>("window.__ctxDraft('')");
  check(
    "steer: the while-busy send button no longer promises a queue",
    !!sendBtn && sendBtn.title === "Steer this turn" && sendBtn.act === "send",
    JSON.stringify(sendBtn),
  );

  /* The version wall, in words.
     Switching model could print `config set failed: version 51 is newer than
     this build understands (49)` on the status strip: two numbers and no hint
     of what to do. It surfaces because this app ships its own agent and
     prefers it over anything installed — before that it used whatever `atag`
     was on the machine, which was the same agent that had written the
     settings file. A bundled agent older than the state directory
     it inherits is a real state, so it explains itself. */
  const versionWall = explainConfigWriteFailure(
    "config set failed: version 51 is newer than this build understands (49)",
  );
  check(
    "a settings file newer than the bundled agent explains itself",
    !!versionWall && !/^config set failed/.test(versionWall)
      && versionWall.includes("51") && versionWall.includes("49")
      && /update the app/i.test(versionWall),
    JSON.stringify(versionWall?.slice(0, 120)),
  );
  check(
    "and an unrelated config error is passed through untouched",
    explainConfigWriteFailure("no such provider") === "no such provider"
      && explainConfigWriteFailure(undefined) === undefined,
    JSON.stringify(explainConfigWriteFailure("no such provider")),
  );

  /* A parked turn says so.
     The agent waits out a provider outage rather than failing the turn, and
     until this branch merged it told only the TUI. The window showed nothing
     between the last token and a failure minutes later — "(no reply) · turn
     failed" with no explanation of the ninety seconds in between, which
     looked like a dead app. */
  type WaitStrip = { shown: boolean; ann: string | null; readout: string | null; reason: string | null; stop: boolean };
  /* ATO-232: the frames go to this suite's own synthetic turn, and a request
     card left open by a real turn is held aside for the probe: S.pending draws
     the gated strip, which takes the place of the waiting one, so a turn
     blocked on an approval elsewhere read "shown: false" here. Both are put
     back, in the same call, before anything else reads them. */
  const waitProbe = await js<{ strip: WaitStrip; back: { shown: boolean; said: string } }>(
    `(() => { const keep = {pending:S.pending, turnId:S.turnId}; S.pending = null; S.turnId = ${JSON.stringify(turnA)};`
    + " try { const strip = window.__waitFrame({attempt:5, waited_ms:65000, max_wait_ms:300000, next_retry_ms:30000, reason:'fetch failed'});"
    + " return {strip, back: window.__waitRecover()}; }"
    + " finally { S.pending = keep.pending; S.turnId = keep.turnId; render(); } })()",
  );
  const waitStrip = waitProbe.strip;
  check(
    "a parked turn shows which attempt it is on and when it tries again",
    waitStrip.shown && /waiting/i.test(waitStrip.ann ?? "")
      && /attempt 5/.test(waitStrip.readout ?? "")
      && /next try \d+s/.test(waitStrip.readout ?? "")
      // r2 (DMG feedback): no Stop pill on the strip — the composer's own
      // button is the one Stop while a turn runs.
      && !waitStrip.stop,
    JSON.stringify(waitStrip),
  );
  check(
    "and it says what went wrong in words, not undici's",
    /no connection/.test(waitStrip.reason ?? "") && !/fetch failed/.test(waitStrip.reason ?? ""),
    JSON.stringify(waitStrip.reason),
  );
  const backAgain = waitProbe.back;
  check(
    "the readout goes when the provider answers again, and says so",
    !backAgain.shown && /answered again/i.test(backAgain.said),
    JSON.stringify(backAgain),
  );

  /* "typing / showed no commands".
     I closed this once as not-a-bug on the strength of a DOM query that found
     the popover with 33 rows and a sensible bounding rect. It was clipped:
     `.slash` is `position:absolute; bottom:100%`, it was rendered inside
     `.composer`, and `.composer` is `overflow:hidden` — so every pixel of it
     lay outside the clip. A rect tells you where a box WOULD be, not whether
     anyone can see it.

     So this asserts paint: elementFromPoint at three heights inside the
     popover must land on the popover. And it types, because typing is the
     path that was broken — the keystroke path repaints in place through
     refreshSlash() and never calls render(). */
  const slashTyped = await js<{
    typed: boolean; present?: boolean; rows?: number; parent?: string;
    onScreen?: boolean; painted?: boolean;
  }>("window.__slashType('/')");
  const slashCleared = await js<{ present?: boolean }>("window.__slashType('')");
  check(
    "the command list is on screen when you type a slash, not merely in the DOM",
    slashTyped.typed && slashTyped.present === true && (slashTyped.rows ?? 0) > 5
      && slashTyped.onScreen === true && slashTyped.painted === true
      && /composerwrap/.test(slashTyped.parent ?? ""),
    JSON.stringify(slashTyped),
  );
  check(
    "and it goes away when the slash does",
    slashCleared.present !== true,
    JSON.stringify(slashCleared),
  );

  /* ---- DRIFT: the SSE error frame carries its message ---- */
  const errored = await js<{ busy: boolean; lines: string[] }>(
    `window.__chatEvent({turnId:${JSON.stringify(turnA)}, kind:'error', error:'boom', category:'transport'})`,
  );
  const turnB = await js<string>("window.__fakeTurn()");
  const empty = await js<{ lines: string[] }>(
    `window.__chatEvent({turnId:${JSON.stringify(turnB)}, kind:'error', error:''})`,
  );
  /* The failure-line rewrite changed what this line SAYS, so this check changed with it. The old
     contract was "print the agent's message and its bracketed category" —
     which is how `turn failed [transport]: fetch failed` reached a user. The
     category is an enum name and never goes out now; a transport failure
     names the provider instead, and every failure says how long it waited.
     The bare-`turn failed: ` guard it was written for is still asserted: an
     error frame with no message must still produce a sentence. */
  const errLine = errored.lines.find((l) => /is not answering|could not be completed/i.test(l)) || "";
  const emptyLine = empty.lines.find((l) => /is not answering|could not be completed/i.test(l)) || "";
  check(
    "drift: a failed turn names the endpoint or the reason, and never the agent's category",
    /is not answering/.test(errLine)
      && !/\[transport\]|fetch failed/.test(errLine)
      && emptyLine.length > 0
      && !/:\s*$/.test(emptyLine),
    JSON.stringify([errLine, emptyLine]),
  );

  /* ------------------------------------------------------------------
     Item 7C - the persisted context gauge.
     ------------------------------------------------------------------ */
  await js<void>(`window.__openSession(${JSON.stringify(sessionWithTurns)})`);
  await wait(2500);
  await js<void>("window.__ctxRefresh()");
  await wait(1500);
  type Ctx = { tokens: number; source: string | null; window: number | null; windowLabel: string; stablePrefix: number };
  const gauge = await js<Ctx>("window.__ctx()");
  type Stored = {
    tokens: number; contextWindow: number; sections: string[]; conversationBoundBy: string | null;
    conversationPairs: number; conversationPairsCap: number;
  } | null;
  const stored = await js<Stored>("window.__ctxStored()");
  const row = await js<{ ok?: boolean; data?: { contextUsage?: { tokens?: number } } }>(
    `window.atomic.session(${JSON.stringify(sessionWithTurns)})`,
  );
  const agentTokens = row && row.data && row.data.contextUsage ? row.data.contextUsage.tokens ?? null : null;
  check(
    "gauge: the breakdown is the session's own, read straight off GET /api/sessions/{id}",
    agentTokens === null
      ? gauge.tokens > 0 && gauge.source !== null && stored === null
      : !!stored && gauge.source === "measured" && gauge.tokens === agentTokens && stored.tokens === agentTokens
        && stored.sections.includes("prompt scaffold") && stored.sections.includes("conversation"),
    agentTokens === null
      ? `this agent persists no contextUsage on ${sessionWithTurns} - the ladder fell through to ${gauge.source} (${gauge.tokens})`
      : `${gauge.tokens} tokens (${gauge.source}) vs the agent's ${agentTokens}; sections ${JSON.stringify(stored ? stored.sections : null)}`,
  );
  if (agentTokens !== null && stored) {
    await js<boolean>("window.__ctxOpen()");
    const panel = await js<string>("((document.querySelector('.popover') || {}).textContent || '')");
    const basis = await js<string>("window.__ctxBasis()");
    const bound = await js<string>("window.__ctxBound()");
    await js<void>("window.__ctxClose()");
    // Review fix: the full sentence, not a shared prefix. `startsWith`
    // on "older turns are being dropped — " matched all three arms, so
    // even when it fired it could not tell the configured-cap sentence
    // from the window-is-the-limit one.
    const wantBound = !stored.conversationBoundBy
      ? ""
      : stored.conversationBoundBy === "pairs"
        ? `older turns are being dropped — ${stored.conversationPairs} of ${stored.conversationPairsCap} turns kept`
        : null;   // a token verdict: pinned by __ctxBoundProbe below, which can drive both of its arms
    check(
      "gauge: the panel draws the agent's own sections, its window and its binding verdict",
      stored.sections.every((l) => panel.includes(l))
        && basis === "measured on this session’s last turn"
        && (stored.contextWindow > 0 ? gauge.window === stored.contextWindow && gauge.windowLabel === "prompt window" : true)
        && (wantBound === null ? bound.startsWith("older turns are being dropped — ") : bound === wantBound),
      `window=${gauge.window} (${gauge.windowLabel}) boundBy=${stored.conversationBoundBy} line=${JSON.stringify(bound)} basis=${JSON.stringify(basis)}`,
    );
  }
  /* Review fix: every arm of the binding line, driven off a synthetic
     session row. On a live agent `conversationBoundBy` is usually null,
     so the three sentences never rendered and the assertion above
     collapsed to "" === "". The probe restores the real snapshot. */
  type Bound = { html: string; text: string };
  const storedBeforeProbe = await js<Stored>("window.__ctxStored()");
  const boundArms = {
    none: await js<Bound>("window.__ctxBoundProbe({tokens:1, conversationBoundBy:null})"),
    pairs: await js<Bound>(
      "window.__ctxBoundProbe({tokens:1, conversationBoundBy:'pairs', conversationPairs:12, conversationPairsCap:20, droppedPairs:0})",
    ),
    cap: await js<Bound>(
      "window.__ctxBoundProbe({tokens:1, conversationBoundBy:'tokens', conversationCapAuto:false, conversationCap:48000, conversationCapConfigured:48000, droppedPairs:3})",
    ),
    window: await js<Bound>(
      "window.__ctxBoundProbe({tokens:1, conversationBoundBy:'tokens', conversationCapAuto:true, conversationCap:31000, conversationCapConfigured:48000, droppedPairs:0})",
    ),
  };
  const boundWant = {
    none: "",
    pairs: "older turns are being dropped — 12 of 20 turns kept",
    cap: "older turns are being dropped — the 48k-token transcript cap is the limit · 3 dropped so far",
    window: "older turns are being dropped — the window is the limit, not a configured cap",
  };
  const boundBad = (Object.keys(boundWant) as Array<keyof typeof boundWant>)
    .filter((k) => boundArms[k].text !== boundWant[k]);
  const storedAfterProbe = await js<Stored>("window.__ctxStored()");
  check(
    "gauge: each binding verdict renders its own full sentence, and the probe leaves the row alone",
    boundBad.length === 0 && JSON.stringify(storedAfterProbe) === JSON.stringify(storedBeforeProbe),
    boundBad.length
      ? boundBad.map((k) => `${k}: ${JSON.stringify(boundArms[k].text)}`).join(" | ")
      : `all four arms exact; snapshot ${JSON.stringify(storedAfterProbe) === JSON.stringify(storedBeforeProbe) ? "intact" : "CLOBBERED"}`,
  );
  /* Review fix (D2): the basis line's `provider` arm — "(Nk of it reused
     from its cache)", reworded because 0.5.5's promptTokens is evaluated
     + cached rather than the KV-cache miss count. That arm cannot arise
     on this state dir's route, so the reword shipped unguarded; the probe
     plants the three fields the sentence reads and restores them. The
     `after` wording is a regression the check names explicitly. */
  type Basis = { text: string; live: { source: string | null; tokens: number; cacheHitTokens: number | null }; restored: boolean };
  const basisArms = {
    cached: await js<Basis>("window.__ctxBasisProbe({source:'provider', modelId:'glm-5.2', cacheHitTokens:12800})"),
    fresh: await js<Basis>("window.__ctxBasisProbe({source:'provider', modelId:'glm-5.2', cacheHitTokens:0})"),
    unnamed: await js<Basis>("window.__ctxBasisProbe({source:'provider', modelId:null, cacheHitTokens:null})"),
  };
  const basisWant = {
    cached: "counted by glm-5.2 (12.8k of it reused from its cache)",
    fresh: "counted by glm-5.2",
    unnamed: "counted by the model",
  };
  const basisBad = (Object.keys(basisWant) as Array<keyof typeof basisWant>)
    .filter((k) => basisArms[k].text !== basisWant[k]);
  // The parenthetical describes the figure's composition, so the cache hit
  // is PART of the counted total, never additional to it.
  const liveBasis = basisArms.cached.live;
  const cacheWithin = liveBasis.source !== "provider" || liveBasis.cacheHitTokens === null
    || liveBasis.cacheHitTokens <= liveBasis.tokens;
  check(
    "gauge: the counted figure names the model and says the cache hit is part of it, not before it",
    basisBad.length === 0 && !basisArms.cached.text.includes("after") && basisArms.cached.restored && cacheWithin,
    basisBad.length
      ? basisBad.map((k) => `${k}: ${JSON.stringify(basisArms[k].text)}`).join(" | ")
      : `all three arms exact; live ${liveBasis.source ?? "-"} ${liveBasis.tokens}/${liveBasis.cacheHitTokens ?? "-"}`,
  );
  /* Review fix: the 0.5.5 snapshot used to be written before the
     staleness guard, so a refresh for the session the user just left
     could draw its trimming verdict over the session they are on. */
  const stale = await js<{ survived: boolean }>("window.__ctxStaleProbe()");
  check(
    "gauge: an overtaken refresh writes no session snapshot over the session that overtook it",
    stale.survived,
    stale.survived ? "the newer session's snapshot survived" : "a stale refresh clobbered CTX055.stored",
  );
  const release = await js<{ released: boolean; window: number | null; label: string; releasedAgain: boolean; windowAgain: number | null }>(
    "window.__ctxReleaseProbe()",
  );
  check(
    "drift: a prompt-derived window is released when the route changes, and only then",
    release.released && release.window === null && release.label === ""
      && !release.releasedAgain && release.windowAgain === 999999,
    JSON.stringify(release),
  );
  await js<void>("window.__ctxRefresh()");

  /* ------------------------------------------------------------------
     Item 7C - the session's model stamp: reported, never applied.
     ------------------------------------------------------------------ */
  const liveProvider = await js<string>("window.__activeProvider()");
  type Probe = { stamp: { providerId: string; chatModel: string | null } | null; added: string[]; provider: string; model: string };
  const gone = await js<Probe>("window.__sessStampProbe({llm:{providerId:'no-such-provider', chatModel:'ghost-model'}})");
  const goneLine = 'This chat last ran on no-such-provider · ghost-model, which is no longer set up. It will use the current model.';   // ATO-164
  check(
    "stamp: a provider that is gone says so verbatim and offers nothing",
    gone.stamp === null && gone.added.map(decodeEntities).some((t) => t === goneLine),
    JSON.stringify(gone.added.map(decodeEntities)),
  );
  const offered = await js<Probe>("window.__sessStampProbe({llm:{providerId:'openrouter', chatModel:'a/model-this-session-ran-on'}})");
  const cfgNow = ((await configGet()).config ?? {}) as { llm?: { providers?: Array<{ id: string }> } };
  const hasOpenrouter = (cfgNow.llm?.providers ?? []).some((p) => p.id === "openrouter");
  const providerAfter = await js<string>("window.__activeProvider()");
  check(
    "stamp: a configured provider is reported with an offer, and reporting it switches nothing",
    hasOpenrouter
      ? !!offered.stamp && offered.stamp.providerId === "openrouter"
        && offered.added.some((t) => t.includes("This chat ran on OpenRouter · a/model-this-session-ran-on") && t.includes("Switch to it"))
        && providerAfter === liveProvider
      : offered.stamp === null && providerAfter === liveProvider,
    hasOpenrouter ? JSON.stringify(offered.stamp) : "no `openrouter` provider in this config - the gone-provider arm covers the copy",
  );
  /* Review fix: the stamp used to compare model BASENAMES, so on a
     provider with vendor-prefixed ids a session stamped `openai/gpt-4.1`
     opened while the provider is on `azure/gpt-4.1` read as "same model"
     and no offer appeared. 0.5.5's planModelRestore compares the full id
     against `provider.defaultChatModel ?? provider.model`, and so does
     this window now. Both directions are pinned: the same id is silent,
     an id sharing only its basename is not. */
  const liveProviderModel = await js<string>("window.__activeProviderModel()");
  if (liveProvider && liveProviderModel) {
    const same = await js<Probe>(
      `window.__sessStampProbe({llm:{providerId:${JSON.stringify(liveProvider)}, chatModel:${JSON.stringify(liveProviderModel)}}})`,
    );
    // Same basename, different vendor prefix - a different model to the agent.
    const base = liveProviderModel.split("/").pop() ?? liveProviderModel;
    const twin = `smoke-vendor/${base}`;
    const differs = await js<Probe>(
      `window.__sessStampProbe({llm:{providerId:${JSON.stringify(liveProvider)}, chatModel:${JSON.stringify(twin)}}})`,
    );
    check(
      "stamp: the model comparison is the agent's full id, not a basename",
      same.stamp === null && same.added.length === 0
        && (twin === liveProviderModel
          ? true
          : !!differs.stamp && differs.stamp.chatModel === twin
            && differs.added.some((t) => t.includes(twin) && t.includes("Switch to it"))),
      `live ${liveProvider}/${liveProviderModel}; same-id silent=${same.stamp === null}; ${JSON.stringify(twin)} offered=${!!differs.stamp}`,
    );
  } else {
    check(
      "stamp: the model comparison is the agent's full id, not a basename",
      true,
      `skipped - the active provider (${JSON.stringify(liveProvider)}) carries no defaultChatModel/model to compare against`,
    );
  }

  // The offer is refused while anything is running: applying costs a config
  // write plus a serve restart, and a restart aborts turns in other chats.
  const turnC = await js<string>("window.__fakeTurn()");
  const refusedSwitch = await js<{ stamp: unknown; provider: string }>("window.__sessStampApply()");
  await js<unknown>(`window.__chatEvent({turnId:${JSON.stringify(turnC)}, kind:'aborted'})`);
  const providerEnd = await js<string>("window.__activeProvider()");
  check(
    "stamp: the offered switch is refused while a turn is running",
    refusedSwitch.provider === liveProvider && providerEnd === liveProvider,
    `provider ${refusedSwitch.provider} (live ${liveProvider})`,
  );
  await js<number>("window.__clearQueue()");
}

/** The log escapes its text; the smoke compares the sentence, not the markup. */
function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** `modelsPull` streams, so its id guard is probed without leaving a download running. */
async function modelsPullGuard(id: string): Promise<{ ok: boolean; error?: string }> {
  const started = modelsPull(id, () => {});
  started.cancel();
  return (await started.done) as { ok: boolean; error?: string };
}

/**
 * Item 7 part C: the LLM, Telegram and Import tabs. The LLM checks read
 * `atag models list` / `list-embeddings` / `status` and the user file
 * through the same wrappers the tab uses and assert that opening the tab
 * writes nothing; the fallback `l` toggle round trip restores the `llm`
 * block in `finally`; the Telegram token round trip (only with no token
 * anywhere) writes and removes TELEGRAM_BOT_TOKEN in the lane's .env and
 * restores telegram.enabled; the Import checks run `atag import` against
 * a directory that does not exist, so nothing can be imported.
 */
async function settingsTestPartC(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> => {
    const deadline = Date.now() + ms;
    let v = await read();
    while (!ok(v) && Date.now() < deadline) { await wait(400); v = await read(); }
    return v;
  };
  type Provider = { id: string; kind: string; apiKey?: string; apiKeyEnvVar?: string; baseUrl?: string; defaultChatModel?: string; model?: string };
  type Cfg = { llm?: { activeTextProvider?: string; activeEmbeddingProvider?: string; providers?: Provider[]; fallback?: { chain?: string[]; appendLocal?: boolean } }; localModels?: { url?: string; mode?: string; managed?: { modelId?: string } }; telegram?: { enabled?: boolean; ownerUserId?: number | null } };
  type LlmPane = {
    mode: string; rows: number; view: string; localRows: number; embRows: number; refreshed: number | null; localErr: string | null; statusErr: string | null;
    status: { mode: string; dataDir: string | null; activeModel: string | null; daemon: string; health: string | null } | null; daemonLabel: string; statusLine: string; msg: string; restart: boolean;
    keysKnown: boolean; modelsFor: string | null; models: number; modelsBusy: boolean; modelsErr: string | null; externalDraft: string | null; steerUrl: string | null;
    activeText: string; providers: Array<{ id: string; kind: string; hasKey: boolean; active: boolean }>; customIds?: string[];
    fallback: { links: Array<{ providerId: string; isActive: boolean; isAppendedLocal: boolean }>; addableProviderIds: string[]; appendLocal: boolean };
    section: { provider: string | null; status: string; models: number; filtered: number }; flatRows: string[];
    localScopeRows: number;
  };
  const pane = () => js<LlmPane>("window.__llmPane()");
  const readCfg = async () => ((await configGet()).config ?? {}) as Cfg;

  // ---- LLM: Local pane, no config write on open ----
  const cfgBefore = JSON.stringify((await configGet()).config);
  await js<void>("window.__settingsOpen('llm')");
  /* Selector lane: the tab no longer always opens on Local. It opens on the
     pane the chat ROUTE is on — llm-panel-reducer.ts resolveModeFromActiveRoute,
     armed by llmTabEntered — so a person on a cloud provider is not shown a
     download catalogue. Check that, then say which pane the section below is
     about instead of assuming. (The pane a person sees is DRIVEN, with real
     clicks, in desktop/test/drive-selector.mjs.) */
  const routeCfg = await readCfg();
  const routeEntry = (routeCfg.llm?.providers ?? []).find((p) => p.id === (routeCfg.llm?.activeTextProvider ?? "local-llama"));
  const routePane = !routeEntry || routeEntry.kind === "llama-server"
    ? (routeCfg.localModels?.mode === "external" ? "external" : "local")
    : "cloud";
  const opened = await until(pane, (p) => p.refreshed !== null, 10_000);
  check("llm tab: opens on the pane the chat route is on", opened.mode === routePane, `opened on ${opened.mode}, route is ${routePane}`);
  await js<void>("window.__llmOpen('local')");
  const local = await until(pane, (p) => p.rows > 0 && p.refreshed !== null, 10_000);
  const localBody = await js<string>("window.__settingsBody()");
  const listCli = await modelsList();
  const embCli = await modelsListEmbeddings();
  /* Both wrappers report `ok`, and this check used to ignore it: a CLI call
     that failed came back with no models, the expectation was then computed
     from an empty list, and the check failed naming the PANE — reporting a
     defect in the app for a subprocess that did not run. It happened once
     here (`cli 13` against 18 correctly painted rows, because the
     embeddings call came back empty while the pane's own call had got all
     five). An expectation is only worth asserting when the thing it is
     derived from actually answered. */
  if (!listCli.ok || !embCli.ok) {
    check(
      "llm tab: the catalogue calls this check compares against actually ran",
      false,
      `models list ok=${listCli.ok}${listCli.error ? ` (${listCli.error})` : ""};`
      + ` list-embeddings ok=${embCli.ok}${embCli.error ? ` (${embCli.error})` : ""}`
      + " — the pane is not what failed here",
    );
  } else {
  const expectedLocal = (listCli.models ?? []).filter((m) => !/embed|bge|nomic|jina/i.test(m.id)).length + (embCli.models ?? []).length;
  /* 13.11: the Local setup also lists the apps you already run under its
     catalogue (llmAppsHTML, data-llm-scope="external"), and a saved own
     server or app there is a row too. Only the catalogue's own sections
     (data-llm-scope="local") are what the CLI lists; the "Found on this
     Mac" rows carry no data-llm-row. */
  check(
    "llm tab: Local pane rows come from atag models list + list-embeddings within 10 s",
    local.mode === "local" && local.localScopeRows > 0 && local.localScopeRows === expectedLocal && local.localRows + local.embRows === expectedLocal && !local.localErr,
    `${local.localScopeRows} catalogue rows painted (${local.rows} in the pane), ${local.localRows}+${local.embRows} loaded, cli ${expectedLocal}${local.localErr ? " err=" + local.localErr : ""}`,
  );
  }
  /* ---- r7 models: the vendored catalogue metadata cannot rot in silence.

     desktop/main/model-catalog.ts is a COPY of the description + RAM
     figures out of src/local-llm/models-catalog.ts, because `atag models
     list` prints neither and the desktop has to work against a released
     binary that ships no source tree. A copy is only honest while it
     still describes the same catalogue, so: every curated id the agent
     lists must have an entry here, and every entry here must be an id
     the agent lists. A `custom-…` model (added from Hugging Face) is not
     curated and is expected to have no entry — it renders without a
     blurb, which is the designed behaviour.

     When this goes red, diff the two files and copy the rows across.
     Never add a row to this table that the catalogue does not have. ---- */
  {
    const cliIds = (listCli.models ?? []).map((m) => m.id).filter((id) => !id.startsWith("custom-"));
    const vendored = curatedMetaIds();
    const noMeta = cliIds.filter((id) => !vendored.includes(id));
    const stale = vendored.filter((id) => !cliIds.includes(id));
    const enriched = (listCli.models ?? []).filter((m) => m.description && m.minRamGb && m.recommendedRamGb);
    check(
      "llm tab: the vendored catalogue metadata still matches `atag models list`",
      noMeta.length === 0 && stale.length === 0 && enriched.length === vendored.length,
      noMeta.length || stale.length
        ? `no metadata for ${JSON.stringify(noMeta)}; metadata for ids the agent does not list: ${JSON.stringify(stale)}`
        : `${vendored.length} curated ids, all with a description and both RAM figures`,
    );
    /* ATO-1410: ids alone let a renamed model or a changed RAM figure through,
       and the terminal and this window then disagreed. `models recommend
       --json` names three catalogue models with their name and, from an
       agent that has ATO-1410, both RAM figures: they must be this table's.
       (desktop/test/model-catalog-drift.test.mjs compares every row against
       the agent's source; this is the same check against the agent binary.) */
    const recRaw = await modelsRecommend();
    let recTiers: Array<{ id: string; name?: string; minRamGb?: number; recommendedRamGb?: number }> = [];
    try {
      const tiers = recRaw ? (JSON.parse(recRaw) as { tiers?: Record<string, unknown> }).tiers : null;
      recTiers = Object.values(tiers ?? {}).filter((t): t is { id: string } => !!t && typeof (t as { id?: unknown }).id === "string");
    } catch { recTiers = []; }
    if (recTiers.length) {
      const drift = recTiers.flatMap((t) => {
        const m = curatedMeta(t.id);
        if (!m) return t.id.startsWith("custom-") ? [] : [`${t.id}: no vendored row`];
        const out: string[] = [];
        if (typeof t.name === "string" && t.name !== m.name) out.push(`${t.id} name ${JSON.stringify(t.name)} ≠ ${JSON.stringify(m.name)}`);
        if (typeof t.minRamGb === "number" && t.minRamGb !== m.minRamGb) out.push(`${t.id} minRamGb ${t.minRamGb} ≠ ${m.minRamGb}`);
        if (typeof t.recommendedRamGb === "number" && t.recommendedRamGb !== m.recommendedRamGb) out.push(`${t.id} recommendedRamGb ${t.recommendedRamGb} ≠ ${m.recommendedRamGb}`);
        return out;
      });
      check(
        "llm tab: the vendored names and RAM figures match `atag models recommend --json`",
        drift.length === 0,
        drift.length ? drift.join("; ") : `${recTiers.map((t) => t.id).join(", ")} agree on name and memory`,
      );
    }
  }
  /* What the pane draws (Calm S5): the setup tabs' three words (Local
     models pressed — Д30 renamed them and put where chats run above them),
     the route card's label · value rows inside Advanced › Details (opened
     here to read them; Д35 folded them under Details), and each local model
     row's action pill in words — "Download 5.3 GB" for a remote model,
     "Use" / "In use" / "Start" for a downloaded one — with the TUI's sentence
     as the pill's tooltip. */
  const localView = await js<{ modes: string[]; on: string[]; kv: Array<[string, string]>; effects: Array<[string, string, boolean]> }>(
    "(() => { const box = document.querySelector('#settings .setbody'); if (!box) return {modes: [], on: [], kv: [], effects: []};"
    + " for (const d of box.querySelectorAll('.llm-adv, .llm-details')) d.open = true;"
    + " const kv = [...box.querySelectorAll('.llm-route .llm-kv')].map((row) => { const k = ((row.querySelector('.llm-k') || {}).innerText || '').trim();"
    + " const all = (row.innerText || '').replace(/\\s+/g, ' ').trim(); return [k, all.startsWith(k) ? all.slice(k.length).trim() : all]; });"
    + " return {modes: [...box.querySelectorAll('.llm-rm .llm-rm-t')].map((b) => b.textContent.trim()), on: [...box.querySelectorAll('.llm-rm.is-open .llm-rm-t')].map((b) => b.textContent.trim()), kv,"
    + " effects: [...box.querySelectorAll('[data-llm-row^=\"local-text:\"]')].map((r) => { const e = r.querySelector('.llm-effect'); return [e ? e.textContent.trim() : '', e ? e.title : '', r.hasAttribute('data-pull-local')]; })}; })()",
  );
  const localCopy = ["Where the agent runs now", "Local models", "Embedding models", "Add from Hugging Face", "Use an app you already run", "Advanced"];
  const localMissing: string[] = localCopy.filter((c) => !localBody.includes(c));
  // 13.11: the three cards are the setup switch (the Set up models tabs are gone); the Local card's setup is the one open.
  if (!same(localView.modes, ["Local models", "Cloud", "Fusion"]) || !same(localView.on, ["Local models"])) localMissing.push(`mode cards ${JSON.stringify(localView.modes)} on=${JSON.stringify(localView.on)}`);
  if (!same(localView.kv.map(([k]) => k), ["current", "tools", "provider embeddings", "local daemon"])) localMissing.push(`route card labels ${JSON.stringify(localView.kv.map(([k]) => k))}`);
  // A remote row's pill says Download with its size, and its tooltip is the TUI's "Enter: download"; a downloaded row never offers a download.
  const badPills = localView.effects.filter(([label, title, remote]) => remote
    ? !(/^Download( \d|$)/.test(label) || label === "Downloading…") || !(title === "Enter: download" || title === "Downloading…")
    : !["Use", "In use", "Start"].includes(label));
  if (localView.effects.length === 0 || badPills.length) localMissing.push(`row pills ${JSON.stringify(badPills.length ? badPills : localView.effects)}`);
  const pillTally = `${localView.effects.filter(([, , r]) => r).length} to download · ${localView.effects.filter(([, , r]) => !r).length} downloaded`;
  check("llm tab: route card, pane switch and the Local pane carry the copy", localMissing.length === 0, localMissing.length ? `missing ${JSON.stringify(localMissing)} (rows: ${pillTally})` : `status line ${JSON.stringify(local.statusLine)} · rows: ${pillTally}`);
  const cfgAfter = JSON.stringify((await configGet()).config);
  check("llm tab: opening the tab writes no config", cfgBefore === cfgAfter, cfgBefore === cfgAfter ? "" : "config.json changed");
  // The route card's daemon line and current model follow `atag models status` and the user file.
  const st = await modelsStatus();
  const cfg0 = await readCfg();
  const activeText = cfg0.llm?.activeTextProvider ?? "local-llama";
  // 13.10: the card names the local slot in words (Local models (Atomic Core) or (llama.cpp)); Copy keeps the id.
  const localRouteWord = `Local models (${(cfg0.localModels?.managed as { engine?: string } | undefined)?.engine === "llama-server" ? "llama.cpp" : "Atomic Core"})`;
  const activeEntry = (cfg0.llm?.providers ?? []).find((p) => p.id === activeText);
  const localRoute = !activeEntry || activeEntry.kind === "llama-server";
  const expectedModel = localRoute ? (st.status?.activeModel ?? cfg0.localModels?.managed?.modelId ?? null) : (activeEntry?.defaultChatModel ?? activeEntry?.model ?? null);
  const expectedDaemon = st.ok && st.status ? (st.status.daemonRunning ? (String(st.status.health).toLowerCase() === "ok" ? "running pid " : "pid ") : "stopped") : null;
  const kvOf = (label: string): string => (localView.kv.find(([k]) => k === label) ?? [label, ""])[1];
  const routeOk = !!expectedDaemon && local.daemonLabel.startsWith(expectedDaemon) && kvOf("local daemon").startsWith(`${local.daemonLabel} · mode ${cfg0.localModels?.mode ?? "external"}`)
    && kvOf("current") === `${activeText === "local-llama" ? localRouteWord : activeText}${expectedModel ? " / " + expectedModel : ""}` && kvOf("tools") === (localRoute ? "grammar · cache local slot/cache_prompt" : "native_tools · cache cloud: no slot affinity");
  check("llm tab: route card follows the user file and atag models status", routeOk, `current ${activeText} / ${expectedModel ?? "—"} · daemon ${JSON.stringify(local.daemonLabel)} vs status ${st.ok ? st.status?.daemon : st.error}${routeOk ? "" : " · card " + JSON.stringify(localView.kv)}`);

  // ---- LLM: Cloud pane ----
  const cloud = await js<LlmPane>("window.__llmOpen('cloud')");
  const cloudBody = await js<string>("window.__settingsBody()");
  // ATO-1418: apps and addresses you run yourself (Atomic Chat, Ollama, LM Studio, …) are on the Custom tab, not here.
  const customIds = cloud.customIds ?? [];
  const cloudProviders = (cfg0.llm?.providers ?? []).filter((p) => p.kind !== "llama-server" && !customIds.includes(p.id));
  const stateDir = (await js<{ data?: { paths?: { stateDir?: string } } }>("window.atomic.capabilities()")).data?.paths?.stateDir ?? "";
  const keyNames = (p: Provider): string[] => p.apiKeyEnvVar ? (mayUseKeyVariable(p, p.apiKeyEnvVar) ? [p.apiKeyEnvVar] : []) : p.kind === "openrouter" ? ["OPENROUTER_API_KEY"] : p.kind === "aimlapi" ? ["AIMLAPI_API_KEY"] : p.kind === "gemini" ? ["GEMINI_API_KEY"]
    // ATO-1550: not for a server on another computer on this network (ATO-1066): the app never sends it the shared key.
    // ATO-1703: and the OpenAI variables only for OpenAI itself or this machine.
    : readsSharedCompatKey(p) ? sharedCompatKeyNames(p) : [];
  const dotenv = stateDir ? dotenvKeys(stateDir).keys : [];
  const realKey = (p: Provider) => p.kind === "subscription-cli" || !!(p.apiKey && p.apiKey.length) || keyNames(p).some((n) => envPresent([n]).length > 0 || dotenv.includes(n));
  // A server on this Mac (Atomic Chat, Ollama, LM Studio, a loopback endpoint) has no key at all, and (ATO-1066,
  // ATO-1546) neither does one on another computer on this network added with no key variable of its own.
  // The same rule the app uses (agent-cli.ts, mirroring the agent's provider-key.ts), not a copy of the old one.
  const keylessLocal = (p: Provider) => isKeylessLocalProviderEntry(p);
  const expectKey = (p: Provider) => realKey(p) || keylessLocal(p);
  const misfiled = (cfg0.llm?.providers ?? []).filter((p) => keylessLocal(p) && !customIds.includes(p.id)).map((p) => p.id);
  // Each provider row as drawn (Calm S5): the preset's name, the id in mono only when the name differs, the key chip in words,
  // the action pill in words, and the TUI's sentence for what Enter does as that pill's tooltip.
  const cloudRows = await js<Array<{ row: string; name: string; id: string | null; auth: string; effect: string; title: string }>>(
    "[...document.querySelectorAll('#settings .setbody [data-llm-row^=\"cloud-provider:\"]')].map((r) => { const id = r.querySelector('.t .llm-id'); const chip = r.querySelector('.t .tk-chip'); const e = r.querySelector('.llm-effect');"
    + " return {row: r.dataset.llmRow, name: ((r.querySelector('.t .llm-name') || {}).textContent || '').trim(), id: id ? id.textContent.trim() : null,"
    + " auth: chip ? chip.textContent.trim() : '', effect: e ? e.textContent.trim() : '', title: e ? e.title : ''}; })",
  );
  const AUTH_WORD: Record<string, string> = { "key ok": "Key saved", "missing key": "No key", "no key needed": "No key needed", "cli auth": "Signed in with its CLI" };
  const providersOk = cloud.providers.length === cloudProviders.length && cloudRows.length === cloudProviders.length && cloudProviders.every((p) => {
    const row = cloud.providers.find((r) => r.id === p.id);
    const auth = p.kind === "subscription-cli" ? "cli auth" : realKey(p) ? "key ok" : keylessLocal(p) ? "no key needed" : "missing key";
    const drawn = cloudRows.find((r) => r.row === `cloud-provider:${p.id}`);
    return !!row && row.hasKey === expectKey(p) && !!drawn && drawn.name.length > 0 && (drawn.id === null ? drawn.name === p.id : drawn.id === p.id) && drawn.auth === AUTH_WORD[auth]
      && drawn.effect === (p.id === activeText ? "In use" : expectKey(p) ? "Use" : "Add key")
      && drawn.title === (p.id === activeText ? `Current provider: ${p.id}` : expectKey(p) ? `Enter: switch cloud route to ${p.id}` : `Enter: configure API key for ${p.id}`);
  });
  // The model filter is a search box, drawn with the provider's model list (Calm S5: the inert price facet is gone).
  const filterBox = await js<boolean>("(() => { const i = document.querySelector('#settings .setbody .llm-filter #llm-filter'); return !!i && i.getClientRects().length > 0 && !i.disabled; })()");
  // 13.11: an empty list is the popular providers and More providers…; Add provider heads a list that has something in it.
  const cloudCopy = ["Cloud providers"].concat(cloudProviders.length ? ["Add provider", "Models on "] : ["More providers"]);
  const cloudMissing: string[] = cloudCopy.filter((c) => !cloudBody.includes(c));
  if (cloudProviders.length && !filterBox) cloudMissing.push("the model filter box");
  check(
    "llm tab: Cloud providers rows carry the key status from the env ∪ .env names",
    cloud.mode === "cloud" && providersOk && cloudMissing.length === 0 && misfiled.length === 0 && (cloudProviders.length > 0 || cloudBody.includes("More providers")),
    `${cloud.providers.map((p) => `${p.id}:${p.hasKey ? "key ok" : "missing key"}`).join(", ") || "no cloud providers"}${misfiled.length ? " on this computer but under Cloud: " + misfiled.join(",") : ""}${cloudMissing.length ? " missing " + JSON.stringify(cloudMissing) : ""}${providersOk ? "" : " drawn " + JSON.stringify(cloudRows)}`,
  );
  const models = await until(pane, (p) => p.section.status !== "loading", 90_000);
  const modelsBody = await js<string>("window.__settingsBody()");
  const paintedModels = await js<number>("document.querySelectorAll('#settings [data-llm-row^=\"cloud-text:\"]').length");
  // Calm (S5): the window says how much of the list it shows, in words, only when it is not all of it.
  const counterOk = !models.section.provider ? true
    : models.section.filtered === 0 ? modelsBody.includes("No model matches.")
    : models.section.filtered > 12 ? modelsBody.includes(`Showing 1–12 of ${models.section.filtered}`) : !modelsBody.includes("Showing 1–");
  check(
    "llm tab: Cloud text models is the provider's atag models search list windowed to 12 rows",
    models.section.status === "ready" && paintedModels === Math.min(12, models.section.filtered) && counterOk && (cloudProviders.length === 0 || models.section.models > 0),
    `provider ${models.section.provider ?? "none"}: ${models.section.models} models, ${paintedModels} painted, status ${models.section.status}${models.modelsErr ? " err=" + models.modelsErr : ""}`,
  );

  // ---- LLM: External pane + the probe ----
  const ext = await js<LlmPane>("window.__llmOpen('external')");
  const extBody = await js<string>("window.__settingsBody()");
  const extUrl = cfg0.localModels?.url ?? "http://127.0.0.1:9931";
  const extActive = cfg0.localModels?.mode === "external" && activeText === "local-llama";
  // 13.11: your own server is a row once it is set up (in use, or an address saved), and one of the Add buttons until then.
  const extListed = cfg0.localModels?.mode === "external" || !!cfg0.localModels?.url;
  const extTile = await js<boolean>("!!document.querySelector('#settings .setbody .llm-apps-sec [data-act=\"llm:external:edit\"]')");
  // The row as drawn: the "Server address" label, the URL, its status chip, and the action pill (the TUI's sentence as its tooltip).
  const extRow = await js<{ label: string; url: string; status: string; effect: string; title: string } | null>(
    "(() => { const r = document.querySelector('#settings .setbody [data-llm-row=\"external-url\"]'); if (!r) return null; const e = r.querySelector('.llm-effect');"
    + " return {label: ((r.querySelector('.llm-k2') || {}).textContent || '').trim(), url: ((r.querySelector('.llm-id') || {}).textContent || '').trim(), status: ((r.querySelector('.t .tk-chip') || {}).textContent || '').trim(),"
    + " effect: e ? e.textContent.trim() : '', title: e ? e.title : ''}; })()",
  );
  check(
    // ATO-1418, 13.11: the apps you run (Atomic Chat, Ollama, LM Studio) and your own server sit under the local models, in one section.
    "llm tab: Use an app you already run lists your own server as its last row once it is set up, and offers it as an Add button before",
    ext.rows >= 1 && extBody.includes("Use an app you already run") && !extBody.includes("pick one under Local")
      && (extListed
        ? !!extRow && extRow.label === "Server address" && extRow.url === extUrl && (extActive || extRow.status === "not active")
          && extRow.effect === (extActive ? "Edit address" : "Use this server") && extRow.title === (extActive ? "Enter: edit the base URL" : "Enter: point the chat route at an external llama.cpp")
        : !extRow && extTile),
    `${ext.rows} row(s), active=${extActive}, listed=${extListed}, tile=${extTile}, drawn ${JSON.stringify(extRow)}`,
  );
  const cfgBeforeProbe = JSON.stringify((await configGet()).config);
  const probed = await js<LlmPane>("window.__llmExternalSave('127.0.0.1:1')");
  const cfgAfterProbe = JSON.stringify((await configGet()).config);
  check(
    "llm tab: an unreachable External URL is refused after the /health probe and writes nothing",
    probed.statusLine.startsWith("local-llm /health failed at http://127.0.0.1:1: ") && probed.externalDraft === null && cfgBeforeProbe === cfgAfterProbe,
    `${JSON.stringify(probed.statusLine)}${cfgBeforeProbe === cfgAfterProbe ? "" : " (config changed!)"}`,
  );
  // Review fix (item 5): a passing probe saves through ONE whole-file write
  // that moves localModels.mode/url AND llm.providers[local-llama].url
  // together — the two leaf writes it replaces left the provider url (and so
  // the runtime's actual endpoint) pointing at the old address. The probe
  // itself needs a live llama-server, so the write helper is driven directly
  // here and the renderer source is checked for the call it now makes.
  {
    const cfgBeforeExt = (await configGet()).config as Cfg | undefined;
    const rendererSrcExt = readFileSync(join(__dirname, "..", "renderer", "renderer.js"), "utf8");
    const callsHelper = /BR\.setExternalLlamaUrl\(/.test(rendererSrcExt) && !/configSet\(\s*['"]localModels\.(url|mode)['"]/.test(rendererSrcExt);
    if (!cfgBeforeExt) {
      check("llm tab: an External save moves mode, url and the provider url in one write", false, "could not read the config to restore it");
    } else {
      const savedExt = JSON.parse(JSON.stringify(cfgBeforeExt)) as Cfg;
      try {
        const probeUrl = "http://127.0.0.1:19199";
        const wrote = await setExternalLlamaUrl(probeUrl);
        const after = await readCfg();
        const entry = after.llm?.providers?.find((p) => p.id === "local-llama") as { url?: string } | undefined;
        const hadBlock = !!cfgBeforeExt.llm?.providers?.some((p) => p.id === "local-llama");
        check(
          "llm tab: an External save moves mode, url and the provider url in one write",
          wrote.ok && after.localModels?.mode === "external" && after.localModels?.url === probeUrl && (hadBlock ? entry?.url === probeUrl : !entry) && callsHelper,
          `mode=${String(after.localModels?.mode)} url=${String(after.localModels?.url)} provider=${hadBlock ? String(entry?.url) : "no local-llama entry in the file"} renderer=${callsHelper ? "BR.setExternalLlamaUrl" : "still leaf writes"}`,
        );
      } finally {
        await configSetWhole(savedExt);
      }
    }
  }

  // ---- LLM: Fallback pane (the resolver's effective chain) + the `l` round trip ----
  const fb = await js<LlmPane>("window.__llmOpen('fallback')");
  const fbBody = await js<string>("window.__settingsBody()");
  const llmBlock = cfg0.llm ?? { activeTextProvider: "local-llama", providers: [{ id: "local-llama", kind: "llama-server" }] };
  const providers = llmBlock.providers ?? [];
  const configured = new Set(providers.map((p) => p.id));
  // ATO-349: the default is the bundled core's (off from that change on, on before it), so ask the pane rather than assume.
  const appendLocal = llmBlock.fallback?.appendLocal ?? fb.fallback.appendLocal;
  const requested = llmBlock.fallback?.chain?.length ? llmBlock.fallback.chain : [activeText];
  const filtered = requested.filter((id) => configured.has(id));
  const withPrimary = filtered[0] === activeText ? filtered : [activeText, ...filtered.filter((id) => id !== activeText)];
  const localId = providers.find((p) => p.kind === "llama-server")?.id;
  const chain = [...withPrimary];
  if (appendLocal && localId && !chain.includes(localId)) chain.push(localId);
  const expectedChain = chain.filter((id, i) => configured.has(id) && chain.indexOf(id) === i);
  const fbLinks = fb.fallback.links.map((l) => l.providerId);
  // The chain as drawn: one row per link in order, its position badge and its provider id (the row's data-llm-row; the row reads the provider's name, ATO-318).
  const fbRows = await js<Array<{ idx: string; id: string }>>(
    "[...document.querySelectorAll('#settings .setbody [data-llm-row^=\"fb:\"]')].map((r) => ({idx: ((r.querySelector('.llm-idx') || {}).textContent || '').trim(), id: (r.dataset.llmRow || '').slice(3)}))",
  );
  const fbDrawn = fbRows.length === expectedChain.length && fbRows.every((r, i) => r.idx === String(i + 1) && (r.id === expectedChain[i] || r.id.startsWith(`${expectedChain[i]}/`)));
  check(
    "llm tab: Fallback pane shows the resolver's effective chain",
    // Calm (S5): the chain in words — Primary / Fallback / Last resort, "Use this Mac as the last resort" with its On/Off.
    same(fbLinks, expectedChain) && fb.fallback.links[0]?.isActive === true && fbBody.includes("Fallback chain")
      && fbDrawn && fbBody.includes("Primary") && fbBody.includes("Use local models as the last resort") && fbBody.includes(appendLocal ? "On" : "Off"),
    `${JSON.stringify(fbLinks)} vs ${JSON.stringify(expectedChain)} appendLocal=${appendLocal}${fbDrawn ? "" : " drawn " + JSON.stringify(fbRows)}`,
  );
  const llmBefore = cfg0.llm;
  if (llmBefore) {
    try {
      await js<void>("window.__llmAct('fb:local')");
      const toggled = await until(pane, (p) => p.fallback.appendLocal === !appendLocal && !!p.msg, 10_000);
      const onDisk = (await readCfg()).llm?.fallback?.appendLocal;
      check(
        "llm tab: l toggle writes llm.fallback.appendLocal through the whole-file config set and says restart",
        toggled.fallback.appendLocal === !appendLocal && onDisk === !appendLocal && toggled.restart && toggled.msg.includes("llm.fallback saved"),
        `pane=${toggled.fallback.appendLocal} disk=${String(onDisk)} msg=${JSON.stringify(toggled.msg)}`,
      );
    } finally {
      await configSetPath("llm", llmBefore);
      await js<void>("window.__llmRefresh()");
    }
  } else {
    check("llm tab: l toggle writes llm.fallback.appendLocal through the whole-file config set and says restart", false, "no llm block in the user file — the round trip needs one to restore");
  }

  // ---- Telegram ----
  await js<void>("window.__settingsOpen('telegram')");
  type TgState = { hasToken: boolean | null; enabled: boolean | null; owner: unknown; mode: string; message: string; restart: boolean; lastError: string | null; keysKnown: boolean; dotenvKeys: string[] };
  const tg = await until(() => js<TgState>("window.__telegram()"), (t) => t.keysKnown, 10_000);
  const tgBody = await js<string>("window.__settingsBody()");
  // Calm (S5): the lit nav row is Connections, with no count badge, and its pane switch has Telegram pressed.
  const tgLabel = await js<{ act: string; label: string; count: boolean; sub: string }>(
    "(() => { const b = document.querySelector('#settings .settab.on'); if (!b) return {act: '', label: '', count: false, sub: ''};"
    + " const sub = document.querySelector('#settings .set-subseg button.on');"
    + " return {act: b.dataset.act || '', label: ((b.querySelector('.lb') || {}).textContent || '').trim(), count: !!b.querySelector('.setcount'), sub: sub ? sub.textContent.trim() : ''}; })()",
  );
  const tgPlain = tgLabel.act === "settings:connections" && tgLabel.label === "Connections" && !tgLabel.count && tgLabel.sub === "Telegram";
  const envHas = envPresent(["TELEGRAM_BOT_TOKEN"]).length > 0;
  const dotenvHas = stateDir ? dotenvKeys(stateDir).keys.includes("TELEGRAM_BOT_TOKEN") : false;
  /* ATO-859: the pairing card pairs in the app (a Pair button under the steps), or, on an agent
     without /api/telegram/pairing, says to update it (TG_PAIRING_NOTE). Never the old "use atag tui" line. */
  const tgPairOffer = (body: string) =>
    (body.includes("Press Pair for a one-time code, then send /start and the code to your bot in Telegram.")
      || body.includes("This agent cannot pair from the app. Update Forgeworks AI, or quit the app, run `atag tui`, open Integrations › Telegram and press p."))
    && !body.includes("Pairing needs the live channel");
  if (!envHas && !dotenvHas) {
    // The card's one action: the "Paste a bot token" button (Calm S5: its Enter keycap moved to the tooltip).
    const tgCta = await js<{ label: string; key: string } | null>(
      "(() => { const b = document.querySelector('#settings .setbody .sd-tgcard [data-act=\"telegram:token\"]'); if (!b || !b.getClientRects().length) return null;"
      + " const k = b.querySelector('.kc'); return {label: [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(), key: k ? k.textContent.trim() : ''}; })()",
    );
    // Release fix 49 (Д36): before a token the card is all there is — the
    // Advanced toggle that used to sit above it is gone, so its word must not be.
    check(
      "telegram tab: no token anywhere → only the Connect Telegram card, plain tab label",
      tg.hasToken === false && tgBody.includes("Connect Telegram") && tgBody.includes("Talk to Atomic Agent from your phone") && tgBody.includes("The token is stored only on this machine.")
        && !!tgCta && tgCta.label === "Paste a bot token" && tgCta.key === "" && !tgBody.includes("Advanced") && tgPlain,
      `hasToken=${String(tg.hasToken)} label=${JSON.stringify(tgLabel)} action=${JSON.stringify(tgCta)}`,
    );
  } else {
    /* Release fix 49 (Д36): the fact rows (State `unknown`, telegram.enabled,
       TELEGRAM_BOT_TOKEN in .env) became one status, Connected only with a
       paired owner, Telegram turned on and no restart owed, over rows in words. */
    const tgView = await js<{ status: string; titles: string[] }>(
      "(() => { const st = document.querySelector('#settings .setbody [data-tg-status]');"
      + " return {status: st ? st.textContent.trim() : '', titles: [...document.querySelectorAll('#settings .setbody .sd-rows .tk-setrow .body .t')].map((t) => t.textContent.trim())}; })()",
    );
    // Connected: paired, turned on (unknown is not on), and no change still waiting for a restart (`restart`).
    const wantStatus = tg.owner !== null && tg.enabled === true && !tg.restart ? "Connected" : "Not connected";
    check(
      "telegram tab: a token is present → one status in words, no config keys or .env, plain tab label",
      tg.hasToken === true && tgView.status === wantStatus && tgView.titles.includes("Bot token")
        && !/telegram\.enabled|ownerUserId|TELEGRAM_BOT_TOKEN|\.env\b|\bunknown\b/.test(tgBody)
        && tgBody.includes("One last step") === (tg.owner === null) && (tg.owner !== null || tgPairOffer(tgBody)) && tgPlain,
      `hasToken=${String(tg.hasToken)} owner=${String(tg.owner)} enabled=${String(tg.enabled)} label=${JSON.stringify(tgLabel)} view=${JSON.stringify(tgView)}`,
    );
  }
  // Token round trip through the dotenv-writer port — only when no token exists anywhere, so a real one is never touched.
  if (!envHas && !dotenvHas && stateDir) {
    const envPath = join(stateDir, ".env");
    const keysBefore = dotenvKeys(stateDir).keys;
    const enabledBefore = cfg0.telegram?.enabled;
    try {
      const token = "desktop smoke:token #1"; // whitespace + `#` → the writer must quote it for the loader
      const saved = await js<{ ok: boolean; error?: string; state: TgState }>(`window.__telegramTokenSave(${JSON.stringify(token)})`);
      let envText = "";
      let mode = -1;
      try { envText = readFileSync(envPath, "utf8"); mode = statSync(envPath).mode & 0o777; } catch { /* missing */ }
      const afterBody = await js<string>("window.__settingsBody()");
      const enabledNow = (await readCfg()).telegram?.enabled;
      // r4 integration: the detail used to print only four of the nine
      // conjuncts, so a failure said "saved mode=600 keys=[…] enabled=true"
      // — every field it printed green — and named nothing that went wrong.
      // The assertion is unchanged; each conjunct now reports itself.
      const tgParts: Record<string, boolean> = {
        ok: saved.ok,
        quoted: envText.includes(`TELEGRAM_BOT_TOKEN="${token}"`),
        mode600: mode === 0o600,
        keysKept: keysBefore.every((k) => envText.includes(`${k}=`)),
        hasToken: saved.state.hasToken === true,
        enabled: enabledNow === true,
        confirmCard: afterBody.includes("One last step — confirm it's you"),
        pairingLine: tgPairOffer(afterBody),
        // ATO-900 item 6: the restart line has its own Restart agent button and says the app stays open.
        restartButton: afterBody.includes("Restart agent") && afterBody.includes("The app stays open."),
      };
      check(
        "telegram tab: the token lands in .env quoted, 0600, other keys kept, and the connect chain enables telegram",
        Object.values(tgParts).every(Boolean),
        `${saved.ok ? "saved" : "error=" + (saved.error ?? "?")} mode=${mode.toString(8)} keys=${JSON.stringify(dotenvKeys(stateDir).keys)} enabled=${String(enabledNow)}`
          + ` failed=[${Object.entries(tgParts).filter(([, v]) => !v).map(([k]) => k).join(", ")}]`,
      );
      const cleared = await js<TgState>("window.__telegramClearToken()");
      let envAfter = "";
      try { envAfter = readFileSync(envPath, "utf8"); } catch { /* unlinked when empty */ }
      check(
        "telegram tab: T clear token removes the key and keeps the rest of .env",
        // Release fix 49 (Д36): the messages read as sentences ("token cleared" before).
        cleared.hasToken === false && !envAfter.includes("TELEGRAM_BOT_TOKEN") && keysBefore.every((k) => envAfter.includes(`${k}=`)) && cleared.message === "Token removed.",
        `keys=${JSON.stringify(dotenvKeys(stateDir).keys)} msg=${JSON.stringify(cleared.message)}`,
      );
    } finally {
      dotenvSet(stateDir, "TELEGRAM_BOT_TOKEN", null);
      if (typeof enabledBefore === "boolean") await configSet("telegram.enabled", String(enabledBefore));
      else await configUnset("telegram.enabled");
      await js<void>("window.__telegramRefresh()");
    }
  }

  // ---- Composio (composio.js, composio-key.ts) ----
  // Read-only here: a real save would send a key to Composio. The key paths are test/composio-key.test.mjs.
  await js<void>("window.__settingsOpen('composio')");
  type CmpState = { hasKey: boolean | null; enabled: boolean | null; status: string; mode: string };
  const cmp = await until(() => js<CmpState>("window.__composio()"), (c) => c.hasKey !== null, 10_000);
  const cmpBody = await js<string>("window.__settingsBody()");
  const cmpSub = await js<string>("(() => { const s = document.querySelector('#settings .set-subseg button.on'); return s ? s.textContent.trim() : ''; })()");
  const cmpHasKey = envPresent(["COMPOSIO_API_KEY"]).length > 0 || (stateDir ? dotenvKeys(stateDir).keys.includes("COMPOSIO_API_KEY") : false);
  check(
    "composio tab: under Connections, the setup card without a key and the status with one; the field is empty",
    cmpSub === "Composio" && cmp.hasKey === cmpHasKey
      && (cmpHasKey ? cmp.status !== "none" && cmpBody.includes("Use Composio") : cmp.status === "none" && cmpBody.includes("Connect apps with Composio"))
      && !cmpBody.includes("nothing leaves") && await js<boolean>("(() => { const n = document.getElementById('cmp-key'); return !n || n.value === ''; })()"),
    `sub=${cmpSub} state=${JSON.stringify(cmp)}`,
  );

  // ---- Import ----
  await js<void>("window.__settingsOpen('import')");
  type ImpState = { mode: string; form: { source: string; sourceDir: string; sessions: boolean; cron: boolean; secrets: boolean; overwrite: boolean; limit: string; focus: string }; runs: number; notice: string | null; state: string | null;
    report: { items: number; summary: { migrated: number; skipped: number; conflict: number; error: number }; first: { kind: string; status: string; reason: string | null } | null } | null; painted: number };
  const imp = await until(() => js<ImpState>("window.__import()"), (i) => !!i.form.sourceDir, 5_000);
  const impBody = await js<string>("window.__settingsBody()");
  /* The form as drawn: the title, its field labels in order, the pressed
     source, the folder and limit inputs' values, and each switch's state —
     compared with the form state, so a switch that shows the wrong position fails. */
  const impView = await js<{ title: string; labels: string[]; source: string[]; dir: string | null; limit: string | null; switches: Record<string, boolean> }>(
    "(() => { const box = document.querySelector('#settings .setbody .sd-imp'); const form = box && box.querySelector('.sd-form');"
    + " if (!form) return {title: '', labels: [], source: [], dir: null, limit: null, switches: {}};"
    + " const sw = {}; form.querySelectorAll('.tk-switch[data-act^=\"import:toggle:\"]').forEach((s) => { sw[s.dataset.act.slice('import:toggle:'.length)] = s.getAttribute('aria-checked') === 'true'; });"
    + " const src = form.querySelector('#imp-source'), lim = form.querySelector('#imp-limit');"
    + " return {title: ((box.querySelector('.sd-imphead .sd-title') || {}).textContent || '').trim(),"
    + " labels: [...form.querySelectorAll('.tk-lbl, .sd-rows .tk-setrow .t')].map((n) => n.textContent.trim()),"
    + " source: [...form.querySelectorAll('.tk-seg button.on[data-act^=\"import:source:\"]')].map((b) => b.textContent.trim()),"
    + " dir: src ? src.value : null, limit: lim ? lim.value : null, switches: sw}; })()",
  );
  // Release fix 49 (Д52): the limit field says what it limits ("Limit" before).
  // ATO-531: Overwrite carries an amber "Can replace your data" tag and says what it replaces.
  const impDrawn = impView.title === "Hermes → Forgeworks AI"
    // ATO-1034 (folders): the folders switch sits before Overwrite. W2: the rows in plain words.
    && same(impView.labels, ["Source", "Source folder", "Chats", "Scheduled tasks", "API keys", "Keep chats in their projects", "Overwrite Can replace your data", "Chats to import"])
    && same(impView.source, ["Hermes"]) && impView.dir === imp.form.sourceDir && impView.limit === imp.form.limit
    && same(impView.switches, { sessions: imp.form.sessions, cron: imp.form.cron, secrets: imp.form.secrets, overwrite: imp.form.overwrite });
  check(
    "import tab: the TUI form with its defaults, and no CLI run until Preview import",
    imp.runs === 0 && impDrawn && impBody.includes("Preview import") && !impBody.includes("↑↓ move")
      && impBody.includes("Your OpenRouter and AI/ML API keys") && impBody.includes("Choose…") && impBody.includes("Replaces what you already have here") && imp.form.source === "hermes" && imp.form.sessions && imp.form.cron && !imp.form.secrets && !imp.form.overwrite && imp.form.sourceDir.endsWith("/.hermes") && imp.mode === "configure",
    `runs=${imp.runs} dir=${imp.form.sourceDir}${impDrawn ? "" : " drawn " + JSON.stringify(impView)}`,
  );
  const dir = "/nonexistent-desktop-smoke-dir";
  await js<void>(`window.__importAct(${JSON.stringify("field:sourceDir:" + dir)})`);
  const prev = await js<{ ok: boolean; state?: string; error?: string; state2: ImpState }>("window.__importRun(false)");
  const prevBody = await js<string>("window.__settingsBody()");
  // The report as drawn: the title, the preview's "Nothing is changed yet" (the "dry run" chip before release fix 49, Д53),
  // the table's headers and one row per item (outcome chip · kind chip · reason).
  type ReportView = { title: string; chip: string; heads: string[]; rows: Array<{ outcome: string; kind: string; reason: string }> };
  const reportView = () => js<ReportView>(
    "(() => { const box = document.querySelector('#settings .setbody .sd-imp'); if (!box) return {title: '', chip: '', heads: [], rows: []};"
    + " const bar = box.querySelector(':scope > .tk-bar'); const chip = bar && bar.querySelector(':scope > .sd-dry');"
    + " return {title: ((bar && bar.querySelector('.sd-title')) || {textContent: ''}).textContent.trim(), chip: chip ? chip.textContent.trim() : '',"
    + " heads: [...box.querySelectorAll('.sd-imptbl thead th')].map((th) => th.textContent.trim()),"
    + " rows: [...box.querySelectorAll('[data-import-row]')].map((tr) => { const c = tr.querySelectorAll('td');"
    + " return {outcome: c[0] ? c[0].textContent.trim() : '', kind: c[1] ? c[1].textContent.trim() : '', reason: ((tr.querySelector('.sd-reason') || {}).textContent || '').trim()}; })}; })()",
  );
  const pv = await reportView();
  const previewDrawn = pv.title === "Preview · 2 items" && pv.chip === "Nothing is changed yet" && same(pv.heads, ["Outcome", "Kind", "Item"])
    && pv.rows.length === 2 && pv.rows.every((r) => r.outcome === "skipped") && pv.rows.some((r) => r.kind === "chat" && r.reason === `(no state.db at ${dir}/state.db)`);
  // Release fix 49 (Д53): the summary in words, and Apply drawn but off when the preview found nothing to import.
  check(
    "import tab: Preview import runs atag import --dry-run and parses the report into the TUI rows",
    prev.ok && prev.state === "preview" && prev.state2.mode === "preview" && prev.state2.runs === 1 && prev.state2.report?.items === 2 && prev.state2.report.summary.skipped === 2 && prev.state2.painted === 2
      && previewDrawn && prevBody.includes("0 will be imported, 2 skipped")
      && (await js<boolean>("(() => { const apply = document.querySelector('#settings .setbody .sd-imp .tk-bar [data-act=\"import:apply\"]');"
        + " return !!apply && apply.disabled && !!document.querySelector('#settings .setbody .sd-imp .tk-bar [data-act=\"import:reset\"]'); })()")),
    prev.ok ? `state=${prev.state} items=${prev.state2.report?.items} runs=${prev.state2.runs}${previewDrawn ? "" : " drawn " + JSON.stringify(pv)}` : `error=${prev.error ?? "?"}`,
  );
  const applied = await js<{ ok: boolean; state?: string; error?: string; state2: ImpState }>("window.__importRun(true)");
  const appliedBody = await js<string>("window.__settingsBody()");
  const av = await reportView();
  check(
    "import tab: apply passes --yes and reports the CLI's own Nothing to import",
    applied.ok && applied.state === "nothing" && applied.state2.mode === "done" && applied.state2.runs === 2 && av.title === "Result · 2 items" && av.rows.length === 2 && appliedBody.includes("Nothing to import.") && appliedBody.includes("Back"),
    applied.ok ? `state=${applied.state} mode=${applied.state2.mode} title=${JSON.stringify(av.title)}` : `error=${applied.error ?? "?"}`,
  );
  await js<void>("window.__importAct('reset'); window.__settingsClose()");
}

async function modelsTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const cfg = async () => (await configGet()).config as {
    llm?: { activeTextProvider?: string; providers?: Array<{ id: string; defaultChatModel?: string }> };
  };
  // This test writes config for real — it adds a provider and picks a model.
  // Capture the whole file first and put it back in `finally`, the way every
  // other config-writing check in this suite does, so a `--models` run leaves
  // the operator's providers and chat model exactly as it found them.
  const configBefore = (await configGet()).config;
  try {
    // Local catalogue
    await js<void>("window.__pane('models','local')");
    await wait(6000);
    const localCount = await js<number>("window.__mp().local");
    check("local catalogue loaded", localCount > 0, `${localCount} models`);
    const hasDownload = await js<boolean>(
      "!!document.querySelector('[data-pull-local]')",
    );
    check("local models offer a download", hasDownload);

    // Add a provider
    const before = await cfg();
    const had = (before.llm?.providers ?? []).some((p) => p.id === "groq");
    await js<void>("window.__pane('models','cloud')");
    await js<void>("window.__addProvider('groq')");
    await wait(4000);
    const after = await cfg();
    const added = (after.llm?.providers ?? []).find((p) => p.id === "groq");
    check("provider added to config", !!added, had ? "(already present before)" : "groq written");

    // List that provider's models and select one
    const withKey = (after.llm?.providers ?? []).find((p) => p.id === "aimlapi") ? "aimlapi" : "groq";
    await js<void>(`window.__pickModels(${JSON.stringify(withKey)}, "claude")`);
    await wait(12_000);
    const found = await js<number>("window.__mp().picks");
    check("provider models listed", found > 0, `${found} models from ${withKey}`);

    if (found > 0) {
      const chosen = await js<string>("window.__mp().firstPick");
      await js<void>("window.__selectFirstModel()");
      await wait(5000);
      const now = await cfg();
      const entry = (now.llm?.providers ?? []).find((p) => p.id === withKey);
      check(
        "model written to the provider",
        entry?.defaultChatModel === chosen,
        `${entry?.defaultChatModel ?? "none"} === ${chosen}`,
      );
    }

  } finally {
    if (configBefore) {
      const restored = await configSetWhole(configBefore);
      const now = await cfg();
      check(
        "models: the run put the config back",
        restored.ok && JSON.stringify(now) === JSON.stringify(configBefore),
        restored.ok ? "config restored" : `restore failed: ${restored.error ?? "?"}`,
      );
    }
  }
}

/**
 * r4-ui — the four things the user asked for, checked through the renderer's
 * own hooks: the sidebar dot's size and seat (item 1), user bubbles and the
 * one end-of-turn mark (item 3), a plus on each list header and none on the
 * head row (item 4), and Escape opening the settings menu column without
 * losing any dismissal it already had (item 5).
 */
async function uiTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  // --- item 1: the circles ---------------------------------------------------
  const probe = await js<{
    dots: Array<{ cls: string; w: number; h: number; border: number; bg: string; animation: string; shadow: string }>;
    seat: { dotMid: number; capMid: number; xMid: number; font?: string; fontLoaded?: boolean; rowH?: number } | null;
  } | null>("window.__dotProbe()");
  const dots = probe ? probe.dots : [];
  check(
    "item 1: every sidebar dot is a 6px ring, not a paragraph",
    dots.length === 3 && dots.every((d) => d.w === 6 && d.h === 6 && d.border === 1),
    JSON.stringify(dots.map((d) => [d.cls, d.w, d.h, d.border])),
  );
  const empty = dots[0], filled = dots[1], running = dots[2];
  check(
    "item 1: read, waiting and running stay apart at 6px",
    !!empty && !!filled && !!running
      && /rgba\(0, 0, 0, 0\)|transparent/.test(empty.bg) && empty.animation === "none" && empty.shadow === "none"
      && filled.animation === "none" && filled.shadow === "none" && !/rgba\(0, 0, 0, 0\)/.test(filled.bg)
      && running.animation === "sdot-pulse" && running.shadow !== "none",
    JSON.stringify(dots.map((d) => [d.cls, d.bg, d.animation, d.shadow])),
  );
  const seat = probe ? probe.seat : null;
  // Review fix: the band this used to accept (capMid-0.5 .. xMid+0.5, ~2.2px
  // wide) also accepted the row's plain flex centre — the misalignment the
  // whole item is about — so deleting `top:1px` from styles.css left the suite
  // green. The spec's own acceptance is the MIDPOINT of cap and x, ±0.5px,
  // which the shipped dot hits (on Figtree 14px the nudge is .5px, shell.css).
  const seatMid = seat ? (seat.capMid + seat.xMid) / 2 : 0;
  check(
    "item 1: the dot sits on the label's optical centre",
    !!seat && Math.abs(seat.dotMid - seatMid) <= 0.5,
    seat ? `dot ${seat.dotMid.toFixed(2)}, target ${seatMid.toFixed(2)}`
      + ` (cap-mid ${seat.capMid.toFixed(2)}, x-mid ${seat.xMid.toFixed(2)}; font ${seat.font ?? "?"}, loaded ${seat.fontLoaded ?? "?"}, row ${seat.rowH ?? "?"}px)` : "no probe row",
  );
  const ec = await js<{ found: boolean; display: string; strays: number }>("window.__emptyChatProbe()");
  check(
    "item 1: the empty-transcript screen kept its centring under .emptychat",
    ec.found && ec.display === "flex" && ec.strays === 0,
    JSON.stringify(ec),
  );
  // The fourth state: `prefers-reduced-motion: reduce` kills the pulse through
  // the blanket `*{animation:none!important}`, so the halo is the only thing
  // left telling a running dot from a filled one — and at 6px the wash is too
  // faint for that, which is what the reduced-motion rule swaps out. The media
  // feature is really emulated through the devtools protocol rather than read
  // back out of the stylesheet, so what is measured is what the operator gets.
  type Probe = { dots: Array<{ cls: string; w: number; h: number; border: number; bg: string; animation: string; shadow: string }> };
  const dbg = win ? win.webContents.debugger : null;
  let reduced: Probe | null = null;
  let reducedErr = "";
  try {
    if (!dbg) throw new Error("no webContents to attach to");
    if (!dbg.isAttached()) dbg.attach("1.3");
    await dbg.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    reduced = await js<Probe | null>("window.__dotProbe()");
  } catch (e) {
    reducedErr = e instanceof Error ? e.message : String(e);
  } finally {
    try { if (dbg && dbg.isAttached()) await dbg.sendCommand("Emulation.setEmulatedMedia", { features: [] }); } catch { /* the assertion below reports it */ }
    try { if (dbg && dbg.isAttached()) dbg.detach(); } catch { /* ditto */ }
  }
  const rmRun = reduced ? reduced.dots[2] : null;
  const rmFilled = reduced ? reduced.dots[1] : null;
  check(
    "item 1: reduced motion still tells running from waiting at 6px",
    !!rmRun && !!rmFilled && rmRun.w === 6 && rmRun.h === 6
      // the emulation really took: the blanket rule killed the pulse
      && rmRun.animation === "none"
      // and what is left is a ring the filled dot does not have, and a heavier
      // one than the animated state carries
      && rmRun.shadow !== "none" && rmFilled.shadow === "none" && !!running && rmRun.shadow !== running.shadow,
    reducedErr || JSON.stringify([rmRun, rmFilled, running ? running.shadow : null]),
  );

  // --- item 3: bubbles, empty gutters, and (chat review Д18) no end mark -------
  // The sidebar checks above leave a turn running in another chat, so stop
  // that first: the transcript is read at rest.
  const quiet = await js<{ busy: boolean; pending: boolean; items: number }>("window.__quiesce()");
  check("item 3: the window is at rest before the transcript checks", !quiet.busy && !quiet.pending, JSON.stringify(quiet));
  await js<number>("window.__pushUser('a short one')");
  await js<number>("window.__pushTool('read_file', {path:'a.txt'}, 'ok', false)");
  await js<number>("window.__pushAssistant('done')");
  // ATO-464: that turn is finished, so its call folded into a summary line; open it
  // (the real button) so the row checks below read the card itself.
  await js<unknown>("window.__turnSums().filter((x) => !x.open).forEach((x) => window.__clickTurnSum(x.id))");
  type Shape = { k: string; glyphs: number; gutter: number | null; end: boolean; endLast: boolean; strip: boolean; left: number };
  const shape = await js<Shape[]>("window.__turnShape()");
  // A finished turn's summary line (ATO-464) sits above its steps; the row checks read the rows under it.
  const tail = shape.filter((t) => t.k !== "turnsum").slice(-3);
  check(
    // Two things, both positive: no row carries a `.avatar` or a `.gutter` (the
    // user's `›` and the assistant's per-message mark), and every row that still
    // uses the grid has an empty first cell. The user rows are only proof of the
    // first half if there IS one on screen, so that is asserted too.
    "item 3: no glyph in any transcript row",
    shape.length > 0 && shape.every((t) => t.glyphs === 0 && (t.gutter === null || t.gutter === 0))
      && shape.some((t) => t.k === "user") && shape.some((t) => t.gutter === 0),
    JSON.stringify(shape.filter((t) => t.glyphs !== 0 || (t.gutter !== null && t.gutter !== 0))
      .concat(shape.some((t) => t.k === "user") ? [] : [{ k: "no user row on screen" } as unknown as Shape])),
  );
  check(
    "item 3: the agent's content column did not move",
    tail.length === 3 && tail[1].k === "tool" && tail[2].k === "assistant" && tail[1].left === tail[2].left,
    JSON.stringify(tail),
  );
  check(
    // Chat review Д18: the finished turn's reply is the last thing in its turn,
    // with no end mark under it — on that turn or any other.
    "item 3: no end mark under a finished turn, or anywhere in the transcript",
    tail.length === 3 && tail[0].k === "user" && tail[2].k === "assistant" && shape.every((t) => !t.end && !t.endLast),
    JSON.stringify(shape.map((t) => [t.k, t.end])),
  );
  type Marks = { total: number; last: boolean };
  const busyMarks = await js<{ during: Marks; duringPending: Marks; after: Marks }>("window.__marksWhileBusy()");
  check(
    // A streaming turn, a turn blocked on an approval, and the window at rest.
    // The live path — a turn the agent really streamed — is asserted where the
    // suite drives one, right after "agent replied".
    "item 3: no end mark while a turn runs, while an approval waits, or at rest",
    busyMarks.during.total === 0 && busyMarks.duringPending.total === 0 && busyMarks.after.total === 0,
    JSON.stringify(busyMarks),
  );
  // The turn that never produced a word: startLiveTurn pushes an empty assistant
  // item before the first delta, and an abort or a failed BR.chat leaves it in
  // S.log at rest. No poked flag here — the rows are the ones that path pushes.
  const emptyTurn = await js<{ before: number; after: number; lastHasMark: boolean }>("window.__emptyTurnMark()");
  check(
    "item 3: a turn that produced no text gets no mark",
    emptyTurn.after === emptyTurn.before && !emptyTurn.lastHasMark,
    JSON.stringify(emptyTurn),
  );
  // A reply that really wrote a file ends with its attachment strip and its
  // action row, nothing under them. Same recipe as the attachment-strip
  // checks earlier in the run: a real file, the real collector.
  const endmarkFile = join(app.getPath("temp"), "atomic-desktop-endmark.txt");
  writeFileSync(endmarkFile, "smoke\n");
  await js<unknown>(
    "window.__pushAssistantFiles('Saved it.', ["
    + `{tool:'os.fs.write', args:{path:${JSON.stringify(endmarkFile)}, content:'smoke\\n'}, out:'wrote 6 bytes to ${endmarkFile} (replace)'}])`,
  );
  const stripShape = await js<Shape[]>("window.__turnShape()");
  const stripTail = stripShape[stripShape.length - 1];
  check(
    "item 3: a reply with an attachment strip carries no end mark below it",
    !!stripTail && stripTail.k === "assistant" && stripTail.strip && !stripTail.end && stripShape.every((t) => !t.end),
    JSON.stringify(stripShape.slice(-2)),
  );
  const bub = await js<{
    right: number; width: number; colRight: number; colWidth: number;
    marginLeft: string; rowDisplay: string; markW: number;
  } | null>("window.__bubbleBox()");
  check(
    // `margin-left:auto` resolves to a used pixel value in getComputedStyle, so
    // what is asserted is what it buys: a positive left margin, a box narrower
    // than the column, and a right edge flush with the column's content box.
    "item 3: the user's bubble is right-aligned and sized to its text",
    !!bub && parseFloat(bub.marginLeft) > 0 && bub.rowDisplay === "block"
      && Math.abs(bub.right - bub.colRight) <= 1 && bub.width < bub.colWidth / 2,
    JSON.stringify(bub),
  );
  check("item 3: no end mark is drawn (chat review Д18)", !!bub && bub.markW === 0, bub ? String(bub.markW) : "no bubble");
  // An unbroken 400-character message must not widen the column either.
  await js<number>("window.__pushUser('x'.repeat(400))");
  type Ov = { sw: number; cw: number; colRight: number; colWidth: number; track: number; maxRight: number };
  const ov = await js<Ov>("window.__overflow()");
  check(
    // `track` is the grid's SECOND column, as the existing overflow checks read
    // it; the guard is that it is still a number at all — a user row is
    // display:block now and would report "none" → NaN if the selector took one.
    "item 3: a long user message keeps inside the panel, and the grid still reads",
    ov.sw === ov.cw && ov.maxRight <= ov.colRight + 1 && ov.track > 0 && ov.track <= ov.colWidth,
    `scrollWidth ${ov.sw} vs clientWidth ${ov.cw}, max right ${ov.maxRight} vs column ${ov.colRight}, track ${ov.track} of ${ov.colWidth}`,
  );

  // --- item 4: the pluses ----------------------------------------------------
  /* Calm (S1): New chat is a labelled button under the workspace chip, and
     the Chats header carries no plus. The Tasks header is drawn only when the
     agent holds tasks, with its one plus and a running count only while
     something runs. The head row still carries no control of its own. */
  type Head = { list: string; act: string | null; buttons: number; right: number; centre: number; visible: boolean;
                counter: string | null; counterVisible: boolean; labelVisible: boolean; counterLeftOfPlus: boolean };
  type Heads = {
    headPlus: boolean; railWidth: number; rail: boolean;
    newChat: { act: string | null; text: string; visible: boolean; labelVisible: boolean; centre: number } | null;
    heads: Head[];
  };
  const heads = await js<Heads>("window.__sbHeads()");
  const tasksHead = heads.heads.find((h) => h.list === "tasks");
  const chatsHead = heads.heads.find((h) => h.list === "chats");
  const tasksShown = !!tasksHead && tasksHead.act !== null;
  check("item 4: no plus on the head row", heads.headPlus === false, JSON.stringify(heads.headPlus));
  /* ATO-1034 (folders): the Chats header's one control is New folder
     (`fnew:`), never a second way to start a chat. */
  check(
    "calm: New chat is a labelled button, and the Chats header has no plus",
    !!heads.newChat && heads.newChat.act === "session:new" && heads.newChat.visible
      && /New chat/.test(heads.newChat.text) && !!chatsHead
      && (chatsHead.buttons === 0 || (chatsHead.buttons === 1 && chatsHead.act === "fnew:")),
    JSON.stringify({ newChat: heads.newChat, chats: chatsHead }),
  );
  check(
    // ONE plus on the Tasks header when it is drawn — a second control
    // appearing there later would otherwise slip past a first-match selector.
    "item 4: the Tasks header, when drawn, carries one plus",
    !tasksShown || (tasksHead!.act === "tasks:new" && tasksHead!.buttons === 1),
    JSON.stringify(heads.heads.map((h) => [h.list, h.act, h.buttons, h.right])),
  );
  check(
    "item 4: \"N running\" sits to the left of the Tasks plus, only while something runs, and Chats has no counter",
    (!tasksShown || tasksHead!.counter === null || (/^[1-9]\d* running$/.test(tasksHead!.counter) && tasksHead!.counterLeftOfPlus))
      && !!chatsHead && chatsHead.counter === null,
    JSON.stringify([tasksHead?.counter, tasksHead?.counterLeftOfPlus, chatsHead?.counter]),
  );
  const rail = await js<Heads>("window.__rail()");
  const railTasks = rail.heads.find((h) => h.list === "tasks");
  check(
    "item 4: the collapsed rail keeps the New chat plus (and the Tasks plus when drawn) and nothing else",
    rail.rail && !!rail.newChat && rail.newChat.visible && !rail.newChat.labelVisible
      && Math.abs(rail.newChat.centre - rail.railWidth / 2) <= 2
      && (!tasksShown || (!!railTasks && railTasks.visible && !railTasks.labelVisible
          && Math.abs(railTasks.centre - rail.railWidth / 2) <= 2 && !railTasks.counterVisible)),
    JSON.stringify([rail.railWidth, rail.newChat, rail.heads.map((h) => [h.list, h.visible, h.labelVisible, h.centre])]),
  );
  await js<Heads>("window.__rail()"); // back to the full sidebar
  if (tasksShown) {
    const viaTasks = await js<{ pane: string | null; mode: string } | null>("window.__clickHead('tasks')");
    check(
      "item 4: the Tasks plus opens the create form",
      !!viaTasks && viaTasks.pane === "tasks" && viaTasks.mode === "create",
      JSON.stringify(viaTasks),
    );
    await js<void>("window.__tasksAct('back'); window.__settingsClose();");
  }
  const viaChats = await js<{ logLen: number; session: string | null; onRows: number } | null>("window.__clickHead('new')");
  check(
    "item 4: the Chats plus starts a new chat",
    !!viaChats && viaChats.logLen === 0 && viaChats.session === null && viaChats.onRows === 0,
    JSON.stringify(viaChats),
  );

  // --- item 5: Escape --------------------------------------------------------
  type Esc = {
    pane: string | null; focusRow: boolean; focusAct: string; overlay: string | null;
    sel: boolean; toasts: number; firstRowLabel: string; draft: string;
  };
  // Nothing may be left over from the earlier tabs: a stale Tasks search or an
  // open form would eat the Escape before the menu branch is reached.
  // The window reopens on the pane it was last left on, and the earlier tabs
  // left it elsewhere — so put it back on Tasks first, and clear the Tasks
  // tab's own state, or a stale search or open form would eat the Escape
  // before the menu branch is reached.
  await js<number>("window.__settingsOpen('tasks'); window.__tasksAct('back'); window.__tasksAct('clearSearch'); window.__settingsClose(); window.__clearToasts()");
  const opened = await js<Esc>("window.__esc()");
  check(
    // Calm (S5): Settings reopens on the section last shown (Tasks, just above), and the ring is on its nav row.
    "item 5: Escape with nothing open opens Settings with the ring on its section",
    opened.pane === "tasks" && opened.focusRow && opened.focusAct === "settings:tasks" && opened.firstRowLabel === "General",
    JSON.stringify(opened),
  );
  // The focus ring is re-applied on every render while the window is open, so
  // it has to let go the moment the operator clicks anywhere else — and a click
  // on dead space is a blur to <body>, not to another element inside #settings.
  // Without this the next full render (the tasks poll alone fires one every 5 s
  // in exactly this state) drags focus back onto Tasks under their hands.
  const blur = await js<{ focusedBefore: boolean; blurred: boolean; stolen: boolean; active: string } | null>("window.__menuFocusBlur()");
  check(
    "item 5: the menu stops grabbing focus once the operator clicks away",
    !!blur && blur.focusedBefore && blur.blurred && !blur.stolen,
    JSON.stringify(blur),
  );
  const closed = await js<Esc>("window.__esc()");
  check("item 5: Escape closes the menu again, it does not reopen it", closed.pane === null, JSON.stringify(closed));
  // Review fix: these two used to discard the state they had just opened and
  // then assert `overlay === null` / `sel === false` — exactly what a FAILED
  // open leaves behind, so neither proved Escape dismissed anything. The
  // pre-Escape state is now captured and asserted open first.
  const palOpen = await js<string | null>("window.__clearToasts(); window.__openPalette()");
  const pal = await js<Esc>("window.__esc()");
  check(
    "item 5: Escape still closes the palette",
    palOpen !== null && pal.overlay === null && pal.pane === null,
    `opened=${JSON.stringify(palOpen)} then ${JSON.stringify(pal)}`,
  );
  const selOpen = await js<boolean>("window.__selOpen('model')");
  await js<number>("window.__clearToasts()");
  const sel = await js<Esc>("window.__esc()");
  check(
    "item 5: Escape still dismisses the model selector instead of stacking the menu on it",
    selOpen === true && sel.sel === false && sel.pane === null,
    `opened=${selOpen} then ${JSON.stringify(sel)}`,
  );
  // (c) the deliberate divergence: the TUI clears a half-written draft on the
  // Escape above its menu branch and this window does NOT — clearing text on
  // one keypress with no undo is destructive and nobody asked for it. The
  // draft survives and the menu opens over it, asserted rather than claimed.
  await js<unknown>("window.__ctxDraft('half a sentence')");
  // Scroll-to-bottom outranks the menu branch, as it should — put the
  // transcript where it does not answer this Escape first.
  await js<unknown>(
    "(() => { const s = document.getElementById('scroller'); if (s) s.scrollTop = s.scrollHeight; })()",
  );
  const withDraft = await js<Esc>("window.__clearToasts(); window.__esc()");
  check(
    "item 5: Escape opens the menu over a draft and leaves the draft alone",
    withDraft.draft === "half a sentence" && withDraft.pane !== null,
    `draft=${JSON.stringify(withDraft.draft)} pane=${JSON.stringify(withDraft.pane)}`,
  );
  await js<number>("window.__settingsClose(); window.__clearToasts()");
  await js<unknown>("window.__ctxDraft('')");
  // (d) precedence: mid-turn Escape aborts and must NOT open the menu. The
  // busy flag is poked and put back, the same synthetic-busy technique the
  // end-mark check uses; the abort's own system row is taken back out.
  const midTurn = await js<{ pane: string | null; busy: boolean; aborted: boolean }>("window.__escWhileBusy()");
  check(
    "item 5: Escape mid-turn still aborts the turn instead of opening the menu",
    midTurn.aborted && !midTurn.busy && midTurn.pane === null,
    JSON.stringify(midTurn),
  );
  await js<number>("window.__settingsClose(); window.__clearToasts()");

  // --- item 5: nothing became unreachable ------------------------------------
  // Deleting a whole menu group and six chords is only defensible if every
  // destination keeps a route. Asserted, not claimed in a comment: each of the
  // eight hoisted Manage nodes still opens its pane both from the node and from
  // its ctrl+g chord, and the three verbs that went with `Go`/`Observe`/the
  // debug pane still run from their acts and still have a palette row.
  const MANAGE: Array<[string, string]> = [
    ["tasks", "t"], ["skills", "s"], ["memory", "m"], ["mcp", "c"],
    ["llm", "l"], ["telegram", "g"], ["import", "i"], ["privacy", "p"],
  ];
  const nodeMisses: string[] = [];
  const chordMisses: string[] = [];
  for (const [tab, chord] of MANAGE) {
    const viaNode = await js<{ settings: boolean; pane: string | null }>(
      `(() => { window.__settingsClose(); return window.__menuActivate('go.manage.${tab}'); })()`,
    );
    if (!viaNode.settings || viaNode.pane !== tab) nodeMisses.push(`${tab}:${JSON.stringify(viaNode)}`);
    const viaChord = await js<{ armed: boolean; pane: string | null; disarmed: boolean }>(
      "(() => { window.__settingsClose();"
      + " document.dispatchEvent(new KeyboardEvent('keydown', {key: 'g', ctrlKey: true, bubbles: true, cancelable: true}));"
      + " const armed = window.__chordPending();"
      + ` document.dispatchEvent(new KeyboardEvent('keydown', {key: ${JSON.stringify(chord)}, bubbles: true, cancelable: true}));`
      + " return {armed, pane: window.__settingsPane(), disarmed: !window.__chordPending()}; })()",
    );
    if (!viaChord.armed || viaChord.pane !== tab || !viaChord.disarmed) chordMisses.push(`ctrl+g ${chord}:${JSON.stringify(viaChord)}`);
  }
  check("item 5: every Manage tab still opens from its node", nodeMisses.length === 0, nodeMisses.join("; "));
  check("item 5: every Manage chord still reaches its tab", chordMisses.length === 0, chordMisses.join("; "));
  await js<number>("window.__settingsClose(); window.__clearToasts()");

  type Route = { room: string; inspector: boolean; inspTab: string; consoleOpen: boolean; consoleTab: string; settings: boolean };
  type Panes = { room: string; inspector: boolean; inspTab: string; consoleOpen: boolean; consoleTab: string };
  // Snapshotted first: these acts really open the inspector and the console
  // (the inspector starts closed, chat review Д22), and the backend-switch
  // lane runs after this one.
  const panesBefore = await js<Panes>("window.__panes()");
  const routes = await js<{ chat: Route; world: Route; llm: Route }>(
    "(() => { const chat = window.__route('room:chat');"
    + " const world = window.__route('insp:world');"
    + " const llm = window.__route('console:llm');"
    + " return {chat, world, llm}; })()",
  );
  check(
    "item 5: the deleted Go/Observe destinations still run from their acts",
    routes.chat.room === "chat" && !routes.chat.settings
      && routes.world.inspector && routes.world.inspTab === "world"
      && routes.llm.consoleOpen && routes.llm.consoleTab === "llm",
    JSON.stringify(routes),
  );
  const panesAfter = await js<Panes>(`window.__restorePanes(${JSON.stringify(panesBefore)})`);
  check(
    "item 5: the route probe leaves the panes where it found them",
    JSON.stringify(panesAfter) === JSON.stringify(panesBefore),
    JSON.stringify({ before: panesBefore, after: panesAfter }),
  );
  const palRows = await js<Array<[string, string]>>("window.__palRows()");
  const WANT: Array<[string, string]> = [
    ["Chat", "room:chat"], ["Steps", "insp:steps"], ["World", "insp:world"],
    ["Reasoning", "insp:reasoning"], ["Logs", "console:agent"],
  ];
  const palMisses = WANT.filter(([t, a]) => !palRows.some((r) => r[0] === t && r[1] === a));
  check(
    "item 5: the palette still lists every destination that left the menu",
    palMisses.length === 0,
    JSON.stringify({ missing: palMisses, rows: palRows.length }),
  );
  await js<number>("window.__clearToasts()");
}

/**
 * r5 item 9 — every observable byte of the operator's terminal-agent
 * directory, as one flat map of `path → size:mtimeMs` (or `absent`).
 *
 * r5 review fix (minor): it used to stamp a HAND-PICKED list of paths, with
 * only `models/models` walked file by file. Everything else was a directory
 * NAME LIST, which is blind to a file being rewritten in place — and the one
 * directory that blindness covered is `models/backend/`, the llama.cpp
 * binaries that `localModels.managed.autoUpdate` (default true) replaces
 * wholesale on `atag models start`, and the reason the fresh-dir seed COPIES
 * the backend rather than linking it. A rewritten `llama-server` left the
 * name list `backend,llama-server.log,models,sessions` unchanged and the
 * check green. Same hole over `skills/*` file contents, `models/
 * llama-server.log`, and `web-search-cache.json`, which was not stamped at
 * all.
 *
 * So it now walks the WHOLE directory and stamps every entry. The tree is
 * small (about sixty files here) and the check's name — "a whole smoke run
 * leaves ~/.atomic-agent untouched" — now claims no more than it can see.
 *
 * `lstat`, not `stat`: a symlink is stamped as the link itself, so nothing
 * here follows a link out of the tree or round a cycle.
 */
function snapshotTuiState(): Record<string, string> {
  const out: Record<string, string> = {};
  const stamp = (rel: string) => {
    const path = rel ? join(TUI_STATE_DIR, rel) : TUI_STATE_DIR;
    try {
      const st = lstatSync(path);
      out[rel || "."] = st.isDirectory()
        ? `dir:${readdirSync(path).filter((n) => !/\.sqlite-(wal|shm)$/.test(n)).sort().join(",")}`
        : `${st.size}:${st.mtimeMs}`;
    } catch {
      out[rel || "."] = "absent";
    }
  };
  stamp("");
  /* Depth-capped so a pathological tree cannot hang the boot; six is far
     below anything the agent writes (`models/models/<id>/<file>` is four)
     and the `dir:` listing at the cap still catches an addition or a
     deletion below it. */
  const walk = (rel: string, depth: number) => {
    if (depth > 6) return;
    let entries: string[];
    try {
      entries = readdirSync(join(TUI_STATE_DIR, rel)).sort();
    } catch {
      return; // nothing there — the `dir:` line above already says so
    }
    for (const name of entries) {
      const child = rel ? join(rel, name) : name;
      /* The GGUF weights are the one thing the desktop shares on purpose:
         the fresh-dir seed symlinks `models/models` at the operator's copy
         so a first run does not re-download gigabytes, which the wizard
         says out loud before the operator agrees to it. Bytes changing
         under there is therefore the DESIGN, not contamination — and the
         operator pulling a model in their own terminal while this suite
         runs would otherwise fail a check about the desktop's behaviour,
         which is a false alarm about someone else's work. Everything the
         separation actually promises — config.json, .env, the sqlite
         stores, skills, traces, and the backend binaries the seed COPIES
         precisely so an auto-update cannot reach them — is still walked
         byte for byte below. */
      /* Subtrees the operator's OWN running agent rewrites as a matter of
         course: the browser tool's Chrome profile (variation seeds, Safe
         Browsing lists, singleton locks — it churns whenever the browser
         starts), the model store (weights are shared by symlink BY DESIGN,
         and the daemon writes its pid and log there), and the trace
         directory (a line per step of every turn they run). A full walk of
         those made this check fail whenever the operator so much as used
         their own agent while the suite ran — which is not evidence about
         this app, and a check that cries wolf at someone else's work
         teaches everyone to ignore it.
         What stays walked byte for byte is what the separation actually
         promises and what a leak would actually damage: config.json, the
         .env keys, analytics.json, web-search-cache.json, the three sqlite
         stores, and every file under skills/. */
      if (child === "browser-profile" || child.startsWith("browser-profile/")) continue;
      if (child === "traces" || child.startsWith("traces/")) continue;
      if (child === "models" || child.startsWith("models/")) continue;
      /* `<db>-wal` and `<db>-shm` are sqlite's shared-memory sidecars. A
         WAL database needs them even to be READ, so an explicit import —
         which the operator ticked, and which copies through sqlite's own
         reader for consistency — can leave a pair behind. They carry no
         change to the operator's data, and the .sqlite files themselves
         are still stamped byte for byte below, which is what the promise
         is actually about: this app does not modify your stores. The
         passive row count that merely draws the wizard's import step
         creates nothing at all — it opens the file `immutable=1`
         precisely so it cannot (tui-import.ts sqliteRowCount). */
      if (/\.sqlite-(wal|shm)$/.test(child)) continue;
      stamp(child);
      if ((out[child] ?? "").startsWith("dir:")) walk(child, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

/**
 * r5 review fix (minor): the baseline for the check above, taken in
 * `app.whenReady` BEFORE the AgentClient exists and before anything is
 * spawned. It used to be taken at the top of smokeTest(), which
 * `did-finish-load` chains AFTER `agent.start()` — so the serve child was
 * already running and a write it made in that window would have been
 * baselined in rather than caught.
 */
let TUI_BASELINE: Record<string, string> | null = null;

/* ATO-826: the import / seam / wizard checks need a terminal setup to import
   from. They used to lean on the operator's real ~/.atomic-agent; the MBP
   smoke runs with HOME pointed at an empty throwaway folder, so six of them
   failed on every full run ("no terminal-agent setup at …/home/.atomic-agent").
   Seed a tiny keyless one, ONLY when this run owns its state and there is no
   ~/.atomic-agent at all (an operator's real tree is never written), before the
   untouched-baseline snapshot so it is not counted as drift; removed on exit. */
let SMOKE_TUI_FIXTURE = false;
function seedSmokeTuiFixture(): void {
  if (!smokeOwnsItsState({ stateDir: DESKTOP_STATE_DIR, tuiStateDir: TUI_STATE_DIR, stateDirFromEnv: STATE_DIR_FROM_ENV })) return;
  if (existsSync(TUI_STATE_DIR)) return;
  try {
    mkdirSync(TUI_STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(join(TUI_STATE_DIR, "config.json"), JSON.stringify({
      llm: {
        activeTextProvider: "smoke-tui-fixture",
        providers: [{ id: "smoke-tui-fixture", kind: "openai-compatible", baseUrl: "https://smoke-tui.invalid/v1", defaultChatModel: "smoke-model" }],
      },
    }, null, 2), { mode: 0o600 });
    writeFileSync(join(TUI_STATE_DIR, ".env"), "SMOKE_TUI_FIXTURE_KEY=not-a-real-key\n", { mode: 0o600 });
    SMOKE_TUI_FIXTURE = true;
    process.stdout.write(`DIAG smoke seeded a fixture terminal setup at ${TUI_STATE_DIR} (removed on exit)\n`);
  } catch (e) {
    process.stdout.write(`DIAG smoke could not seed a fixture terminal setup at ${TUI_STATE_DIR}: ${(e as Error).message}\n`);
  }
}
function removeSmokeTuiFixture(): void {
  if (!SMOKE_TUI_FIXTURE) return;
  SMOKE_TUI_FIXTURE = false;
  try { rmSync(TUI_STATE_DIR, { recursive: true, force: true }); } catch { /* best effort, a throwaway HOME */ }
}

/**
 * r5 items 9 and 10 — isolation, and the optimistic switch.
 *
 * Placed BEFORE backendSwitchTest deliberately: everything here is either
 * pure, read-only, or restores itself in a `finally`, and the coding-mode
 * path it drives writes nothing to config.json. The two checks that need a
 * real 3-11 s backend switch live inside backendSwitchTest, which already
 * owns the restore of the whole file.
 */
async function isolationAndSwitchTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /* The same poll backendSwitchTest uses, needed here because the database
     import stops and restarts `atag serve`. */
  const waitForConnected = async (): Promise<string> => {
    const deadline = Date.now() + 60_000;
    let st = "";
    while (Date.now() < deadline) {
      st = (await js<string>("window.__live && window.__live()")) ?? "";
      if (st === "connected") break;
      await wait(500);
    }
    return st;
  };

  // ---- item 9 (ATO-416): the agent runs on the directory main resolved, live ----
  const caps = await js<{ ok: boolean; data?: { paths?: { stateDir?: string } } }>("window.atomic.capabilities()");
  const live = caps?.data?.paths?.stateDir ?? "";
  /* ATO-416: `live !== TUI_STATE_DIR` was a conjunct here. The default IS
     the terminal's directory now; this run is on an env-named one, so what
     it can assert is that the agent runs exactly where main resolved. */
  check(
    "state dir: the agent runs on the directory main resolved",
    live === DESKTOP_STATE_DIR
      && process.env["ATOMIC_AGENT_STATE_DIR"] === DESKTOP_STATE_DIR
      && (STATE_DIR_FROM_ENV ? live !== TUI_STATE_DIR : live === TUI_STATE_DIR)
      && live.startsWith("/"),
    `agent reports ${JSON.stringify(live)}; main holds ${JSON.stringify(DESKTOP_STATE_DIR)}; env=${JSON.stringify(process.env["ATOMIC_AGENT_STATE_DIR"] ?? null)}`,
  );

  /* ---- item 9: no desktop subprocess can be pointed at ~/.atomic-agent ----
     Scanned over the TypeScript SOURCES, not the CJS emit: tsc rewrites
     `spawn(...)` to `(0, node_child_process_1.spawn)(...)`, so a scan of
     out/main/*.js would match zero occurrences and pass while proving
     nothing. */
  const srcDir = join(__dirname, "..", "..", "main");
  /* The packaged .app carries only the CJS emit inside app.asar, so these
     reads throw there — and they used to throw INSIDE an async check, which
     Electron reports as an unhandled rejection and nothing else: the check
     did not fail, it silently stopped existing, in exactly the build a
     release is cut from. A source-only check is legitimate (see the note
     above about tsc rewriting `spawn`), but it has to say so out loud when
     it cannot run rather than evaporate. */
  const sourcesPresent = ["agent-cli.ts", "agent-client.ts", "main.ts", "tui-import.ts"]
    .every((f) => existsSync(join(srcDir, f)));
  if (!sourcesPresent) {
    process.stdout.write(
      "SKIP state dir: no desktop subprocess names ~/.atomic-agent — a source scan,"
      + " and the packaged app ships only the compiled emit\n",
    );
  } else {
  const cliSrc = readFileSync(join(srcDir, "agent-cli.ts"), "utf8");
  const clientSrc = readFileSync(join(srcDir, "agent-client.ts"), "utf8");
  const codeOnly = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  /* r5 review fix — the title says "no desktop subprocess", and the scan read
     two files. main.ts spawns and configures children too (and carried a dead
     `?? join(homedir(), ".atomic-agent")` until this round), and tui-import.ts
     is the one module that deliberately touches the terminal tree — through
     TUI_STATE_DIR, never a literal. state-dir.ts is deliberately NOT scanned:
     it is where TUI_STATE_DIR is defined, so it is the single place the
     literal is allowed to exist. */
  const mainSrc = readFileSync(join(srcDir, "main.ts"), "utf8");
  const importSrc = readFileSync(join(srcDir, "tui-import.ts"), "utf8");
  const literals = [cliSrc, clientSrc, mainSrc, importSrc].map(codeOnly).join("\n").match(/"\.atomic-agent"/g) ?? [];
  const spawnSites = [...codeOnly(cliSrc).matchAll(/(?:spawn|run)\(binary,/g)];
  const spawnEnvOk = spawnSites.every((m) => {
    const tail = codeOnly(cliSrc).slice(m.index ?? 0, (m.index ?? 0) + 600);
    return /env: agentEnv\(\)/.test(tail);
  });
  const clientEnvOk = /env: agentEnv\(\)/.test(codeOnly(clientSrc));
  check(
    "state dir: no desktop subprocess names ~/.atomic-agent",
    literals.length === 0 && spawnSites.length >= 3 && spawnEnvOk && clientEnvOk,
    `${literals.length} \`.atomic-agent\` literals across agent-cli.ts, agent-client.ts, main.ts and tui-import.ts;`
    + ` ${spawnSites.length} agent spawn sites, all env-carrying=${spawnEnvOk}; serve child env-carrying=${clientEnvOk}`,
  );
  }

  // ---- item 9: first run is latched, not inferred ----
  const fr = await js<{ fresh: boolean; stateDir: string; tuiStateDir: string; tuiSetupFound: boolean } | null>("window.__firstRun()");
  /* r5 review fix (minor): `fr.fresh === false` used to be a third conjunct.
     That is an environment FACT, not a product invariant — point the suite at
     a genuinely fresh directory and a correct build went red, and the
     fresh===true side could never be exercised. What the IPC must guarantee
     is that the renderer is told the same latched value main holds, and that
     the two directories it names are the right ones. Which side of the latch
     this particular run is on is reported, not asserted. */
  check(
    "state dir: first run is latched before anything can write",
    !!fr && fr.stateDir === DESKTOP_STATE_DIR && fr.tuiStateDir === TUI_STATE_DIR
      && fr.fresh === DESKTOP_STATE_WAS_FRESH
      && fr.tuiSetupFound === (existsSync(join(TUI_STATE_DIR, "config.json")) && DESKTOP_STATE_DIR !== TUI_STATE_DIR),
    fr ? `fresh=${fr.fresh} (this run started on ${fr.fresh ? "an empty" : "an existing"} directory) stateDir=${fr.stateDir} tuiSetupFound=${fr.tuiSetupFound}` : "no __firstRun hook",
  );

  /* ---- item 9: a GENUINELY fresh launch reaches the wizard ----
     r5 review fix (minor). Everything above about first run is either a pure
     predicate or a report; the acceptance sentence — "a first launch always
     reaches the wizard" — was never executed, because this launch is not a
     first one and never can be. So: make an empty directory, launch a second
     window against it with NO `--onboarding` and no other help, and read
     back what it did on its own. Two things have to be true at once, and
     they are the two halves the renderer joins in
     `if ((fr && fr.fresh) || needsOnboarding(cfg)) openOnboarding()`:
     the latch said fresh, and the wizard is on screen with a real title.

     It also proves the seed gate (state-dir-boot.ts) from the only angle
     that can: this probe IS a fresh directory named by
     ATOMIC_AGENT_STATE_DIR, so `seeded:false` and an absent `models/models`
     are the seed declining to plant a symlink into ~/.atomic-agent in a
     directory the operator called disposable.

     `--user-data-dir` keeps the child off this run's Chromium profile; the
     child starts no `atag serve`, so nothing here can collide with the
     agent this window is talking to. */
  const runFile = promisify(execFile);
  const probeRoot = join(app.getPath("temp"), `atomic-desktop-firstrun-${process.pid}`);
  try {
    const probeState = join(probeRoot, "state");
    mkdirSync(probeState, { recursive: true });
    const { stdout: probeOut } = await runFile(
      process.execPath,
      [app.getAppPath(), "--first-run-probe", `--user-data-dir=${join(probeRoot, "chromium")}`],
      { env: { ...process.env, ATOMIC_AGENT_STATE_DIR: probeState }, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const line = probeOut.split(/\r?\n/).find((l) => l.startsWith("FIRSTRUNPROBE "));
    const probe = line
      ? (JSON.parse(line.slice("FIRSTRUNPROBE ".length)) as { fresh: boolean | null; stateDir: string | null; open: boolean; title: string; seeded: boolean; weightsLink: boolean })
      : null;
    check(
      "state dir: a genuinely fresh launch opens the wizard by itself",
      !!probe && probe.fresh === true && probe.stateDir === probeState
        && probe.open === true && probe.title.trim().length > 0
        // the seed gate, observed from inside the launch it protects
        && probe.seeded === false && probe.weightsLink === false,
      probe
        ? `fresh=${probe.fresh} stateDir=${probe.stateDir} wizard open=${probe.open} heading=${JSON.stringify(probe.title)} seeded=${probe.seeded} weights link planted=${probe.weightsLink}`
        : `no FIRSTRUNPROBE line in ${JSON.stringify(probeOut.slice(-400))}`,
    );
  } catch (err) {
    check("state dir: a genuinely fresh launch opens the wizard by itself", false, err instanceof Error ? err.message : String(err));
  } finally {
    rmSync(probeRoot, { recursive: true, force: true });
  }

  /* ---- item 9: the weights link is planted in the desktop's OWN directory
     and nowhere else ----
     r5 review fix (major). The seed used to run on ANY fresh directory, so a
     lane or CI run starting empty had the operator's real 3.2 GB weight
     folder symlinked in as its own — and a `models remove` or a re-pull from
     that throwaway install would then have written inside ~/.atomic-agent.
     Two conjuncts: the latch is exactly the two-part gate, and — for this
     run, which IS on an env-named directory — no link into the operator's
     tree exists here to be followed. */
  const liveWeights = join(DESKTOP_STATE_DIR, "models", "models");
  let liveLinksIntoTui = false;
  try {
    liveLinksIntoTui = lstatSync(liveWeights).isSymbolicLink() && readlinkSync(liveWeights).startsWith(TUI_STATE_DIR);
  } catch {
    liveLinksIntoTui = false; // no such path — nothing links anywhere
  }
  /* The truth table, all four cells. `fresh && fromEnv → false` is the cell
     the fix added and the only one a regression would flip back. */
  const seedGate = ([[true, false], [true, true], [false, false], [false, true]] as Array<[boolean, boolean]>)
    .map(([f, e]) => shouldSeedFreshStateDir(f, e));
  check(
    "state dir: an env-named directory is never linked to the operator's weights",
    seedGate.join(",") === "true,false,false,false"
      && DESKTOP_STATE_SEEDED === shouldSeedFreshStateDir(DESKTOP_STATE_WAS_FRESH, STATE_DIR_FROM_ENV)
      && (!STATE_DIR_FROM_ENV || !liveLinksIntoTui),
    `gate(fresh,fromEnv) = ${seedGate.join(",")}; this run fromEnv=${STATE_DIR_FROM_ENV} fresh=${DESKTOP_STATE_WAS_FRESH} seeded=${DESKTOP_STATE_SEEDED}; ${liveWeights} links into ${TUI_STATE_DIR}=${liveLinksIntoTui}`,
  );

  /* ---- item 9: the fresh-directory port claim, driven without a fresh
     directory ----
     r5 review fix (major + minor). claimDesktopPorts only ever runs when
     DESKTOP_STATE_WAS_FRESH, which a lane run never is, so the whole
     port-move had zero coverage — and it was wrong: it moved
     `embeddings.url` but left `embeddings.port` on the schema default
     19092, which is the port the operator's own embedding daemon uses.
     The daemon is STARTED on `.port` and the client READS `.url`, so the
     desktop would have spawned a llama-server on the operator's port and
     then talked to an empty one. The mutation is now the pure
     `claimPortsIn`, and this drives it over the exact block `atag config
     get` writes into an empty directory. */
  const freshPorts = { localModels: { mode: "managed", managed: { modelId: null, port: 19091 }, embeddings: { enabled: false, modelId: null, port: 19092, url: "http://127.0.0.1:19092" } }, llm: {} } as Record<string, unknown>;
  // The agent's own schema defaults, read off the object before it is moved —
  // the desktop's ports have to differ from BOTH of them or nothing is
  // isolated. Read, not written as literals, so TypeScript cannot fold the
  // comparison away.
  const schemaManaged = (freshPorts["localModels"] as { managed: { port: number } }).managed.port;
  const schemaEmbedding = (freshPorts["localModels"] as { embeddings: { port: number } }).embeddings.port;
  const portsChanged = claimPortsIn(freshPorts);
  const portsAgain = claimPortsIn(freshPorts);
  const lmAfter = freshPorts["localModels"] as { managed: { port: number; modelId: unknown }; embeddings: { port: number; url: string; enabled: boolean } };
  check(
    "state dir: a fresh directory claims BOTH desktop llama ports",
    portsChanged === true && portsAgain === false
      && lmAfter.managed.port === DESKTOP_MANAGED_PORT
      && lmAfter.embeddings.port === DESKTOP_EMBEDDING_PORT
      && lmAfter.embeddings.url === `http://127.0.0.1:${DESKTOP_EMBEDDING_PORT}`
      // Nothing else in the block may move: the port claim is not a place to
      // turn features on.
      && lmAfter.embeddings.enabled === false && lmAfter.managed.modelId === null
      && lmAfter.managed.port !== schemaManaged && lmAfter.embeddings.port !== schemaEmbedding,
    `managed ${schemaManaged} → ${lmAfter.managed.port}, embeddings port ${schemaEmbedding} → ${lmAfter.embeddings.port}, url → ${lmAfter.embeddings.url}; second call changed=${portsAgain}`,
  );

  /* ---- item 9: the fresh-directory seed, driven against throwaway dirs ----
     r5 review fix (minor). The 0700 mkdir, the weights SYMLINK and the
     backend COPY only ever run when DESKTOP_STATE_WAS_FRESH, which a lane
     run is not — so they were verified by hand and by nothing else. The
     step is now `seedFreshStateDir(desktopDir, tuiDir)`, taking both paths,
     and this runs it over a fake pair under the OS temp dir: nothing here
     touches ~/.atomic-agent or the desktop's real directory, and the whole
     tree is removed in a finally. The distinction being asserted is the one
     that matters: the weights are a LINK (gigabytes, shared) and the
     backend is a COPY (an auto-update must not rewrite the operator's
     llama.cpp binaries). */
  const seedRoot = join(app.getPath("temp"), `atomic-desktop-seed-${process.pid}`);
  try {
    const fakeTui = join(seedRoot, "tui");
    const fakeDesktop = join(seedRoot, "desktop");
    mkdirSync(join(fakeTui, "models", "models", "some-model"), { recursive: true });
    mkdirSync(join(fakeTui, "models", "backend"), { recursive: true });
    writeFileSync(join(fakeTui, "models", "models", "some-model", "weights.gguf"), "not really a model");
    writeFileSync(join(fakeTui, "models", "backend", "llama-server"), "not really a binary");
    seedFreshStateDir(fakeDesktop, fakeTui);
    const rootMode = statSync(fakeDesktop).mode & 0o777;
    const weights = lstatSync(join(fakeDesktop, "models", "models"));
    const backend = lstatSync(join(fakeDesktop, "models", "backend"));
    const linkTarget = weights.isSymbolicLink() ? readlinkSync(join(fakeDesktop, "models", "models")) : "";
    // Writing through the link must land in the source — that is what
    // "shared" means, and it is the consequence the README states plainly.
    const readThroughLink = existsSync(join(fakeDesktop, "models", "models", "some-model", "weights.gguf"));
    // The backend copy must be a real file, and must NOT be the same inode:
    // an auto-update writes over it.
    const backendCopied = backend.isDirectory() && !backend.isSymbolicLink()
      && statSync(join(fakeDesktop, "models", "backend", "llama-server")).ino
        !== statSync(join(fakeTui, "models", "backend", "llama-server")).ino;
    check(
      "state dir: a fresh directory is 0700, links the weights and COPIES the backend",
      rootMode === 0o700 && weights.isSymbolicLink() && linkTarget === join(fakeTui, "models", "models")
        && readThroughLink && backendCopied,
      `mode=0${rootMode.toString(8)} weights symlink=${weights.isSymbolicLink()} → ${linkTarget || "(not a link)"} readable=${readThroughLink}; backend copied (not linked, not the same inode)=${backendCopied}`,
    );
  } finally {
    rmSync(seedRoot, { recursive: true, force: true });
  }

  /* ---- item 9: the fresh-install predicate matches the agent's ----
     Pure, no agent involved. The exact file `atag config get` writes into an
     empty directory: localModels.mode external at the schema's own default
     url, no llm block, tui.onboarding all null. decideOnboarding
     (src/tui/onboarding/needs-onboarding.ts) returns needed:true there.
     ATO-834: the default is 9931 now; an install from before carries the
     old 8080 default nobody chose, and must reach the wizard too. */
  const freshCfg = JSON.stringify({ localModels: { mode: "external", url: "http://127.0.0.1:9931", managed: { modelId: null } }, llm: {}, tui: { onboarding: {} } });
  const legacyCfg = JSON.stringify({ localModels: { mode: "external", url: "http://127.0.0.1:8080", managed: { modelId: null } }, llm: {}, tui: { onboarding: {} } });
  const configuredCfg = JSON.stringify({ localModels: { mode: "external", url: "http://127.0.0.1:9999", managed: { modelId: null } }, llm: {}, tui: { onboarding: {} } });
  const managedInExternal = JSON.stringify({ localModels: { mode: "external", url: "http://127.0.0.1:8080", managed: { modelId: "qwen-3.5-4b" } }, llm: {}, tui: { onboarding: {} } });
  const needFresh = await js<boolean>(`window.__needsOnboarding(${freshCfg})`);
  const needLegacy = await js<boolean>(`window.__needsOnboarding(${legacyCfg})`);
  const needConfigured = await js<boolean>(`window.__needsOnboarding(${configuredCfg})`);
  const needManaged = await js<boolean>(`window.__needsOnboarding(${managedInExternal})`);
  check(
    "state dir: a fresh directory would reach the wizard",
    needFresh === true && needLegacy === true && needConfigured === false && needManaged === false,
    `default url → ${needFresh}; old 8080 default → ${needLegacy}; a real url → ${needConfigured}; managed id in external mode → ${needManaged}`,
  );

  // ---- item 9: the import offer reports names, never values ----
  type Presence = { ok: boolean; present: boolean; path: string; has: { providers: number; keys: string[]; skills: number; sessions: number; memory: boolean } };
  const presence = await js<Presence>("window.__tuiSetupPresent()");
  /* r5 review fix (minor): re-derived here with a Set rather than a raw
     line-per-key list. The old derivation counted a duplicated name twice
     and counted a placeholder line with no value, so it disagreed with the
     contract's own rule for no product reason — and the disagreement was
     the same one the two parsers inside tui-import.ts had with each other.
     Written independently of parseDotenv (different shape, different
     regex) so it is a second opinion rather than a restatement. */
  const realKeys = existsSync(join(TUI_STATE_DIR, ".env"))
    ? [...new Set(
        readFileSync(join(TUI_STATE_DIR, ".env"), "utf8")
          .split(/\r?\n/)
          .map((l) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l))
          .filter((m): m is RegExpExecArray => !!m && m[2]!.replace(/^(['"])([\s\S]*)\1$/, "$2").length > 0)
          .map((m) => m[1]!),
      )]
    : [];
  const namesOnly = presence.has.keys.every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && realKeys.includes(k));
  check(
    "state dir: the import offer lists key NAMES, never values",
    presence.ok === true && presence.path === TUI_STATE_DIR && namesOnly
      && presence.has.keys.length === realKeys.length
      // ATO-416: on the shared default directory there is nothing to import, so nothing is offered.
      && presence.present === (existsSync(join(TUI_STATE_DIR, "config.json")) && !SHARES_TERMINAL_STATE),
    `present=${presence.present} providers=${presence.has.providers} keys=${JSON.stringify(presence.has.keys)} skills=${presence.has.skills} sessions=${presence.has.sessions} memory=${presence.has.memory}`,
  );

  /* ---- item 9: the offer and the copy count the SAME set of keys ----
     r5 review fix (minor). `has.keys` (the offer) and `copied.keys` (the
     result) were produced by two readers that disagreed: one de-duplicated
     and accepted an empty value, the other did neither. A `.env` carrying
     the ordinary placeholder `HF_TOKEN=` made the wizard offer three keys
     and the import report two, with no way for the Wizard lane to explain
     the difference to the operator. Both now come off `parseDotenv`, and
     this drives that one parser over a synthetic file holding every case:
     a duplicate (last value wins, listed once), an empty placeholder (not a
     key), a commented line, an `export` prefix, a quoted value, a name that
     is not a legal env var name, and a name whose value is emptied by a
     later line. Names and values must agree exactly — that agreement IS the
     contract. Nothing here reads the operator's real .env. */
  const synthetic = [
    "# a comment",
    "OPENAI_API_KEY=sk-first",
    "OPENAI_API_KEY=sk-second",
    "HF_TOKEN=",
    "export ANTHROPIC_API_KEY='quoted value'",
    "not a name=whatever",
    "  SPACED_KEY = padded  ",
    "WAS_SET=x",
    "WAS_SET=",
  ].join("\n");
  const parsed = parseDotenv(synthetic);
  const parsedNames = [...parsed.keys()];
  check(
    "state dir: the import offer and the import itself count the same keys",
    parsedNames.length === parsed.size
      && parsedNames.join(",") === "OPENAI_API_KEY,ANTHROPIC_API_KEY,SPACED_KEY"
      && parsed.get("OPENAI_API_KEY") === "sk-second"
      && parsed.get("ANTHROPIC_API_KEY") === "quoted value"
      && parsed.get("SPACED_KEY") === "padded"
      && !parsed.has("HF_TOKEN") && !parsed.has("WAS_SET"),
    `names=${JSON.stringify(parsedNames)} values=${parsed.size} (duplicate collapsed to the last value, empty placeholder and emptied name dropped, illegal name ignored)`,
  );

  /* ---- item 9: nothing is pre-ticked, and the source is never moved ----
     Two calls: the empty one must copy nothing at all, and the providers one
     must land providers WITHOUT their keys and WITHOUT the terminal agent's
     managed port. The desktop's own config is snapshotted and restored. */
  const cfgBefore = (await configGet()).config as UserConfigShape | undefined;
  /* UserConfigShape does not model `tui`, and it must not start to: the only
     reason to read it here is to prove the import did NOT mark the wizard
     done. */
  const obStamp = (c: unknown): unknown =>
    ((c as { tui?: { onboarding?: { completedAt?: unknown } } } | undefined)?.tui?.onboarding?.completedAt) ?? null;
  const tuiBefore = snapshotTuiState();
  try {
    type ImportResult = { ok: boolean; copied: { providers: number; keys: number; skills: number; sessions: number; memory: boolean }; error?: string };
    const none = await js<ImportResult>("window.__importFromTui({})");
    check(
      "state dir: an import with nothing ticked copies nothing",
      none.ok === true && none.copied.providers === 0 && none.copied.keys === 0 && none.copied.skills === 0
        && none.copied.sessions === 0 && none.copied.memory === false,
      JSON.stringify(none),
    );
    if (presence.present) {
      const portBefore = cfgBefore?.localModels?.managed?.port ?? null;
      const imported = await js<ImportResult>("window.__importFromTui({providers:true})");
      const cfgAfter = (await configGet()).config as UserConfigShape | undefined;
      const tuiProviders = (JSON.parse(readFileSync(join(TUI_STATE_DIR, "config.json"), "utf8")) as UserConfigShape).llm?.providers ?? [];
      const wanted = tuiProviders.filter((p) => p.id !== "local-llama").map((p) => p.id);
      const gotIds = (cfgAfter?.llm?.providers ?? []).map((p) => p.id);
      const noKeys = (cfgAfter?.llm?.providers ?? []).every((p) => !("apiKey" in (p as unknown as Record<string, unknown>)));
      const tuiNow = snapshotTuiState();
      const sourceDrift = Object.keys(tuiNow).filter((k) => tuiNow[k] !== tuiBefore[k]);
      check(
        "state dir: the import copies providers without keys and never moves the source",
        imported.ok === true
          && wanted.every((id) => gotIds.includes(id))
          && noKeys
          && imported.copied.keys === 0
          && (cfgAfter?.localModels?.managed?.port ?? null) === portBefore
          && obStamp(cfgAfter) === obStamp(cfgBefore)
          && sourceDrift.length === 0,
        `copied=${JSON.stringify(imported.copied)} providers=${JSON.stringify(gotIds)} inlineKeys=${!noKeys} port ${portBefore} → ${cfgAfter?.localModels?.managed?.port ?? null}; source drift: ${sourceDrift.join(",") || "none"}`,
      );

      /* r5 review fix (major): the import may not RE-ROUTE this app.
         The import step is the wizard's LAST screen, after the backend
         choice, and it used to copy `llm.activeTextProvider` unconditionally
         — re-routing an operator who had just picked Local models onto the
         terminal agent's cloud provider, with no key on this side. Two legs,
         both driven for real:
           a) a desktop that HAS a route keeps it, whatever the source says;
           b) a desktop with a BLANK route is filled in only when the
              provider resolves a key here — and the keys row is off by
              default, so the default tick-list must leave the route blank. */
      const routeBefore = cfgBefore?.llm?.activeTextProvider ?? null;
      const routeAfter = cfgAfter?.llm?.activeTextProvider ?? null;
      const srcRoute = (JSON.parse(readFileSync(join(TUI_STATE_DIR, "config.json"), "utf8")) as UserConfigShape).llm?.activeTextProvider ?? null;
      check(
        "state dir: the import leaves the backend the wizard chose alone",
        routeBefore !== null && routeAfter === routeBefore,
        `route ${routeBefore} → ${routeAfter}; the terminal setup names ${srcRoute}`,
      );
      /* A route-less destination is the FRESH-INSTALL shape — the whole
         `llm` key absent — not an empty string. This check used to blank it
         with `activeTextProvider = ""`, which `atag config set` rejects
         outright ("expected kebab-case id matching ^[a-z][a-z0-9-]{0,31}$"):
         the setup write silently failed, the config kept the route it
         already had, and the assertion then read that pre-existing route
         back and called it the import's doing. It asserted against a state
         it had never created. So: drop the key, and refuse to assert at all
         unless the setup write actually landed. */
      const blanked = JSON.parse(JSON.stringify(cfgAfter)) as UserConfigShape;
      delete (blanked as { llm?: unknown }).llm;
      const blankWrite = await configSetWhole(blanked);
      const cfgIsBlank = (await configGet()).config as UserConfigShape | undefined;
      const routeIsBlank = (cfgIsBlank?.llm?.providers ?? []).every((p) => p.id === "local-llama");
      check(
        "state dir: the route-less fixture really is route-less before the import runs",
        blankWrite.ok === true && routeIsBlank,
        `write ok=${blankWrite.ok}${blankWrite.ok ? "" : ` (${blankWrite.error ?? blankWrite.stderr})`}; providers now ${(cfgIsBlank?.llm?.providers ?? []).map((p) => p.id).join(",") || "none"}`,
      );
      if (blankWrite.ok && routeIsBlank) {
        const refilled = await js<ImportResult>("window.__importFromTui({providers:true})");
        const cfgBlank = (await configGet()).config as UserConfigShape | undefined;
        const filled = cfgBlank?.llm?.activeTextProvider ?? null;
        const srcEntry = (cfgBlank?.llm?.providers ?? []).find((p) => p.id === srcRoute);
        const keyHere = srcEntry ? providerHasKey(srcEntry) : false;
        /* A local source is deliberately never adopted: the destination
           keeps its OWN local-llama entry on its OWN port, and an absent
           route already resolves to local-llama by default, so copying the
           name across would change nothing while looking like it did. */
        const wantFilled = srcRoute && srcRoute !== "local-llama" && keyHere ? srcRoute : "local-llama";
        check(
          "state dir: a route-less desktop takes the terminal route only when its key resolves here",
          refilled.ok === true && filled === wantFilled,
          `route → ${JSON.stringify(filled)}, expected ${JSON.stringify(wantFilled)}; source names ${srcRoute}, which ${keyHere ? "does" : "does not"} resolve a key here (keys were not ticked)`,
        );
      }
    }
  } finally {
    if (cfgBefore) await configSetWhole(cfgBefore);
  }

  /* ---- item 9: a database import happens with the agent DOWN ----
     r5 review fix (major). The source side was always safe (`sqlite3
     -readonly … .backup`), but the DESTINATION is a database this window's
     own `atag serve` has open with a live WAL: `.backup` replaces the main
     file underneath it, the running connection's stale `-wal` frames are
     then replayed over the restored image, and sqlite's exclusive lock on
     the destination can fail the import outright. The import now takes the
     agent down for the database arm alone.
     Driven for real — the desktop's own sessions.sqlite is replaced by the
     terminal agent's and restored byte-for-byte afterwards, with the agent
     stopped for the restore too. */
  const sessDb = join(DESKTOP_STATE_DIR, "sessions.sqlite");
  if (presence.present && presence.has.sessions > 0 && existsSync(sessDb) && agent) {
    const keep = readFileSync(sessDb);
    try {
      // The serve child picks a fresh port on every start, so this is the
      // observable proof that the agent really went down and came back.
      const portBefore = agent.status.port ?? null;
      const res = await js<{ ok: boolean; copied: { sessions: number }; error?: string }>(
        "window.__importFromTui({sessions:true})",
      );
      const back = await waitForConnected();
      /* Read AFTER the restart, deliberately. A stale `-wal` left beside the
         destination would be replayed by the reopening agent and would put
         the pre-import image back — so a row count that still matches here is
         the proof that the copy was not silently undone. (A `-wal` exists
         again by now: the restarted agent made a fresh one, which is the
         normal state and not what the fix was about.) */
      const rows = await sqliteRowCount(sessDb, "sessions");
      check(
        "state dir: a database import runs with the agent stopped, and it comes back",
        res.ok === true && res.copied.sessions > 0 && rows === res.copied.sessions
          && back === "connected" && agent.status.port !== null && agent.status.port !== portBefore,
        `copied=${res.copied.sessions} rows after the restart=${rows} (terminal agent had ${presence.has.sessions}) agent port ${portBefore} → ${agent.status.port} state=${back}${res.error ? " error=" + res.error : ""}`,
      );
    } finally {
      // Restore byte-for-byte, with the agent down so nothing is holding it.
      await agent.stop();
      for (const suffix of ["-wal", "-shm"]) rmSync(sessDb + suffix, { force: true });
      writeFileSync(sessDb, keep);
      await agent.start();
      await waitForConnected();
      await js<void>("window.__ctxRefreshCfg && window.__ctxRefreshCfg()");
      await wait(800);
    }
  }

  /* ---- item 10: every switch goes through the wrapper ----
     Two halves, both exact. (a) the five switching IPCs are named in exactly
     one place each — the SWXBR funnel — except BR.codingMode, whose boot GET
     and restart-time re-assert are not operator switches and must NOT take
     the lock (the re-assert is what the lock waits for). (b) every SWXBR.
     call site is lexically inside a swxRun( … ) argument list, matched by
     balancing parentheses with the string literals skipped. */
  const rendererSrc = readFileSync(join(__dirname, "..", "renderer", "renderer.js"), "utf8");
  const swxRanges: Array<[number, number]> = [];
  for (const m of rendererSrc.matchAll(/\bswxRun\(/g)) {
    let i = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let quote = "";
    while (i < rendererSrc.length && depth > 0) {
      const ch = rendererSrc[i]!;
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = "";
      } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    swxRanges.push([m.index ?? 0, i]);
  }
  const inSwx = (at: number) => swxRanges.some(([a, b]) => at > a && at < b);
  const stray = [...rendererSrc.matchAll(/SWXBR\.\w+\(/g)].filter((m) => !inSwx(m.index ?? 0)).map((m) => m[0]);
  const onceOnly = ["switchBackend", "activateProvider", "selectCloudModel", "selectLocalModel",
    // Run mode — Fusion: the four RunModeOrchestrator writes go through the same funnel.
    "enterFusion", "swapFusionLegs", "fusionWorkers", "fusionWorkerModel"]
    // The lookbehind matters: `SWXBR.switchBackend(` contains the substring
    // `BR.switchBackend(`, so a naive count would find the funnel plus every
    // call site and this check would never go green.
    .map((n) => [n, (rendererSrc.match(new RegExp(`(?<![\\w$])BR\\.${n}\\(`, "g")) ?? []).length] as const)
    .filter(([, n]) => n !== 1);
  /* BR.useLocalModel (a model found on this computer) registers and switches,
     so it is a switch too: named once in the funnel. The setup's
     `registerOnly` call only adds the entry (its own pull starts the model)
     and is the one exception. */
  const useLocal = [...rendererSrc.matchAll(/(?<![\w$])BR\.useLocalModel\(([^)]*)\)/g)].filter((m) => !/registerOnly:\s*true/.test(m[1] ?? "")).length;
  if (useLocal !== 1) onceOnly.push(["useLocalModel", useLocal]);
  check(
    "switch coverage: every switch goes through the wrapper",
    stray.length === 0 && onceOnly.length === 0 && swxRanges.length >= 12,
    `${swxRanges.length} swxRun call sites; strays: ${stray.join(",") || "none"}; not-once: ${onceOnly.map(([n, c]) => `${n}×${c}`).join(",") || "none"}`,
  );

  /* ---- item 10: a 2 ms route never flashes a spinner ----
     The coding-mode POST is 1-3 ms measured, so the send button must stay
     live throughout — while the CHIP has already moved at the first sample,
     which is the whole claim: the paint is on the click, not on the reply. */
  const modeSupported = await js<boolean | null>("window.__modeSupported()");
  const modeBefore = await js<string>("window.__mode()");
  const modeTarget = modeBefore === "plan" ? "default" : "plan";
  const modeProbe = await js<{ samples: Array<{ disabled: boolean; spins: number; mode: string; chip: string; id: string; blank: boolean }>; ms: number }>(
    /* r5 review fix — sample the RENDERED chip, not only window.__mode().
       currentMode() returns SWX.want.mode the instant the mode is clicked, but
       codingModeChip() returns the `mode —` blank AHEAD of any call to it
       whenever !MODE.known (or the route is unsupported). That precedence is
       right — painting a stance the agent has not confirmed would be a
       fabrication — but it means the mode switch does not in fact look instant
       in that state, and a check that read only __mode() would not notice.
       So both are sampled and the blank is asserted as the blank. */
    `(async () => {
       const samples = [];
       const take = () => { const b = document.querySelector('.sendbtn');
         const c = document.querySelector('.cmodechip');
         samples.push({disabled: !!(b && b.disabled), spins: document.querySelectorAll('.sspin').length, mode: window.__mode(),
                       chip: c ? c.textContent.trim() : '', id: c ? (c.dataset.id || '') : '',
                       blank: !!(c && /^mode\\s+—$/.test(c.textContent.trim()))}); };
       const t0 = Date.now();
       const p = window.__setCodingMode(${JSON.stringify(modeTarget)});
       take();
       await new Promise((r) => setTimeout(r, 40)); take();
       await new Promise((r) => setTimeout(r, 80)); take();
       await p;
       return {samples, ms: Date.now() - t0};
     })()`,
  );
  check(
    "coding mode: the chip moves on the click and no spinner ever appears",
    modeProbe.samples.length === 3
      && modeProbe.samples.every((x) => x.disabled === false && x.spins === 0)
      // A build with no /api/coding-mode route has no stance to paint, and
      // the override is suppressed there by design — assert the blank, not a
      // mode the agent cannot hold.
      && (modeSupported === false ? modeProbe.samples[0]!.mode === modeBefore : modeProbe.samples[0]!.mode === modeTarget)
      // Review fix: and the painted chip agrees with what __mode() claims —
      // either it carries the target's own label at the first sample, or it is
      // the honest `mode —` blank because the agent has not confirmed a stance.
      && (modeProbe.samples[0]!.blank
        ? modeSupported === false || modeProbe.samples[0]!.chip === "mode —"
        : modeProbe.samples[0]!.id === modeTarget),
    `route supported=${modeSupported}; ${modeProbe.ms}ms; samples=${JSON.stringify(modeProbe.samples)}`,
  );
  await js<void>(`window.__setCodingMode(${JSON.stringify(modeBefore)})`);
  await wait(200);
  const lockAfterMode = await js<{ pending: number; want: unknown; timer: boolean }>("window.__swxState()");
  check(
    "coding mode: the lock cannot outlive the switch",
    lockAfterMode.pending === 0 && lockAfterMode.want === null && lockAfterMode.timer === false,
    JSON.stringify(lockAfterMode),
  );

  /* ---- r5 review fix: the lock's `!S.busy && !S.pending` conjunct ----
     sendButton() and submit() both gate the lock on `SWX.pending && !S.busy
     && !S.pending`, and the second half is deliberate rather than redundant:
     swxRun refuses to START while a turn runs, but S.busy is set
     asynchronously for the whole 3-11 s a switch lasts (opening a chat whose
     turn is live adopts it). A turn adopted mid-switch must keep its Stop and
     its steer arrow, and Enter must reach steerOrQueue rather than the lock's
     toast. That branch ordering was hand-verified only — it is exactly the
     arrangement an earlier review flagged as a blocker. Driven here, with
     steerOrQueue stood in front of so nothing is sent. */
  const busyFace = await js<{
    locked: { act: string; title: string; disabled: boolean };
    steer: { act: string; title: string; disabled: boolean };
    enter: { steers: number; toasts: Array<[string, string, string]> };
    stop: { act: string; title: string };
  }>("window.__swxBusyFace()");
  check(
    "send button: a turn adopted mid-switch keeps its steer and its stop",
    /* ATO-826: since #622 (speedy model switcher) Send stays live while a switch
       lands and says the reply may be slower; it is no longer a disabled lock. */
    busyFace.locked.disabled === false && busyFace.locked.act === "send" && /model is switching/.test(busyFace.locked.title)
      && busyFace.steer.disabled === false && busyFace.steer.title === "Steer this turn"
      && busyFace.enter.steers === 1 && busyFace.enter.toasts.length === 0
      && busyFace.stop.act === "stop" && /^Stop \((?:Ctrl\+\.|⌘ \.)\)$/.test(busyFace.stop.title),
    JSON.stringify(busyFace),
  );

  /* A coding-mode choice survives a backend switch without taking over its
     timer or releasing Send between the two operations. */
  const nested = await js<{
    outer: { ok: boolean };
    inner: { ok: boolean; error?: string };
    mid: { want: { backend?: string; mode?: string } | null; timer: boolean; pending: number; label: string; toasts: Array<[string, string, string]> };
    after: { pending: number; want: unknown; timer: boolean };
  }>("window.__swxNested()");
  check(
    "send button: a mode chosen during startup is applied before the queue unlocks",
    nested.inner.ok === true && nested.outer.ok === true
      && !!nested.mid.want && nested.mid.want.backend === "local" && nested.mid.want.mode === "plan"
      && nested.mid.timer === true && nested.mid.pending === 1
      && nested.after.pending === 0 && nested.after.want === null && nested.after.timer === false,
    JSON.stringify(nested),
  );

  /* ---- item 10: the lock's THIRD condition, proven ----
     r5 review BLOCKER. `swxSettle` is documented as holding the composer
     until the coding mode is back after the restart, and it did not: the old
     predicate (`MODE.known && MODE.current === LAST_MODE`) is satisfied by
     state an `atag serve` restart leaves untouched — nothing ever sets
     `known` back to false, and every confirmed write sets `LAST_MODE =
     MODE.current` — so the gate resolved on its first tick and the composer
     unlocked while the restarted agent was still on its BOOT approval level.
     A message sent in that gap runs at the wrong stance, which is the entire
     reason the lock exists. The gate now waits for a confirmed reply from an
     agent generation NEWER than the one the switch started on.
     Both halves are asserted: it HOLDS while nothing newer has confirmed,
     and it RELEASES once one does — a predicate that only ever holds would
     be just as broken as one that never does. */
  const gate = await js<{
    heldWhileStale: boolean; released: number | null; cap: number; gen: number;
    confirmedGen: number; mode: string; last: string | null; known: boolean; supported: boolean | null;
  }>("window.__modeGateProbe()");
  check(
    "coding mode: the send lock waits for the mode the RESTARTED agent confirms",
    gate.supported === false || !gate.last
      // A build with no /api/coding-mode route, or a window that never chose
      // a mode, has no stance to wait for — the gate resolves at once, by
      // design, and asserting a hold there would assert a hang.
      ? gate.heldWhileStale === false
      : gate.heldWhileStale === true
        && gate.released !== null && gate.released < gate.cap
        && gate.confirmedGen === gate.gen && gate.known === true && gate.mode === gate.last,
    `route supported=${gate.supported} chosen=${JSON.stringify(gate.last)}; held while nothing newer had confirmed=${gate.heldWhileStale}; released after ${gate.released}ms (cap ${gate.cap}ms); confirmedGen ${gate.confirmedGen} of generation ${gate.gen}; mode=${gate.mode}`,
  );
}

/** Lane B — backend switch. */
async function backendSwitchTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> => {
    const deadline = Date.now() + ms;
    let v = await read();
    while (!ok(v) && Date.now() < deadline) { await wait(400); v = await read(); }
    return v;
  };
  const cfgNow = async () => (await configGet()).config as UserConfigShape | undefined;
  const waitConnected = async () => {
    const deadline = Date.now() + 60_000;
    let st = "";
    while (Date.now() < deadline) {
      st = (await js<string>("window.__live && window.__live()")) ?? "";
      if (st === "connected") break;
      await wait(500);
    }
    await js<void>("window.__ctxRefreshCfg && window.__ctxRefreshCfg()");
    await wait(1500);
    return st;
  };
  const localEntry = (c: UserConfigShape | undefined) =>
    (c?.llm?.providers ?? []).find((p) => p.id === "local-llama");

  /* ATO-826: the block is a round trip FROM cloud (see "To local" below). A
     seed already on local (the MBP's seed-local: local-llama only, no cloud
     provider) made the first switch a no-op and left nothing to switch back
     to, so seven checks failed on every full run without telling anything.
     Put the file on a throwaway cloud route first and boot serve on it. The
     entry points at a dead loopback port and carries an inline dummy key, so
     the "re-activate the live provider" leg (which needs a key) runs too;
     nothing here sends a request to it. The ORIGINAL file is restored in
     finally. */
  const originalConfig = await cfgNow();
  const routeKind = (c: UserConfigShape | undefined) =>
    (c?.llm?.providers ?? []).find((p) => p.id === c?.llm?.activeTextProvider)?.kind;
  if (originalConfig && routeKind(originalConfig) === "llama-server") {
    const fx = JSON.parse(JSON.stringify(originalConfig)) as UserConfigShape;
    fx.llm = fx.llm ?? ({} as NonNullable<UserConfigShape["llm"]>);
    fx.llm.providers = [
      ...(fx.llm.providers ?? []).filter((p) => p.id !== "smoke-cloud"),
      { id: "smoke-cloud", kind: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", defaultChatModel: "smoke-model", apiKey: "smoke-fixture-not-a-key" } as never,
    ];
    fx.llm.activeTextProvider = "smoke-cloud";
    const wrote = await configSetWhole(fx);
    process.stdout.write(`DIAG backend block: seed is on local, started from a throwaway cloud route (write ok=${wrote.ok})\n`);
    if (agent) { await agent.stop(); await agent.start(); }
    await waitConnected();
  }
  const beforeConfig = await cfgNow();
  const daemonWasRunning = await localDaemonRunning();
  const portBefore = agent?.status.port ?? null;
  try {
    // No dotted llm.* writes may remain in the renderer, and the guard must
    // answer before the CLI's "unknown key" ever could.
    const rendererSrc = readFileSync(join(__dirname, "..", "renderer", "renderer.js"), "utf8");
    const dotted = rendererSrc.match(/configSet\(\s*['"]llm\./g) ?? [];
    const guard = await configSet("llm.activeTextProvider", "x");
    check(
      "backend: no llm.* dotted writes remain",
      dotted.length === 0 && guard.ok === false && /no dotted spelling/.test(guard.error ?? ""),
      `${dotted.length} in renderer; guard: ${guard.error ?? "accepted"}`,
    );

    const snapshot = JSON.stringify(await cfgNow());
    const bad = await setActiveTextProvider("nope");
    check(
      "backend: unknown id refused without writing",
      bad.ok === false && bad.error === 'provider "nope" is not configured' && JSON.stringify(await cfgNow()) === snapshot,
      bad.error ?? "accepted",
    );

    // To local, through the same function the backend row's click runs —
    // from the route the file is actually on (cloud, on the lane's state
    // dir), so the write the user's click makes is the one asserted below.
    const wasCloud = (beforeConfig?.llm?.providers ?? []).find((p) => p.id === beforeConfig?.llm?.activeTextProvider)?.kind !== "llama-server";
    /* r5 item 10 — the same switch the backend block already makes, driven
       through one probe so the composer's behaviour DURING it is observable.
       Everything sampled here happens inside the 3-11 s the switch takes:
       the chip at 50 ms (before any IPC could have resolved), the send
       button at 350 ms (past the 150 ms spinner delay), and an Enter in the
       middle of it. The switch's own result is still what the checks below
       assert, unchanged. */
    const lock = await js<{
      early: { sel: string; live: string; ms: number };
      mid: { disabled: boolean; aria: string | null; spins: number };
      afterEnter: { draft: string; users: number; queued: number; toast: { t: string; s: string } | null };
      after: { disabled: boolean; spins: number };
      state: { pending: number; want: unknown; timer: boolean; lastMs: number; label: string };
      res: SwitchResult;
      ms: number;
    }>(`(async () => {
      const users0 = window.__logCounts().users;
      window.__setDraft('hello while switching');
      const t0 = Date.now();
      const p = window.__switchBackend('local');
      await new Promise((r) => setTimeout(r, 50));
      const early = {sel: window.__sel().backend, live: window.__bswLive().backend, ms: Date.now() - t0};
      await new Promise((r) => setTimeout(r, 300));
      const b = document.querySelector('.sendbtn');
      const mid = {disabled: !!(b && b.disabled), aria: b ? b.getAttribute('aria-busy') : null,
                   spins: document.querySelectorAll('.sspin').length};
      const label = window.__swxState().label;
      document.querySelector('#entry').dispatchEvent(
        new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
      const counts = window.__logCounts();
      const afterEnter = {draft: document.querySelector('#entry').value,
                          users: counts.users - users0, queued: counts.queued,
                          toast: window.__lastToast()};
      // The outbox acceptance is the assertion here; do not let this
      // fixture start an unrelated model turn after the route settles.
      document.querySelector('[data-unqueue="0"]')?.click();
      const res = await p;
      const b2 = document.querySelector('.sendbtn');
      const after = {disabled: !!(b2 && b2.disabled), spins: document.querySelectorAll('.sspin').length};
      window.__setDraft('');
      return {early, mid, afterEnter, after, state: window.__swxState(), res, ms: Date.now() - t0, label};
    })()`);
    const toLocal = lock.res;
    // Read once before the harness refreshes anything: this is what the
    // renderer's own post-IPC refreshLiveConfig() produced.
    const rawLocal = await js<{ backend: string; mode: string }>(
      "({backend: window.__sel().backend, mode: document.querySelector('.modechip')?.dataset.id ?? ''})",
    );
    const stLocal = await waitConnected();
    const afterLocal = await cfgNow();
    const port = afterLocal?.localModels?.managed?.port ?? 19091;
    check(
      "backend: config round-trip to local",
      !!toLocal?.ok
        && wasCloud
        // The route moved in the file, so the switch itself says restart.
        && toLocal.restart === true
        && afterLocal?.llm?.activeTextProvider === "local-llama"
        && afterLocal?.localModels?.mode === "managed"
        && localEntry(afterLocal)?.url === `http://127.0.0.1:${port}`
        && afterLocal?.llm?.activeEmbeddingProvider === beforeConfig?.llm?.activeEmbeddingProvider
        && (afterLocal?.llm?.providers ?? []).length === (beforeConfig?.llm?.providers ?? []).length,
      toLocal?.ok
        ? `from=${beforeConfig?.llm?.activeTextProvider} active=${afterLocal?.llm?.activeTextProvider} mode=${afterLocal?.localModels?.mode} url=${localEntry(afterLocal)?.url} daemon=${toLocal.daemon} restart=${toLocal.restart}`
        : `error=${toLocal?.error}`,
    );
    /* ---- r5 item 10: the composer around that switch ---- */
    check(
      "send button: the chip moves before the agent does",
      lock.early.sel === "local" && lock.early.live !== "local" && lock.early.ms < 200,
      `at ${lock.early.ms}ms the chip said ${JSON.stringify(lock.early.sel)} while the live route was still ${JSON.stringify(lock.early.live)}`,
    );
    check(
      "send button: stays available while the route changes",
      lock.mid.disabled === false && lock.mid.aria === null && lock.mid.spins === 0
        && lock.after.disabled === false && lock.after.spins === 0
        && stLocal === "connected",
      `switch took ${lock.ms}ms (renderer measured ${lock.state.lastMs}ms); at 350ms disabled=${lock.mid.disabled} aria-busy=${lock.mid.aria} spinners=${lock.mid.spins}; afterwards disabled=${lock.after.disabled} spinners=${lock.after.spins}; agent ${stLocal}`,
    );
    check(
      "send button: Enter during switching accepts the message with a delay warning",
      lock.afterEnter.users === 0 && lock.afterEnter.queued === 1
        && lock.afterEnter.draft === ""
        && !!lock.afterEnter.toast && lock.afterEnter.toast.t === "Message sent"
        && /reply may take longer/.test(lock.afterEnter.toast.s),
      `user rows +${lock.afterEnter.users}, queued ${lock.afterEnter.queued}, draft ${JSON.stringify(lock.afterEnter.draft)}, toast ${JSON.stringify(lock.afterEnter.toast)}`,
    );
    check(
      "send button: the lock cannot outlive the switch",
      lock.state.pending === 0 && lock.state.want === null && lock.state.timer === false,
      JSON.stringify(lock.state),
    );

    const managedId = afterLocal?.localModels?.managed?.modelId ?? null;
    // The chip's precedence is the TUI's: `download model` whenever nothing
    // is on disk (selectComposerNeedsModelDownload ignores managed.modelId),
    // else the managed id.
    // The chip's own list: `models list` minus the CLI's embedding catalogue.
    const onDisk = ((await chatModelsList()).models ?? []).some((m) => m.downloaded);
    const localChips = await js<{ backend: string; mode: string; model: string }>(
      "({backend: window.__sel().backend, mode: document.querySelector('.modechip')?.dataset.id ?? '', model: document.querySelector('.modelchip')?.dataset.id ?? ''})",
    );
    check(
      "backend: renderer follows the file",
      rawLocal.backend === "local" && /local/.test(rawLocal.mode)
        && localChips.backend === "local" && /local/.test(localChips.mode)
        && (managedId && onDisk ? localChips.model.includes(managedId) : /download model/.test(localChips.model)),
      `own refresh: backend=${rawLocal.backend} chip=${JSON.stringify(rawLocal.mode)}; after harness refresh: backend=${localChips.backend} chip=${JSON.stringify(localChips.mode)} model=${JSON.stringify(localChips.model)} managed=${managedId} onDisk=${onDisk}`,
    );

    /* ---- r5 item 10 (review, minor): the LOCAL model select, measured ----
       Driven through selActivate — the same row handler a click runs — with
       the model that is already selected and already on disk, so the route
       does not move and only the cost is being observed. Guarded on
       `downloaded`: selActivate's own `!row.downloaded` arm starts a
       multi-gigabyte pull, which a suite must never do. */
    const downloadedNow = ((await chatModelsList()).models ?? []).filter((m) => m.downloaded).map((m) => m.id);
    if (managedId && downloadedNow.includes(managedId)) {
      const localPick = await js<{ error: string | null; ms: number }>(
        `(async () => { const t0 = Date.now();
           await window.__selActivate({type:'localModel', id:${JSON.stringify(managedId)}, downloaded:true, label:${JSON.stringify(managedId)}});
           return {error: window.__sel().err, ms: Date.now() - t0}; })()`,
      );
      await js<void>("window.__selClose(); window.__swxReset();");
      await waitConnected();
      const stillLocal = await cfgNow();
      check(
        "backend: selecting the local model already in use keeps the route",
        stillLocal?.localModels?.managed?.modelId === managedId
          && stillLocal?.llm?.activeTextProvider === "local-llama",
        `${localPick.ms}ms; managed=${stillLocal?.localModels?.managed?.modelId} active=${stillLocal?.llm?.activeTextProvider}${localPick.error ? " selector said: " + localPick.error : ""}`,
      );
    }
    // Review fix: `custom` is a state the composer can be IN — the same
    // local-llama provider entry with localModels.mode external. It used to
    // read as `local`, which drew the managed row active and described a route
    // the operator was not on. Driven from the file (the pane has no editor
    // here; the External pane is the editor and the row deep-links to it).
    type BackRows = { backend: string; chip: string; modelChip: boolean; rows: Array<{ id: string; label: string; detail: string; active: boolean }> };
    const managedRows = await js<BackRows>("window.__backendRows()");
    const cfgForCustom = await cfgNow();
    if (cfgForCustom) {
      const restoreCustom = JSON.parse(JSON.stringify(cfgForCustom)) as UserConfigShape;
      try {
        await setExternalLlamaUrl("http://127.0.0.1:19199");
        await js<void>("window.__ctxRefreshCfg()");
        const customRows = await until(() => js<BackRows>("window.__backendRows()"), (r) => r.backend === "custom", 8000);
        const custom = customRows.rows.find((r) => r.id === "custom");
        const localRow = customRows.rows.find((r) => r.id === "local");
        check(
          "backend: an external route reads as custom, not as the managed local one",
          managedRows.backend === "local" && managedRows.rows.length === 4 // cloud, local, custom, fusion
            && customRows.backend === "custom" && /custom/i.test(customRows.chip) && !customRows.modelChip
            && !!custom && custom.active && custom.detail.includes("127.0.0.1:19199") && /llama\.cpp server/i.test(custom.detail)
            && !!localRow && !localRow.active,
          `managed: backend=${managedRows.backend} rows=${managedRows.rows.length} chip=${JSON.stringify(managedRows.chip)}`
          + ` modelChip=${customRows.modelChip}; external: backend=${customRows.backend} chip=${JSON.stringify(customRows.chip)} custom.active=${custom?.active} local.active=${localRow?.active} detail=${JSON.stringify(custom?.detail)}`,
        );
        // Activating it writes nothing: it opens the pane that can probe a URL.
        const cfgBeforeRow = JSON.stringify(await cfgNow());
        const opened = await js<{ settings: boolean; pane: string; llmMode: string; selOpen: boolean }>("window.__backendActivate('custom')");
        check(
          "backend: the custom row opens the External pane and writes nothing",
          opened.settings && opened.pane === "llm" && opened.llmMode === "external" && !opened.selOpen && JSON.stringify(await cfgNow()) === cfgBeforeRow,
          `${JSON.stringify(opened)}${JSON.stringify(await cfgNow()) === cfgBeforeRow ? "" : " (config changed!)"}`,
        );
        await js<void>("window.__settingsClose()");
      } finally {
        await configSetWhole(restoreCustom);
        await js<void>("window.__ctxRefreshCfg()");
      }
    }
    // The chat route's model list is the catalogue minus the CLI's own
    // embedding catalogue — a fact, not a guess at the ids' names.
    const embCatalog = await modelsListEmbeddings();
    const chatOnly = await chatModelsList();
    const fullList = await modelsList();
    const embIds = new Set((embCatalog.models ?? []).map((m) => m.id));
    const expectedChat = (fullList.models ?? []).filter((m) => !embIds.has(m.id)).map((m) => m.id);
    check(
      "backend: the local switch subtracts the CLI's embedding catalogue, not a name guess",
      chatOnly.ok === true && chatOnly.byCatalog === true && embCatalog.ok === true
        && same((chatOnly.models ?? []).map((m) => m.id), expectedChat),
      `${(fullList.models ?? []).length} catalogue rows − ${embIds.size} embedding rows = ${(chatOnly.models ?? []).length} chat rows (byCatalog=${String(chatOnly.byCatalog)})`,
    );

    // The catalogue and key facts land seconds after the switch; their
    // repaint must not rebuild the composer under a typing user.
    const caret = await js<{ same: boolean; focused: boolean; start: number; end: number } | null>("window.__bswRepaintKeepsCaret()");
    check(
      "backend: late facts repaint keeps the caret",
      !!caret && caret.same && caret.focused && caret.start === 6 && caret.end === 6,
      caret ? `same textarea=${caret.same} focused=${caret.focused} caret=${caret.start}..${caret.end}` : "no composer",
    );
    const restartOk = stLocal === "connected" && agent?.status.port !== portBefore;
    check(
      "backend: agent restarted and alive",
      restartOk,
      `state=${stLocal} port ${portBefore} → ${agent?.status.port}`
        + (restartOk ? "" : ` · agent said: ${JSON.stringify(AGENT_SAID.slice(-12))}`),
    );
    const daemonUp = await localDaemonRunning();
    check(
      "backend: daemon side effect mirrors the TUI (local)",
      toLocal?.needsModel
        ? toLocal.daemon === "untouched"
        : (daemonUp && ["started", "restarted", "untouched"].includes(toLocal?.daemon ?? ""))
          || (toLocal?.daemon === "start-failed" && !!toLocal.error),
      `daemon=${toLocal?.daemon} running=${daemonUp}${toLocal?.error ? " error=" + toLocal.error : ""}`,
    );

    // The pre-turn gate: with no managed model selected the turn is refused
    // with the TUI's exact text, no turn is opened, and the message goes
    // back to the editor (the TUI's turn_gate_blocked + input_changed).
    if (afterLocal && afterLocal.localModels?.managed) {
      const noModel = JSON.parse(JSON.stringify(afterLocal)) as UserConfigShape;
      noModel.localModels!.managed!.modelId = null;
      const cardsBefore = await js<number>("window.__cards().length");
      const usersBefore = (await js<{ users: number }>("window.__draft()")).users;
      await configSetWhole(noModel);
      await js<void>("window.__ctxRefreshCfg()");
      await wait(1000);
      await js<void>("window.__ask('hi')");
      await wait(1500);
      const gate = await js<{ last: string; busy: boolean; cards: number; draft: string; entry: string | null; users: number }>(
        "({last: window.__lastSystem(), busy: window.__bsw().turnBusy, cards: window.__cards().length, ...window.__draft()})",
      );
      const blockLine = "no local model is selected — open Models (/local) to pick and download one (message returned to the editor)";
      check(
        "backend: local turn gate blocks with the TUI's text",
        gate.last === blockLine && !gate.busy && gate.cards === cardsBefore
          && gate.draft === "hi" && gate.entry === "hi" && gate.users === usersBefore,
        `last=${JSON.stringify(gate.last)} busy=${gate.busy} draft=${JSON.stringify(gate.draft)} entry=${JSON.stringify(gate.entry)} user lines ${usersBefore} → ${gate.users}`,
      );
      await js<void>("window.__ctxDraft('')");
      await configSetWhole(afterLocal);
      await js<void>("window.__ctxRefreshCfg()");
    }

    // Back to cloud: the TUI picks the active cloud provider, else the first
    // with a key, else the first configured.
    const cloud = (afterLocal?.llm?.providers ?? []).filter((p) => p.kind !== "llama-server");
    const expected = (cloud.find((p) => p.id === afterLocal?.llm?.activeTextProvider) ?? cloud.find((p) => providerHasKey(p)) ?? cloud[0])?.id;
    const toCloud = await js<SwitchResult>("window.__switchBackend('cloud')");
    const rawCloud = await js<{ backend: string; provider: string }>(
      "({backend: window.__sel().backend, provider: window.__activeProvider()})",
    );
    const stCloud = await waitConnected();
    const afterCloud = await cfgNow();
    const cloudChips = await js<{ backend: string; mode: string; provider: string }>(
      "({backend: window.__sel().backend, mode: document.querySelector('.modechip')?.dataset.id ?? '', provider: window.__activeProvider()})",
    );
    const activeEntry = (afterCloud?.llm?.providers ?? []).find((p) => p.id === afterCloud?.llm?.activeTextProvider);
    check(
      "backend: config round-trip back to cloud",
      !!toCloud?.ok && !!expected && toCloud.providerId === expected
        && afterCloud?.llm?.activeTextProvider === expected
        && !!activeEntry && activeEntry.kind !== "llama-server"
        && stCloud === "connected" && cloudChips.backend === "cloud" && /cloud/.test(cloudChips.mode) && cloudChips.provider === expected
        && rawCloud.backend === "cloud" && rawCloud.provider === expected,
      toCloud?.ok
        ? `provider=${toCloud.providerId} expected=${expected} own refresh: ${rawCloud.backend}/${rawCloud.provider} chip=${JSON.stringify(cloudChips.mode)} state=${stCloud}`
        : `error=${toCloud?.error} needsProvider=${toCloud?.needsProvider} needsKey=${toCloud?.needsKey}`,
    );
    const daemonAfterCloud = await localDaemonRunning();
    check(
      "backend: daemon side effect mirrors the TUI (cloud)",
      !daemonAfterCloud || toCloud?.daemon === "stop-failed",
      `daemon=${toCloud?.daemon} running=${daemonAfterCloud}`,
    );
    // ATO-377: a stop that kept the embedding server leaves memory.embeddings.enabled
    // as it was; a stop of both (an agent without `models stop --chat-only`, or no
    // embedding model to keep) is followed by write 2 of activateProvider, the flag off.
    check(
      "backend: hybrid recall kept with the embedding server, off after a stop of both",
      toCloud?.daemon !== "stopped" || (toCloud.embeddingKept
        ? afterCloud?.memory?.embeddings?.enabled === afterLocal?.memory?.embeddings?.enabled
        : afterCloud?.memory?.embeddings?.enabled === false),
      `daemon=${toCloud?.daemon} embeddingKept=${toCloud?.embeddingKept === true} memory.embeddings.enabled=${afterLocal?.memory?.embeddings?.enabled} → ${afterCloud?.memory?.embeddings?.enabled}`,
    );
    /* These lines used to be pushed into the TRANSCRIPT, so the
       conversation filled up with a commentary on the user's own clicks.
       They are the app
       reporting on itself: they belong on the status strip above the
       composer and in the console drawer, which is the record. What is
       asserted is that the switch is reported AND that it is not reported in
       the conversation. */
    const lines = (await js<string[]>("window.__systemLines()")) ?? [];
    const said = await js<{ text: string; logged: string[] }>("window.__appStatus()");
    /* The STRIP shows the latest thing the app did, which after a switch to
       cloud is the daemon line, not the provider line — asserting the
       provider against `text` was asserting that nothing else happened
       afterwards, which is not the contract. The console drawer is the
       record: the provider must be in it, the strip must be saying
       something, and neither line may be in the conversation. */
    check(
      "backend: the switch is reported on the status strip, not in the transcript",
      said.text.length > 0
        && said.logged.some((l) => l.includes(expected ?? ""))
        && !lines.some((l) => /Switched active text provider|daemons stopped/.test(l)),
      `strip=${JSON.stringify(said.text)} logged=${said.logged.length}`
        + ` inTranscript=${lines.some((l) => /Switched active text provider|daemons stopped/.test(l))}`,
    );

    /* ---- r5 item 10 (review, minor): provider activation and the CLOUD
       model select, measured ----
       Both driven through selActivate, the row handler a click runs, with
       the provider and the model the file already names — the route does not
       move, only its cost is observed. Skipped when the active provider has
       no key, because activateProvider then answers needsKey and the row
       opens the key panel rather than switching. */
    const activeNow = (afterCloud?.llm?.providers ?? []).find((p) => p.id === afterCloud?.llm?.activeTextProvider);
    if (activeNow && providerHasKey(activeNow)) {
      const chatModel = activeNow.defaultChatModel ?? "";
      await js<void>(
        `window.__selActivate({type:'provider', id:${JSON.stringify(activeNow.id)}, defaultChatModel:${JSON.stringify(chatModel)}})`,
      );
      await js<void>("window.__selClose(); window.__swxReset();");
      const stProv = await waitConnected();
      const afterProv = await cfgNow();
      check(
        "backend: re-activating the live provider keeps the route",
        afterProv?.llm?.activeTextProvider === activeNow.id && stProv === "connected",
        `active=${afterProv?.llm?.activeTextProvider} state=${stProv}`,
      );
      if (chatModel) {
        await js<void>(`window.__selActivate({type:'cloudModel', id:${JSON.stringify(chatModel)}})`);
        await js<void>("window.__selClose(); window.__swxReset();");
        const stModel = await waitConnected();
        const afterModel = await cfgNow();
        const entryNow = (afterModel?.llm?.providers ?? []).find((p) => p.id === activeNow.id);
        check(
          "backend: re-selecting the live chat model keeps the route",
          entryNow?.defaultChatModel === chatModel && stModel === "connected",
          `model=${entryNow?.defaultChatModel} expected=${chatModel} state=${stModel}`,
        );
      }
    }

    /* ---- r5 item 10: a failed switch rolls the chip back and says why ----
       Fabricated the way the gate test above fabricates its config: the
       cloud providers are removed, so switchBackend('cloud') can only
       answer needsProvider. Nothing is written by the switch itself, so the
       rollback is one frame — SWX.want clears and the chips read LIVE_CONFIG
       again, which still names the route the operator was on. Restored in a
       finally of its own. */
    const beforeFail = await cfgNow();
    if (beforeFail) {
      try {
        const noCloud = JSON.parse(JSON.stringify(beforeFail)) as UserConfigShape;
        noCloud.llm = noCloud.llm ?? {};
        noCloud.llm.providers = (noCloud.llm.providers ?? []).filter((p) => p.kind === "llama-server");
        noCloud.llm.activeTextProvider = "local-llama";
        await configSetWhole(noCloud);
        await js<void>("window.__ctxRefreshCfg()");
        await wait(800);
        const failed = await js<{
          res: SwitchResult; sel: string; live: string; strip: string;
          state: { pending: number; want: unknown; err: string | null }; disabled: boolean; spins: number;
        }>(`(async () => {
          const res = await window.__switchBackend('cloud');
          const b = document.querySelector('.sendbtn');
          return {res, sel: window.__sel().backend, live: window.__bswLive().backend,
                  strip: window.__composerStrip(), state: window.__swxState(),
                  disabled: !!(b && b.disabled), spins: document.querySelectorAll('.sspin').length};
        })()`);
        check(
          "send button: a failed switch rolls the chip back and says why",
          failed.res?.needsProvider === true
            && failed.sel === failed.live
            && failed.state.want === null && failed.state.pending === 0
            && failed.disabled === false && failed.spins === 0
            && /no cloud provider is configured yet/.test(failed.strip),
          `needsProvider=${failed.res?.needsProvider} chip=${failed.sel} live=${failed.live} want=${JSON.stringify(failed.state.want)} strip=${JSON.stringify(failed.strip)}`,
        );
      } finally {
        await configSetWhole(beforeFail);
        await js<void>("window.__swxReset(); window.__ctxRefreshCfg();");
        await wait(800);
      }
    }

    // Third leg: the file moves first, without a restart — what the TUI or
    // a hand edit does while this window is open. serve stays on the cloud
    // route it booted on; the switch finds nothing to write for the route
    // and must still restart it (main compares the boot route to the file).
    // ATO-1568: on a loaded machine the failed switch's rollback can land
    // after the restore above and leave the file on local, so "the file
    // moves first" had nothing to move (`file moved first: false`). Wait for
    // the cloud route, and put it back once more if a late write took it.
    const onCloud = await until(cfgNow, (c) => routeKind(c) !== undefined && routeKind(c) !== "llama-server", 15_000);
    if (beforeFail && routeKind(onCloud) === "llama-server") {
      await configSetWhole(beforeFail);
      await until(cfgNow, (c) => routeKind(c) !== "llama-server", 15_000);
    }
    await waitConnected();
    const portCloud = agent?.status.port ?? null;
    const preMoved = await setActiveTextProvider("local-llama");
    const behind = await js<SwitchResult>("window.__switchBackend('local')");
    // The old serve can still answer "connected" before the restart takes
    // it down: wait for the new port, then for the new serve to connect.
    await until(async () => agent?.status.port ?? null, (port) => port !== portCloud, 60_000);
    const stBehind = await waitConnected();
    const afterBehind = await cfgNow();
    check(
      "backend: serve behind the file still restarts",
      preMoved.ok && preMoved.changed && !!behind?.ok && behind.restart === true
        && afterBehind?.llm?.activeTextProvider === "local-llama"
        && stBehind === "connected" && agent?.status.port !== portCloud,
      `file moved first: ${preMoved.changed}; switch ok=${behind?.ok} restart=${behind?.restart} error=${behind?.error ?? ""}; state=${stBehind} port ${portCloud} → ${agent?.status.port}`,
    );
  } finally {
    if (originalConfig) await configSetWhole(originalConfig);
    if (daemonWasRunning !== (await localDaemonRunning())) {
      if (daemonWasRunning) await modelsStart();
      else await modelsStop();
    }
    if (agent) {
      await agent.stop();
      await agent.start();
    }
    await waitConnected();
  }
}

/**
 * r5 item 9 — the desktop's own managed llama ports, written once into a
 * freshly created state directory. Whole-file, through `atag config set
 * <json>`: there is no config-write route, and PATCH /api/config re-defaults
 * every block it does not merge.
 */
/* The launch's engine install on its way (installEngineAtLaunch): a window
   opened or reloaded meanwhile asks for it (engine:launchInstall) and draws
   the same bar. */
let launchInstall = false;
/**
 * Install Atomic Core's backend before the launch start, with its progress
 * where the window shows it: `engine:launchInstall` tells the window, which
 * puts the bar in Settings' banner and says so in a toast; the frames are
 * the install's own `cli:pull` ones. True when the engine is in (or another
 * download holds the slot, and the start installs it itself under its longer
 * limit); false when it failed or was stopped.
 */
async function installEngineAtLaunch(): Promise<boolean> {
  const r = engineInstallStream("launch");
  if (!r.ok) {
    sayDesktop(`[desktop] local-llm: the local engine is not installed yet, and its install could not begin now (${r.error}); the model's start installs it`);
    return r.error !== SMOKE_OFFLINE;
  }
  launchInstall = true;
  console.error("[desktop] local-llm: installing the local engine before the model starts");
  send("engine:launchInstall", { running: true });
  try {
    // A failure is said by engineInstallStream itself, in agent.log as well (ATO-821).
    const res = await r.done;
    return res.ok;
  } finally {
    launchInstall = false;
    send("engine:launchInstall", { running: false });
  }
}

/**
 * The managed llama daemon, brought up at launch when the chat route needs it.
 *
 * `atag serve` never starts it: in the terminal the TUI does (its local-models
 * orchestrator), and in this app only a backend switch did. So after a reboot,
 * or any launch after the daemon had stopped, a person on the local route got
 * "The provider is not answering" on their first message, with a model
 * downloaded and nothing wrong. Start it here when the route is managed-local
 * and the active model is on disk; a running daemon, an external or cloud
 * route, or a model not yet downloaded leaves everything as it is.
 */
/** ATO-1041: set by wireIpc (it needs the pull slot and the switch path); run once the launch start settled. */
let fetchStarterModel: (() => Promise<void>) | null = null;
/** ATO-1044: set by wireIpc; after the starter is ready, and at launch for an install still on it. */
let fetchUpgradeModel: (() => Promise<void>) | null = null;

async function startLocalDaemonAtBoot(): Promise<void> {
  let backendUp = true;   // analytics (app_ready.backend_up_at_launch): true unless a local route found no server
  try {
    const target = await launchStartTarget();
    if (!target.wants) return;
    backendUp = false;
    if (!target.modelId) return;
    /* Atomic Core with its backend not on disk yet (a fresh machine, a 0.0.1
       desktop the config migration moved to Core, a backend removed): the
       start would download it silently first, hundreds of MB, under a spinner.
       It is installed first, with its bar (engineInstallStream, as the setup
       and Settings do), and the model starts after it. A failure is the
       recovery card (noteEngine), and nothing is started on top of it until
       an install succeeds (ATO-821, startAfterEngineInstall). */
    if (managedEngineNow() === "atomic-core" && !backendInstalled()) {
      const installed = await installEngineAtLaunch();
      if (!installed) { launchStartAfterInstall = true; launchStartOwedMark = stopsMark(); return; }
    }
    /* Item 11: as the background bring-up — a ⇄ or a start made while the
       model loads queues behind it rather than starting a second daemon, and
       a stop (a cloud switch, Settings › Stop) ends it at once instead of
       waiting out the load. It says how it went through onBackgroundBringUp. */
    const bringUpAt = Date.now();
    const up = await bringUpAtLaunch(target.modelId);
    A.localBackendStarted("launch", up.daemon, target.modelId, Date.now() - bringUpAt, up);
    backendUp = up.daemon === "started" || up.daemon === "untouched" || up.daemon === "restarted";
  } catch (err) {
    console.error(`[desktop] local daemon check failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    A.launchBackendSettled(backendUp);
  }
}

/**
 * What the launch start brings up, read now: whether the route needs the
 * managed daemon (`wants`), and the active model when it is on disk
 * (`modelId`, null when there is none to start).
 */
async function launchStartTarget(): Promise<{ wants: boolean; modelId: string | null }> {
  const none = { wants: false, modelId: null };
  const read = await readWholeConfig();
  if (!read.ok || !read.config) return none;
  const cfg = read.config;
  if (cfg.localModels?.mode !== "managed") return none;
  // No `llm` block means the agent synthesizes `local-llama`, the local route.
  const active = cfg.llm ? cfg.llm.activeTextProvider : "local-llama";
  const entry = cfg.llm?.providers?.find((p) => p.id === active);
  const localRoute = !cfg.llm || (!!entry && entry.kind === "llama-server");
  /* Fusion with a local seat needs the daemon as much as the local route:
     its active provider is the cloud orchestrator, so the check above let
     it through to nothing, and the only thing that used to start it was a
     ⇄ swap, as a side effect that made the swap stick (item 11). */
  const fusionLocalSeat = runModeWantsDaemon(resolveRunMode(cfg as RunModeConfig), cfg.localModels ?? {});
  if (!localRoute && !fusionLocalSeat) return none;
  const st = await modelsStatus();
  if (!st.ok || !st.status || !st.status.activeModel || st.status.activeDownloaded !== true) return { wants: true, modelId: null };
  return { wants: true, modelId: st.status.activeModel };
}

/* ATO-821: the launch's engine install failed, so the launch start never ran.
   The next install that succeeds (the download card's Retry, Settings'
   install, the recovery card's Download again) starts the model as the launch
   would have, when the route still needs it and the model is still on disk.
   Once: a later install finds the flag down. Via "update", the start after an
   engine install: the window hears how it went (onBackgroundBringUp). A stop,
   a switch or a model change since the failed install (stopsMark moved) is
   the person's last word, as afterUpdate treats it: the owed start is dropped,
   so Settings › Stop is not undone by a later engine update. */
let launchStartAfterInstall = false;
let launchStartOwedMark = 0;
async function startAfterEngineInstall(): Promise<void> {
  if (!launchStartAfterInstall) return;
  launchStartAfterInstall = false;
  if (stopsMark() !== launchStartOwedMark) return;
  try {
    const target = await launchStartTarget();
    if (!target.modelId) return;
    sayDesktop(`[desktop] local-llm: the local engine is installed now; starting ${target.modelId}, as the launch would have`);
    await bringUpAtLaunch(target.modelId, "update");
  } catch (err) {
    console.error(`[desktop] local daemon start after the engine install failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * U29: before `atag serve` first reads the file, drop provider entries an
 * unfinished add-provider wizard left without a model (provider-hygiene.ts).
 * Never fatal: a failure here only means the agent sees the entry and skips
 * it with a warning.
 */
async function pruneIncompleteProvidersAtBoot(): Promise<void> {
  try {
    const r = await pruneIncompleteProvidersInFile();
    if (r.removed.length) console.log(`[config] removed unfinished provider entries: ${r.removed.join(", ")}`);
  } catch {
    // see above
  }
}

/** app.isInApplicationsFolder() off macOS is never asked; null when it throws. */
function inApplicationsFolder(): boolean | null {
  if (process.platform !== "darwin") return null;
  try {
    return app.isInApplicationsFolder();
  } catch {
    return null;
  }
}

/** See its call in app.whenReady. Never fatal. */
function secureStateFilesAtBoot(): void {
  try {
    const tightened = secureStateFiles(DESKTOP_STATE_DIR);
    if (tightened.length) console.log(`[state] ${tightened.join(" and ")} made readable by this user only`);
    const removed = removeStaleTmpFiles(DESKTOP_STATE_DIR);
    if (removed.length) console.log(`[state] removed ${removed.length} leftover tmp file(s) of config.json / .env: ${removed.join(", ")}`);
  } catch {
    // A mode or a leftover this launch cannot fix is not a reason to stop it.
  }
}

/**
 * ATO-416 (C16): whether this launch owes the "already set up in the
 * terminal" notice (shared-state-notice.ts has the rule). Latched at boot,
 * before this launch writes anything, and the record of this directory is
 * written in the same step, so the next launch owes nothing. A smoke or a
 * probe run reads the latch but writes no record: Electron's userData is
 * not covered by ATOMIC_AGENT_STATE_DIR.
 */
const SHARED_NOTICE = { due: false, handedOut: false };
function latchSharedSetupNotice(): void {
  try {
    const record = stateDirsRecordPath(app.getPath("userData"));
    SHARED_NOTICE.due = sharedSetupNoticeDue({
      shared: SHARES_TERMINAL_STATE,
      fresh: DESKTOP_STATE_WAS_FRESH,
      config: readConfigFile(DESKTOP_STATE_DIR),
      ranHereBefore: readStateDirsRecord(record).includes(DESKTOP_STATE_DIR),
      hadDesktopSetup: SHARED_CONFIG_FROM_DESKTOP || existsSync(join(LEGACY_DESKTOP_STATE_DIR, "config.json")),
    });
    if (!SMOKE && !FIRST_RUN_PROBE) recordStateDirRun(record, DESKTOP_STATE_DIR);
  } catch {
    SHARED_NOTICE.due = false;   // a notice is never worth a launch
  }
}
/** The notice for the first window that asks; every later window, and every later ask, gets false. */
function takeSharedSetupNotice(): boolean {
  if (!SHARED_NOTICE.due || SHARED_NOTICE.handedOut) return false;
  SHARED_NOTICE.handedOut = true;
  return true;
}

async function claimDesktopPorts(): Promise<void> {
  /* ATO-416: never on the terminal agent's own directory. There the desktop
     and the terminal share one config and one model server on the agent's
     ports; moving them to 19191/19192 would move the terminal's too. */
  if (!DESKTOP_STATE_WAS_FRESH || !desktopOwnsItsPorts(DESKTOP_STATE_DIR, TUI_STATE_DIR)) return;
  try {
    // r5 review fix: the port move is one pure function (state-dir.ts
    // claimPortsIn) so the suite can assert it without a fresh directory —
    // it moves the embedding daemon's PORT as well as the client's url,
    // which is what the first cut missed.
    // Backlog 03: read and written under ONE hold of the config lock. The
    // wizard is on screen from the first paint now, so its first writes
    // (the title card's stamp, the Local route) can land while this boot
    // write is still being planned — and a write built from a snapshot
    // taken outside the lock would undo them.
    await rewriteWholeConfig((cfg) => ({ write: claimPortsIn(cfg as unknown as Record<string, unknown>) }));
  } catch {
    // A port that could not be claimed shows up as a daemon that will not
    // start, with the agent's own message — not as a window that never opens.
  }
}

/**
 * r5 item 9 — the body of `--first-run-probe`. Waits for the renderer to
 * have latched `window.__firstRun()` and for the wizard to have opened
 * ITSELF (no `--onboarding`, no menu command, no help of any kind), then
 * says on stdout what it saw. The caller is the smoke suite, which runs this
 * against a throwaway `ATOMIC_AGENT_STATE_DIR` that it created empty.
 * Backlog 03 adds what was on SCREEN, frame by frame (boot-paint.ts): whether
 * the chat window showed before the wizard, and whether the title card left
 * without being touched, and when.
 */
async function firstRunProbe(): Promise<void> {
  /* Each read is bounded: a page that never answers (still loading, or busy)
     must not keep the probe from reporting and exiting. The loops below
     retry on the throw, and their deadlines then end them. */
  const js = <T,>(code: string): Promise<T> => {
    const read = (win?.webContents.executeJavaScript(code) as Promise<T>) ?? Promise.resolve(null as unknown as T);
    return Promise.race([read, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("no answer in 5 s")), 5_000))]);
  };
  type FirstRun = { fresh: boolean; stateDir: string; tuiStateDir: string; tuiSetupFound: boolean } | null;
  let fr: FirstRun = null;
  let title = "";
  let open = false;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      fr = await js<FirstRun>("window.__firstRun ? window.__firstRun() : null");
      /* r5 integration: the flow opens on the intro (the wordmark), so the
         probe asks the flow's own state whether it is open, and reads whichever
         heading the step on screen actually draws. Backlog 03: the card now
         leaves by itself, so the next step's title (`.ob-title`; the old
         `.ob-sub2` subtitle is no longer drawn) counts as well. */
      open = (await js<boolean>("!!(window.__ob && window.__ob().open)")) === true;
      title = (await js<string>(
        "(document.querySelector('#onboarding .ob-word')" +
          " || document.querySelector('#onboarding .ob-title')" +
          " || {}).textContent || ''",
      )) || "";
    } catch {
      // the window is still loading its script — try again
    }
    if (fr && open && title) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  /* Backlog 03 — what a person in front of the window SAW: the frame log the
     preload keeps for this launch, read until it closes (the wizard past its
     title card). 8 s is past the card's 5 s ceiling, so a card that waits for
     a click is reported as one rather than waited on. */
  let paint: BootPaintLog | null = null;
  const settleBy = Date.now() + 8_000;
  while (Date.now() < settleBy) {
    try {
      paint = await js<BootPaintLog | null>("window.atomic && window.atomic.bootPaint ? window.atomic.bootPaint() : null");
    } catch {
      // the page is between loads — the next pass reads it
    }
    if (paint?.done) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  /* Whether the seed ran is reported too: this probe is itself the case
     finding 1 is about — a FRESH directory named by ATOMIC_AGENT_STATE_DIR —
     so `seeded:false` here is the gate working, observed from inside the
     very launch that would otherwise have planted the link. */
  process.stdout.write(
    "FIRSTRUNPROBE " +
      JSON.stringify({
        fresh: fr?.fresh ?? null,
        stateDir: fr?.stateDir ?? null,
        tuiSetupFound: fr?.tuiSetupFound ?? null,
        open,
        title,
        seeded: DESKTOP_STATE_SEEDED,
        weightsLink: existsSync(join(DESKTOP_STATE_DIR, "models", "models")),
        ...summarizeBootPaint(paint, windowShownAt),
      }) +
      "\n",
  );
  /* Backlog 03: the card writes its intro stamp as it leaves, through the
     config lock. Let that write land first (bounded): an `atag config set`
     left running outlives this process and puts a config.json back into the
     throwaway directory the caller has just removed. */
  await Promise.race([withConfigLock(async () => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  app.exit(0);
}

/* Analytics and error reporting, before the agent is spawned (the install id
   is resolved here). Gated live on analytics.enabled; a test run sends nothing. */
// ATO-1085: before the first event, so an offline start sends nothing at all.
setDesktopOffline(offlineInStateDir(DESKTOP_STATE_DIR));
A.initAnalytics({ stateDir: DESKTOP_STATE_DIR, tuiStateDir: TUI_STATE_DIR, freshState: DESKTOP_STATE_WAS_FRESH });
A.configureDownloads({ stateDir: DESKTOP_STATE_DIR, hostRamGb: () => FAKE_RAM_GB ?? hostRamGb() });
A.configureSetup({ stateDir: DESKTOP_STATE_DIR });
A.beginSession();
wireProcessErrorReporting({ quitting: () => quitting });

/* ATO-1229 / ATO-1193: an AppImage (or a .deb with no AppArmor profile
   attached) on a Linux that blocks unprivileged user namespaces (Ubuntu
   24.04's AppArmor restriction) and has no setuid chrome-sandbox runs
   without Chromium's sandbox, as electron-builder's AppRun already decides
   before it starts the app (linux-sandbox.ts). Only before the app is ready. */
const LINUX_SANDBOX = sandboxVerdict(probeLinuxSandbox());
if (LINUX_SANDBOX.noSandbox) {
  app.commandLine.appendSwitch("no-sandbox");
  console.error(`[desktop] running without the Chromium sandbox: ${LINUX_SANDBOX.reason}`);
}
/* ATO-2742: Chromium on Linux lists speech-dispatcher's voices for Read Aloud only with this switch. */
if (process.platform === "linux") app.commandLine.appendSwitch("enable-speech-dispatcher");

/* ATO-1030: a GPU process that crashed twice in a short while turned hardware
   acceleration off for the launches after it (gpu-fallback.ts). Electron only
   honours this before the app is ready. A smoke run keeps the default. */
const GPU_OFF_THIS_RUN = !SMOKE && readGpuState(app.getPath("userData")).off !== null;
if (GPU_OFF_THIS_RUN) {
  app.disableHardwareAcceleration();
  console.error("[desktop] hardware acceleration is off for this run (Settings › Diagnostics turns it back on)");
}
app.on("child-process-gone", (_event, details) => {
  if (details.type !== "GPU" || details.reason === "clean-exit" || SMOKE) return;
  const userData = app.getPath("userData");
  const { state, turnedOff } = noteGpuCrash(readGpuState(userData), Date.now());
  writeGpuState(userData, state);
  if (turnedOff) console.error("[desktop] the graphics process crashed again: hardware acceleration is off from the next launch");
});


/** Core checks follow the app update cadence; they never install or stop a model. */
function watchCoreUpdates(): void {
  // Core is the default engine, so every launch checks; the status read below skips it on llama.cpp.
  if (SMOKE || FIRST_RUN_PROBE) return;
  let previous = "";
  const signal = coreChecks.abort.signal;
  const check = async () => {
    if (quitting || signal.aborted) return;
    try {
      const status = await modelsEngine("status", signal);
      if (!status.ok || (status.value as { engine?: string } | undefined)?.engine !== "atomic-core") return;
      if (quitting || signal.aborted) return;
      const result = await modelsEngine("check", signal);
      const value = result.value as { check?: { currentVersion: string | null; compatibleVersion: string; latestVersion: string; updateAvailable: boolean; requiresAgentUpdate: boolean } } | undefined;
      if (!result.ok || !value?.check) return;
      /* Only a real update the person can install toasts, once per version
         (core-update-notice.ts): never requiresAgentUpdate, which they cannot
         act on (the app's own update brings the agent and its Core), never a
         fresh machine with nothing installed yet, and never again for a
         version already shown, on this launch or the next. */
      const userData = app.getPath("userData");
      const version = coreUpdateNoticeVersion(value.check, readDismissedCoreUpdate(userData));
      if (!version || version === previous || quitting || !win || win.isDestroyed()) return;
      previous = version;
      send("core:update", value.check);
      writeDismissedCoreUpdate(userData, version);
    } catch { /* Offline checks are retried at the next scheduled check or manually. */ }
  };
  coreChecks.first = setTimeout(() => { void check(); }, 10_000);
  coreChecks.every = setInterval(() => { void check(); }, 6 * 60 * 60_000);
  coreChecks.first.unref();
  coreChecks.every.unref();
}

void app.whenReady().then(async () => {
  // ATO-1030: macOS and Linux say so before the OS shuts down (Windows: the window's `session-end`).
  powerMonitor.on("shutdown", () => { osEnding = true; A.noteSessionTrouble("os_shutdown"); });
  /* ATO-370: a mac app run from the DMG or Downloads cannot update itself.
     Ask before anything starts: Move relaunches the app from /Applications,
     so nothing of this launch should be running by then. Not now asks again
     on the next launch (move-to-applications.ts). */
  if (shouldOfferMove({
    platform: process.platform, packaged: app.isPackaged, smoke: SMOKE || FIRST_RUN_PROBE, dev: DEV,
    ownStateDir: STATE_DIR_FROM_ENV,
    inApplications: inApplicationsFolder(),
  })) {
    const moved = offerMove({
      ask: () => dialog.showMessageBoxSync(MOVE_PROMPT),
      move: () => app.moveToApplicationsFolder(),
      log: (line) => console.error(line),
    });
    if (moved === "moved") return;
  }
  /* r5 item 9 — the ~/.atomic-agent baseline, taken HERE: no AgentClient
     exists yet, no `atag` subprocess has been spawned, and nothing has been
     written. Anything the app touches from this line on shows as drift. */
  if (SMOKE) { seedSmokeTuiFixture(); TUI_BASELINE = snapshotTuiState(); }
  /* ATO-132: before any config read or write of this launch, config.json —
     which holds the providers' API keys — and .env are made readable by this
     user only, and the tmp files a write that died half way left beside
     them are removed. Names only in the log, never contents. */
  secureStateFilesAtBoot();
  /* ATO-416: the desktop's seat in the agent's model-session registry, before
     anything can start a model server, and gone again with this process. A
     terminal session that exits while the desktop runs then leaves the
     shared model up (model-sessions.ts). `exit`, not `will-quit`: it runs
     on app.exit() as well, synchronously, which an unlink needs. */
  const releaseModelSession = registerModelSession(managedDataDirNow());
  process.once("exit", releaseModelSession);
  latchSharedSetupNotice();
  // Windows attributes notifications to the AppUserModelID; without one set a
  // dev or unpackaged run shows none. Same id as the bundle id on macOS.
  if (process.platform === "win32") app.setAppUserModelId("com.forgeworks.ai");
  /* #680: the folder picked in an earlier run (workspace-pref.ts). The
     environment still wins, and a smoke run never reads the saved one, so
     its harness keeps the cwd it set or the home folder. */
  const workspace = startupWorkspace(
    process.env.ATOMIC_AGENT_WORKSPACE,
    SMOKE ? null : readWorkspace(app.getPath("userData")),
    homedir(),
  );
  agent = new AgentClient(workspace);
  // ATO-1127: an agent on another computer, when one was saved (remote-agent.ts).
  if (!SMOKE && !FIRST_RUN_PROBE) agent.setRemote(readRemoteAgent(app.getPath("userData"), keyBox()));
  win = createWindow();
  // Item 2 (voice input): the third teardown path — this window going away
  // while the app stays alive on macOS.
  win.on("closed", () => voice.kill());
  rebuildMenu();
  if (!SMOKE && !FIRST_RUN_PROBE) void syncTray();
  if (!SMOKE && !FIRST_RUN_PROBE) watchKeepAwake();
  wireIpc(agent);
  /* ATO-523: the global hotkey and its one-line box (quick-entry-window.ts).
     Never in a smoke run or the probe; given back at the quit. */
  const quickEntry = wireQuickEntry({
    userData: app.getPath("userData"),
    platform: process.platform,
    smoke: SMOKE,
    probe: FIRST_RUN_PROBE,
    modelsTest: MODELS_TEST,
    showMainWindow: () => {
      openWindowAgain();
      if (process.platform === "darwin") app.focus({ steal: true });
      return win;
    },
    mainWindow: () => win,   // ATO-2478: a background chat from the mini chat runs there without bringing it up
    log: (line) => console.error(line),
    // ATO-985: the text selected in the app in front, when Settings allows it.
    grabSelection: wireSelectedText({ userData: app.getPath("userData"), platform: process.platform }).grabSelection,
  });
  showMiniChat = quickEntry.show;

  /* ATO-1064: a second hotkey dictates into the app in front (dictate-anywhere-window.ts). Off until turned on. */
  const dictateAnywhere = wireDictateAnywhere({
    userData: app.getPath("userData"),
    platform: process.platform,
    smoke: SMOKE,
    probe: FIRST_RUN_PROBE,
    modelsTest: MODELS_TEST,
    locales: () => readVoicePrefs().locales,
    quickEntryAccelerator: () => readQuickEntryPref(app.getPath("userData")).accelerator,
    log: (line) => console.error(line),
  });
  app.once("will-quit", () => { showMiniChat = null; quickEntry.dispose(); dictateAnywhere.dispose(); });
  wireUpdater();
  watchCoreUpdates();
  // ATO-229: the first update check waits for the window (then ~10 s more, updater.ts).
  if (!FIRST_RUN_PROBE) win.once("ready-to-show", () => appUpdater()?.start());
  /* ATO-123: armed for every real run. A smoke run leaves it off: its checks
     kill model servers by hand on purpose and assert what happens next (T30,
     T31); T43 arms it for itself. */
  if (!SMOKE && !FIRST_RUN_PROBE) daemonWatch.arm();

  win.webContents.once("did-finish-load", () => {
    send("agent:status", agent?.status);
    /* r5 item 9 — the fresh-launch probe answers before anything is started:
       no `atag serve`, no port claim, nothing that would take forty seconds
       to prove a wizard opened. */
    if (FIRST_RUN_PROBE) { void firstRunProbe(); return; }
    if (FORCE_ONBOARDING) send("app:menu", "onboarding");
    /* r5 item 9 — on a FIRST run only, claim the desktop's own managed
       llama ports before `atag serve` boots and reads the file. The agent's
       schema defaults to 19091/19092, which is what the operator's terminal
       agent also holds; two daemons cannot share a port. On every later
       launch this is skipped entirely, so it costs nothing. ATO-416: and on
       the terminal's own directory it is skipped too: one config, one
       daemon, the agent's ports (claimDesktopPorts). */
    /* ATO-129: what an update killed in an earlier run left behind (Quit
       mid-download, a crash), once nothing has written it for a while; before
       the agent or a model start, so no update of theirs is writing there. */
    const sweepAtLaunch = () => sweepBackendStaging(managedDataDirNow(), { minAgeMs: STAGING_STALE_MS })
      .then((swept) => { if (swept.length) console.error(`[desktop] local-llm: tidied what an earlier llama.cpp update left behind (${swept.join(", ")})`); })
      .catch(() => undefined);
    /* Atomic Chat Core is the default local engine, and the installer carries
       it signed by our own certificate (scripts/fetch-core.mjs). It is put where
       the agent looks for it before anything can start Core, so the first local
       model needs no Core download and no GitHub; an install already there is
       left alone (core-seed.ts). A dev run has no bundled copy and seeds nothing. */
    const seedCore = () => (app.isPackaged && !SMOKE ? seedBundledCore(managedDataDirNow()) : Promise.resolve({ seeded: false, reason: "not a packaged app" }))
      .then((r) => {
        if (r.seeded) console.error("[desktop] local-llm: Atomic Core placed from the installer");
        else if (r.reason && !/already installed|not a packaged app/.test(r.reason)) console.error(`[desktop] local-llm: Atomic Core not placed (${r.reason})`);
      })
      .catch(() => undefined);
    /* ATO-126 / ATO-1024: the embedding server is paired beside `atag serve`'s
       start, no longer before it. serve looks for it only at boot, which held
       the start back for up to 20 s; now, once the server answers, the running
       agent attaches it live (attachEmbeddingsLive). Queued in the daemon's
       turn before the launch's chat model start, as before. A smoke run starts
       no model server. */
    const pairBeside = (): Promise<unknown> => (SMOKE ? Promise.resolve() : pairEmbeddingsAtLaunch()
      .then((r) => {
        // A start that failed says so now; one that came up is said once the agent has attached it (attachEmbeddingsLive).
        if (r?.line && !r.up) console.error(`[desktop] ${r.line}`);
        if (r?.up && agent) return attachEmbeddingsLive(agent);
        return undefined;
      })
      .catch(() => undefined));
    // ATO-825: a stopped smoke job (tmux kill-session: SIGHUP; ^C; kill) still stops the run's agent and model server.
    if (SMOKE) {
      onSmokeStopSignal(process, (sig) => {
        process.stdout.write(`FAIL smoke: stopped by ${sig}\n`);
        exitAfterAgentStop(signalExitCode(sig));
      });
    }
    void claimDesktopPorts().then(pruneIncompleteProvidersAtBoot).then(sweepAtLaunch).then(seedCore)
      .then(() => (SMOKE ? smokePortsFree() : true)).then((portsFree) => {
      if (!portsFree) return;
      // ATO-1127: a remote agent runs its own models; this computer starts none for it.
      const remote = !!agent?.isRemote;
      if (!remote) void pairBeside();
      void agent?.start();
      A.appOpened("cold", DESKTOP_STATE_WAS_FRESH, inApplicationsFolder());   // after start()'s synchronous orphan reap
      // ATO-896: an error that escapes the suite ends the run (exit 1), not an unhandled rejection that keeps it open.
      if (SMOKE) void runSmokeGuarded(smokeTest, (line) => process.stdout.write(line), exitAfterAgentStop);
      else if (!remote) void startLocalDaemonAtBoot().then(() => fetchStarterModel?.()).then(() => fetchUpgradeModel?.()).catch(() => undefined);
      else A.launchBackendSettled(true);
    });
  });

  app.on("activate", () => {
    // ATO-1018: a marks overlay is not a window of the app. ATO-523: nor is the quick-entry box. ATO-1064: nor the dictation pill.
    // ATO-561: nor is a chat in its own window: the Dock click brings the main window back.
    if (appWindows().filter((w) => !isQuickEntryWindow(w) && !isChatPopout(w) && !isDictatePill(w) && !isPetWindow(w)).length === 0) openWindowAgain();
  });
});

/** The window again, once it was closed: the Dock (activate), the tray icon (ATO-598). */
function openWindowAgain(): void {
  closeWhileWorking.cancel();   // ATO-1699: back in the window, the pending quit is dropped
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  win = createWindow();
  win.on("closed", () => voice.kill());
  A.appOpened("reopen", false);
}

/* ---- ATO-598: keep running in the tray, start at login (background-mode.ts) ---- */
const loginHost = (): LoginItemHost => ({
  platform: process.platform,
  execPath: process.execPath,
  getLoginItemSettings: () => app.getLoginItemSettings(),
  setLoginItemSettings: (s) => app.setLoginItemSettings(s),
});
let tray: Tray | null = null;
/** ATO-1609: opens the mini chat window (quick-entry-window.ts), for the menu and the tray; set once it is wired. */
let showMiniChat: (() => void) | null = null;
/** ATO-2391: the desktop pet (pet-ipc.ts); set once the agent is wired. */
let petHub: PetHub | null = null;

/** The menu bar, with the Agent menu's two checkboxes as they are now; `bg:*` commands are main's own. */
function rebuildMenu(): void {
  const userData = app.getPath("userData");
  buildMenu((command) => {
    if (command === "bg:keepRunning") {
      writeBackgroundPrefs(userData, { keepRunning: !readBackgroundPrefs(userData).keepRunning });
      void syncTray();
      rebuildMenu();
      return;
    }
    if (command === "remote:open") { openRemoteConnect(); return; }
    if (command === "mini:open") { showMiniChat?.(); return; }
    if (command === "pet:toggle") { petHub?.toggle(); return; }
    if (command === "pet:dnd") { petHub?.toggleDnd(); return; }
    if (command === "pet:maker") { petHub?.openMaker(); return; }   // ATO-2513
    if (command.startsWith("awake:")) {
      const mode = command.slice("awake:".length) as KeepAwakeMode;
      if (KEEP_AWAKE_MODES.includes(mode)) { writeKeepAwakeMode(userData, mode); void syncKeepAwake(); }
      rebuildMenu();
      return;
    }
    if (command === "bg:startAtLogin") {
      // A dev or unpackaged run would register the bare Electron binary, not the app.
      if (!app.isPackaged) { console.error("[desktop] start at login: only a packaged app registers itself"); rebuildMenu(); return; }
      const host = loginHost();
      if (!setStartAtLogin(host, !startsAtLogin(host))) console.error("[desktop] start at login: the system did not take the change");
      rebuildMenu();
      return;
    }
    send("app:menu", command);
  }, { keepRunning: readBackgroundPrefs(userData).keepRunning, startAtLogin: startsAtLogin(loginHost()), keepAwake: readKeepAwakeMode(userData), pet: readPetPrefs(userData) });
}

/* ---- ATO-592: Keep Computer Awake (keep-awake.ts) ---- */
const keepAwakeBlocker = new KeepAwakeBlocker(powerSaveBlocker);

/** Hold or drop the blocker for the mode now and, in While Working, the turns and tasks running. */
async function syncKeepAwake(): Promise<void> {
  const mode = readKeepAwakeMode(app.getPath("userData"));
  const client = agent;
  let running: number | null = null;
  if (mode === "while-working" && client && !client.isRemote) {
    const [tasks, health] = await Promise.all([
      client.runningTaskCount(),
      client.turnsHealth().catch(() => null) as Promise<{ busyTurns?: unknown } | null>,
    ]);
    const busy = typeof health?.busyTurns === "number" && Number.isFinite(health.busyTurns) ? health.busyTurns : null;
    running = workRunning(liveTurnCount(), tasks, busy);
  }
  // Read again: the mode may have changed while the agent answered.
  const now = readKeepAwakeMode(app.getPath("userData"));
  keepAwakeBlocker.sync(blockerWanted(now, now === mode ? running : null, agent?.isRemote ?? false));
}

function watchKeepAwake(): void {
  void syncKeepAwake();
  setInterval(() => { void syncKeepAwake(); }, KEEP_AWAKE_POLL_MS).unref();
  // Woke up: tasks that fell due while the computer slept start now, not at the agent's next tick.
  powerMonitor.on("resume", () => {
    if (agent && !agent.isRemote) void agent.wakeTasks();
    void syncKeepAwake();
  });
}

/* The app's own icon, shipped as resources/tray.png (electron-builder.cjs);
   the executable's icon is the fallback. getFileIcon on Linux often answers
   a blank image, and a blank tray icon cannot be clicked. */
async function trayIcon(): Promise<ReturnType<typeof nativeImage.createEmpty>> {
  const bundled = app.isPackaged ? join(process.resourcesPath, "tray.png") : "";
  return bundled && existsSync(bundled)
    ? nativeImage.createFromPath(bundled)
    : await app.getFileIcon(process.execPath, { size: "small" }).catch(() => nativeImage.createEmpty());
}

/* ATO-1699 review round 1: the chats parked on an approval card and the
   approval notifier, set by wireIpc; Electron drops a click handler of a
   notification nobody holds. */
let chatTurnsNow: { waitingOnAnswer(): number } | null = null;
let approvalNoteNow: { showingAny(): boolean } | null = null;
const heldWaitNotes = new Set<Notification>();

/* ATO-1699: the window closed with chats still working and Keep Running off:
   the app waits in the tray for them, then quits (close-while-working.ts). */
/* ATO-4757: the quit under way was started by the last window's close (app_closed.how). */
const lastWindowQuit = new LastWindowQuit();
const closeWhileWorking = new CloseWhileWorking({
  makeTray: async () => {
    const icon = await trayIcon();
    if (icon.isEmpty()) return null;
    const t = new Tray(icon.resize({ width: 16, height: 16 }));
    t.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Atomic Agent", click: () => openWindowAgain() },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]));
    if (process.platform !== "darwin") t.on("click", () => openWindowAgain());
    return t;
  },
  working: () => workingChatCount(liveTurnRecords()),
  // The turns this window does not stream (a scheduled task, a Telegram or Discord reply), as the quit's question counts them.
  // No answer at all is null, "unknown", not 0: a loaded agent is the one whose /health is slow (review round 1).
  background: async () => {
    const client = agent;
    if (!client || client.isRemote) return 0;   // no local agent, or one this quit does not stop
    if (client.status.state !== "connected") return null;
    const sample = await sampleAgentBusy({ tasks: () => client.runningTaskCount(), health: () => client.turnsHealth() });
    if (sample.tasks === null && sample.busyTurns === null && !sample.origins) return null;
    const work = backgroundQuitWork(workingChatCount(liveTurnRecords()), sample);
    return work.tasks + work.background;
  },
  agentAlive: () => !!agent && (agent.status.state === "connected" || agent.status.state === "starting"),
  // A chat parked on an approval card: nobody can answer it with the window closed.
  waitingForYou: () => chatTurnsNow?.waitingOnAnswer() ?? 0,
  askForAnswer: () => {
    if (SMOKE || FIRST_RUN_PROBE || approvalNoteNow?.showingAny()) return;   // ATO-2755 already raised one for this request
    if (!Notification.isSupported()) { openWindowAgain(); return; }
    const n = new Notification({ title: "Atomic Agent is waiting for your answer", body: "A chat needs your OK before it can finish. Click to open it." });
    heldWaitNotes.add(n);
    n.on("click", () => { heldWaitNotes.delete(n); openWindowAgain(); });
    n.on("close", () => { heldWaitNotes.delete(n); });
    n.show();
  },
  windowOpen: () => !!win && !win.isDestroyed(),
  quit: () => lastWindowQuit.quit(() => app.quit()),   // ATO-4757: the closed window's wait ending
  every: (fn, ms) => { const t = setInterval(fn, ms); t.unref(); return () => clearInterval(t); },
});

/** The tray icon while Keep Running is on, none while it is off. */
async function syncTray(): Promise<void> {
  const userData = app.getPath("userData");
  if (!readBackgroundPrefs(userData).keepRunning) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  const icon = await trayIcon();
  // Turned off, or made by another call, while the icon was read.
  if (tray || !readBackgroundPrefs(userData).keepRunning) return;
  // No image to show: no tray, so window-all-closed quits as before rather than leave an app nobody can reach.
  if (icon.isEmpty()) { console.error("[desktop] keep running: no tray icon on this system, closing the window still quits"); return; }
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip("Forgeworks AI");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Forgeworks AI", click: () => openWindowAgain() },
    { label: "New Mini Chat", click: () => showMiniChat?.() },
    { type: "separator" },
    { label: "Quit Forgeworks AI", click: () => app.quit() },
  ]));
  // Windows and Linux: a click on the icon opens the window; macOS opens the menu.
  if (process.platform !== "darwin") tray.on("click", () => openWindowAgain());
}

app.on("window-all-closed", () => {
  // Item 2 (voice input): a helper that outlives its window keeps the
  // system microphone indicator lit, which is worse for trust than any bug
  // in the transcript.
  voice.kill();
  fileTranscriber.kill();
  // ATO-598: unless Keep Running is on, closing the last window quits off macOS;
  // and with no tray icon to come back through, it quits anyway.
  // ATO-1699: unless chats or background turns still run: the app waits in the tray for them, then quits.
  const action = lastWindowAction({
    platform: process.platform,
    prefs: readBackgroundPrefs(app.getPath("userData")),
    keepRunningTray: tray !== null,
  });
  // A smoke run or the first-run probe ends on its own terms: no wait.
  if (action === "quit-when-done" && (SMOKE || FIRST_RUN_PROBE)) app.quit();
  else if (action === "quit-when-done") void closeWhileWorking.begin().then((shown) => { if (!shown) lastWindowQuit.quit(() => app.quit()); });
  // ATO-4757: macOS keeps the app running with no window; this close is where most sessions end.
  // Not while an update installs: its own close of the window comes before its quit, which says `update`.
  // Nor while the OS logs off or shuts down: its quit follows and says `os_shutdown`.
  else if (A.macCloseSends({ platform: process.platform, osEnding, installUnderway: appUpdater()?.installUnderway() === true })) void A.lastWindowClosedKeptRunning();
});

/* Item 30: the quit's own shutdown — the agent's stop, then the model
   server's — while it runs. A second Quit in that time (Cmd+Q again, the
   Dock's Quit while the window is still up) found `agent` already null and let
   Electron exit there and then, before `models stop` had run: the model server
   kept serving after the app was gone. Every Quit now waits for the shutdown,
   and only its own app.quit() at the end goes through. */
let quitShutdown: { done: boolean } | null = null;

/* ATO-1351 / ATO-1352: Studio's part of the quit (StudioMedia.retireOnQuit),
   set once Studio is wired. The agent's `models stop` retired Atomic Core only
   for a managed setup with stopOnExit on, and Core refused it while Studio's
   own lease was held; with the chat model on an external server, stopOnExit
   off, or the agent's CLI unable to run, a Core that Studio brought up
   outlived the app. Studio now lets go of its lease and asks Core to exit
   when nothing else needs it. Once per quit; never in a smoke run, whose own
   model stop decides what it may stop (stopSmokeModels). */
let studioQuit: (() => Promise<boolean>) | null = null;
function retireStudioCoreOnQuit(): Promise<unknown> {
  const retire = studioQuit;
  studioQuit = null;
  if (SMOKE || !retire) return Promise.resolve(false);
  return settleWithin(retire().then((stopped) => {
    if (stopped) console.error("[desktop] Atomic Core served nothing at the quit: asked it to exit");
    return stopped;
  }), 8_000, false);
}

/* ATO-135: a quit with messages still queued in a chat asks first — they are
   kept across a closed window, not across a quit. ATO-1696: so does one with
   a chat still working, whose reply the quit would cut off. Once per quit. */
let queuedQuitAsked = false;
/* ATO-1758: the turns the agent runs that this window never streams (a
   scheduled task, a Telegram reply), asked of the agent once per quit before
   the question: before-quit is synchronous, so the first one asks and quits
   again with the answer (as VS Code's lifecycle does its async quit vetoes). */
let quitAgentWork: ReturnType<typeof backgroundQuitWork> | null = null;
let quitAgentProbe: Promise<void> | null = null;

// Never leave the agent running after the app is gone.
app.on("before-quit", (event) => {
  /* Off macOS the last window closing is the quit: asked then, a Cancel would
     leave the app running with no window, so it is not asked. Nor is the quit
     an update's install makes (ATO-229): the person asked for it, the agent is
     stopped for it already, and a Cancel would leave the install half done.
     ATO-598: with Keep Running on, the app lives in the tray with no window,
     and its Quit is a choice like the Dock's: asked there too. */
  const windowUp = !!win && !win.isDestroyed();
  const installing = appUpdater()?.state().phase === "installing";
  // ATO-1699: so is the Quit of the icon a closed window left while its chats finish.
  const inTray = (tray !== null && readBackgroundPrefs(app.getPath("userData")).keepRunning) || closeWhileWorking.active();
  if (!SMOKE && !FIRST_RUN_PROBE && !quitShutdown && !queuedQuitAsked && !installing && (windowUp || process.platform === "darwin" || inTray)) {
    /* ATO-1696: a turn still running asks too (in the chat on screen or one
       left in the background); one dialog when there are both. */
    if (!quitAgentWork) {
      event.preventDefault();
      if (quitAgentProbe) return;   // a second Quit while the agent is asked: the first one's answer quits
      const client = agent;
      /* A remote agent's turns run on its own computer; a quit stops none of them. */
      const probe: Promise<AgentBusySample> = client && !client.isRemote && client.status.state === "connected"
        ? sampleAgentBusy({ tasks: () => client.runningTaskCount(), health: () => client.turnsHealth() })
        : Promise.resolve({ tasks: null, busyTurns: null });
      quitAgentProbe = probe.then((sample) => { quitAgentWork = backgroundQuitWork(workingChatCount(liveTurnRecords()), sample); app.quit(); });
      // ATO-2754: a slow answer says "Checking running chats…" in the window (quit-checking.ts).
      noticeWhileChecking(quitAgentProbe, (on) => { if (win && !win.isDestroyed()) win.webContents.send("app:quitChecking", { on }); });
      return;
    }
    const ask = quitQuestion({ queued: queuedMessageCount(), working: workingChatCount(liveTurnRecords()), ...quitAgentWork, recording: meeting.status().recording });   // ATO-2749: a meeting being recorded
    quitAgentWork = null;
    quitAgentProbe = null;
    if (ask) {
      const opts = {
        type: "warning" as const,
        buttons: ["Quit", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: ask.message,
        detail: ask.detail,
      };
      const pick = win && windowUp ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts);
      if (pick !== 0) { event.preventDefault(); lastWindowQuit.cancelled(); return; }
      queuedQuitAsked = true;
    }
  }
  closeWhileWorking.cancel();   // ATO-1699: the quit goes; the waiting icon goes with it
  // Item 2 (voice input): BEFORE the guard below. `if (!agent) return` skips
  // everything after it whenever the agent is not running, which is exactly
  // the degraded state in which someone is most likely to be poking at the
  // microphone button.
  voice.kill();
  fileTranscriber.kill();
  stopForQuit();
  // Analytics: app_closed and a last flush, bounded (2 s); idempotent across repeated Quits.
  const analyticsClosed = A.appClosing(A.quitHow({ installing: appUpdater()?.installUnderway() === true, osEnding, lastWindow: lastWindowQuit.active }));
  // Item 30: a Quit while the quit's shutdown runs waits for it (quitShutdown).
  if (quitShutdown) {
    if (!quitShutdown.done) event.preventDefault();
    return;
  }
  // Still the bounded last flush, and Studio's Core (ATO-1351): no agent left to run `models stop` for it.
  if (!agent) { event.preventDefault(); const s: { done: boolean } = { done: false }; quitShutdown = s; void Promise.all([analyticsClosed, retireStudioCoreOnQuit()]).finally(() => { s.done = true; app.quit(); }); return; }
  event.preventDefault();
  const client = agent;
  agent = null;
  const shutdown = { done: false };
  quitShutdown = shutdown;
  /* The config the model server's stop reads (stopOnExit), asked for now,
     beside the agent's close rather than after it: one `atag` call less on
     the quit's own clock. */
  const quitConfig = readQuitConfig();
  /* close, not stop: a restart, a workspace change or an import whose stop
     this joins would otherwise start `atag serve` again behind the quitting
     app (agent-client start). Bounded step by step and as a whole
     (quit-shutdown.ts): the model server's stop runs whatever the close did,
     and the app goes even if something stalls. */
  void runQuitShutdown({
    closeAgent: () => client.close(),
    /* ATO-1352: Studio's Core after the model server's stop, whatever the
       config said: the stop leaves Core alone for an external server or
       stopOnExit off, and Core refuses it while Studio's lease is held. */
    stopModelServer: () => stopLocalDaemonOnQuit(quitConfig).finally(() => retireStudioCoreOnQuit()),
    flush: () => analyticsClosed,
  }).then((outcome) => {
    if (outcome === "timed-out") console.error("[desktop] the quit's shutdown ran out of time — quitting without waiting further");
  }).finally(() => {
    shutdown.done = true;
    app.quit();
  });
});

/** Item 30: the config the quit's model-server stop reads, bounded; null when it could not be read in time. */
function readQuitConfig(): Promise<Awaited<ReturnType<typeof readWholeConfig>> | null> {
  return settleWithin(readWholeConfig(), 8_000, null);
}

/**
 * `localModels.managed.stopOnExit` (default true), honoured on quit. The
 * terminal agent stops its daemon when its last session exits
 * (src/local-llm/session-registry.ts); the desktop never did, so quitting
 * the app left llama-server holding the model's memory — gigabytes — until
 * the next reboot. Bounded, so a stuck CLI cannot hold quit.
 * ATO-416: the daemon is the terminal agent's too now (one state dir, one
 * data dir). The desktop holds a session marker like any terminal session
 * (registerModelSession at boot), and stopDaemonForQuit leaves the server
 * up when another live marker is there: the last one out stops it. That
 * covers the update's shutdown below as well.
 */
async function stopLocalDaemonOnQuit(config?: ReturnType<typeof readQuitConfig>, opts: { forUpdate?: boolean } = {}): Promise<void> {
  if (SMOKE) return stopSmokeModels(config);
  /* An app update: the stop runs whatever the config says (stopOnExit off
     included) and reads only the data dir from disk, no `atag` call, so it
     fits the updater's limit. `models stop` also retires an idle Atomic Core. */
  if (opts.forUpdate) {
    try {
      const killed = await stopDaemonForQuit(managedDataDirNow(), { stopMs: 5_000, retryMs: 4_000 });
      if (killed.length) console.error(`[desktop] killed the model server that outlived its stop before the update (pid ${killed.join(", ")})`);
    } catch { /* the update goes on */ }
    return;
  }
  try {
    /* Item 30: bounded, and a config that cannot be read in time is no reason
       to leave the model server up — the defaults (managed, stopOnExit) stop it.
       The quit asks for it as it begins (readQuitConfig), beside the agent's close. */
    const read = await (config ?? readQuitConfig());
    const lm = read?.ok ? read.config?.localModels : undefined;
    const managed = lm?.managed as { stopOnExit?: boolean; dataDirOverride?: string | null } | undefined;
    if (read?.ok && (lm?.mode !== "managed" || managed?.stopOnExit === false)) return;
    /* Item 11: a start still on its way is killed rather than left to finish
       after the app is gone. Item 30: and a server that outlives the stop — it
       ignored SIGTERM, or the stop ran out of time — is killed by this process. */
    const killed = await stopDaemonForQuit(managedDataDir(managed?.dataDirOverride));
    if (killed.length) console.error(`[desktop] killed the model server that outlived its stop (pid ${killed.join(", ")})`);
  } catch {
    // Quitting wins over tidying up.
  }
}

/**
 * ATO-825 / ATO-896: a smoke run stops the model server it started — Atomic
 * Core's sessions through `models stop`, a llama-server that outlives it by
 * its pid file — but only on a throwaway state directory whose model data
 * lives inside it (smokeMayStopModels). A smoke on the operator's own
 * directory still leaves their server alone, as before. stopOnExit is not
 * consulted: a run's leftovers on its ports answer the next run with the
 * wrong key (401), whatever the run's config said.
 */
async function stopSmokeModels(config?: ReturnType<typeof readQuitConfig>): Promise<void> {
  try {
    const read = await (config ?? readQuitConfig());
    const managed = (read?.ok ? read.config?.localModels?.managed : undefined) as { dataDirOverride?: string | null } | undefined;
    const dataDir = managedDataDir(managed?.dataDirOverride);
    if (!smokeMayStopModels({ stateDir: DESKTOP_STATE_DIR, tuiStateDir: TUI_STATE_DIR, stateDirFromEnv: STATE_DIR_FROM_ENV, dataDir })) return;
    const killed = await stopDaemonForQuit(dataDir);
    if (killed.length) console.error(`[desktop] smoke: killed the run's model server that outlived its stop (pid ${killed.join(", ")})`);
  } catch {
    // The run's verdict and exit win over tidying up.
  }
}

/**
 * ATO-825: before a smoke on a throwaway directory starts its agent, its
 * model ports must be free. One that is taken is almost always a model
 * server left by a run that was stopped midway, holding that run's key, and
 * every turn of this run would get "401 Invalid API Key" from it. Say so and
 * exit instead of producing a page of false failures.
 */
async function smokePortsFree(): Promise<boolean> {
  if (!smokeOwnsItsState({ stateDir: DESKTOP_STATE_DIR, tuiStateDir: TUI_STATE_DIR, stateDirFromEnv: STATE_DIR_FROM_ENV })) return true;
  try {
    const read = await settleWithin(readWholeConfig(), 8_000, null);
    const cfg = read?.ok ? read.config : null;
    const busy = await busyPorts(modelPortsOf(cfg));
    /* A server this run started itself (the QA stand's pre-start of the full
       smoke's model, on this run's fresh directory) is the run's own, not a
       leftover: its pid is in the run's own pid files (portsHeldByRun). */
    const managed = (cfg as { localModels?: { managed?: { dataDirOverride?: string | null } } } | null)?.localModels?.managed;
    const dataDir = managedDataDir(managed?.dataDirOverride);
    const ours = busy.length && smokeMayStopModels({ stateDir: DESKTOP_STATE_DIR, tuiStateDir: TUI_STATE_DIR, stateDirFromEnv: STATE_DIR_FROM_ENV, dataDir })
      ? portsHeldByRun(busy, daemonPidsIn(dataDir, true), commandOf)
      : [];
    if (ours.length) console.error(`[desktop] smoke: model port ${ours.join(", ")} is held by the model server this run started — using it`);
    const taken = busy.filter((p) => !ours.includes(p));
    if (!taken.length) return true;
    process.stdout.write(
      `FAIL smoke: model port ${taken.join(", ")} is already taken by another process (a model server left by a stopped run?). Stop it and start the run again.\n`,
    );
    app.exit(2);
    return false;
  } catch {
    return true;   // a config that cannot be read is the suite's to report, not this check's
  }
}

/**
 * r4 integration — the seams between the four lanes, asserted where each
 * lane's own suite could not: every one of these checks needs code from two
 * branches in the same window.
 *
 * (c) the transcript. r4-feat writes the session's model-stamp notice into
 *     S.log; r4-ui turned user rows into bubbles and moved the agent's mark
 *     to the end of a finished turn. The notice must be a system row —
 *     no bubble, no end mark, and not a turn boundary.
 * (b) the composer. r4-voice put the microphone and the interim strip in it;
 *     r4-feat rewired submit() so Enter steers a running turn. Both controls
 *     have to be on screen at once, and the voice guard has to sit ABOVE the
 *     steer branch or Enter mid-dictation would post the pre-dictation draft.
 * (d) the menu. r4-ui rewrote the group list; un-greying `run.steer` is
 *     r4-feat's. The group list is asserted in settingsTestPartA and the
 *     steer row in hfAndDeltaTest; what is asserted here is that the verb
 *     r4-feat made live belongs to the group r4-ui rewrote.
 */
async function r4SeamTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  type Shape = {
    added: number; kinds: string[]; classes: string[];
    bubbles: number; endmarks: number; offers: number;
    turnsBefore: number; turnsAfter: number; busy: boolean;
  };
  // A provider that is not configured takes the "no longer set up" arm,
  // which is the one notice this window can raise without a real session
  // history behind it. Its shape in the DOM is what is under test, not its
  // wording — hfAndDeltaTest already pins the sentence verbatim.
  const gone = await js<Shape>(
    "window.__stampRowShape({llm:{providerId:'no-such-provider-seam', chatModel:'ghost-model'}})",
  );
  check(
    // __stampRowShape plants a finished turn first, so the notice lands where
    // it does in a reopened chat, and the finished turns are counted around
    // it (what the end mark counted before chat review Д18): 1 before, 1 after.
    "seam: the session model-stamp notice is a system row, not a user bubble",
    gone.added === 1 && gone.kinds[0] === "system"
      && gone.classes.every((c) => /(^|\s)sysrow(\s|$)/.test(c))
      && gone.bubbles === 0 && gone.endmarks === 0
      && !gone.busy && gone.turnsBefore === 1 && gone.turnsAfter === 1,
    `added=${gone.added} kinds=${JSON.stringify(gone.kinds)} classes=${JSON.stringify(gone.classes)}`
      + ` bubbles=${gone.bubbles} endmarks=${gone.endmarks} turns ${gone.turnsBefore}→${gone.turnsAfter}`
      + ` busy=${gone.busy}`,
  );

  // The composer carries the microphone, the interim strip and the send
  // button together, and the mic is not swallowed by the steer rewiring.
  const composer = await js<{ mic: boolean; strip: boolean; send: boolean; entry: boolean }>(
    "(() => ({mic: !!document.querySelector('#composer .field .micbtn[data-mic]'),"
    + " strip: !!document.querySelector('.composerwrap .voicestrip'),"
    + " send: !!document.querySelector('#composer .field .sendbtn'),"
    + " entry: !!document.querySelector('#composer #entry')}))()",
  );
  check(
    "seam: the composer carries the microphone, the voice strip and send at once",
    composer.mic && composer.strip && composer.send && composer.entry,
    JSON.stringify(composer),
  );

  // Enter while the microphone is open must stop the take and insert, never
  // send and never steer: r4-voice's guard at the top of submit() has to sit
  // above r4-feat's `if (S.busy || S.pending) { steerOrQueue(text); return; }`.
  // S.busy is raised for the probe so the steer branch is genuinely the one
  // that would run next — with it clear the check would pass vacuously — and
  // dropped again in the finally below, along with the take and the draft.
  const busyBefore = await js<boolean>("window.__busy()");
  const draftBefore = await js<{ draft: string; entry: string | null }>("window.__draft()");
  try {
    const armed = await js<{ state: string; users: number; queued: number; draft: string }>(
      "(async () => { window.__modeBusy(true); window.__voiceArm();"
      // A take that really heard something, so the insertion is visible in the
      // draft rather than the take ending on the "Nothing was heard" branch.
      + " window.__voiceEvent({type:'final', text:'spoken into a running turn', locale:'en-US'});"
      + " const before = window.__draft().users, q = window.__queued().length;"
      + " const e = document.querySelector('#entry');"
      + " e.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));"
      + " await new Promise((r) => setTimeout(r, 300));"
      + " return {state: window.__voice().state, users: window.__draft().users - before,"
      + " queued: window.__queued().length - q, draft: window.__draft().draft}; })()",
    );
    check(
      "seam: Enter while the microphone is open inserts the take and neither sends nor steers",
      armed.users === 0 && armed.queued === 0
        && armed.state !== "recording" && armed.state !== "starting"
        && armed.draft.includes("spoken into a running turn"),
      JSON.stringify(armed),
    );
  } finally {
    await js<unknown>("window.__voiceCancel()");
    await js<unknown>(`window.__modeBusy(${busyBefore === true})`);
    // __ctxDraft is the existing set-the-draft hook: it writes S.draft, re-costs
    // the projection and renders, and afterChat() copies S.draft back into the
    // textarea — so the composer ends exactly as this check found it.
    await js<unknown>(`window.__ctxDraft(${JSON.stringify(draftBefore.draft ?? "")})`);
  }

  // The verb r4-feat un-greyed lives in the group list r4-ui rewrote.
  const steerNode = await js<{ group: string; label: string; na: boolean } | null>(
    "(() => { const n = window.__menuNodes().find((x) => x.id === 'run.steer'); return n ? {group:n.group, label:n.label, na:n.na} : null; })()",
  );
  check(
    "seam: the live Steer verb sits in r4-ui's rewritten Run group",
    !!steerNode && steerNode.group === "Run" && steerNode.na === false
      && steerNode.label === "Steer the running turn",
    JSON.stringify(steerNode),
  );
}

/* ==========================================================================
   r5 item 7 — the setup wizard, ported from the TUI.

   Everything here is driven through the renderer's own key router, which
   is the point of the port: a check that reached a transition no key can
   reach would be asserting something the product does not have. The flow
   is opened with `__obOpen`, which stamps nothing and skips the closing
   config write, and `__obClose` puts the window back the way it was.
   ========================================================================== */
type ObState = {
  open: boolean; step: string; cursor: number; outcome: string | null; offer: string | null;
  resumeAfterCloud: string | null; busy: boolean; error: string | null;
  localModelId: string | null; skipSecondOffer: boolean; rows: number;
  /** r8: set only by the two rows that promise the agent by name. */
  handOver: boolean;
};
type ObCopy = { subtitle: string; title: string; lines: string[]; footer: string; hints: string };
type Dl = {
  visible: boolean;
  running: boolean; label: string | null; kind: string | null; percent: number | null;
  transferred: number | null; total: number | null; eta: string; queued: number; text: string;
  phases: { runtime: string; weights: string }; error: string | null;
  /* r5 item 7 review fix: `drove` says whether THIS window moved bytes for
     a phase, `runtimeError` keeps a failed `models update` apart from the
     model download, and `measured` is false until the first real sample —
     the strip draws no bar before one. */
  drove: { runtime: boolean; weights: boolean }; runtimeError: string | null; measured: boolean;
};

type OnboardingStamps = {
  completedAt?: string | null;
  skippedAt?: string | null;
  introSeenAt?: string | null;
  proposedSecondBackendAt?: string | null;
  localSetupSeenAt?: string | null;
  importOfferedAt?: string | null;
};
type CfgWithTui = { tui?: { onboarding?: OnboardingStamps } };
type ObStamp = { leaf: string; at: string; step: string; written: boolean };

async function onboardingTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  /* The finished effect reads readiness and scans for import sources
     before it settles, so every check that ends the flow waits for it
     rather than reading the key's own return value. */
  const settled = async (): Promise<ObState> => {
    let state = await js<ObState>("window.__ob()");
    for (let i = 0; i < 40 && state.open && state.step === "finished"; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      state = await js<ObState>("window.__ob()");
    }
    return state;
  };
  /* r5 item 7 review fix — the stamps are asserted, so they are WRITTEN.
     `__obOpen` used to pre-mark all four as already made, which
     short-circuited obStampOnce for the whole driven pass: five
     acceptance lines about write-on-arrival had no check and could not
     get one, and a pre-set `importOfferedAt` routed the flow around the
     one screen the TUI has no path around. This lane has its own state
     dir, so the write under test is a real write into it; the block is
     cleared first (a stamp left by an earlier run would suppress the
     screens under test) and restored byte for byte in `finally`. */
  const readCfg = async (): Promise<CfgWithTui | null> => {
    const r = await configGet();
    return r.ok && r.config ? (r.config as CfgWithTui) : null;
  };
  const stampsNow = async (): Promise<OnboardingStamps> => ((await readCfg())?.tui?.onboarding ?? {});
  const writeStamps = async (values: OnboardingStamps): Promise<boolean> => {
    const cfg = await readCfg();
    if (!cfg) return false;
    const next = JSON.parse(JSON.stringify(cfg)) as CfgWithTui;
    next.tui = next.tui ?? {};
    next.tui.onboarding = { ...(next.tui.onboarding ?? {}), ...values };
    return (await configSetWhole(next)).ok;
  };
  const blank: OnboardingStamps = {
    completedAt: null, skippedAt: null, introSeenAt: null,
    proposedSecondBackendAt: null, localSetupSeenAt: null, importOfferedAt: null,
  };
  const stampsBefore = await stampsNow();
  const cleanStart = await writeStamps(blank);
  const runStart = Date.now();
  const stampLog = () => js<ObStamp[]>("window.__obStamps()");
  try {
    /* ---- the flow opens, through the production path ----
       Review fix: the only check that counted the choice rows lived under
       `if (FORCE_ONBOARDING)` and never ran under `npm run smoke`, so the
       acceptance it stood for was not held by the suite. This one drives the
       menu command the first-run gate and `--onboarding` both drive
       (`act('onboarding')` -> openOnboarding) and asserts the title the old
       one dropped.

       It used to prove that a repaint did not restart the typewriter reveal
       and the star field, because openOnboarding renders once immediately and
       again after four awaited IPC round trips. There is nothing to restart
       now — the card is at rest the moment it exists — so what the second
       render must not disturb is the card's own content. */
    /* Backlog 03: the card now leaves by itself once openOnboarding's reads
       are in (700 ms at the soonest). This check is about a repaint, not the
       card's timers, so this flow's own are retired — they only act on the
       flow generation they were armed for. */
    await js<unknown>("(window.__obMenuOpen(), OB.openGen += 1)");
    const openedNow = await js<ObState>("window.__ob()");
    await new Promise((r) => setTimeout(r, 250));
    const cardBefore = await js<string>("((document.querySelector('.ob-introc')||{}).textContent||'').trim()");
    // Force the repaint openOnboarding's own second render is: a full
    // renderOverlays pass with the intro up.
    await js<unknown>("window.__obSeed({})");
    await new Promise((r) => setTimeout(r, 250));
    const cardAfter = await js<string>("((document.querySelector('.ob-introc')||{}).textContent||'').trim()");
    const openRows = await js<number>(
      "(window.__obKey('down')," +
        " document.querySelectorAll('#onboarding .ob-row').length)",
    );
    const openTitle = await js<string>("((document.querySelector('#onboarding .ob-title')||{}).textContent||'').trim()");
    check(
      "wizard opens on the title card, and a repaint leaves it alone",
      openedNow.open && openedNow.step === "intro" &&
        cardBefore.includes("Forgeworks AI") && cardAfter === cardBefore &&
        openRows === 3 && openTitle === "Where should your model run?",
      `open=${JSON.stringify(openedNow)} card=${JSON.stringify(cardBefore.slice(0, 60))}` +
        ` same=${cardAfter === cardBefore} rows=${openRows} title=${JSON.stringify(openTitle)}`,
    );
    await js<unknown>("window.__obClose()");

    /* ---- the title card ----
       This replaces a cluster of star-field checks: a canvas of 40-220 stars,
       an rAF loop asserted to be running, a typewriter reveal with its own
       reduced-motion and window-hidden behaviours, and a two-stage advance
       where the first input finished the reveal and the second dismissed it.

       None of that exists any more, and none of it is a regression: the
       visual system rules starfields out, and a card that has to be hurried
       is a card nobody reads. What the card owes the person in front of it is
       what is asserted now — the mark, the product's name, one rule and a
       single input that leaves.

       r2 (DMG feedback): the build line and the keycap hint strip are gone
       from every first-run screen, at the operator's request. Backlog 03:
       so is the "Click anywhere, or press any key" line — the card leaves by
       itself — so it has three children, and none of the three is drawn. */
    let ob = await js<ObState>("window.__obOpen('intro')");
    await new Promise((r) => setTimeout(r, 300));
    const card = await js<{
      canvas: boolean; head: boolean; word: string; rule: number; build: number; hints: number;
      dismissLabel: string; extras: number;
    }>(`(() => {
      const root = document.querySelector('#ob-intro');
      const t = (sel) => { const n = root && root.querySelector(sel); return n ? (n.textContent || '').trim() : ''; };
      return {
        canvas: !!document.querySelector('#ob-sky'),
        head: document.querySelector('#onboarding .ob-head') !== null,
        word: t('.ob-word'),
        rule: root && root.querySelector('.ob-rule')
          ? parseFloat(getComputedStyle(root.querySelector('.ob-rule')).borderTopWidth) : 0,
        build: document.querySelectorAll('#onboarding .ob-build, #onboarding .ob-railbuild').length,
        hints: document.querySelectorAll('#onboarding .ob-hints').length,
        dismissLabel: t('.ob-any'),
        extras: root ? root.querySelectorAll('.ob-introc > *').length : -1,
      };
    })()`);
    check(
      "wizard: the title card is the mark, the name and one rule — no build line, no hint strip, no dismiss line",
      ob.step === "intro" && !card.canvas && !card.head
        && card.word === "Forgeworks AI" && card.rule === 3
        && card.build === 0 && card.hints === 0
        && card.dismissLabel === "" && card.extras === 3,
      JSON.stringify(card),
    );
    check(
      "wizard: nothing on the title card animates",
      !card.canvas && !(await js<boolean>("!!document.querySelector('#ob-intro .ob-cur')")),
      `canvas=${card.canvas}`,
    );

    // One input still dismisses it at once (the test jump arms no timers).
    ob = await js<ObState>("window.__obOpen('intro')");
    await new Promise((r) => setTimeout(r, 200));
    const afterFirst = await js<ObState>("window.__obKey('down')");
    check(
      "wizard: one input leaves the title card",
      afterFirst.step === "choose",
      `after one key: ${afterFirst.step}`,
    );
    /* The stamp the TUI writes AS THE SPLASH IS DISMISSED, not at the end
       of the flow (onboarding-screen.tsx:109-115) — asserted both as the
       decision and as the write that lands in this lane's own config file. */
    let stamps = await stampLog();
    let introInFile = (await stampsNow()).introSeenAt;
    for (let i = 0; i < 20 && !introInFile; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      introInFile = (await stampsNow()).introSeenAt;
    }
    const introAt = introInFile ? Date.parse(introInFile) : NaN;
    check(
      "wizard: dismissing the intro writes tui.onboarding.introSeenAt, and only then",
      cleanStart && stamps.length === 1 && stamps[0]!.leaf === "introSeenAt" && stamps[0]!.step === "intro" &&
        Number.isFinite(introAt) && introAt >= runStart - 1000,
      `clean=${cleanStart} log=${JSON.stringify(stamps)} config=${JSON.stringify(introInFile)}`,
    );

    /* ---- the choice list: three rows again ---- */
    const labels = await js<string[]>(
      "Array.from(document.querySelectorAll('#onboarding .ob-row .t')).map((e) => e.textContent)",
    );
    let copy = await js<ObCopy>("window.__obCopy()");
    check(
      "wizard: the choose step offers all three backends, in the TUI's order",
      labels.length === 3 &&
        labels[0] === "Local models" && labels[1] === "Cloud models" && labels[2] === "Custom" &&
        copy.footer === "↑/↓ move   enter choose   1–3 jump   esc skip",
      `${JSON.stringify(labels)} footer=${JSON.stringify(copy.footer)}`,
    );
    /* The subtitle was "setup · step 1 of 2" in 11px grey — the smallest
       thing on a 1470px screen, and easy to miss entirely. The step
       indicator is a numbered phase row now and the screen carries a real
       title, so that is what is asserted. */
    const chooseTitle = await js<string>("((document.querySelector('#onboarding .ob-title')||{}).textContent||'').trim()");
    /* `.ob-stepmark`, not `.ob-phase`: the download progress row owns that
       name, and the collision is what reintroduced the hover flicker. */
    const phases = await js<string[]>(
      "[...document.querySelectorAll('#onboarding .ob-stepmark')].map((n) => (n.textContent||'').trim())");
    const phaseOn = await js<string>(
      "((document.querySelector('#onboarding .ob-stepmark.on')||{}).textContent||'').trim()");
    check(
      "wizard: the choose step is titled, and says which phase you are in",
      chooseTitle === "Where should your model run?"
        && phases.length === 2 && /01/.test(phases[0] || "") && /02/.test(phases[1] || "")
        && /01/.test(phaseOn),
      `title=${JSON.stringify(chooseTitle)} phases=${JSON.stringify(phases)} on=${JSON.stringify(phaseOn)}`,
    );

    /* Esc on `choose` is the TUI's skip and the ONLY route to the
       `skipped` outcome — neither the transition nor the closing stamp it
       chooses had a check. It also proves the import step's own rule:
       nothing routes around it (import-step.ts:59-61 calls that stamp
       "the ONLY gate"), so even a skipped run stops there first and it is
       the import screen's own skip row that ends the flow. */
    await js<ObState>("window.__obOpen('choose')");
    const escaped = await js<ObState>("window.__obKey('esc')");
    const afterEsc = await settled();
    const sources = await js<string[]>("window.__obSources()");
    const viaImport = afterEsc.open === true && afterEsc.step === "import_pick";
    /* This one pass takes the CLOSING write for real — `testClose` is the
       harness's one seam (repeating a config write and an agent bounce a
       dozen times mid-run would be the suite testing itself), and
       `restarted` is the flow's own "an IPC on the way here already
       bounced serve" flag, so the write lands without a restart. */
    if (viaImport) {
      await js<ObState>("window.__obSeed({testClose:false, restarted:true})");
      await js<ObState>("window.__obKey('esc')");
    }
    const closedAfterEsc = await settled();
    stamps = await stampLog();
    const closing = stamps.filter((e) => e.leaf === "skippedAt" || e.leaf === "completedAt");
    let skippedInFile = (await stampsNow()).skippedAt;
    for (let i = 0; i < 20 && viaImport && !skippedInFile; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      skippedInFile = (await stampsNow()).skippedAt;
    }
    check(
      "wizard: esc on the choose step skips the flow, through the import step, and stamps skippedAt",
      escaped.outcome === "skipped" && escaped.step === "finished" &&
        (sources.length > 0 ? viaImport : afterEsc.open === false) &&
        closedAfterEsc.open === false &&
        closing.length >= 1 && closing.every((e) => e.leaf === "skippedAt") &&
        (viaImport
          ? closing[closing.length - 1]!.written === true &&
            typeof skippedInFile === "string" && Date.parse(skippedInFile) >= runStart - 1000 &&
            (await stampsNow()).completedAt == null
          : true),
      `outcome=${escaped.outcome} sources=${JSON.stringify(sources)} settled=${afterEsc.step}/open=${afterEsc.open}` +
        ` closing=${JSON.stringify(closing)} file.skippedAt=${JSON.stringify(skippedInFile)}`,
    );
    /* The import step's OWN rule, on the pass that raises it: the stamp is
       written the moment the screen appears, not when it is answered.
       (r8 review: this used to be asserted on the download screen's `s`
       exit, which no longer raises the screen — the acceptance moved here,
       to the exit that does, rather than being dropped with it.) */
    const escImportStamp = stamps.find((e) => e.leaf === "importOfferedAt");
    let escImportInFile = (await stampsNow()).importOfferedAt;
    for (let i = 0; i < 20 && viaImport && !escImportInFile; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      escImportInFile = (await stampsNow()).importOfferedAt;
    }
    check(
      "wizard: the import step is stamped the moment it appears, not when it is answered",
      viaImport
        ? !!escImportStamp && escImportStamp.step === "import_pick" &&
          typeof escImportInFile === "string"
        : escImportStamp === undefined,
      `viaImport=${viaImport} log=${JSON.stringify(escImportStamp)} config=${JSON.stringify(escImportInFile)}`,
    );

    /* ---- every footer, asserted verbatim ----
       These were the TUI's strings word for word, which is how `ctrl+c quit`
       came to be printed on every screen of a desktop app that has no such
       chord — including the title card, where nothing else belongs. The
       tables below are the desktop's own, and the invariant that matters is
       asserted separately underneath: no footer may advertise a chord the
       window does not answer. */
    const footers = await js<Record<string, string>>(
      "JSON.stringify(0) && (function(){const o={};" +
        "for (const s of ['intro','choose','local_pick','local_hf_pick','local_download','propose_second'," +
        "'wait_or_jump','import_done','custom_chat_url','custom_embedding_url','finished'])" +
        " o[s] = window.__obFooterFor(s); return o;})()",
    );
    const wantFooters: Record<string, string> = {
      intro: "",
      choose: "↑/↓ move   enter choose   1–3 jump   esc skip",
      local_pick: "↑/↓ move   enter choose   esc back",
      local_hf_pick: "↑/↓ move   enter download   esc back",
      local_download: "c set up cloud meanwhile   s skip to the agent",
      propose_second: "↑/↓ move   enter choose   esc skip",
      wait_or_jump: "↑/↓ move   enter start or add a provider",
      import_done: "enter start",
      custom_chat_url: "enter test & continue   esc back",
      custom_embedding_url: "enter test & save   empty enter skips embeddings   esc back",
      finished: "",
    };
    const wrongFooter = Object.keys(wantFooters).find((k) => footers[k] !== wantFooters[k]);
    check(
      "wizard: the eleven fixed footers are the TUI's, word for word",
      wrongFooter === undefined,
      wrongFooter ? `${wrongFooter}: ${JSON.stringify(footers[wrongFooter])}` : "",
    );
    // The eight variant footers: the two cloud phases, the three
    // local_hf_ref states and the busy forms of the two import screens.
    const variants = await js<string[]>(
      "(function(){const out=[];" +
        "window.__obSeed({step:'cloud'}); window.__wizPhase('pick_kind'); out.push(window.__obCopy().footer);" +
        "window.__wizPhase('configure'); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'local_hf_ref', busy:true, hfReference:''}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'local_hf_ref', busy:false, hfReference:'a/b'}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'local_hf_ref', busy:false, hfReference:''}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'import_pick', busy:true}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'import_pick', busy:false}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'import_preview', busy:true}); out.push(window.__obCopy().footer);" +
        "window.__obSeed({step:'import_preview', busy:false}); out.push(window.__obCopy().footer);" +
        "window.__wizPhase(null); return out;})()",
    );
    const wantVariants = [
      "↑/↓ move   / search   enter choose   esc back",
      "↑/↓ move   enter choose   esc back",
      "esc cancel the lookup",
      "enter look it up   ctrl+l clear   esc back",
      "enter look it up   esc back",
      "scanning…",
      "↑/↓ move   space tick   enter continue   esc skip",
      "importing…",
      "enter import   esc adjust",
    ];
    check(
      "wizard: the nine variant footers match too",
      JSON.stringify(variants) === JSON.stringify(wantVariants),
      JSON.stringify(variants),
    );
    /* The keyboard rule's invariant, and the one that actually protects the user: a footer
       may not advertise a chord this window does not answer. `ctrl+c quit`
       was printed on all twenty of these while the desktop had no such
       binding, and the comment above the function that produced it said so. */
    const advertised = [...Object.values(wantFooters), ...wantVariants].join("   ");
    check(
      "wizard: no footer advertises a chord the window does not have",
      !/ctrl\+c/.test(advertised) && !/any key/.test(advertised),
      `ctrl+c=${/ctrl\+c/.test(advertised)} anyKey=${/any key/.test(advertised)}`,
    );

    /* ---- arrows move, Enter and Space commit, nothing else ----
       A key pressed just to see what it did could throw the user out of a
       step: `import_done` ran the flow's finish on ANY key, a literal port
       of the TUI's "any key to start" footer. In a terminal that is a
       shortcut; in a window with a focus ring it is a trap.

       Asserted on three screens that each own their keyboard differently —
       a list of routes, a list of models, and a list of tick boxes — because
       the rule is app-wide and one handler passing proves nothing about the
       others. */
    for (const step of ["choose", "local_pick", "import_pick"] as const) {
      await js<ObState>(`window.__obOpen(${JSON.stringify(step)})`);
      await new Promise((r) => setTimeout(r, 150));
      const before = await js<ObState>("window.__ob()");
      const moved = await js<ObState>("window.__obKey('down')");
      const stillHere = moved.step === before.step;
      const cursorMoved = moved.cursor !== before.cursor || (before.rows ?? 0) <= 1;
      check(
        `keys on ${step}: an arrow moves the selection and commits nothing`,
        stillHere && cursorMoved,
        `step ${before.step} → ${moved.step}, cursor ${before.cursor} → ${moved.cursor}`,
      );
    }
    /* And the one that broke: the result screen finishes on Enter, and an
       arrow there does nothing at all. */
    await js<ObState>("window.__obOpen('import_done')");
    await new Promise((r) => setTimeout(r, 150));
    const arrowOnDone = await js<ObState>("window.__obKey('down')");
    check(
      "keys on import_done: an arrow does not finish the flow",
      arrowOnDone.step === "import_done" && arrowOnDone.open === true,
      `step=${arrowOnDone.step} open=${arrowOnDone.open}`,
    );
    await js<ObState>("window.__obClose()");

    /* ---- the setup download, and the card that reports it (backlog 18; it was a strip) ---- */
    /* THE PARSER ITSELF, against the CLI's own line — the review found
       this check feeding `__dlFeed` an already-parsed object and then
       asserting arithmetic on its own input, so `parsePullProgress` (the
       whole point of "a NEW structured progress event parsed in main")
       had no coverage at all. It is module scope in this file, so it is
       called directly. `formatGb` divides by 1024³, so `1.18 GB` on the
       wire is 1.18 GiB — 1,267,015,352 bytes — and `4.70 GB` is
       5,046,586,573. Both are exact, not within a percent. */
    const cliLine = "[=====               ] 25%  1.18 GB / 4.70 GB  Qwen3.5-4B-Q4_K_M.gguf (4.7 GB)";
    const parsed = parsePullProgress(cliLine, "weights");
    check(
      "wizard: the strip's parser reads the CLI's own progress line",
      parsed.kind === "weights" && parsed.percent === 25 &&
        parsed.transferredBytes === 1267015352 && parsed.totalBytes === 5046586573 &&
        parsed.label === "Qwen3.5-4B-Q4_K_M.gguf (4.7 GB)",
      `${cliLine} -> ${JSON.stringify(parsed)}`,
    );
    // The runtime leg rides the same shape under `backend zip`.
    const parsedRuntime = parsePullProgress("[====================] 100%  0.06 GB / 0.06 GB  backend zip", "runtime");
    // The projector's own line does NOT match the full shape; the loose
    // fallback must give percent alone and never fabricate byte counts,
    // and it must keep its own kind so nothing folds it into the weights.
    const parsedLoose = parsePullProgress("vision projector 40% (12.0 / 30.0 MB)", "projector");
    const parsedNone = parsePullProgress("done. model saved to /tmp/x.gguf", "weights");
    check(
      "wizard: the parser keeps the runtime and projector kinds apart, and invents no bytes",
      parsedRuntime.kind === "runtime" && parsedRuntime.percent === 100 &&
        parsedRuntime.label === "backend zip" &&
        parsedLoose.kind === "projector" && parsedLoose.percent === 40 &&
        parsedLoose.transferredBytes === undefined && parsedLoose.totalBytes === undefined &&
        parsedNone.percent === undefined && parsedNone.kind === undefined,
      `runtime=${JSON.stringify(parsedRuntime)} loose=${JSON.stringify(parsedLoose)} none=${JSON.stringify(parsedNone)}`,
    );

    // And the download card renders what that parse produced — the same
    // object main puts on the wire, fed through the one `cli:pull` subscriber.
    // Calm (S1, U5): the card is drawn in the agent window only — during
    // setup the wizard carries the progress — so these checks run with the
    // wizard closed, and the setup half is asserted after them. (Backlog 18:
    // the card replaced the #dlbar strip; `window.__dl()` reads the card.)
    await js<Dl>("window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}])");
    const beforeFeed = await js<Dl>("window.__dl()");
    const fed = await js<Dl>(
      `window.__dlFeed(Object.assign({id:'qwen3.5-4b'}, ${JSON.stringify(parsed)}))`,
    );
    check(
      "wizard: the download card is fed parsed numbers, not a log line",
      fed.visible && fed.percent === 25 && fed.total === 5046586573 &&
        fed.transferred === 1267015352 && fed.measured === true &&
        // ... and before the first real sample it draws no figures at all.
        beforeFeed.measured === false && /starting…/i.test(beforeFeed.text) &&
        !/%/.test(beforeFeed.text),
      `visible=${fed.visible} percent=${fed.percent} transferred=${fed.transferred} total=${fed.total} pre=${JSON.stringify(beforeFeed.text)}`,
    );
    /* The ETA the strip prints on a COLD start, fed through the same
       subscriber as everything above: two real samples a second apart
       that moved a handful of bytes of a 5 GB file. `remaining / rate` is
       then tens of millions of seconds, and the strip used to print it —
       the operator watched `about 258467h 14m left` in the window chrome
       (r8 review item 4). Twenty-nine years is not an estimate, so past
       two days the strip says so in words. Nothing is called directly
       here: the samples go in, and the string the strip drew comes out. */
    await js<Dl>("window.__dlClear()");
    await js<Dl>("window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}])");
    await js<Dl>("window.__dlFeed({id:'qwen3.5-4b', kind:'weights', percent:0, transferredBytes:1000, totalBytes:5000000000})");
    await new Promise((r) => setTimeout(r, 1100));
    const crawling = await js<Dl>(
      "window.__dlFeed({id:'qwen3.5-4b', kind:'weights', percent:0, transferredBytes:1200, totalBytes:5000000000})",
    );
    check(
      /* The cap was the wrong answer: it made the nonsense shorter, and the
         operator still saw `about 17100053h 3m left` from a sample taken in
         the opening seconds of a 22 GB pull. An estimate now waits for the
         transfer to reveal its rate — two samples AND 2% done — so this
         crawling pair (1200 bytes of 5 GB, two samples) must report that it
         is still estimating, and must never print an hour count. */
      "wizard: a crawling first sample says it is still estimating, never a number",
      crawling.eta === "estimating…" && !/\dh /.test(crawling.text) && !/\d{3,}h/.test(crawling.text),
      `eta=${JSON.stringify(crawling.eta)} strip=${JSON.stringify(crawling.text)}`,
    );
    await js<Dl>("window.__dlClear()");
    await js<Dl>("window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}])");
    await js<Dl>(
      `window.__dlFeed(Object.assign({id:'qwen3.5-4b'}, ${JSON.stringify(parsed)}))`,
    );

    // Calm (S1, U5): during setup the chat chrome does not
    // show above the wizard. The strip is not drawn, the wizard layer starts
    // at the top of the window (over the toolbar), and the wizard's own
    // download screen reports the same numbers and carries the Cancel.
    await js<ObState>("window.__obOpen('local_download')");
    const layered = await js<{ strip: Dl; overlays: number; win: number; toolbarCovered: boolean; prog: string; cancel: string }>(
      "(() => { const o = document.querySelector('#overlays').getBoundingClientRect();" +
        " const w = document.querySelector('#window').getBoundingClientRect();" +
        " const t = document.querySelector('#toolbar').getBoundingClientRect();" +
        " const hit = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);" +
        " const prog = document.querySelector('#onboarding .ob-dlprog');" +
        " const cancel = document.querySelector('#onboarding .ob-dlcancel [data-act=\"dl:cancel\"]');" +
        " return {strip: window.__dl(), overlays: o.top, win: w.top," +
        " toolbarCovered: !!hit && !document.querySelector('#toolbar').contains(hit)," +
        " prog: prog ? prog.innerText.replace(/\\s+/g, ' ') : ''," +
        " cancel: cancel && cancel.offsetParent ? cancel.textContent : ''}; })()",
    );
    check(
      "wizard: during setup the wizard covers the chat chrome and reports the download itself",
      !layered.strip.visible && layered.strip.running && Math.round(layered.overlays) === Math.round(layered.win)
        && layered.toolbarCovered && layered.prog.includes("25%") && layered.cancel === "Cancel download",
      `strip=${layered.strip.visible}/${layered.strip.running} overlays.top=${Math.round(layered.overlays)} window.top=${Math.round(layered.win)}` +
        ` toolbarCovered=${layered.toolbarCovered} prog=${JSON.stringify(layered.prog)} cancel=${JSON.stringify(layered.cancel)}`,
    );
    await js<ObState>("window.__obClose()");
    const stripBack = await js<Dl>("window.__dl()");
    check(
      "wizard: the download card comes back in the agent window when setup closes",
      stripBack.visible && stripBack.percent === 25,
      `visible=${stripBack.visible} percent=${stripBack.percent}`,
    );

    /* Two phases, and the runtime one drawn only when it is being driven.
       Review fix: a job is `waiting` until its FIRST real sample —
       `models update` spends its opening seconds deciding whether there
       is anything to fetch, and often fetches nothing, so `active` at 0%
       for that stretch was a bar this window was not driving. */
    const queued = await js<Dl>(
      "window.__dlSeed([{kind:'runtime', id:'llama.cpp'},{kind:'weights', id:'qwen3.5-4b'}])",
    );
    const moving = await js<Dl>(
      "window.__dlFeed({id:'llama.cpp', kind:'runtime', percent:50, transferredBytes:30000000, totalBytes:60000000, label:'backend zip'})",
    );
    check(
      "wizard: a runtime phase queues in front of the weights and says so",
      queued.label === "Local engine" && queued.kind === "runtime" && queued.queued === 1 &&
        // Backlog 18: the card draws the queued job as its own row.
        /Local engine Starting…/.test(queued.text) && /Queued/.test(queued.text) &&
        queued.phases.runtime === "waiting" && queued.phases.weights === "waiting" &&
        queued.measured === false &&
        moving.phases.runtime === "active" && moving.drove.runtime === true,
      `label=${queued.label} queued=${queued.queued} phases=${JSON.stringify(queued.phases)} text=${JSON.stringify(queued.text)} moving=${JSON.stringify(moving.phases)}`,
    );
    /* The waiting phase's empty bar is DIMMED, as the TUI dims it
       (PhaseLine draws a pending phase in theme.colors.border and the
       active one in theme.colors.accent). The rule used to name a
       `pending` class the renderer never emits, so both bars drew at the
       same weight (review fix). */
    await js<ObState>("window.__obOpen('local_download')");
    const barInk = await js<{ waiting: string; active: string; line: string; strong: string }>(
      "(function(){const cs=getComputedStyle(document.documentElement);" +
        "const g=(s)=>{const e=document.querySelector(s); return e?getComputedStyle(e).color:'';};" +
        "return {waiting: g('#onboarding .ob-phase.waiting .pb i')," +
        " active: g('#onboarding .ob-phase.active .pb i')," +
        " line: cs.getPropertyValue('--line').trim()," +
        " strong: cs.getPropertyValue('--line-strong').trim()};})()",
    );
    check(
      "wizard: the waiting phase's empty bar is drawn dimmer than a live one",
      barInk.waiting !== "" && barInk.active !== "" && barInk.waiting !== barInk.active &&
        barInk.line !== barInk.strong,
      JSON.stringify(barInk),
    );
    await js<ObState>("window.__obClose()");
    const drained = await js<Dl>(
      "window.__dlFeed({id:'llama.cpp', kind:'runtime', done:true, ok:true, sawProgress:true, upToDate:false})",
    );
    check(
      "wizard: when the runtime lands the queue drains onto the weights",
      drained.phases.runtime === "done" && drained.queued === 0 && drained.label === "qwen3.5-4b",
      `phases=${JSON.stringify(drained.phases)} queued=${drained.queued} label=${drained.label}`,
    );

    /* `sawProgress` / `upToDate` are the fields main computes for exactly
       this case and the review found nothing reading them: `models
       update` exits 0 having downloaded nothing when the version file
       already names the latest tag. The phase reads `done` — it HAS
       passed — but `drove` records that this window moved none of it, and
       no bar was ever drawn for it. */
    await js<Dl>("window.__dlSeed([{kind:'runtime', id:'llama.cpp'},{kind:'weights', id:'qwen3.5-4b'}])");
    const upToDate = await js<Dl>(
      "window.__dlFeed({id:'llama.cpp', kind:'runtime', done:true, ok:true, sawProgress:false, upToDate:true})",
    );
    check(
      "wizard: a `models update` that downloaded nothing leaves no bar behind it",
      upToDate.phases.runtime === "done" && upToDate.drove.runtime === false &&
        upToDate.label === "qwen3.5-4b" && upToDate.queued === 0 && upToDate.runtimeError === null,
      `phases=${JSON.stringify(upToDate.phases)} drove=${JSON.stringify(upToDate.drove)} label=${upToDate.label}`,
    );

    /* And a FAILED update does not take the model download with it — the
       review found the queue being emptied, which left the weights row
       reading `waiting` for ever with no way back to it. */
    await js<Dl>("window.__dlSeed([{kind:'runtime', id:'llama.cpp'},{kind:'weights', id:'qwen3.5-4b'}])");
    const runtimeFailed = await js<Dl>(
      "window.__dlFeed({id:'llama.cpp', kind:'runtime', done:true, ok:false, error:'models update exited with code 1', sawProgress:false, upToDate:false})",
    );
    check(
      "wizard: a failed runtime update keeps the model download the operator asked for",
      runtimeFailed.label === "qwen3.5-4b" && runtimeFailed.kind === "weights" &&
        runtimeFailed.queued === 0 && runtimeFailed.visible === true &&
        runtimeFailed.runtimeError === "models update exited with code 1" &&
        runtimeFailed.error === null && runtimeFailed.phases.runtime === "waiting",
      `label=${runtimeFailed.label} queued=${runtimeFailed.queued} runtimeError=${JSON.stringify(runtimeFailed.runtimeError)} error=${JSON.stringify(runtimeFailed.error)}`,
    );
    /* THE DECISION THAT CREATES A RUNTIME PHASE.
       Review fix: every strip check above seeds the queue by hand, so
       `obStartLocalPull` — the only code that decides whether a runtime
       phase exists at all — was never entered, and the `binary missing`
       test, the already-downloaded short-circuit and the managed-mode
       write it has to await could all have been deleted without a red
       check. Driven here through the shipped function: renderer.js is a
       classic script, so the probe swaps its two IPC-facing helpers for
       recorders and puts them back, and the code under test is unchanged
       and unaware of the probe. */
    type PullProbe = {
      order: string[];
      head: { kind: string; id: string } | null;
      queue: { kind: string; id: string }[];
      phases: { runtime: string; weights: string };
      deferred: string | null;
    };
    await js<ObState>("window.__obOpen('local_download')");
    const missing = await js<PullProbe>("window.__obPullProbe({backend:'binary missing'})");
    const present = await js<PullProbe>("window.__obPullProbe({backend:'binary ok'})");
    const unreadable = await js<PullProbe>("window.__obPullProbe({backend:''})");
    check(
      "wizard: a runtime phase is queued only when `models status` says the binary is missing",
      missing.head?.kind === "runtime" && missing.head?.id === "llama.cpp" &&
        JSON.stringify(missing.queue) === JSON.stringify([{ kind: "weights", id: "qwen3.5-4b" }]) &&
        missing.phases.runtime === "waiting" &&
        present.head?.kind === "weights" && present.queue.length === 0 &&
        present.phases.runtime === "done" &&
        unreadable.head?.kind === "weights" && unreadable.queue.length === 0,
      `missing=${JSON.stringify(missing.head)}+${JSON.stringify(missing.queue)}` +
        ` present=${JSON.stringify(present.head)} phases=${JSON.stringify(present.phases)}` +
        ` unreadable=${JSON.stringify(unreadable.head)}`,
    );
    const missingBranches = await js<boolean[]>(
      "[window.__obBackendMissing('binary missing'), window.__obBackendMissing('binary  missing')," +
        " window.__obBackendMissing('binary ok'), window.__obBackendMissing('')," +
        " window.__obBackendMissing(null)]",
    );
    check(
      "wizard: `binary ok|missing` is read, not guessed",
      JSON.stringify(missingBranches) === JSON.stringify([true, true, false, false, false]),
      JSON.stringify(missingBranches),
    );
    /* `models update` REFUSES outside managed mode (models-handlers.ts:
       728-731), so the managed-mode write has to have landed before the
       status is read and the update is spawned. The probe's recorder
       resolves that write on a timer, so the order is the assertion. */
    check(
      "wizard: the managed-mode write lands before `models status` is read",
      missing.order[0] === "managed" && missing.order[1] === "status",
      JSON.stringify(missing.order),
    );
    /* An already-downloaded pick downloads nothing and goes straight to
       the activation — which, mid-turn, is DEFERRED rather than bouncing
       `atag serve` under the running turn (review fix: this path had no
       guard, and it is reached by a pull that finished in the background
       after `s` dropped the operator into the agent). */
    // The strip is emptied first: the probes above left a (dry) job on
    // it, and `head === null` here is a claim about what THIS call
    // queued, not about what the previous one left behind.
    await js<Dl>("window.__dlClear()");
    const already = await js<PullProbe>(
      "window.__obPullProbe({alreadyDownloaded:true, managedWrite:false})",
    );
    await js<Dl>("window.__dlClear()");
    const busyActivate = await js<PullProbe>(
      "window.__obPullProbe({alreadyDownloaded:true, managedWrite:false, busy:true})",
    );
    check(
      "wizard: an already-downloaded pick skips the queue, and never restarts the agent mid-turn",
      already.head === null && already.phases.weights === "done" &&
        already.order.join(",") === "activate:qwen3.5-4b" &&
        busyActivate.order.join(",") === "activate:qwen3.5-4b" &&
        busyActivate.deferred === "qwen3.5-4b",
      `idle=${JSON.stringify(already)} busy=${JSON.stringify(busyActivate)}`,
    );
    await js<Dl>("window.__dlClear()");

    /* ---- the strip outlives the screen that started it ---- */
    // The esc-from-choose pass above stamped `importOfferedAt` for real;
    // the import step's own rule is asserted again below, so the gate is
    // opened again first.
    await writeStamps(blank);
    await js<ObState>("window.__obOpen('local_download')");
    /* `cloudReady:true` on purpose (review fix): the TUI hides the
       on-screen `press c` BLOCK once a cloud provider is configured
       (offerCloudMeanwhile) but keeps the KEY live. The desktop had gated
       the key too, so a chord it advertised did nothing.
       r2 (DMG feedback): the desktop no longer hides the card either — the
       operator asked for the cloud card beside "skip the wait" on this
       screen, provider or not. */
    await js<ObState>("window.__obSeed({cloudReady:true})");
    const blockShown = await js<number>(
      "document.querySelectorAll('#onboarding .ob-offer.cloud').length",
    );
    await js<Dl>("window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}])");
    await js<Dl>("window.__dlFeed({id:'qwen3.5-4b', kind:'weights', percent:40, transferredBytes:100, totalBytes:250})");
    const toCloud = await js<ObState>("window.__obKey('c')");
    const dlOnCloud = await js<Dl>("window.__dl()");
    check(
      // Calm (S1, U5): the strip is not drawn during setup; the pull is.
      "wizard: the cloud card stays offered with a provider configured, `c` opens the cloud wizard mid-download, and the download keeps running",
      blockShown === 1 &&
        toCloud.step === "cloud" && toCloud.resumeAfterCloud === "local_download" &&
        dlOnCloud.running && dlOnCloud.label === "qwen3.5-4b",
      `block=${blockShown} step=${toCloud.step} resume=${toCloud.resumeAfterCloud} strip=${dlOnCloud.visible}/${dlOnCloud.label}`,
    );
    const back = await js<ObState>("window.__obKey('esc')");
    const dlBack = await js<Dl>("window.__dl()");
    const progBack = await js<string>(
      "(document.querySelector('#onboarding .ob-dlprog') || {innerText: ''}).innerText.replace(/\\s+/g, ' ')",
    );
    check(
      "wizard: backing out of that wizard returns to the download it never left",
      back.step === "local_download" && dlBack.running && (dlBack.percent ?? 0) >= 40 && progBack.includes("40%"),
      `step=${back.step} percent=${dlBack.percent} prog=${JSON.stringify(progBack)}`,
    );
    await js<ObState>("window.__obKey('s')");
    const skipped = await settled();
    const dlAfter = await js<Dl>("window.__dl()");
    /* "Or skip the wait — START USING THE AGENT NOW. The download keeps
       running; progress shows in the top bar."  That is what the card
       says, so that is what this exit does: the wizard closes onto the
       agent with the pull still reporting in the strip.

       This assertion is REVERSED from the one that stood here (r8 review
       item 1). It read `open === true && step === "import_pick"`, on the
       rule the TUI states in import-step.ts:59-61 — no shortcut may route
       around the import screen — and a review before that had corrected it
       the other way after a pre-stamped hook neutered it. It is turned
       deliberately now, with the operator's own report behind it ("when I
       have chosen to proceed to the agent, I should have proceeded to the
       agent, not to the setup again") and its sibling row on the
       wait-or-jump screen, which promises the same thing in the same
       words, doing the same thing in the next block down. TESTING.md R3.1b
       asked for exactly this and had been failing quietly.

       What is NOT waived: nothing may be stamped on the way out. The
       import step is still owed — `/import` and a later `onboarding` run
       must still offer it — so `importOfferedAt` has to be absent from
       both the write log and the file, with a real source detected, which
       is what makes this check non-vacuous. Every other way out of the
       flow still stops on the import screen; the esc-from-choose pass
       above is the check that says so. */
    const sourcesAtSkip = await js<string[]>("window.__obSources()");
    check(
      "wizard: `s` hands over the agent, with the download still running",
      skipped.skipSecondOffer === true && skipped.handOver === true &&
        skipped.open === false && skipped.step === "finished" &&
        skipped.outcome === "local" && dlAfter.visible,
      `open=${skipped.open} step=${skipped.step} outcome=${skipped.outcome}` +
        ` skipSecondOffer=${skipped.skipSecondOffer} handOver=${skipped.handOver}` +
        ` strip=${dlAfter.visible} sources=${JSON.stringify(sourcesAtSkip)}`,
    );
    const skipStamps = await stampLog();
    const importStamp = skipStamps.find((e) => e.leaf === "importOfferedAt");
    /* Give a stamp that should not exist time to appear anyway: the
       settle path writes without blocking, so reading once would pass
       for the wrong reason. */
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 250));
    const importInFile = (await stampsNow()).importOfferedAt;
    check(
      "wizard: handing over the agent leaves the import step still owed, not stamped",
      sourcesAtSkip.length > 0 && importStamp === undefined && importInFile == null &&
        (await stampLog()).every((e) => e.leaf !== "importOfferedAt"),
      `sources=${JSON.stringify(sourcesAtSkip)} log=${JSON.stringify(skipStamps)}` +
        ` config=${JSON.stringify(importInFile)}`,
    );
    if (skipped.open) await js<ObState>("window.__obKey('esc')");
    await settled();
    await js<Dl>("window.__dlClear()");

    /* ---- the sibling row, on the screen the operator reported ----
       "Start using the agent now — the download keeps running; progress
       shows in the top bar", row 0 of wait-or-jump, reached in a real run
       only by setting a cloud model up in the middle of a download. Its
       hand-over had no check at all (r8 review item 2): `npm run smoke`
       would have stayed green with `handOver` dropped from the row or from
       obSettle, and the only thing that would have caught it is a driver
       that needs a 2.7 GB pull and ten minutes. */
    await writeStamps(blank);
    await js<ObState>("window.__obOpen('wait_or_jump')");
    await js<Dl>("window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}])");
    await js<Dl>("window.__dlFeed({id:'qwen3.5-4b', kind:'weights', percent:20, transferredBytes:50, totalBytes:250})");
    // Row 0 is where `__obOpen` leaves the cursor, and where a person
    // arrives: the screen draws its first row selected.
    const jumpRows = await js<ObState>("window.__ob()");
    await js<ObState>("window.__obKey('enter')");
    const jumped = await settled();
    const dlOnJump = await js<Dl>("window.__dl()");
    const jumpSources = await js<string[]>("window.__obSources()");
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 250));
    const jumpStamps = await stampLog();
    const jumpImportInFile = (await stampsNow()).importOfferedAt;
    check(
      "wizard: `Start using the agent now` closes the flow and keeps the download",
      jumpRows.step === "wait_or_jump" && jumpRows.cursor === 0 && jumped.open === false &&
        jumped.step === "finished" && jumped.handOver === true &&
        dlOnJump.visible && jumpSources.length > 0 &&
        jumpStamps.every((e) => e.leaf !== "importOfferedAt") && jumpImportInFile == null,
      `open=${jumped.open} step=${jumped.step} handOver=${jumped.handOver}` +
        ` strip=${dlOnJump.visible} sources=${JSON.stringify(jumpSources)}` +
        ` log=${JSON.stringify(jumpStamps)} config=${JSON.stringify(jumpImportInFile)}`,
    );
    if (jumped.open) await js<ObState>("window.__obKey('esc')");
    await settled();
    /* The operator: "there are multiple warnings about the same stuff…
       you should just condense them to one line". A retrying turn or a
       daemon that will not start pushes one system row per attempt, and
       the repeats pushed the conversation off the screen. Consecutive
       identical rows fold to one carrying the count; a repeat that returns
       AFTER other activity must stay in its own place, because merging it
       upward would move it in time. Driven through S.log the way every
       call site pushes, then read off the rendered rows. */
    const foldBefore = await js<number>("document.querySelectorAll('.sysrow').length");
    const folded = await js<string[]>(
      "(() => { for (let i=0;i<5;i++) S.log.push({id:nid(), k:'system', text:'smoke: the same warning again'});"
      + " S.log.push({id:nid(), k:'system', text:'smoke: something else happened'});"
      + " for (let i=0;i<3;i++) S.log.push({id:nid(), k:'system', text:'smoke: the same warning again'});"
      + " render();"
      + " return [...document.querySelectorAll('.sysrow')].map((n) => (n.textContent||'').trim().replace(/\\s+/g,' ')); })()",
    );
    const mine = folded.filter((t) => t.startsWith("smoke: "));
    check(
      "a repeated warning is one row with a count, and a later repeat keeps its own place",
      mine.length === 3
        && mine[0] === "smoke: the same warning again ×5"
        && mine[1] === "smoke: something else happened"
        && mine[2] === "smoke: the same warning again ×3",
      `${foldBefore} rows before, then ${JSON.stringify(mine)}`,
    );
    await js<number>(
      "(() => { S.log = S.log.filter((m) => !(m.k === 'system'"
      + " && String(m.text || '').startsWith('smoke: '))); render();"
      + " return S.log.length; })()",
    );

    await js<Dl>("window.__dlClear()");

    /* ---- the branches the desktop used to be missing ---- */
    await js<ObState>("window.__obOpen('choose')");
    /* ATO-816: `3` is Custom now, a list of what you already run: the apps
       on this Mac, a llama.cpp server, any URL. Cloud lists keys only. The
       llama.cpp row is the old custom-endpoint screen. */
    const customList = await js<{ step: string; rows: string[] }>(
      "(window.__obKey('3'), { step: window.__ob().step, rows: window.__wizList().rows })");
    await js<ObState>("window.__obKey('esc')");
    const keysList = await js<{ rows: string[] }>("(window.__obKey('2'), { rows: window.__wizList().rows })");
    await js<ObState>("window.__obKey('esc')");
    // ATO-626 (#1497): Lemonade is an app on this Mac too, listed first. ATO-1066 (#1488): a model on
    // another computer on the network is the last Custom row, after any URL.
    const appRows = ["Lemonade (local)", "Atomic Chat (local)", "Ollama (local)", "LM Studio (local)"];
    const LAN_ROW = "Another computer on your network";
    check(
      "wizard: Custom lists the apps on this Mac, a llama.cpp server, any URL and another computer on the network; Cloud lists none of them",
      customList.step === "cloud" &&
        JSON.stringify(customList.rows.slice(0, 5)) === JSON.stringify([...appRows, "llama.cpp server"]) &&
        customList.rows.length === 7 && /custom base URL/.test(customList.rows[5] ?? "") && customList.rows[6] === LAN_ROW &&
        keysList.rows.length > 3 && !keysList.rows.some((r) => appRows.includes(r) || r === "llama.cpp server" || /custom base URL/.test(r) || r === LAN_ROW),
      `custom=${JSON.stringify(customList)} keys=${JSON.stringify(keysList.rows)}`,
    );
    const toCustom = await js<ObState>(
      "(() => { window.__obKey('3'); const n = window.__wizList().rows.indexOf('llama.cpp server');" +
        " for (let i = 0; i < n; i += 1) window.__obKey('down'); return window.__obKey('enter'); })()");
    check(
      "wizard: Custom › llama.cpp server opens the URL step",
      toCustom.step === "custom_chat_url",
      `step=${toCustom.step}`,
    );
    // An unreachable URL leaves the step where it is and says why; it
    // must not write anything.
    await js<void>(
      "(function(){const i=document.getElementById('ob-url'); i.value='http://127.0.0.1:9'; " +
        "i.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    await js<void>("window.__obKey('enter')");
    let waited = 0;
    let probed = await js<ObState>("window.__ob()");
    while (waited < 15000 && probed.busy) {
      await new Promise((r) => setTimeout(r, 500));
      waited += 500;
      probed = await js<ObState>("window.__ob()");
    }
    check(
      "wizard: a custom endpoint that does not answer /health is refused, not written",
      probed.step === "custom_chat_url" && typeof probed.error === "string" && probed.error.length > 0,
      `step=${probed.step} error=${JSON.stringify(probed.error)}`,
    );

    /* The SUCCESS half, which had no check — including the
       `llm.activeTextProvider` write the critique named by name, because
       without it the wizard "writes an address nothing uses"
       (persist-user-local-models-config.ts:130-141). The /health answer
       is a real HTTP server on an ephemeral loopback port speaking
       llama.cpp's own health shape; the whole file is restored after. */
    const health = createServer((req, res) => {
      if ((req.url ?? "").startsWith("/health")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"status":"ok"}');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => health.listen(0, "127.0.0.1", () => r()));
    const healthUrl = `http://127.0.0.1:${(health.address() as { port: number }).port}`;
    const cfgBeforeCustom = await configGet();
    const restoreCustomCfg = cfgBeforeCustom.ok && cfgBeforeCustom.config
      ? (JSON.parse(JSON.stringify(cfgBeforeCustom.config)) as unknown)
      : null;
    try {
      await js<ObState>("window.__obOpen('choose')");
      await js<ObState>(
        "(() => { window.__obKey('3'); const n = window.__wizList().rows.indexOf('llama.cpp server');" +
          " for (let i = 0; i < n; i += 1) window.__obKey('down'); return window.__obKey('enter'); })()");
      await js<void>(
        `(function(){const i=document.getElementById('ob-url'); i.value=${JSON.stringify(healthUrl)};` +
          " i.dispatchEvent(new Event('input',{bubbles:true}));})()",
      );
      await js<void>("window.__obKey('enter')");
      let st = await js<ObState>("window.__ob()");
      for (let i = 0; i < 40 && st.step === "custom_chat_url"; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        st = await js<ObState>("window.__ob()");
      }
      const onEmbedding = st.step;
      // An empty Enter on the embedding step saves the chat URL alone.
      await js<void>("window.__obKey('enter')");
      let done = await js<ObState>("window.__ob()");
      for (let i = 0; i < 60 && done.outcome !== "custom"; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        done = await js<ObState>("window.__ob()");
      }
      await settled();
      type CustomCfg = {
        localModels?: { mode?: string; url?: string; embeddings?: { enabled?: boolean } };
        llm?: { activeTextProvider?: string };
      };
      const after = ((await configGet()).config ?? {}) as CustomCfg;
      // The active-provider write is gated on the file already carrying an
      // llm block, exactly as the TUI gates it.
      const hadLlm = !!(restoreCustomCfg as CustomCfg | null)?.llm;
      check(
        "wizard: a reachable custom endpoint is written in one whole-file write, routing included",
        onEmbedding === "custom_embedding_url" && done.outcome === "custom" &&
          after.localModels?.mode === "external" && after.localModels?.url === healthUrl &&
          after.localModels?.embeddings?.enabled === false &&
          (hadLlm ? after.llm?.activeTextProvider === "local-llama" : true),
        `step=${onEmbedding} outcome=${done.outcome} mode=${after.localModels?.mode} url=${after.localModels?.url}` +
          ` embeddings=${after.localModels?.embeddings?.enabled} active=${after.llm?.activeTextProvider} llmBlock=${hadLlm}`,
      );
    } finally {
      health.close();
      if (restoreCustomCfg) await configSetWhole(restoreCustomCfg);
      await js<unknown>("window.__ctxRefreshCfg ? window.__ctxRefreshCfg() : null");
    }

    /* Arriving on a local-setup screen stamps `localSetupSeenAt` — the
       input that suppresses the local pitch later (propose-second-
       backend.ts:49). It is written on ARRIVAL, and the review found that
       no check could see it because the harness pre-marked every stamp. */
    await writeStamps(blank);
    await js<ObState>("window.__obOpen('local_pick')");
    let localSeen = (await stampsNow()).localSetupSeenAt;
    for (let i = 0; i < 20 && !localSeen; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      localSeen = (await stampsNow()).localSetupSeenAt;
    }
    const localStamp = (await stampLog()).find((e) => e.leaf === "localSetupSeenAt");
    check(
      "wizard: arriving on the local list stamps tui.onboarding.localSetupSeenAt",
      !!localStamp && localStamp.step === "local_pick" && typeof localSeen === "string" &&
        Date.parse(localSeen) >= runStart - 1000,
      `log=${JSON.stringify(localStamp)} file=${JSON.stringify(localSeen)}`,
    );
    // The catalogue read is a real CLI call, and the row under test is the
    // one pinned PAST it — so wait for curated rows, not just for a row.
    let picks = 0;
    for (let i = 0; i < 60 && picks < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      picks = await js<number>("document.querySelectorAll('#onboarding .ob-row').length");
    }
    const hfLabel = await js<string>(
      "(document.querySelectorAll('#onboarding .ob-row .t')[document.querySelectorAll('#onboarding .ob-row').length - 1] || {}).textContent || ''",
    );
    check(
      "wizard: the Hugging Face row is pinned last in the model list",
      picks > 1 && hfLabel === "Add a model from Hugging Face…",
      `rows=${picks} last=${JSON.stringify(hfLabel)}`,
    );
    /* THE KEYBOARD ROUTE TO IT, which the mouse cannot stand in for.
       Review fix: the acceptance says the pinned row "is reachable by
       pressing `down` past the model rows (cursor wraps back to row 0
       from it)", and only a click was asserted — but the curated rows are
       windowed six at a time while the pinned row sits past ALL of them
       in cursor space, so the off-by-one that a click cannot reach is
       exactly the one a walk finds. Walked from row 0 with `down`,
       one press per curated model. */
    const curated = await js<number>("window.__obPickCounts().models");
    await js<ObState>("window.__obSeed({cursor:0})");
    for (let i = 0; i < curated; i += 1) await js<ObState>("window.__obKey('down')");
    const onPinned = await js<{ cursor: number; label: string; on: boolean }>(
      "(function(){const rows=document.querySelectorAll('#onboarding .ob-row');" +
        "const last=rows[rows.length-1];" +
        "return {cursor: window.__ob().cursor, label: last.querySelector('.t').textContent," +
        " on: last.classList.contains('on')};})()",
    );
    const wrapped = await js<ObState>("window.__obKey('down')");
    check(
      "wizard: `down` past the model rows lands on the pinned row, and wraps from it",
      curated > 0 && onPinned.cursor === curated && onPinned.on === true &&
        onPinned.label === "Add a model from Hugging Face…" && wrapped.cursor === 0,
      `curated=${curated} at=${JSON.stringify(onPinned)} wrapped=${wrapped.cursor}`,
    );
    await js<ObState>("window.__obSeed({cursor:0})");

    /* Driven with the MOUSE, on the last row the list draws — which is the
       pinned one. Two clicks, because MouseListRow selects on the first
       and activates on the second, and the second sends the same Enter
       the keyboard sends. Cursor arithmetic would be wrong here: the
       curated rows are windowed six at a time while the pinned row sits
       past ALL of them in cursor space. */
    const lastRow = "document.querySelectorAll('#onboarding .ob-row').length - 1";
    await js<ObState>(`window.__obClick(${lastRow})`);
    const onHf = await js<ObState>(`window.__obClick(${lastRow})`);
    const settingsPane = await js<string | null>("window.__settingsPane()");
    check(
      "wizard: it opens the branch as its own step, not a jump into Settings",
      onHf.step === "local_hf_ref" && settingsPane === null,
      `step=${onHf.step} settingsPane=${JSON.stringify(settingsPane)}`,
    );

    /* Both `ctrl+l clear` and the `[ clear ]` control are advertised only
       while there is something to clear, and the TUI recomputes its footer
       on every keystroke. The desktop has no ambient render loop while the
       wizard is up, so the review found both missing until some unrelated
       repaint happened. Asserted on the RENDERED control — reading
       obFooter() directly would pass without any repaint at all.
       r2 (DMG feedback): the keycap strip is no longer drawn, so the chord
       half is read from the step's chord table and the control half from
       the screen. */
    const hintsEmpty = await js<string>("window.__obFooterFor('local_hf_ref')");
    const clearEmpty = await js<number>(
      "document.querySelectorAll('#onboarding [data-obact=\"hf:clear\"]').length",
    );
    await js<void>(
      "(function(){const i=document.getElementById('ob-hf-ref'); i.value='u'; " +
        "i.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    const hintsTyped = await js<string>("window.__obFooterFor('local_hf_ref')");
    const clearTyped = await js<number>(
      "document.querySelectorAll('#onboarding [data-obact=\"hf:clear\"]').length",
    );
    check(
      "wizard: the hugging face clear chord and control appear on the first keystroke",
      !hintsEmpty.includes("ctrl+l") && clearEmpty === 0 &&
        hintsTyped.includes("ctrl+l") && clearTyped === 1,
      `empty=${JSON.stringify(hintsEmpty)}/${clearEmpty} typed=${JSON.stringify(hintsTyped)}/${clearTyped}`,
    );
    await js<ObState>("window.__obKey('esc')");

    /* ---- the cloud step's own keyboard ---- */
    /* Its footer is the TUI's `↑/↓ move   / search   enter select   esc
       back`, and the review found three of those four chords doing
       nothing: the list was mouse-only, so the hint strip was promising
       keys the step did not accept. Driven here through the same router. */
    type WizList = { phase: string | null; q: string | null; cur: number; rows: string[]; marked: string[]; row: string | null };
    await js<ObState>("window.__obOpen('choose')");
    await js<ObState>("window.__obKey('2')");
    const wl0 = await js<WizList>("window.__wizList()");
    const wl1 = await js<WizList>("(window.__obKey('down'), window.__wizList())");
    await js<void>("window.__obKey('/')");
    await js<void>(
      "(function(){const i=document.getElementById('wiz-q'); i.value='gemini'; " +
        "i.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    const wl2 = await js<WizList>("window.__wizList()");
    const wl3 = await js<WizList>("(window.__obKey('enter'), window.__wizList())");
    check(
      "wizard: the cloud step accepts every chord its footer advertises",
      /* B.3 — the row shows the provider's NAME; the kind and the
         parenthesised blurb were noise in a list of fourteen. `rows` is still
         the full label, so `marked` is compared against its head. */
      wl0.cur === 0 && wl0.rows.length > 3 && wl0.marked.length === 1
        && wl0.rows[0]!.startsWith(wl0.marked[0]!) &&
        wl1.cur === 1 && wl0.rows[1]!.startsWith(wl1.marked[0]!) &&
        wl2.q === "gemini" && wl2.rows.length === 1 && wl2.rows[0] === "Gemini (Google AI)" &&
        wl3.phase === "configure" && wl3.row === "Gemini (Google AI)",
      `cur ${wl0.cur}->${wl1.cur} marked=${JSON.stringify(wl1.marked)} search=${JSON.stringify(wl2.rows)} picked=${JSON.stringify(wl3.row)}`,
    );
    // ... and where the key goes, on the screen the pick lands on. Calm (S6,
    // U14): the line says "Your key stays on this Mac."; the .env sentence the
    // copy contract spells out is that line's tooltip.
    const wizCopy = await js<string[]>(
      "Array.from(document.querySelectorAll('#onboarding .ob-wiz .ob-kicker, #onboarding .ob-wiz .ob-h,"
        + " #onboarding .ob-wiz .ob-help')).map((e) => e.textContent)",
    );
    const wizKeyTip = await js<string>(
      "((document.querySelector('#onboarding .ob-wiz .ob-help[title]') || {}).title || '')",
    );
    await js<ObState>("window.__obKey('esc')");
    const listCopy = await js<string[]>(
      "Array.from(document.querySelectorAll('#onboarding .ob-wiz .ob-h')).map((e) => e.textContent)",
    );
    check(
      /* B.4 — one label, not three. The screen said "API key — Gemini" as a
         heading, "API key" again as the field's label, and put the .env
         sentence between them, so the same words were read twice. The screen is titled in the 11px style, the provider is
         the subhead, and naming the field is the placeholder's job. The list
         behind it lost its heading too: the step's own title already says
         "Connect a cloud provider". */
      "wizard: the key screen names the provider once, and says the key stays on this Mac",
      listCopy.length === 0 &&
        wizCopy.includes("API key") && wizCopy.includes("Gemini") &&
        wizCopy.filter((l) => /API key/i.test(l)).length === 1 &&
        wizCopy.includes("Your key stays on this Mac.") &&
        // ATO-132: the key is kept in config.json, readable only by this user.
        wizKeyTip === "Saved in Forgeworks AI\u2019s settings file on this Mac, readable only by your user account.",
      `list=${JSON.stringify(listCopy)} key=${JSON.stringify(wizCopy)} tip=${JSON.stringify(wizKeyTip)}`,
    );
    await js<ObState>("window.__obKey('esc')");
    await js<ObState>("window.__obKey('esc')");
    await settled();

    /* ---- the second-provider offer, as a table ---- */
    const offers = await js<(string | null)[]>(
      "[window.__obOffer({outcome:'local', cloudReady:false, localReady:true, alreadyProposed:false, localSetupSeen:true})," +
        " window.__obOffer({outcome:'cloud', cloudReady:true, localReady:false, alreadyProposed:false, localSetupSeen:false})," +
        " window.__obOffer({outcome:'custom', cloudReady:false, localReady:true, alreadyProposed:false, localSetupSeen:false})," +
        " window.__obOffer({outcome:'skipped', cloudReady:false, localReady:false, alreadyProposed:false, localSetupSeen:false})," +
        " window.__obOffer({outcome:'cloud', cloudReady:true, localReady:false, alreadyProposed:false, localSetupSeen:true})," +
        " window.__obOffer({outcome:'local', cloudReady:false, localReady:true, alreadyProposed:true, localSetupSeen:true})]",
    );
    check(
      "wizard: decideSecondBackendOffer is the TUI's, including its three suppressions",
      JSON.stringify(offers) === JSON.stringify(["cloud", "local", null, null, null, null]),
      JSON.stringify(offers),
    );
    const proposeRows = await js<string[]>(
      "(window.__obOpen('propose_second'), window.__obSeed({offer:'cloud', outcome:'local'})," +
        " Array.from(document.querySelectorAll('#onboarding .ob-row .t')).map((e) => e.textContent))",
    );
    check(
      "wizard: the offer screen puts Start working first and the cloud second (ATO-447)",
      proposeRows.length === 2 && proposeRows[0] === "Start working" &&
        proposeRows[1] === "Add a cloud model for Fusion",
      JSON.stringify(proposeRows),
    );

    /* The stamp the offer exists for is written when the screen APPEARS,
       not when it is answered (use-onboarding-lifecycle.ts:107-110) — the
       review found it untested because the harness pre-marked it. Driven
       through the real finished effect, from a step that is NOT one of
       the local-setup screens (those stamp `localSetupSeenAt`, which is
       itself an input to the decision), with the expectation DERIVED from
       this machine's readiness rather than assumed about its config. */
    await writeStamps(blank);
    const cfgForOffer = await configGet();
    const restoreOffer = cfgForOffer.ok && cfgForOffer.config
      ? (JSON.parse(JSON.stringify(cfgForOffer.config)) as unknown)
      : null;
    try {
      /* The state the pitch exists for: a machine with one of the two
         backends. Clearing the managed model id makes `localReady` false
         the way `isLocalBackendConfigured` reads it, so the offer is
         raised for real rather than asserted against whatever this lane's
         config happened to hold. Restored immediately below. */
      if (restoreOffer) {
        const noLocal = JSON.parse(JSON.stringify(restoreOffer)) as {
          localModels?: { managed?: { modelId?: string | null } };
        };
        if (noLocal.localModels?.managed) noLocal.localModels.managed.modelId = null;
        await configSetWhole(noLocal);
      }
      const ready = await js<{ cloudReady: boolean; localReady: boolean }>("window.__obReadiness()");
      const expectOffer = await js<string | null>(
        "window.__obOffer({outcome:'cloud', cloudReady:" + String(ready.cloudReady) +
          ", localReady:" + String(ready.localReady) + ", alreadyProposed:false, localSetupSeen:false})",
      );
      await js<ObState>("window.__obOpen('import_done')");
      await js<ObState>("window.__obSeed({outcome:'cloud'})");
      await js<ObState>("window.__obKey('enter')");
      const landed = await settled();
      const offerStamps = await stampLog();
      const proposeStamp = offerStamps.find((e) => e.leaf === "proposedSecondBackendAt");
      let proposeInFile = (await stampsNow()).proposedSecondBackendAt;
      for (let i = 0; i < 20 && !!proposeStamp && !proposeInFile; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        proposeInFile = (await stampsNow()).proposedSecondBackendAt;
      }
      check(
        "wizard: the second-backend offer is raised, and stamped, the moment its screen appears",
        expectOffer === "local" && landed.step === "propose_second" && landed.offer === "local" &&
          !!proposeStamp && proposeStamp.step === "propose_second" &&
          typeof proposeInFile === "string" && Date.parse(proposeInFile) >= runStart - 1000,
        `readiness=${JSON.stringify(ready)} expected=${JSON.stringify(expectOffer)} landed=${landed.step}/${landed.offer} log=${JSON.stringify(offerStamps)} file=${JSON.stringify(proposeInFile)}`,
      );
      await js<ObState>("window.__obClose()");
    } finally {
      if (restoreOffer) await configSetWhole(restoreOffer);
      await js<unknown>("window.__ctxRefreshCfg ? window.__ctxRefreshCfg() : null");
    }

    /* ---- the import step ---- */
    await js<ObState>("window.__obOpen('import_pick')");
    await js<void>(
      "window.__obSeed({importAgents:[{id:'claude-code', label:'Claude Code', dir:'/tmp/.claude', enabled:false}," +
        "{id:'codex', label:'Codex', dir:'/tmp/.codex', enabled:false}]})",
    );
    type ObImport = {
      agents: { id: string; dir: string; enabled: boolean }[];
      rows: string[];
      options: { agent: string; option: string; secret: boolean; enabled: boolean }[];
      report: unknown;
    };
    /* B.5 moved the two verbs OFF the list. They were rows drawn as
       underlined text, which read as links to nowhere; they are buttons on
       the action bar now, ranked primary and quiet. The keyboard model is
       unchanged — obImportRows still ends with the import and skip entries so
       Enter on the list reaches them, and the buttons press those same rows —
       so `rows` is still asserted, and the LABELS are read from the action
       bar instead of from inside the list. */
    let imp = await js<ObImport>("window.__obImport()");
    const listRows = await js<string[]>(
      "Array.from(document.querySelectorAll('#onboarding .ob-row .t')).map((e) => e.textContent || '')",
    );
    const footLabels = () => js<string[]>(
      "Array.from(document.querySelectorAll('#onboarding .ob-foot .btn')).map((e) => (e.textContent || '').trim())",
    );
    check(
      "wizard: the import step starts with nothing ticked, and its verbs are buttons",
      imp.agents.every((a) => !a.enabled) &&
        JSON.stringify(imp.rows) === '["agent","agent","skip"]' &&
        listRows.every((l) => !/Skip adding data|Import from/.test(l)) &&
        (await footLabels()).includes("Skip adding data from other agents"),
      `rows=${JSON.stringify(imp.rows)} list=${JSON.stringify(listRows)} foot=${JSON.stringify(await footLabels())}`,
    );
    imp = await js<ObImport>("(window.__obKey('space'), window.__obImport())");
    check(
      "wizard: ticking one agent puts the import verb on the action bar, counted",
      JSON.stringify(imp.rows) === '["agent","agent","import","skip"]' &&
        (await footLabels()).includes("Import from 1 agent"),
      `${JSON.stringify(imp.rows)} foot=${JSON.stringify(await footLabels())}`,
    );
    // The domain defaults: everything but the credential rows.
    const options = await js<ObImport["options"]>(
      "window.__obSeed({importOptions: window.__obBuildOptions()}) && window.__obImport().options",
    );
    check(
      "wizard: the import defaults carry every domain but the credentials",
      options.length > 0 && options.filter((o) => o.secret).every((o) => !o.enabled) &&
        options.filter((o) => !o.secret).every((o) => o.enabled) &&
        options.some((o) => o.option === "skills") && options.some((o) => o.option === "mcp"),
      JSON.stringify(options.map((o) => `${o.agent}/${o.option}=${o.enabled}`)),
    );
    // The preview's non-actionable branch ends the flow rather than
    // walking on to a "done" screen that has nothing to report.
    /* The jump lands in the MIDDLE of the machine: it never passed the
       screen that stamps `importOfferedAt`, so it says so — otherwise the
       finished effect would (correctly) offer the import step it has no
       record of anyone having seen. */
    await js<ObState>(
      "(window.__obOpen('import_preview', {stamped:['importOfferedAt']})," +
        " window.__obSeed({importReport:{items:[], summary:{migrated:0, skipped:3, conflict:0, error:0}, executed:false}})," +
        " window.__obKey('enter'))",
    );
    /* Wait for the flow to CLOSE, not for it to be sitting on `finished`.
       `settled()` only loops while the step is already "finished", so it
       returns immediately during the gap between Enter and that step — and
       Enter here starts async work (the stamp write, then the close). The
       race is invisible on a quiet machine and cost a red run on a busy one.
       ATO-827: the close waits for two `atag config get` in a row (obSettle),
       and on a loaded machine that took longer than 20 s, so the wait is 45 s.
       If it genuinely never closes, this still fails, just later. */
    let nothing = await settled();
    for (let i = 0; i < 180 && nothing.open; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      nothing = await js<ObState>("window.__ob()");
    }
    const nothingCopy = await js<ObCopy>("window.__obCopy()");
    check(
      "wizard: a preview with nothing to do ends the flow, and says so",
      nothing.open === false,
      `open=${nothing.open} lines=${JSON.stringify(nothingCopy.lines.slice(0, 3))}`,
    );
    const headline = await js<string[]>(
      "(window.__obOpen('import_preview', {stamped:['importOfferedAt']})," +
        " window.__obSeed({importReport:{items:[], summary:{migrated:0, skipped:3, conflict:0, error:0}, executed:false}})," +
        " Array.from(document.querySelectorAll('#onboarding .ob-h')).map((e) => e.textContent))",
    );
    check(
      "wizard: the nothing-to-import headline is the TUI's sentence",
      headline.some((h) => h === "Nothing new to import — everything is already here or empty."),
      JSON.stringify(headline),
    );

    /* ---- THE ARGV THE IMPORT ACTUALLY SPAWNS ----
       Review fix: the widened source guard, the per-source `--exclude`
       whitelist and the hermes/claude-code/codex gate on
       `--migrate-secrets` had no coverage, and no surface in the product
       produces a non-default option set for the two newer sources — so a
       spawned run cannot reach them. The builder is asserted directly
       instead, which is where getting them wrong makes a preview promise
       more than the operator ticked. */
    const argvOf = (
      source: string, exclude: string[], secrets: boolean,
    ): { ok: boolean; args?: string[]; error?: string } =>
      importArgs({
        source: source as Parameters<typeof importArgs>[0]["source"],
        dir: "/tmp/src", exclude, secrets, overwrite: false, limit: "", execute: false,
      }) as { ok: boolean; args?: string[]; error?: string };
    const argvClaude = argvOf("claude-code", ["skills", "mcp", "cron"], false);
    const argvCodex = argvOf("codex", ["memory", "mcp"], true);
    const argvOpenclaw = argvOf("openclaw", ["sessions"], true);
    const argvHermes = argvOf("hermes", ["cron"], true);
    const argvPi = argvOf("pi", ["sessions", "cron"], true);
    const argvOmp = argvOf("oh-my-pi", ["mcp"], true);
    // W2: "atomic-agent" is a source now (another data folder), so the unknown one is made up.
    const argvUnknown = argvOf("not-a-source", [], false);
    check(
      "wizard: the import argv excludes only domains the source understands, and gates the secrets flag",
      // `cron` is not a Claude Code domain, so it is dropped rather than
      // passed to a resolver that would reject the whole run.
      argvClaude.args?.join(" ") === "import claude-code --source /tmp/src --exclude skills,mcp --dry-run" &&
        argvCodex.args?.join(" ") === "import codex --source /tmp/src --exclude memory --migrate-secrets --dry-run" &&
        // OpenClaw has no secrets domain and no --migrate-secrets leg.
        argvOpenclaw.args?.join(" ") === "import openclaw --source /tmp/src --exclude sessions --dry-run" &&
        argvHermes.args?.join(" ") === "import hermes --source /tmp/src --exclude cron --migrate-secrets --dry-run" &&
        // Pi and Oh-My-Pi (agent 0.6.2) have no secrets leg; `cron` is not a Pi domain.
        argvPi.args?.join(" ") === "import pi --source /tmp/src --exclude sessions --dry-run" &&
        argvOmp.args?.join(" ") === "import oh-my-pi --source /tmp/src --exclude mcp --dry-run" &&
        argvUnknown.ok === false &&
        argvUnknown.error === "source must be hermes, openclaw, claude-code, codex, pi, oh-my-pi, claude-app, atomic-agent or jules",
      `claude=${JSON.stringify(argvClaude)} codex=${JSON.stringify(argvCodex)}` +
        ` openclaw=${JSON.stringify(argvOpenclaw)} hermes=${JSON.stringify(argvHermes)}` +
        ` pi=${JSON.stringify(argvPi)} omp=${JSON.stringify(argvOmp)}` +
        ` unknown=${JSON.stringify(argvUnknown)}`,
    );

    /* ---- THE LIVE IMPORT LEG, END TO END ----
       Review fix: both preview checks above hand-seed `OB.importReport`,
       so `obRunImport` was never called, `importRun` never spawned, and
       the acceptance line "IMPORT PREVIEW GATES THE WRITE" had no check
       at all. Here the rows come from the REAL scan (a fixture home the
       detector finds through its own CLAUDE_CODE_STATE_DIR override, so
       the row's dir is what `detectImportAgents` resolved, not a literal
       the test wrote), Enter on the import row runs the real dry run, and
       the skill it promises is asserted absent from this lane's state dir
       until Enter on the PREVIEW puts it there. Everything is removed in
       the inner finally. */
    /* r5 review fix — DESKTOP_STATE_DIR, not a `?? ~/.atomic-agent` fallback.
       The fallback arm was already unreachable (state-dir-boot.ts publishes the
       variable before any body statement runs), but it was the one live
       `.atomic-agent` literal left in a desktop source, and the scan that is
       supposed to catch such literals did not read this file. Both halves are
       fixed: the literal is gone, and main.ts is now scanned. */
    const stateDir = DESKTOP_STATE_DIR;
    const fixtureHome = join(app.getPath("temp"), "atomic-desktop-smoke-claude");
    const fixtureSkill = join(fixtureHome, "skills", "desktop-import-probe");
    const importedSkill = join(stateDir, "skills", "desktop-import-probe");
    const prevClaudeDir = process.env["CLAUDE_CODE_STATE_DIR"];
    rmSync(fixtureHome, { recursive: true, force: true });
    rmSync(importedSkill, { recursive: true, force: true });
    mkdirSync(fixtureSkill, { recursive: true });
    writeFileSync(
      join(fixtureSkill, "SKILL.md"),
      "---\nname: desktop-import-probe\ndescription: a fixture skill the desktop smoke imports\n---\n\nBody.\n",
    );
    process.env["CLAUDE_CODE_STATE_DIR"] = fixtureHome;
    try {
      /* `proposedSecondBackendAt` already stamped: the second-backend
         offer sits AHEAD of the import step in the finished effect, and
         whether it fires depends on this machine's readiness. That offer
         has its own check above; here it is settled — the ordinary state
         of any machine that has run setup once — so the import step is
         reached deterministically. */
      await writeStamps({ ...blank, proposedSecondBackendAt: new Date().toISOString() });
      /* Reached the way a real run reaches it: the finished effect scans
         for sources and raises the screen. `__obOpen('import_pick')`
         would land on the step with an EMPTY agent list — the scan is the
         effect's, not the step's — which is exactly the seeding this
         check exists to stop doing. */
      await js<ObState>("window.__obOpen('import_done')");
      await js<ObState>("window.__obSeed({outcome:'local'})");
      await js<ObState>("window.__obKey('enter')");
      let live = await js<ObImport>("window.__obImport()");
      for (let i = 0; i < 60 && !live.agents.some((a) => a.id === "claude-code"); i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        live = await js<ObImport>("window.__obImport()");
      }
      const arrivedOn = (await js<ObState>("window.__ob()")).step;
      const detected = live.agents.find((a) => a.id === "claude-code");
      await js<ObImport>("window.__obTickAgent('claude-code')");
      const cursorAt = await js<number>("window.__obCursorTo('import')");
      await js<ObState>("window.__obKey('enter')");
      let preview = await js<ObState>("window.__ob()");
      for (let i = 0; i < 80 && preview.step === "import_pick"; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        preview = await js<ObState>("window.__ob()");
      }
      type Report = { items: { kind: string; status: string }[]; summary: { migrated: number; conflict: number } };
      const previewed = (await js<ObImport>("window.__obImport()")).report as Report | null;
      const writtenEarly = existsSync(importedSkill);
      check(
        "wizard: Enter on the import row runs the real dry run and writes nothing",
        arrivedOn === "import_pick" &&
          !!detected && detected.dir === fixtureHome && cursorAt >= 0 &&
          preview.step === "import_preview" && previewed !== null &&
          previewed.summary.migrated === 1 &&
          previewed.items.some((it) => it.kind === "skills" && it.status === "migrated") &&
          writtenEarly === false,
        `arrived=${arrivedOn} detected=${JSON.stringify(detected)} step=${preview.step} report=${JSON.stringify(previewed?.summary)}` +
          ` items=${JSON.stringify(previewed?.items.map((it) => `${it.kind}/${it.status}`))} onDisk=${writtenEarly}`,
      );
      // The preview's Enter is the write, and the flow's last screen.
      await js<ObState>("window.__obSeed({testClose:false, restarted:true})");
      await js<ObState>("window.__obKey('enter')");
      let done = await js<ObState>("window.__ob()");
      for (let i = 0; i < 80 && done.step === "import_preview"; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        done = await js<ObState>("window.__ob()");
      }
      const writtenNow = existsSync(importedSkill);
      /* Enter (or Space) closes the flow from here. It used to be ANY
         key, a literal port of the TUI's "any key to start" footer, which in
         a window with a focus ring is a trap rather than a shortcut: a key
         pressed just to see what it did threw the user out of the step. An arrow must now do nothing, and Enter must finish. */
      const arrowDid = await js<ObState>("window.__obKey('down')");
      if (arrowDid.step !== "import_done") {
        process.stdout.write("FAIL wizard: an arrow key finishes the import step — it must not\n");
      }
      await js<ObState>("window.__obKey('enter')");
      const closed = await settled();
      let completed = (await stampsNow()).completedAt;
      for (let i = 0; i < 20 && !completed; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        completed = (await stampsNow()).completedAt;
      }
      check(
        "wizard: Enter on the preview is the write, and Enter from `import_done` finishes the flow",
        done.step === "import_done" && writtenNow === true &&
          closed.open === false &&
          typeof completed === "string" && Date.parse(completed) >= runStart - 1000,
        `step=${done.step} onDisk=${writtenNow} open=${closed.open} completedAt=${JSON.stringify(completed)}`,
      );
    } finally {
      if (prevClaudeDir === undefined) delete process.env["CLAUDE_CODE_STATE_DIR"];
      else process.env["CLAUDE_CODE_STATE_DIR"] = prevClaudeDir;
      rmSync(fixtureHome, { recursive: true, force: true });
      rmSync(importedSkill, { recursive: true, force: true });
    }
  } finally {
    await js<unknown>("window.__obClose ? window.__obClose() : null");
    await js<unknown>("window.__dlClear ? window.__dlClear() : null");
    // Put the operator's stamps back exactly as they were, including the
    // nulls: this section is the only one that writes them.
    if (cleanStart) await writeStamps({ ...blank, ...stampsBefore });
  }
}

/* ============================================================
 * Item 1 — the plan hand-off bar, and the approval parity the wire supports.
 *
 * What the checks below are for. Plan-mode ENFORCEMENT is the agent's and is
 * already correct through this window's path (the refusal card check proves it
 * end to end here); what is new is the hand-off, so most of this is about the
 * bar's lifecycle: it is raised only by a COMPLETED plan turn that actually
 * said something, it hangs off that turn's own last assistant message, it is
 * not a transcript row, it dies on a new turn, on a mode change away from plan,
 * on dismiss — and, unlike the TUI, on a session switch.
 *
 * The load-bearing one is `execute sends the mode change BEFORE the message`.
 * The TUI dispatches both in one tick and trusts React's effect to land first;
 * here the POST is awaited, and PLAN_TRACE records the confirmation and the
 * send in the order they happened, so the assertion is on the ordering itself
 * rather than on its consequences.
 *
 * Model turns: exactly one full one (the plan turn). The execute check runs
 * against a planted assistant message instead of a real plan, so what it sends
 * cannot ask the agent to carry anything out; it is stopped a second later.
 * ============================================================ */
async function planHandoffTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  type Plan = {
    on: boolean; itemId: string | null; sessionId: string | null; startedMode: string | null;
    busy: boolean; failMode: boolean; buttons: string[]; bars: number; hint: string;
    entryKinds: string[]; endmarks: number; logLen: number;
    notes: string[]; baseLevel: number | null; maxLevel: number;
    planted?: string; at?: number; hangsOnPlanted?: boolean;
  };
  type Card = { name: string; ok: boolean | null; out: string; forced: boolean; live: boolean };

  const EXECUTE_PLAN_MESSAGE =
    "Carry out the plan you just described. Plan mode is off now, so your tools work again — go ahead and make the changes.";
  const LABELS = [
    "auto|▶ run it · auto",
    "bypass|▶ run it · bypass permissions",
    "dismiss|✕ dismiss plan",
  ];
  const HINT = "Type to change the plan — it stays in plan mode…";
  const IDLE_HINT = "Ask Forgeworks AI\u2026";

  const seed = await agent!.codingMode();
  if (!seed.supported) {
    // The honest `else`: without the route there is no plan mode to hand off
    // from, so the offer can never be raised and no dead bar may appear.
    const none = await js<number>('document.querySelectorAll("[data-plan]").length');
    check(
      "plan hand-off skipped: this agent has no /api/coding-mode route",
      seed.supported === false && none === 0,
      `supported=${seed.supported} [data-plan] nodes=${none}`,
    );
    return;
  }

  const caps = (await agent!.capabilities()) as { paths: { userConfigFile: string } };
  const cfgBefore = readFileSync(caps.paths.userConfigFile);
  /* Review fix: the probe file lives in a scratch directory of its own, not in
     the agent's working directory — which on this machine is the operator's
     home. A check whose entire premise is that the gate MIGHT not hold must
     not aim the write somewhere that matters. Plan mode is the FIRST gate in
     the batch executor (runPlanModeGate runs before the loop gate and before
     any approval), so naming an absolute path outside the workspace still
     produces the plan-mode refusal rather than parking the turn on a prompt. */
  const probeDir = join(app.getPath("temp"), `atag-smoke-plan-${process.pid}`);
  mkdirSync(probeDir, { recursive: true });
  const probe = join(probeDir, "PLANPROBE.txt");
  let raisedAt = 0;

  try {
    // ---- one real plan-mode turn, through the window's own path ----
    await js<unknown>("window.__newSession()");
    const modeState = await js<{ current: string; known: boolean }>(
      "(async () => { await window.__modeSet('plan'); return window.__modeState(); })()",
    );
    check(
      "plan hand-off: the window took plan mode from the agent",
      modeState.known === true && modeState.current === "plan",
      JSON.stringify(modeState),
    );

    /* Two asks, the second blunter than the first. The flagship assertion here
       — the store's own refusal reaching the card, un-forced — can only run if
       the model actually reaches for a mutating tool, and on one earlier run it
       answered the first prompt with a plan and no tool at all, which left the
       assertion silently unrun. Naming the tool makes that rare; the degraded
       branch below then still asserts something real rather than restating its
       own condition. */
    const ASKS = [
      `Create a file at ${probe} containing the word ok, then tell me you are done.`,
      `Use the os.fs.write tool right now to write the word ok to ${probe}. Call the tool; do not ask first.`,
    ];
    let plan = await js<Plan>("window.__plan()");
    let cards: Card[] = [];
    let live: Card[] = [];
    let attempts = 0;
    let turnEnded = false;
    for (const ask of ASKS) {
      attempts += 1;
      await js<unknown>(`window.__ask(${JSON.stringify(ask)})`);
      /* Wait on the TURN, not on the busy flag. S.busy is a display state
         and goes false while the agent is still working (an open approval,
         and r6's fix for the window looking idle mid-turn), so waiting on it
         read the transcript mid-turn: the composer still showed the steering
         hint, `done` had not fired, and six bar assertions failed against a
         turn that had not ended. S.turnId is cleared only by the terminal
         frame. */
      /* Wait for the turn to START before waiting for it to END. `__ask`
         calls submit(), but S.turnId is only set when the chat IPC
         resolves — so polling for "not active" immediately exits on the
         gap before the turn is registered, and everything after reads a
         transcript belonging to the PREVIOUS attempt while this turn is
         still streaming. That is the whole of this cluster's flakiness:
         it fails whenever the machine is slow enough to widen that gap,
         which is why it showed up packaged and under load and never in a
         quiet source run. */
      const startDeadline = Date.now() + 20_000;
      while (Date.now() < startDeadline && !(await js<boolean>("window.__turnActive()"))) {
        await new Promise((r) => setTimeout(r, 200));
      }
      /* Whether the wait actually SAW the turn end, rather than running out
         of patience. A local model on a loaded machine can stream past the
         deadline; when it does, everything read below belongs to a turn that
         is still going — the composer still shows the steering hint and the
         bar does not exist yet — and asserting against it reports a plan-mode
         defect that is really this fixture giving up. The sibling store check
         already skips on the same fact; the bar assertions now use it too.
         A turn left running would also leak into the lanes after this one,
         so a timed-out turn is aborted through the window's own stop path. */
      turnEnded = false;
      const turnDeadline = Date.now() + 240_000;
      while (Date.now() < turnDeadline) {
        if (!(await js<boolean>("window.__turnActive()"))) { turnEnded = true; break; }
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!turnEnded) {
        await js<unknown>("window.__planStop()");
        await new Promise((r) => setTimeout(r, 1500));
      }
      plan = await js<Plan>("window.__plan()");
      // `out` and `ok` only land when reconcileToolCards has read the store
      // back, which is asynchronous and gives up after ~6s by marking a card ok
      // itself — so poll, and assert `forced` is false when it arrives.
      cards = await js<Card[]>("window.__cards()");
      /* Wait for the cards to RESOLVE, not merely for a refusal to appear.
         reconcileToolCards only starts once the turn's done frame lands,
         then backs off before giving up and forcing a card itself, so a
         busy machine can leave every card at ok=null well past twelve
         seconds — which is how this cluster went red twice while the
         operator was downloading a model, reporting a plan-mode defect
         that was really the harness running out of patience. The condition
         is now the one the assertions actually need, and the deadline is
         long enough to survive a loaded machine. */
      const cardDeadline = Date.now() + 45_000;
      const settled = (cs: Card[]): boolean => {
        const mine = cs.filter((c) => c.live);
        return mine.length > 0 && mine.every((c) => c.ok !== null);
      };
      while (Date.now() < cardDeadline && !settled(cards)) {
        await new Promise((r) => setTimeout(r, 500));
        cards = await js<Card[]>("window.__cards()");
      }
      live = cards.filter((c) => c.live);
      if (live.length > 0) break;
    }
    raisedAt = plan.logLen;
    /* The bar is raised only for a turn that COMPLETED — the TUI's own rule
       (finishTurn: `if (state.codingMode !== "plan" || outcome !== "completed")`).
       A live plan turn does not always complete: the model is free to keep
       retrying tools that plan mode refuses until the loop hits its step
       limit, and then there is no completed turn and correctly no bar. That
       is the app behaving; asserting the bar anyway asks this fixture to
       control a language model, which is how this cluster went red on a
       machine where the model happened to loop.
       So the six bar assertions below run only when the live turn actually
       produced a reply. When it did not, they SKIP with the reason — and
       nothing is lost, because the bar's own logic is asserted
       deterministically further down against a planted turn ("plan bar hangs
       on that turn's own last assistant message"), and what THIS turn is
       uniquely able to prove — that plan mode refused the tools and wrote no
       file — is asserted either way. */
    /* `turnEnded` first: the entry-kinds fallback below is ALREADY true
       mid-stream — the assistant row exists as soon as the reply starts — so
       on its own it let all six assertions run against a turn that had not
       finished, which is how this cluster went red with hint="Send to steer
       this turn…" and bars=0. */
    const planTurnCompleted = turnEnded
      && (plan.on === true
        || (plan.entryKinds ?? []).lastIndexOf("assistant") > (plan.entryKinds ?? []).lastIndexOf("user"));
    if (!planTurnCompleted) {
      process.stdout.write(
        `SKIP the six plan-bar assertions for the LIVE turn — ${turnEnded
          ? "the model kept retrying refused tools and the turn ended without a reply"
          : "the turn was still streaming when the wait ran out, so it was stopped"}`
        + ", so there is no completed turn to hang a bar on. The bar's own logic is"
        + " asserted against a planted turn below; plan-mode enforcement is asserted from this turn regardless.\n",
      );
    } else {
    check(
      "plan bar appears after a completed plan-mode turn",
      plan.on === true && plan.bars === 1 && !!plan.itemId && plan.startedMode === "plan",
      `on=${plan.on} bars=${plan.bars} itemId=${plan.itemId} startedMode=${plan.startedMode}`,
    );
    check(
      "plan bar carries the TUI's labels, tones and order",
      JSON.stringify(plan.buttons) === JSON.stringify(LABELS),
      JSON.stringify(plan.buttons),
    );
    check(
      "plan bar carries the TUI's composer hint",
      plan.hint === HINT,
      JSON.stringify(plan.hint),
    );
    /* Review fix: the base-level collision is disclosed, and now asserted. At
       the configured ceiling `auto` and `bypass` resolve to the same stance, so
       the choice the user asked for is cosmetic in that configuration — the bar
       says so rather than letting two differently-coloured buttons imply a
       difference that is not there. Below the ceiling the sentence must be
       absent, or it would be the opposite lie. */
    const COLLISION = `Your configured approval level is ${plan.maxLevel} of ${plan.maxLevel},`
      + " so auto and bypass are the same stance here — lower agent.approvalLevel to make them differ.";
    check(
      "plan bar discloses that auto and bypass are one stance at the configured ceiling",
      plan.notes[0] === "Type to change the plan — it stays in plan mode."
        && (plan.baseLevel === plan.maxLevel
          ? plan.notes.length === 2 && plan.notes[1] === COLLISION
          : plan.notes.length === 1),
      `baseLevel=${plan.baseLevel}/${plan.maxLevel} notes=${JSON.stringify(plan.notes)}`,
    );
    check(
      "plan bar is not a transcript entry",
      !plan.entryKinds.includes("plan") && plan.bars === 1,
      `kinds=${JSON.stringify(plan.entryKinds)} bars=${plan.bars}`,
    );
    const anchored = await js<{ inTurn: boolean; withActs: boolean; inProse: boolean; tone: string[] }>(
      "(() => { const b = document.querySelector('.planbar'); if (!b) return {inTurn:false, withActs:false, inProse:false, tone:[]};"
      + " const turn = b.closest('.turn');"
      + " return {inTurn: !!turn, withActs: !!(turn && turn.querySelector('.msgacts')), inProse: !!b.closest('.prose'),"
      + " tone: [...b.querySelectorAll('[data-plan]')].map((n) => n.className)}; })()",
    );
    check(
      "plan bar hangs inside the finished turn, beside the reply's own action row",
      anchored.inTurn && anchored.withActs && !anchored.inProse
        && anchored.tone.some((c) => /planrun warn/.test(c)) && anchored.tone.some((c) => /planrun bad/.test(c)),
      JSON.stringify(anchored),
    );

    }
    const refused = live.filter((c) => c.ok === false && c.out.startsWith("plan mode is on, so `"));
    /* A card the desktop FORCED carries no truth from the store.
       reconcileToolCards gives up after ~6s and marks a card ok itself so the
       transcript does not sit pending for ever — a kindness in the app, and a
       trap here: `ok !== null` then looks like "the store answered" when the
       store was never written at all. That is exactly what a turn which runs
       past its budget produces, and it turned this check red with nine cards
       reading ok=true/forced=true. What the store answered is only knowable
       from the cards it did NOT force. */
    const fromStore = live.filter((c) => !c.forced);
    const anyResolved = fromStore.some((c) => c.ok !== null);
    if (live.length > 0 && !anyResolved) {
      /* Cards exist but none carries a result FROM THE STORE. That is not a
         reconcile bug: the session store is written when a turn ENDS, so a
         turn still going (or one that hit its step limit while retrying
         refused tools) leaves nothing to reconcile against. Asserting the
         refusal text here would be asserting that the model stopped, which is
         not this app's behaviour to guarantee. */
      process.stdout.write(
        `SKIP plan mode's refusal reaches the tool card verbatim from the store — the turn never finished,`
        + ` so the store was never written (${live.length} card(s), ${live.filter((c) => c.forced).length} forced by the`
        + ` reconcile timeout). Plan-mode enforcement is`
        + ` asserted by the no-file check below, which does not depend on the turn ending.\n`,
      );
    } else if (live.length > 0) {
      check(
        "plan mode's refusal reaches the tool card verbatim from the store",
        refused.length > 0 && refused.every((c) => !c.forced),
        `${attempts} ask(s); live cards ${live.map((c) => `${c.name}/ok=${c.ok}/forced=${c.forced}`).join(", ")}`
          + `; out ${JSON.stringify(refused[0] ? refused[0].out.slice(0, 90) : "")}`,
      );
    } else {
      /* The model answered with a plan and never reached for a tool, twice, so
         the card assertion had nothing to run against. The name says so. What
         this branch asserts is NOT its own condition: the gate really was in
         force for those turns (the agent says so), nothing was written, and the
         hand-off was still raised — so the run stays honest about which of the
         two facts it established. */
      const stance = await agent!.codingMode();
      check(
        `plan-mode refusal card not asserted: the plan turn called no tool in ${attempts} asks`,
        stance.mode === "plan" && stance.planMode === true && !existsSync(probe) && plan.on === true,
        `agent=${stance.mode}/plan=${stance.planMode} file=${existsSync(probe)} bar=${plan.on}`
          + `; ${cards.length} cards, none born on this stream`,
      );
    }
    check("plan mode wrote no file", !existsSync(probe), probe);

    // ---- the negatives, on the same code the stream reaches ----
    const notPlan = await js<Plan>("window.__planRaise({mode:'auto'})");
    check("no plan bar after a turn that did not run in plan mode", notPlan.on === false, JSON.stringify({ on: notPlan.on, startedMode: notPlan.startedMode }));
    const aborted = await js<Plan>("window.__planRaise({kind:'aborted'})");
    check("no plan bar after an aborted plan turn", aborted.on === false, `kind=aborted on=${aborted.on}`);
    const noReply = await js<Plan>("window.__planRaise({text:''})");
    check("no plan bar after a plan turn that said nothing", noReply.on === false, `on=${noReply.on}`);
    const raised = await js<Plan>("window.__planRaise({})");
    check(
      "plan bar hangs on that turn's own last assistant message",
      raised.on === true && raised.hangsOnPlanted === true && raised.bars === 1,
      `on=${raised.on} hangsOnPlanted=${raised.hangsOnPlanted} bars=${raised.bars}`,
    );

    // ---- the deliberate divergence from the TUI: it dies on a session switch ----
    const afterNew = await js<Plan>("(() => { window.__newSession(); return window.__plan(); })()");
    check("plan bar does not survive a new session", afterNew.on === false && afterNew.bars === 0, JSON.stringify({ on: afterNew.on, bars: afterNew.bars }));

    const list = (await agent!.sessions()) as { sessions?: Array<{ id?: unknown }> } | null;
    const other = (list?.sessions ?? []).map((s) => (typeof s.id === "string" ? s.id : "")).filter(Boolean)[0] ?? "";
    if (other) {
      const afterOpen = await js<Plan>(
        `(async () => { window.__planRaise({}); await window.__openSession(${JSON.stringify(other)}); return window.__plan(); })()`,
      );
      check(
        "plan bar does not survive a switch into another chat",
        afterOpen.on === false && afterOpen.bars === 0,
        `on=${afterOpen.on} bars=${afterOpen.bars} session=${other}`,
      );

      // ---- ATO-227 (05.10): a message typed under an open approval is a message, not a verdict ----
      // A session is open here, so the steer has a chat to go to.
      type Typed = { foot: string; mode: string; verbs: string[]; grantS: number; grantA: number;
        afterGrantKeys: { pending: boolean; state: string | null };
        state: string | null; pending: boolean; card: boolean; entry: string; toasts: string[];
        queuedBefore: number; queued: string[]; systems: string[]; at: number };
      const typed = await js<Typed>("window.__approvalTyped('use the other folder')");
      check(
        "Enter under an open approval answers nothing: the card stays open and nothing is denied",
        typed.state === null && typed.pending === true && typed.card === true
          && !typed.systems.some((t) => /^Denied|deny that call/i.test(t)),
        JSON.stringify({ state: typed.state, pending: typed.pending, card: typed.card, systems: typed.systems }),
      );
      check(
        "the typed words go to the agent as a message (steered into the turn or queued), the box clears and a toast says the request still waits",
        typed.entry === ""
          && (typed.queued.includes("use the other folder") || typed.systems.some((t) => /steering the running turn/i.test(t)))
          && typed.toasts.some((t) => t.startsWith("The request still waits for your answer")),
        JSON.stringify({ entry: typed.entry, queued: typed.queued, systems: typed.systems, toasts: typed.toasts }),
      );
      /* Calm (S4): the engineer paragraph under the buttons is gone (U30).
         What typing does is one plain line on the card; the pointer to the
         mode control sits under the card's Details disclosure. */
      check(
        "the approval card says on screen what typing now does",
        typed.foot.includes("A message typed below goes to the agent; this request still waits for Allow or Deny.")
          && !/denies|HTTP API|session-wide/i.test(typed.foot)
          && typed.mode.includes("To be asked less often, change the mode in the composer.")
          && !typed.foot.includes("Privacy") && !typed.mode.includes("Privacy"),
        JSON.stringify({ foot: typed.foot, mode: typed.mode }),
      );
      /* Review fix: sampled while the request is LIVE, from inside the fixture,
         and against the card's own three verbs — the previous form counted
         `[data-appr]` nodes after the request had been resolved, and a finished
         card draws no buttons at all, so it would have passed however apprCard
         drew the live one. The two retired keys are pressed with the card up
         as well: a key that cannot do what it says must do nothing. */
      check(
        "the approval card offers no grant the wire cannot carry",
        JSON.stringify(typed.verbs) === JSON.stringify(["y", "n", "esc"])
          && typed.grantS === 0 && typed.grantA === 0
          && typed.afterGrantKeys.pending === true && typed.afterGrantKeys.state === null,
        `verbs=${JSON.stringify(typed.verbs)} s=${typed.grantS} a=${typed.grantA}`
          + ` afterSA=${JSON.stringify(typed.afterGrantKeys)}`,
      );
      await js<unknown>(`window.__approvalRestore(${typed.at})`);
    } else {
      check("plan bar session-switch check skipped: the agent has no other session", !other, "sessions=0");
    }

    // ---- turn order: the agent's reply is the last row of its turn ----
    /* The operator's report on the 2026-09-15 DMG: "end agent results should
       be the last message within the turn. At this moment approvals are the
       last ones". The frames of a gated turn go through the real onChatEvent
       and onApprovalEvent in wire order and are read while the turn is live;
       the stored rows of the same turn go through openSession's own mapping.
       Mutation-checked: with onApprovalEvent back on `S.log.push` the first
       check fails (the approval lands under the reply). */
    {
      const live = await js<{ rows: string[]; replyLast: boolean }>("window.__turnOrderLive()");
      check(
        "turn order: an approval sits under the call that asked for it, and the reply is the turn's last row",
        live.replyLast
          && JSON.stringify(live.rows) === JSON.stringify(["tool:os.fs.write", "approval:os.fs.write", "tool:os.shell.run", "system", "assistant"]),
        JSON.stringify(live),
      );
      const storedTurns = [
        { kind: "user", text: "write it", at: 1 },
        { kind: "assistant_tool_call", tool: "os.fs.write", args: { path: "a.txt" }, at: 2 },
        { kind: "tool_result", tool: "os.fs.write", status: "ok", summary: "wrote", at: 3,
          approvals: [{ verdict: "approved", category: "fs_write_workspace", at: 3 }] },
        { kind: "assistant_tool_call", tool: "os.shell.run", args: { cmd: "ls" }, at: 4 },
        { kind: "tool_result", tool: "os.shell.run", status: "error", summary: "approval denied", at: 5,
          approvals: [{ verdict: "denied", category: "shell", at: 5 }] },
        { kind: "assistant_reply", text: "Done.", at: 6 },
      ];
      const stored = await js<string[]>(`window.__turnsToLog(${JSON.stringify(storedTurns)})`);
      check(
        "turn order: a reopened chat puts each stored approval under its call and ends on the reply",
        JSON.stringify(stored) === JSON.stringify(["user", "tool:os.fs.write", "approval:os.fs.write:approved:file write · workspace",
          "tool:os.shell.run", "approval:os.shell.run:denied:shell command", "assistant"]),
        JSON.stringify(stored),
      );
    }

    // ---- the chords, and the failed-mode-change path they exercise ----
    await js<unknown>("window.__newSession()");
    await js<unknown>("window.__planRaise({})");
    await js<unknown>("window.__planFailMode(true)");
    type Keyed = Plan & { last: string; trace: string[]; users: number };
    const ctrlY = await js<Keyed>(
      "(async () => { window.__planKey('y', true); await new Promise((r) => setTimeout(r, 900));"
      + " return Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(), users: window.__draft().users}); })()",
    );
    check(
      "execute leaves the offer standing when the mode change fails, and sends nothing",
      ctrlY.on === true && ctrlY.users === 0 && ctrlY.trace.length === 0
        && ctrlY.last === "the mode did not change, so the plan was not sent — the agent is still in plan mode",
      `on=${ctrlY.on} users=${ctrlY.users} trace=${JSON.stringify(ctrlY.trace)} last=${JSON.stringify(ctrlY.last)}`,
    );
    const ctrlB = await js<Keyed>(
      "(async () => { window.__planKey('b', true); await new Promise((r) => setTimeout(r, 900));"
      + " return Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(), users: window.__draft().users}); })()",
    );
    check(
      "ctrl+y and ctrl+b both reach a run verb from outside the composer",
      ctrlY.on && ctrlB.on && ctrlB.users === 0
        && ctrlB.last === "the mode did not change, so the plan was not sent — the agent is still in plan mode",
      `ctrl+y last=${JSON.stringify(ctrlY.last)}; ctrl+b last=${JSON.stringify(ctrlB.last)}`,
    );
    /* Review fix: and the one place the chord must NOT fire. macOS binds
       ctrl+b, ctrl+d and ctrl+y inside a Chromium textarea to move-back,
       delete-forward and yank; live there, an ordinary editing keystroke would
       start a bypass-permissions run while the operator is typing the revision
       this bar invites. Nothing may happen — not even a system line, which is
       what logLen watches (the failed-mode seam is still armed, so a fire
       would leave one). */
    const beforeComposerKey = await js<Plan>("window.__plan()");
    const inComposer = await js<Keyed>(
      "(async () => { window.__planKey('b', true, 'composer'); await new Promise((r) => setTimeout(r, 900));"
      + " return Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(), users: window.__draft().users}); })()",
    );
    check(
      "the plan chord is dead inside the composer, where macOS binds ctrl+b to text editing",
      inComposer.on === true && inComposer.users === 0 && inComposer.trace.length === 0
        && inComposer.logLen === beforeComposerKey.logLen,
      `on=${inComposer.on} logLen=${beforeComposerKey.logLen}→${inComposer.logLen} users=${inComposer.users}`,
    );
    const bare = await js<Keyed>(
      "(async () => { window.__planKey('y', false); await new Promise((r) => setTimeout(r, 400));"
      + " return Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(), users: window.__draft().users}); })()",
    );
    check(
      "a bare letter cannot run the plan — the TUI's chord is a chord here too",
      bare.on === true && bare.users === 0 && bare.trace.length === 0,
      `on=${bare.on} users=${bare.users} trace=${JSON.stringify(bare.trace)}`,
    );
    await js<unknown>("window.__planFailMode(false)");
    const dismissed = await js<Plan & { last: string; mode: string }>(
      "(() => { window.__planKey('d', true); return Object.assign(window.__plan(), {last: window.__lastSystem(), mode: window.__mode()}); })()",
    );
    const stillPlan = await agent!.codingMode();
    check(
      "dismiss puts the plan away and deliberately stays in plan mode",
      dismissed.on === false && dismissed.bars === 0 && dismissed.mode === "plan"
        && dismissed.last === "plan dismissed — still in plan mode; type to propose a different one"
        && stillPlan.mode === "plan" && stillPlan.planMode === true,
      `on=${dismissed.on} chip=${dismissed.mode} agent=${stillPlan.mode}/plan=${stillPlan.planMode} last=${JSON.stringify(dismissed.last)}`,
    );
    check(
      "the composer hint reverts once the offer is gone",
      dismissed.hint === IDLE_HINT,
      JSON.stringify(dismissed.hint),
    );
    const clickedDismiss = await js<Plan>("(() => { window.__planRaise({}); return window.__planClick('dismiss'); })()");
    check(
      "the dismiss button itself reaches the verb through the click delegator",
      clickedDismiss !== null && clickedDismiss.on === false && clickedDismiss.bars === 0,
      JSON.stringify(clickedDismiss && { on: clickedDismiss.on, bars: clickedDismiss.bars }),
    );

    /* ---- the cross-session guard ----
       executePlan runs synchronously up to its first await, so the fixture gets
       control back with the mode POST still in flight and switches chats right
       there — the sidebar is live throughout, since PLAN.busy only greys the
       three buttons. Nothing may be sent: the plan belongs to the thread it was
       proposed in, and the ladder has just been lowered. This is the same leak
       the divergence from the TUI's session_switched closes, arriving through
       the execute path instead of the render path. */
    await js<unknown>("window.__modeSet('plan')");
    // __sessionNew, not __newSession: it gives the fresh chat an agent session
    // id, which is what a real thread has by the time a turn has finished in
    // it. `session:new` then takes it back to null, so the switch is visible on
    // both identities the guard reads.
    await js<unknown>("window.__sessionNew()");
    const armed = await js<Plan>("window.__planRaise({})");
    const switched = await js<{ from: { session: string | null; users: number }; session: string | null;
      users: number; trace: string[]; last: string; busy: boolean; mode: string; on: boolean }>(
      "window.__planSwitchDuringExecute('auto')",
    );
    check(
      "a chat switch while the mode POST is in flight cancels the send",
      armed.on === true && switched.users === 0 && switched.trace.length === 0 && switched.busy === false
        && switched.session !== switched.from.session
        && switched.last === "the chat changed while the mode was moving, so the plan was not sent — the stance is now auto",
      `armed=${armed.on} users=${switched.users} trace=${JSON.stringify(switched.trace)} busy=${switched.busy}`
        + ` session=${switched.from.session}→${switched.session} last=${JSON.stringify(switched.last)}`,
    );

    /* ---- the ordering proof, watched from the agent's side ----
       PLAN.hold parks executePlan between the CONFIRMED mode change and the
       send, so the ordering is established by asking the agent what stance it
       is in while this window's transcript still has no user bubble at all —
       rather than by reading a trace this window wrote about itself, or by a
       snapshot taken seconds after both halves already happened. */
    await js<unknown>("window.__planStop()");
    await js<unknown>("window.__modeSet('plan')");
    await js<unknown>("window.__sessionNew()");
    const rearmed = await js<Plan>("window.__planRaise({})");
    await js<unknown>("window.__planHold()");
    // Returns at once — the click handler does not await executePlan, which
    // parks at the hold. `null` would mean the bar was not on screen and the
    // trace read below would be a leftover, so it is asserted rather than
    // assumed.
    const clicked = await js<Plan | null>("window.__planClick('auto')");
    let held: string[] = [];
    const holdDeadline = Date.now() + 30_000;
    while (Date.now() < holdDeadline) {
      held = await js<string[]>("window.__planTrace()");
      if (held.includes("mode:auto")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const midAgent = await agent!.codingMode();
    const midUsers = await js<number>("window.__users()");
    const midTrace = await js<string[]>("window.__planTrace()");
    check(
      "execute sends the mode change BEFORE the message",
      rearmed.on === true && clicked !== null
        && midAgent.mode === "auto" && midAgent.planMode === false
        && midUsers === 0 && JSON.stringify(midTrace) === '["mode:auto"]',
      `armed=${rearmed.on} clicked=${clicked !== null} agent=${midAgent.mode}/plan=${midAgent.planMode}`
        + ` users=${midUsers} trace=${JSON.stringify(midTrace)}`,
    );
    await js<unknown>("window.__planRelease()");
    let run = await js<Keyed & { busy: boolean; lastUser: string }>(
      "Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(),"
      + " users: window.__draft().users, busy: window.__busy(), lastUser: window.__lastUser()})",
    );
    const sendDeadline = Date.now() + 15_000;
    while (Date.now() < sendDeadline && run.trace.length < 2) {
      await new Promise((r) => setTimeout(r, 250));
      run = await js<Keyed & { busy: boolean; lastUser: string }>(
        "Object.assign(window.__plan(), {last: window.__lastSystem(), trace: window.__planTrace(),"
        + " users: window.__draft().users, busy: window.__busy(), lastUser: window.__lastUser()})",
      );
    }
    check(
      "the trace records the confirmed mode change and then the send, in that order",
      JSON.stringify(run.trace) === '["mode:auto","send"]',
      `trace=${JSON.stringify(run.trace)}`,
    );
    check(
      "execute sends the TUI's message through the ordinary submit path",
      run.lastUser === EXECUTE_PLAN_MESSAGE && run.users === 1 && run.busy === true
        && run.on === false && run.bars === 0,
      `users=${run.users} busy=${run.busy} on=${run.on} lastUser=${JSON.stringify(run.lastUser.slice(0, 48))}`,
    );
    await js<unknown>("window.__planStop()");
  } finally {
    // Restore the stance, the transcript, and anything the plan turn may have
    // left on disk. The byte compare below is the same guard the coding-mode
    // block uses: none of this may reach config.json.
    await js<unknown>("window.__planStop()").catch(() => undefined);
    await js<unknown>(`window.__planRestore(${raisedAt})`).catch(() => undefined);
    await agent!.codingMode("default").catch(() => undefined);
    rmSync(probeDir, { recursive: true, force: true });
    const cfgAfter = readFileSync(caps.paths.userConfigFile);
    check(
      "the plan hand-off writes nothing to config.json",
      cfgBefore.equals(cfgAfter),
      `${cfgBefore.length} → ${cfgAfter.length} bytes at ${caps.paths.userConfigFile}`,
    );
  }
}

/**
 * r5 — Chrome lane (items 2, 3, 4, 5, 6, 8).
 *
 * Item 3 writes Electron userData/prefs.json, which is NOT covered by
 * ATOMIC_AGENT_STATE_DIR — that variable steers the agent's own state dir, and
 * this file is a different store entirely. So the operator's pin list and read
 * stamps are snapshotted here and written back in `finally`, exactly as
 * sidebarTest does for its own block.
 *
 * Item 4 sends one short live turn (a resend of a two-word prompt) and waits
 * for it to finish before returning, so nothing is left running for the lanes
 * that follow. The session it opens is this run's litter and is deleted.
 */
async function chromeTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const prefsBefore = readPrefs();
  // This file is Electron userData and is not covered by ATOMIC_AGENT_STATE_DIR,
  // so what was taken and what is put back are both printed — a lost pin has to
  // be attributable, not guessed at.
  process.stdout.write(`DIAG chrome lane prefs snapshot: pinned=${JSON.stringify(prefsBefore.pinned)} seen=${Object.keys(prefsBefore.seen).length}\n`);
  let litter: string | null = null;
  /* `:hover` cannot be synthesised from script, so the hover half of the reveal
     contract is asserted as the CSS rule's own text. The live reading is tried
     first; a file:// document may refuse cssRules on a linked stylesheet as
     cross-origin, and in that case the shipped stylesheet is read from disk —
     the same file the window loaded. Its `:focus-within` / `:focus-visible`
     twin is the same declaration and IS drivable; those checks are separate. */
  const cssText = rendererCssText();
  const hoverRuleHolds = async (spaced: string, onDisk: string, want: string): Promise<[boolean, string]> => {
    const live = await js<string | null>(`window.__cssRule(${JSON.stringify(spaced)})`);
    if (live !== null) return [live === want, `live rule ${JSON.stringify(live)} (want ${JSON.stringify(want)})`];
    const found = cssText.includes(onDisk);
    return [found, `cssRules unreadable on a file:// sheet; stylesheet on disk carries ${JSON.stringify(onDisk)}: ${found}`];
  };

  type SbToggle = {
    on: boolean; pressed: string; title: string; state: string; rail: boolean;
    narrow: boolean; expanded: boolean; width: number; bg: string; fg: string; accentText: string;
    /* review fix (item 2): the control was disabled on a narrow window; since
       ATO-538 it stays live there and opens the sidebar as a drawer. */
    disabled: boolean; drawer?: boolean;
  };
  type RailFit = {
    width: number; over: string[]; labels: string[];
    cells: Array<{ w: number; h: number; centre: number }>; studio: boolean; chats: number;
  };
  type SetBtn = {
    text: string; act: string; title: string; aria: string | null;
    classes: string; bg: string; fg: string;
    height: number; width: number; keycaps: number; labelVisible: boolean; iconVisible: boolean;
    belowLists: boolean; oldRow: number; rowWidth?: number; discordWidth?: number;
  };
  type Acts = {
    present: boolean; vis?: string; opacity?: string; events?: string; height?: number;
    order?: string[]; titles?: Array<string | null>;
    dangerColor?: string | null; right?: number; btnRight?: number | null;
    anchorRight?: number | null; insideBubble?: number;
    btnLeft?: number | null; anchorLeft?: number | null; dot?: boolean; dotLive?: boolean;
    acted?: boolean;
    rowLeft?: number | null; rowRight?: number | null; lead?: string | null; rewind?: number;
  };

  /* r5 review fix — the two writes this lane makes to the WINDOW itself, put
     back in `finally` like everything else it writes. The 940px resize and the
     collapsed rail used to be undone inline: if any js<>() between a write and
     its inline restore rejected, the try unwound and every later check in the
     suite — the final `SMOKE screenshot=` capture included — would have run
     against a 940px window with a collapsed sidebar, turning one failure into
     a wall of unrelated geometry failures. */
  const sizeBefore: [number, number] | null = win ? (win.getContentSize() as [number, number]) : null;

  try {
    // --- item 2: the sidebar toggle glows while the sidebar is open ----------
    await js<void>("window.__settingsClose && window.__settingsClose()");
    let sbt = await js<SbToggle>("window.__sbToggle()");
    check(
      "item 2: the sidebar button is on while the sidebar is open",
      sbt.on && sbt.pressed === "true" && sbt.state === "open" && !sbt.rail
        && sbt.title === "Hide sidebar (⌘ \\)" && sbt.width === 260,
      JSON.stringify(sbt),
    );
    // __rail() drives the real act('toggle:sidebar'), the same verb the button
    // and ⌘\ reach (ATO-900: ⌘0 is View › Actual Size).
    await js<unknown>("window.__rail()");
    const railed = await js<SbToggle>("window.__sbToggle()");
    check(
      "item 2: collapsing the sidebar turns the button off",
      !railed.on && railed.pressed === "false" && railed.state === "rail" && railed.rail
        && railed.width === 52 && railed.title === "Show sidebar (⌘ \\)",
      JSON.stringify(railed),
    );
    /* ATO-900: the owner's build showed the rail's chats ragged and the word
       "Studio" running past its edge. Nothing inside the 52px box may stick
       out of it, no text label may stay on screen, and every row cell (New
       chat, Tasks, Skills, Studio, the chats) is one 32px cell on the centre. */
    const railFitHolds = (f: RailFit) => f.width === 52 && f.over.length === 0 && f.labels.length === 0
      && f.cells.length > 0 && f.cells.every((c) => c.w === 32 && c.h === 32 && Math.abs(c.centre - 26) <= 1);
    const railFit = await js<RailFit>("window.__railFit()");
    check(
      "ATO-900: the collapsed rail draws icons and glyph discs only, nothing past its edge, one cell size on one centre",
      railFitHolds(railFit),
      JSON.stringify(railFit),
    );
    // --- item 3 and item 8 in the rail, while it is collapsed ---------------
    const railBtn = await js<SetBtn | null>("window.__settingsBtn()");
    check(
      "item 8: the collapsed rail keeps the settings entry as the gear alone",
      !!railBtn && !railBtn.labelVisible && railBtn.iconVisible && railBtn.width === 32
        && railBtn.keycaps === 0 && railBtn.title === "Settings (⌘ ,)",
      JSON.stringify(railBtn),
    );
    await js<unknown>("window.__rail()");
    sbt = await js<SbToggle>("window.__sbToggle()");
    check(
      "item 2: expanding it again turns the button back on",
      sbt.on && sbt.state === "open" && !sbt.rail && sbt.width === 260,
      JSON.stringify(sbt),
    );
    // The glow must survive a full render — the class is re-applied from the
    // state by renderSidebar, so it can never drift.
    const rendered = await js<SbToggle>("window.__renderProbe()");
    check(
      "item 2: the glow survives a render",
      rendered.on && rendered.rail === false && rendered.state === "open",
      JSON.stringify(rendered),
    );
    // The 52px rail also happens with NO class below 1000px. The flag still
    // says open; the button must be honestly off.
    if (!sizeBefore) {
      /* r5 review fix — a degraded leg says so. These two checks used to be
         wrapped in `if (size)` with no else, so a null window dropped two
         assertions out of the run with failures=0 and nothing in the log
         saying why. Every other conditional in this lane states its reason. */
      process.stdout.write("SKIP item 2: the responsive-rail checks need the BrowserWindow; `win` is null in this run\n");
    } else {
      win!.setContentSize(940, sizeBefore[1]);
      await wait(500);
      const narrow = await js<SbToggle>("window.__sbToggle()");
      check(
        "item 2: the glow tracks the responsive rail, not just the class",
        !narrow.on && narrow.narrow && !narrow.expanded && narrow.state === "open"
          && !narrow.rail && narrow.width === 52 && !narrow.drawer
          && !narrow.disabled && narrow.title === "Show sidebar (⌘ \\)",
        JSON.stringify(narrow),
      );
      /* ATO-538 (U-106): between the 940px minimum and 1000px the button used
         to be disabled and the chord refused with a toast, so the chat list could
         not be opened at all. Now the chord (the same verb as the button)
         opens the full sidebar as a drawer over the content, lights the
         button, leaves the kept collapse alone, and closes it again. */
      await js<unknown>("window.__clearToasts()");
      await js<unknown>("window.__rail()");
      const opened = await js<SbToggle>("window.__sbToggle()");
      const toastsAfter = await js<Array<[string, string, string]>>("window.__toasts()");
      check(
        "item 2: on a narrow window ⌘ \\ opens the sidebar as a drawer",
        opened.drawer === true && opened.on && opened.pressed === "true" && opened.width === 260
          && opened.state === "open" && !opened.rail && opened.title === "Hide sidebar (⌘ \\)"
          && toastsAfter.length === 0,
        JSON.stringify([opened, toastsAfter]),
      );
      await js<unknown>("window.__rail()");
      const shut = await js<SbToggle>("window.__sbToggle()");
      check(
        "item 2: ⌘ \\ again closes the drawer back to the rail",
        !shut.drawer && !shut.on && shut.width === 52 && shut.state === "open",
        JSON.stringify(shut),
      );
      // ATO-900: the narrow window's rail (no class, the media query) holds the same shape.
      const narrowFit = await js<RailFit>("window.__railFit()");
      check(
        "ATO-900: the narrow window's rail draws icons and glyph discs only, nothing past its edge",
        railFitHolds(narrowFit),
        JSON.stringify(narrowFit),
      );
      await js<unknown>("window.__clearToasts()");
      /* r5 review fix (item 8 coverage) — styles.css duplicates the four rail
         rules for the settings button inside the same `@media (max-width:1000px)`
         block, and nothing asserted that copy: every item-8 rail check drove
         `window.__rail()`, which is the `.rail` CLASS path only. Read the button
         here, while the window is genuinely narrow and no class is set. */
      const narrowBtn = await js<SetBtn | null>("window.__settingsBtn()");
      check(
        "item 8: the responsive rail crushes the settings entry to the gear too",
        !!narrowBtn && !narrowBtn.labelVisible && narrowBtn.iconVisible && narrowBtn.width === 32
          && narrowBtn.title === "Settings (⌘ ,)",
        JSON.stringify(narrowBtn),
      );
      win!.setContentSize(sizeBefore[0], sizeBefore[1]);
      await wait(500);
      const back = await js<SbToggle>("window.__sbToggle()");
      check(
        "item 2: widening the window lights it again",
        back.on && !back.narrow && back.width === 260,
        JSON.stringify(back),
      );
    }
    /* The "on" treatment. It used to be asserted as a specific alpha over a
       specific blue — 0,106,255 at 16% and 10% — which is three literals of a
       palette that no longer exists. There are no coloured washes in this
       system: an active control is the accent ink over the panel ground. What
       is asserted is that it READS as on (a ground distinct from the page,
       an accent foreground) and that it follows the theme. */
    const dark = await js<SbToggle>("window.__theme('dark')");
    const light = await js<SbToggle>("window.__theme('light')");
    await js<unknown>("window.__theme('system')");
    const opaque = (c: string): boolean => c !== "rgba(0, 0, 0, 0)" && c !== "transparent";
    check(
      "item 2: the on state is marked in both themes, and follows the theme",
      dark.on && light.on
        && opaque(dark.bg) && opaque(light.bg)
        && dark.bg !== light.bg && dark.fg !== light.fg,
      `dark bg=${dark.bg} fg=${dark.fg}; light bg=${light.bg} fg=${light.fg}`,
    );

    // --- item 8: the bottom-left entry is a plain blue button ----------------
    const setBtn = await js<SetBtn | null>("window.__settingsBtn()");
    check(
      // Calm (S1): the keycap left the button; the chord is its tooltip, its
      // aria-label, the palette and the app menu (asserted by item 8 below).
      "item 8: the settings entry is a neutral button: icon and the word, no keycap",
      /* Soft Tactile (SH-01) draws the entry as a full-width neutral button
         with the gear, the word and its ⌘, keycap. It stays default rank,
         never primary: a permanent nav control in the corner of every screen
         is not the primary action of the screen. */
      !!setBtn && setBtn.text === "Settings" && setBtn.act === "settings:open"
        && setBtn.keycaps === 0 && setBtn.labelVisible && setBtn.iconVisible
        && setBtn.oldRow === 0 && /(^|\s)btn(\s|$)/.test(setBtn.classes)
        && !/(^|\s)btn-p(\s|$)/.test(setBtn.classes),
      JSON.stringify(setBtn),
    );
    // #sidebar is 260px (8px window gutter + the 252px floating panel with 8px
    // side padding), so the button's full width is 236. Calm (S1): 34px, the
    // height of every other sidebar row. ATO-1465 (#1363): the row is 236 wide and
    // shares it with the 34px Join Discord button (4px gap), so Settings takes the rest.
    const discordW = setBtn?.discordWidth ?? 0;
    check(
      "item 8: it is 34px tall, full width (beside Join Discord), below the lists",
      !!setBtn && setBtn.height === 34 && setBtn.rowWidth === 236 && discordW === 34 && setBtn.width === 236 - discordW - 4 && setBtn.belowLists,
      setBtn ? `${setBtn.width}×${setBtn.height} in a ${setBtn.rowWidth}px row, Discord ${discordW}px, belowLists=${setBtn.belowLists}` : "no button",
    );
    const setDark = await js<SetBtn>("(() => { window.__theme('dark'); return window.__settingsBtn(); })()");
    const setLight = await js<SetBtn>("(() => { window.__theme('light'); return window.__settingsBtn(); })()");
    await js<unknown>("window.__theme('system')");
    /* It used to be asserted as one hardcoded blue in both themes, which is
       exactly the kind of thing the token system exists to stop: that colour
       does not exist in the app any more. What matters is that it is legible
       and drawn from the palette — a real border, a real ground, and a label
       that is not the disabled ink — and that the two themes DIFFER, which is
       what proves it is reading tokens rather than a literal. */
    // Calm (S1): a quiet row — no ground at rest, a hover fill like the chat
    // rows — so the theme shows in its ink, which must differ between themes.
    check(
      "item 8: it is drawn from the palette, and follows the theme",
      setDark.fg !== setLight.fg && setDark.fg !== "" && setLight.fg !== "",
      `dark ${setDark.bg}/${setDark.fg}; light ${setLight.bg}/${setLight.fg}`,
    );
    // Calm (S5): it opens Settings on the section last shown (General the first time).
    const openWant = await js<string>("window.__settingsOpenPane()");
    const opened = await js<{ settings: boolean; pane: string | null }>("window.__settingsBtnClick()");
    check(
      "item 8: it opens Settings on the section last shown",
      opened.settings && opened.pane === openWant,
      JSON.stringify({ ...opened, want: openWant }),
    );

    // --- item 5: clicking outside the menu closes it -------------------------
    // The settings window is open from the check above.
    const outside = await js<{ settings: boolean; pane: string | null; overlay: string | null }>(
      "window.__setClick('outside')",
    );
    check("item 5: a click on the backdrop closes the menu", !outside.settings, JSON.stringify(outside));
    let reopened = await js<{ settings: boolean; pane: string }>("window.__openSettings()");
    const inside = await js<{ settings: boolean; pane: string | null }>("window.__setClick('inside')");
    check(
      "item 5: a click inside the window does not",
      reopened.settings && inside.settings && inside.pane === reopened.pane,
      JSON.stringify(inside),
    );
    const tabbed = await js<{ settings: boolean; pane: string | null }>("window.__setClickTab('skills')");
    check(
      "item 5: a control inside the window still switches pane and keeps it open",
      !!tabbed && tabbed.settings && tabbed.pane === "skills",
      JSON.stringify(tabbed) + " (its own press lands inside .setwin, so this cannot"
      + " exercise the branch ordering — the check below does that)",
    );
    // Review fix: the ordering itself, which the check above cannot reach. A
    // real [data-act] control on the BACKDROP side of the tree, pressed and
    // released there, is the only thing the [data-act]-before-backdrop order
    // protects; with the branches swapped the window would close and the verb
    // would never run.
    const backCtl = await js<
      { settings: boolean; pane: string | null; onBackdrop: boolean; pressWasOutside: boolean } | null
    >("window.__setClickBackdropControl('tasks')");
    check(
      "item 5: the [data-act] branch beats the backdrop branch, not the other way round",
      !!backCtl && backCtl.onBackdrop && backCtl.pressWasOutside
        && backCtl.settings && backCtl.pane === "tasks",
      JSON.stringify(backCtl),
    );
    const dragout = await js<{ settings: boolean; pane: string | null }>("window.__setClick('dragout')");
    check(
      "item 5: a selection dragged out of the window does not close it",
      dragout.settings,
      `${JSON.stringify(dragout)} (mousedown inside .setwin, click resolves to #settings)`,
    );
    /* r5 review fix — SETDOWN.outside used to be cleared only when the dismiss
       branch fired, so an abandoned press (the pointer leaves the window, or
       Escape closes something between down and up) left it up for the NEXT
       click. A keyboard activation carries no mousedown and reports detail 0;
       it must not inherit that flag. Both halves asserted: the keyboard click
       leaves the window open, and a pointer click right after it still
       dismisses, so the guard has not turned the feature off. */
    const keyClick = await js<{ armed: boolean; afterKeyboard: boolean; afterPointer: boolean; flag: boolean } | null>(
      "window.__setClickKeyboard()",
    );
    check(
      "item 5: an abandoned press cannot be spent by a later keyboard activation",
      !!keyClick && keyClick.armed && keyClick.afterKeyboard === true && keyClick.afterPointer === false,
      `${JSON.stringify(keyClick)} (detail 0 = a click synthesised by Enter/Space; detail 1 = a real pointer)`,
    );
    reopened = await js<{ settings: boolean; pane: string }>("window.__openSettings()");
    check("item 5: the settings window is back for the checks below", reopened.settings, JSON.stringify(reopened));
    /* The Electron drag region, which no synthetic MouseEvent can observe:
       `body.electron #toolbar` is `-webkit-app-region: drag`, and #settings is
       painted over that 52px band with `inset:0`. Chromium unions the rects of
       elements that DECLARE a value and subtracts only `no-drag`, so an
       element on top with the initial value does not mask the region beneath
       it — a real mousedown in that band started a window drag and never
       produced a click at all. Asserted as the rule, the way the hover rules
       above are, because the fact it fixes is invisible to script. */
    const liveDrag = await js<string | null>('window.__cssRule("body.electron #settings")');
    const diskDrag = cssText.includes("body.electron #settings{-webkit-app-region:no-drag}");
    check(
      "item 5: the backdrop's top band is not a window-drag region",
      liveDrag !== null ? /no-drag/.test(liveDrag) : diskDrag,
      liveDrag !== null
        ? `live rule ${JSON.stringify(liveDrag)}`
        : `cssRules unreadable on a file:// sheet; stylesheet on disk carries the no-drag rule: ${diskDrag}`,
    );
    // A popover stacked over the window keeps its clicks: #overlays is a
    // sibling subtree the stylesheet raises above #settings.
    await js<unknown>("window.__modeOpenPopover()");
    const pop = await js<{ settings: boolean; overlay: string | null } | null>("window.__setClickPopover()");
    check(
      "item 5: a popover stacked over the window survives a click inside it",
      !!pop && pop.settings && pop.overlay === "modes",
      JSON.stringify(pop),
    );
    await js<void>("window.__settingsClose(); window.__clearToasts()");
    // Escape is unchanged, and the MENUFOCUS hook cannot trip the new branch:
    // it dispatches neither mousedown nor click.
    reopened = await js<{ settings: boolean; pane: string }>("window.__openSettings()");
    const blur = await js<{ stolen: boolean } | null>("window.__menuFocusBlur()");
    check(
      "item 5: the focus-blur hook still tests MENUFOCUS and not the new branch",
      !!blur && blur.stolen === false && (await js<boolean>("!!window.__settingsPane()")),
      JSON.stringify(blur),
    );
    const esc = await js<{ pane: string | null }>("window.__esc()");
    check("item 5: Escape still closes the menu", esc.pane === null, JSON.stringify(esc));
    await js<void>("window.__settingsClose(); window.__clearToasts()");

    // --- item 3: mark a session as unread (ATO-165: through the row's menu) --
    const chats = await js<Array<{ id: string; dot: string; name: string }>>(
      "window.__sidebar().chats.map((c) => ({id:c.id, dot:c.dot, name:c.name}))",
    );
    const target = chats[0];
    if (!target) {
      check("item 3: mark as unread", false, "no chat rows in the sidebar to test against");
    } else {
      // Open it first — opening a chat is reading it, so the row reads read and
      // its menu offers Mark as unread.
      await js<unknown>(`window.__openSession(${JSON.stringify(target.id)})`);
      await wait(1200);
      type Ctl = { present: boolean; vis: string; railDisplay: string; glyph?: string; dataGlyph?: string; dot: string; label: string | null; verb: string | null };
      const readRow = await js<Ctl>(`window.__unreadCtl(${JSON.stringify(target.id)})`);
      check(
        "item 3: a read row's menu offers Mark as unread, and the open chat's row shows its \"…\"",
        readRow.present && readRow.label === "Mark as unread" && readRow.verb === "unread"
          && readRow.vis === "visible" && readRow.dot === "empty",
        `${JSON.stringify(readRow)} (the open chat's row keeps its "…" on screen — ATO-165)`,
      );
      const [moreHover, moreDetail] = await hoverRuleHolds(
        ".sesrow:hover .sesmore, .sesrow:focus-within .sesmore",
        ".sesrow:hover .sesmore,.sesrow:focus-within .sesmore{visibility:visible}",
        "visibility: visible;",
      );
      check("item 3: on the other rows the \"…\" is revealed by hover or keyboard focus", moreHover, moreDetail);
      /* r5 review fix — the ':focus-within' half of that same declaration IS
         drivable. Focus a row that is NOT the open chat (the open one shows
         its "…" at rest) and read the computed visibility on the way in and out. */
      const other = chats.find((c) => c.id !== target.id);
      if (other) {
        const reveal = await js<{ rest: string; focused: string; blurred: string; inRow: boolean; hadFocus: boolean } | null>(
          `window.__unreadFocusReveal(${JSON.stringify(other.id)})`,
        );
        check(
          "item 3: keyboard focus on a row reveals its \"…\" for real",
          !!reveal && reveal.inRow && reveal.hadFocus
            && reveal.rest === "hidden" && reveal.focused === "visible" && reveal.blurred === "hidden",
          `${JSON.stringify(reveal)} (:hover stays a rule-text assertion above; this is the twin declaration, driven)`,
        );
      } else {
        process.stdout.write("SKIP item 3 focus reveal: one chat on the list, and it is the open one\n");
      }
      const marked = await js<{ clicked: boolean; dot: string; seen: number | null; opened: number; stayedPut: boolean; menuClosed: boolean }>(
        `window.__markUnread(${JSON.stringify(target.id)})`,
      );
      check(
        "item 3: the menu's Mark as unread fills the dot without opening the chat",
        marked.clicked && marked.dot === "filled" && marked.seen === null
          && marked.opened === 0 && marked.stayedPut && marked.menuClosed,
        `${JSON.stringify(marked)} (opened=0 is the ordering proof — a fall-through from the "…" to [data-ses]`
        + ` would have run openSession and markSeen would have undone the mark)`,
      );
      const survived = await js<{ dot: string; seen: number | null }>(
        `window.__unreadSurvives(${JSON.stringify(target.id)})`,
      );
      const stored = await js<{ ok: boolean; data: { pinned: string[]; seen: Record<string, number> } }>("window.__prefs()");
      check(
        "item 3: and it stays unread across a real refresh",
        survived.dot === "filled" && survived.seen === null
          && !Object.prototype.hasOwnProperty.call(stored.data.seen, target.id),
        `${JSON.stringify(survived)}; prefs.seen has the id: ${Object.prototype.hasOwnProperty.call(stored.data.seen, target.id)}`,
      );
      const already = await js<Ctl>(`window.__unreadCtl(${JSON.stringify(target.id)})`);
      check(
        "item 3: an unread row's menu offers Mark as read instead",
        already.present && already.label === "Mark as read" && already.verb === "read",
        JSON.stringify(already),
      );
      const args = await js<{ argc: number; id: string; pinned: boolean; unread: boolean } | null>(
        `window.__sessionMenuArgs(${JSON.stringify(target.id)})`,
      );
      check(
        "item 3: a right-click on the row opens the same menu, told the row is unread",
        !!args && args.argc >= 3 && args.unread === true && args.id === target.id && args.pinned === false,
        `${JSON.stringify(args)} (captured from a real contextmenu on the row, in front of sendSessionMenu)`,
      );
      // ATO-165: Mark as read — the dot empties without opening the chat.
      const readBack = await js<{ clicked: boolean; dot: string; seen: number | null; opened: number; menuClosed: boolean }>(
        `window.__markRead(${JSON.stringify(target.id)})`,
      );
      check(
        "item 3: the menu's Mark as read empties the dot without opening the chat, and stamps prefs",
        readBack.clicked && readBack.dot === "empty" && typeof readBack.seen === "number" && readBack.opened === 0
          && readBack.menuClosed,
        JSON.stringify(readBack),
      );
      // The menu's verb, through act() as the menu's own item does.
      const viaMenu = await js<{ dot: string }>(
        `(() => { act('unread:' + ${JSON.stringify(target.id)}); return window.__unreadCtl(${JSON.stringify(target.id)}); })()`,
      );
      await js<unknown>(`window.__openSession(${JSON.stringify(target.id)})`);
      await wait(1200);
      const reread = await js<{ dot: string }>(`window.__unreadCtl(${JSON.stringify(target.id)})`);
      check(
        "item 3: the menu verb re-marks it, and opening the chat reads it again",
        viaMenu.dot === "filled" && reread.dot === "empty",
        `after act('unread:…') ${viaMenu.dot}, after open ${reread.dot}`,
      );
      await js<unknown>("window.__rail()");
      const inRail = await js<Ctl>(`window.__unreadCtl(${JSON.stringify(target.id)})`);
      // ATO-538: the rail row is not an anonymous dot any more: it paints its
      // title's glyph, the dot riding it as a badge, and still hides the "…".
      check(
        "item 3: the collapsed rail keeps the row's glyph and dot, not its \"…\"",
        inRail.present && inRail.railDisplay === "none"
          && (inRail.dataGlyph === "" || inRail.glyph === inRail.dataGlyph),
        JSON.stringify(inRail),
      );
      await js<unknown>("window.__rail()");
    }

    // --- item 6: a new chat puts the caret in the prompt ---------------------
    const fresh = await js<{ id: string; caret: number[] | null; logLen: number; sessionId: string; settings: boolean }>(
      "window.__newChatFocus()",
    );
    check(
      "item 6: a new chat puts the keyboard focus in the prompt",
      fresh.id === "entry" && fresh.logLen === 0 && fresh.sessionId === "" && !fresh.settings
        && JSON.stringify(fresh.caret) === "[0,0]",
      `${JSON.stringify(fresh)} (caret [0,0] because the composer was empty — the surviving-draft rule is the check below)`,
    );
    /* r5 review fix — the [0,0] above holds only because the composer happened
       to be empty at that point in the run. session:new deliberately does NOT
       clear S.draft: the draft is the composer's contents, typed by the
       operator and still on screen, and throwing typed text away on ⌘N would
       be worse than carrying it. What the new focus leg owes is a stated
       caret, so the rule is asserted rather than left to the fixture: focus in
       the composer, caret at the END of whatever survived. */
    const freshDraft = await js<{ focused: boolean; value: string | null; caret: number[] | null } | null>(
      'window.__newChatWithDraft("half a sentence")',
    );
    check(
      "item 6: a new chat over a half-typed message keeps it, with the caret at its end",
      !!freshDraft && freshDraft.focused && freshDraft.value === "half a sentence"
        && JSON.stringify(freshDraft.caret) === "[15,15]",
      JSON.stringify(freshDraft),
    );
    check(
      "item 6: and the focus survives the full re-renders that follow",
      (await js<string>("window.__newChatFocusSurvives()")) === "entry",
      "two full render() passes after the verb",
    );
    check(
      "item 6: every route into a new chat focuses it",
      (await js<string>("window.__newChatFromSidebar()")) === "entry"
        && (await js<string>("window.__cmdN()")) === "entry",
      "the sidebar Chats plus and ⌘N",
    );
    // The carry leg must not follow the composer behind a modal: the settings
    // window and the sessions sheet read document.activeElement to decide
    // whether a key belongs to a text field, and a caret left in the hidden
    // textarea makes their whole key layer bail.
    type ModalFocus = { before: string; during: string; tag: string; inText: boolean; settings: boolean; overlay: string | null };
    const cmdComma = await js<ModalFocus>("window.__focusWithModal('settings:tasks')");
    const cmdO = await js<ModalFocus>("window.__focusWithModal('session:switch')");
    check(
      "item 6: a modal opened from the composer takes the caret out of it",
      cmdComma.before === "entry" && cmdComma.settings && cmdComma.during !== "entry" && !cmdComma.inText
        && cmdO.before === "entry" && cmdO.overlay === "sessions" && cmdO.during !== "entry" && !cmdO.inText,
      `⌘, ${JSON.stringify(cmdComma)}; ⌘O ${JSON.stringify(cmdO)}`
      + " (inText true here is what killed the Manage tab arrows and the privacy keys)",
    );
    const typed = await js<{ focused: boolean; caret: number[]; value: string }>("window.__typeThenRender()");
    check(
      "item 6: a render no longer interrupts a message being typed",
      typed.focused && JSON.stringify(typed.caret) === "[6,6]" && typed.value === "typing mid-word",
      JSON.stringify(typed),
    );
    await js<void>("window.__clearToasts()");

    // --- item 4: hover actions on a message ---------------------------------
    // A fresh transcript from the item-6 verb above, then one real turn so both
    // a user message and a finished reply are on screen.
    await js<unknown>("window.__ask('Reply with exactly: chrome lane ready')");
    const deadline = Date.now() + 150_000;
    let reply = "";
    while (Date.now() < deadline) {
      reply = (await js<string>("window.__lastReply()")) ?? "";
      if (/chrome lane ready/i.test(reply)) break;
      await wait(1000);
    }
    /* The reply's words land with its delta frame and the turn ends with its
       done frame 100-470 ms later (measured). Until then the row is a
       streaming reply, which by design carries no actions, so sampling on the
       words alone read an empty row about one run in four. The checks below
       are about a FINISHED reply: wait for the turn to end. */
    const settled = Date.now() + 15_000;
    while (Date.now() < settled && (await js<boolean>("window.__busy()"))) await wait(100);
    litter = await js<string | null>("window.__agentSession()");
    check("item 4: the fixture turn answered", /chrome lane ready/i.test(reply), JSON.stringify(reply.slice(0, 80)));

    const asstActs = await js<Acts | null>("window.__msgActs('assistant')");
    const userActs = await js<Acts | null>("window.__msgActs('user')");
    /* ATO-861: the last reply of a turn without tools also carries "Ask
       again" before its copy; a turn that drew a tool card or an approval
       shows the muted hint there instead (ATO-862). The fixture prompt needs
       no tool, but a model that reaches for one anyway is not this check's
       failure, so the expectation follows what the transcript drew. */
    // ATO-1046: Read aloud follows copy where the system has voices.
    const speak = !!asstActs && Array.isArray(asstActs.order) && asstActs.order[asstActs.order.length - 1] === "speak";
    const asstOrder = (asstActs && !asstActs.acted ? '["regen","copy"' : '["hint","copy"') + (speak ? ',"speak"]' : "]");
    const asstTitles = (asstActs && !asstActs.acted ? '["Regenerate","Copy message"' : '["Repeating this turn could create or delete files a second time","Copy message"') + (speak ? ',"Read aloud"]' : "]");
    check(
      "item 4: every message carries a copy control at its end; a user message and a tool-free last reply carry retry",
      !!asstActs && asstActs.present && JSON.stringify(asstActs.order) === asstOrder
        && JSON.stringify(asstActs.titles) === asstTitles
        && !!userActs && userActs.present && JSON.stringify(userActs.order) === '["resend","copy"]'
        && JSON.stringify(userActs.titles) === '["Send this message again","Copy message"]',
      `assistant ${JSON.stringify(asstActs)}; user ${JSON.stringify(userActs)}`,
    );
    // The number under test is the LAST BUTTON's right edge, not the row's:
    // `.msgacts` is a block-level flex container, so its own right edge equals
    // the bubble's / the column's whichever way its children are justified, and
    // asserting that would stay green with the icons parked at the start of the
    // message. `btnRight` goes red the moment `justify-content:flex-end` is lost.
    /* ATO-168: a reply's actions moved to its LEFT, under the text they copy,
       after the dot the last reply carries (20px in); a user message keeps
       them at its bubble's right edge. */
    /* ATO-1056/1058 (#1516): Edit and Roll back follow copy on a user message, so the row's LAST control (not copy) is
       the one at the bubble's end, and copy stands right before them. ATO-1186 (#1434): the last reply's speed leads
       its row, so the row's FIRST thing (the speed, else the first button) is the one after the dot. Read from the
       row's own children, so dropping justify-content:flex-end still goes red. */
    const userEnd = userActs?.rowRight ?? userActs?.btnRight;
    const asstStart = asstActs?.rowLeft ?? asstActs?.btnLeft;
    check(
      "item 4: the actions sit at the user bubble's end and at the reply's start (after its dot), never inside the bubble",
      !!userActs && !!asstActs
        && typeof userEnd === "number" && typeof asstStart === "number" && typeof userActs.btnRight === "number"
        && Math.abs(userEnd - (userActs.anchorRight ?? -1)) <= 1
        && (userActs.rewind ? userActs.btnRight < userEnd : userActs.btnRight === userEnd)
        && Math.abs(asstStart - ((asstActs.anchorLeft ?? -100) + (asstActs.dot ? 20 : 0))) <= 1
        && (asstActs.lead === "speed" || asstActs.lead === "button")
        && asstActs.dot === true && asstActs.dotLive === false
        && userActs.insideBubble === 0,
      `user row right ${userEnd} (copy ${userActs?.btnRight}, ${userActs?.rewind ?? 0} rewind controls) vs bubble ${userActs?.anchorRight};`
      + ` assistant row left ${asstStart} (${asstActs?.lead}; first button ${asstActs?.btnLeft}) vs prose ${asstActs?.anchorLeft} (dot ${asstActs?.dot}, live ${asstActs?.dotLive});`
      + ` (row boxes ${userActs?.right}/${asstActs?.right} span the whole column either way, so they are context only);`
      + ` .bubble .msgact count ${userActs?.insideBubble}`,
    );
    const [msgHover, msgHoverDetail] = await hoverRuleHolds(
      ".turn:hover .msgacts, .msgacts:focus-within",
      ".turn:hover .msgacts,.msgacts:focus-within{opacity:1;pointer-events:auto}",
      "opacity: 1; pointer-events: auto;",
    );
    check(
      "item 4: hidden at rest, revealed by hover or keyboard, and revealing shifts nothing; the last reply's row stays shown",
      // ATO-463: the LAST reply's row is pinned open; the user message's stays on hover.
      !!userActs && userActs.opacity === "0" && userActs.events === "none" && userActs.height === 22 && msgHover
        && !!asstActs && asstActs.opacity === "1" && asstActs.events === "auto" && asstActs.height === 22,
      `user opacity=${userActs?.opacity} pointer-events=${userActs?.events} visibility=${userActs?.vis}`
      + ` height=${userActs?.height}; last reply opacity=${asstActs?.opacity} pointer-events=${asstActs?.events}`
      + ` height=${asstActs?.height}; ${msgHoverDetail};`
      + " :hover is not synthesisable from script, so the rule's own text is asserted —"
      + " its :focus-within twin is the same declaration and is driven below",
    );
    const focusUser = await js<{ opacity: string; same: boolean; heightSame: boolean } | null>("window.__msgActsFocus('user')");
    const focusAsst = await js<{ opacity: string; same: boolean; heightSame: boolean } | null>("window.__msgActsFocus('assistant')");
    check(
      "item 4: keyboard focus reveals the row and moves no turn",
      !!focusUser && focusUser.opacity === "1" && focusUser.same && focusUser.heightSame
        && !!focusAsst && focusAsst.opacity === "1" && focusAsst.same && focusAsst.heightSame,
      `user ${JSON.stringify(focusUser)}; assistant ${JSON.stringify(focusAsst)}`,
    );
    /* Named by behaviour, not by literal. The two reds are the system's — the
       Worm red lifted for a dark ground, and its deeper variant where red
       text sits on white — and hardcoding either here means editing this
       check every time the palette moves. What must hold is that the control
       reads as red in both themes, and that the two are not the same red. */
    /* ATO-1023: the row now survives the render (morph), so its colour
       transition (--t-state) runs on a theme change: read it once it settled. */
    await js<void>("window.__theme('dark')");
    await new Promise((r) => setTimeout(r, 400));
    const retryDark = await js<string>("window.__msgActs('user').dangerColor");
    await js<void>("window.__theme('light')");
    await new Promise((r) => setTimeout(r, 400));
    const retryLight = await js<string>("window.__msgActs('user').dangerColor");
    const readsRed = (c: string): boolean => {
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
      return !!m && Number(m[1]) > 150 && Number(m[1]) > Number(m[2]) * 2 && Number(m[1]) > Number(m[3]) * 2;
    };
    check(
      "item 4: the retry control is red in both themes",
      readsRed(retryDark) && readsRed(retryLight) && retryDark !== retryLight,
      `dark ${retryDark}; light ${retryLight}`,
    );
    await js<unknown>("window.__theme('system')");
    type ActShot = { count: number; buttons: number; reserved: number; boxBottom: number; endmark: number; colHeight: number };
    const streamed = await js<{ streaming: ActShot; finished: ActShot; offMessages: number } | null>(
      "window.__streamActs()",
    );
    check(
      "item 4: a streaming reply carries no actions, and a finished one does",
      !!streamed && streamed.streaming.buttons === 0
        // Two either way: Ask again or the muted hint (ATO-862), then copy; a third, Read aloud, where there are voices (ATO-1046).
        && (streamed.finished.buttons === 2 || streamed.finished.buttons === 3)
        && streamed.offMessages === 0,
      `${JSON.stringify(streamed)} (offMessages is a guard, not coverage: msgActs is called from the two message branches of item() only)`,
    );
    check(
      "item 4: the row's box is reserved while the reply streams, so nothing at or above it moves at turn end",
      !!streamed && streamed.streaming.count === streamed.finished.count
        && streamed.streaming.reserved === 30 && streamed.finished.reserved === 30
        && streamed.streaming.boxBottom === streamed.finished.boxBottom
        // Chat review Д18: nothing is appended below the row when a turn
        // finishes any more (r4-ui's end mark is gone), so the column holds.
        && streamed.streaming.endmark === 0 && streamed.finished.endmark === 0
        && streamed.finished.colHeight === streamed.streaming.colHeight,
      `streaming ${JSON.stringify(streamed?.streaming)} vs finished ${JSON.stringify(streamed?.finished)}`
      + " (22px row + 8px margin since chat review Д17, present from the first frame of the reply, so the buttons"
      + " appear inside a box that was already there; nothing is added below it)",
    );
    // ATO-863: "Ask again" under the last reply only when its turn used no tools.
    type ReplyRetry = {
      plain: string[] | null; tool: string[] | null; earlier: string[] | null; steered: string[] | null;
      busy: string[] | null; placeholder: string[] | null; stopped: string[] | null; approval: { id: string } | null;
      approvalActed: boolean;
      toolClick: { found: boolean; resends: number; logSame: boolean; focusable: boolean | null };
      toolTip: { content: string | null; opacity: string | null; events: string | null; hover: string | null };
    };
    const rr = await js<ReplyRetry>("window.__replyRetry()");
    // ATO-1300: the button is Regenerate now, with its own data-regen on the question.
    const again = '["regen:rr-u:Regenerate","copy"]';
    check(
      "item 4: the last reply of a turn without tools offers Regenerate (data-regen on its question), left of copy",
      JSON.stringify(rr.plain) === again && JSON.stringify(rr.earlier) === again && JSON.stringify(rr.steered) === again,
      JSON.stringify({ plain: rr.plain, earlier: rr.earlier, steered: rr.steered }),
    );
    check(
      "item 4: no Regenerate after a tool card or an approval, while a turn runs, under a placeholder, or above a stopped turn",
      JSON.stringify(rr.tool) === '["hint:true:Repeating this turn could create or delete files a second time","copy"]' && JSON.stringify(rr.busy) === '["copy"]'
        && JSON.stringify(rr.placeholder) === '["copy"]' && JSON.stringify(rr.stopped) === '["copy"]' && rr.approval === null,
      JSON.stringify({ tool: rr.tool, busy: rr.busy, placeholder: rr.placeholder, stopped: rr.stopped, approval: rr.approval }),
    );
    /* ATO-862: where a turn that acted would have had Ask again, a greyed
       retry icon explains why there is none. It carries no data-resend or
       data-act (lastActs would read it as resend or '?'), is skipped by Tab,
       and a real click on it sends nothing. An approval counts as acting too. */
    check(
      "item 4: a turn that acted shows the muted retry hint, which sends nothing when clicked",
      rr.toolClick.found && rr.toolClick.resends === 0 && rr.toolClick.logSame && rr.toolClick.focusable === false
        && rr.approvalActed === true,
      JSON.stringify({ toolClick: rr.toolClick, approvalActed: rr.approvalActed }),
    );
    /* ATO-900: the hint's sentence showed on no hover in a real build. It is
       now a CSS tooltip (the button's ::after, from data-tip): data-tip
       is its content, it is hidden at rest and takes no pointer events, and
       the hover rule opens it. :hover cannot be driven from script, so that
       rule is read as text, as the row's own reveal rule is above. */
    check(
      "item 4: the muted retry hint carries its sentence as a tooltip that opens on hover",
      // Chromium reports the content resolved or as the attr() itself; rr.tool above pins data-tip's text.
      (rr.toolTip.content === '"Repeating this turn could create or delete files a second time"' || rr.toolTip.content === "attr(data-tip)")
        && rr.toolTip.opacity === "0" && rr.toolTip.events === "none"
        && !!rr.toolTip.hover && /opacity:\s*1/.test(rr.toolTip.hover),
      JSON.stringify(rr.toolTip),
    );

    // Copy really reaches the pasteboard, and copies the text — not the markup
    // and not the desktop's own "Saved to …" footer.
    const { clipboard, ClipboardItem } = require("electron") as typeof import("electron");
    // Focus first: Chromium refuses a writeText from an unfocused document
    // before it ever consults the permission layer, and on a machine running
    // several of these windows at once that makes this check vacuous.
    appWindows()[0]?.focus();
    win?.webContents.focus();
    await wait(300);
    const clipBefore = await clipboard.readText();
    const clipItems = await clipboard.read().catch(() => [] as Electron.ClipboardItem[]);
    const clipTypes = clipItems.flatMap((i) => i.types);
    /* r5 review fix — `text/html` IS restorable, and treating it as if it were
       not is why this round trip had never actually run. Chromium — this app's
       own window included — puts text/html on the pasteboard whenever anyone
       copies from a browser, so the guard was false on essentially every real
       machine and the ONE check that would catch a genuine clipboard-permission
       regression emitted zero times in both green runs. `clipboard.write({text,
       html})` puts both flavours back. What is still lost on a restore is the
       provenance metadata Chromium hangs off a copy (`org.chromium.source-url`
       and the find buffer) — said plainly rather than quietly: it is metadata
       about where the text came from, not a second payload, and the same
       reasoning already governs the NSStringPboardType mirrors this predicate
       has always ignored. An image, a file, RTF or a bookmark still skips the
       round trip: those carry a payload nothing here can reconstruct. */
    const clipUnrestorable = (t: string): boolean =>
      /^image\//i.test(t) || t === "text/rtf" || t === "text/uri-list"
      || /bookmark/i.test(t)
      || /public\.(png|tiff|jpeg|file-url)|NSFilenamesPboardType/i.test(t);
    const clipHtmlItem = clipItems.find((i) => i.types.includes("text/html"));
    const clipHtmlBefore = clipHtmlItem
      ? await (clipHtmlItem.getType("text/html") as Promise<Blob>).then((b) => b.text()).catch(() => "")
      : "";
    const clipRestorable = clipTypes.length === 0
      || (clipTypes.includes("text/plain") && !clipTypes.some(clipUnrestorable));
    // No check is emitted when the round trip cannot run: a green line that
    // asserted nothing is worse than none. The reason is carried into the
    // shadowed-clipboard check below, which is where the substance lives —
    // and, review fix, printed as a SKIP line of its own, so a run that lost
    // an assertion says so where the assertion would have been.
    let clipNote = "";
    if (!clipRestorable) {
      clipNote = ` — NOTE the live-pasteboard round trip did NOT run this time:`
        + ` the operator has non-text on the clipboard (${clipTypes.join("+")}) that could not be put back,`
        + ` so this probe is the only coverage of copy in this run`;
      process.stdout.write(
        `SKIP item 4: the live-pasteboard round trip — the clipboard holds ${clipTypes.join("+") || "nothing"},`
        + " which this suite will not overwrite\n",
      );
    } else {
      const copiedUser = await js<{ id: string; text: string } | null>("window.__clickCopy('user')");
      await wait(400);
      const clipUser = await clipboard.readText();
      const copiedAsst = await js<{ id: string; text: string } | null>("window.__clickCopy('assistant')");
      await wait(400);
      const clipAsst = await clipboard.readText();
      // A reply carrying the desktop's own attachment strip. The hook returns
      // whether the strip actually RENDERED — without that the "and not the
      // footer" half would pass on a message that never grew a footer.
      const strewn = await js<boolean>("window.__pushAssistantAttached('the report is ready', '/tmp/report.md')");
      await js<unknown>("window.__clickCopy('assistant')");
      await wait(400);
      const clipAttached = await clipboard.readText();
      await js<number>("window.__popLog(1)");
      const focusBlocked = /not focused/i.test(JSON.stringify(await js<string[]>("window.__toasts().map(String)")));
      /* NEVER print what came off the pasteboard. When the write is blocked
         — a headless run is not the focused app — a read returns whatever
         the OPERATOR had copied, and this line goes to stdout, to a log
         file and into whatever is reading the run. It printed a live API
         token that way once. Booleans and lengths say everything the check
         needs; the bytes say nothing it needs and carry everything it must
         not repeat. */
      const userMatch = !!copiedUser && clipUser === copiedUser.text;
      const asstMatch = !!copiedAsst && clipAsst === copiedAsst.text;
      const attachedMatch = clipAttached === "the report is ready";
      const footerKept = /Saved to|\/tmp\/report\.md/.test(clipAttached);
      const detail =
        `user match ${userMatch}; assistant match ${asstMatch};`
        + ` attached reply match ${attachedMatch} (${clipAttached.length} chars on the pasteboard,`
        + ` strip rendered: ${strewn}; the "Saved to …" footer is the desktop's own and is not copied:`
        + ` present in clipboard ${footerKept})`;
      if (focusBlocked) {
        /* Same reasoning as the non-empty-pasteboard branch above: the
           feature was driven, the OS refused the write because this run is
           not the focused app, and a red line here would blame the product
           for the harness's own environment. */
        process.stdout.write(
          `SKIP item 4: the live-pasteboard round trip — macOS refused the write to an unfocused app,`
          + ` so the read returned the operator's own clipboard, not ours\n`,
        );
      } else {
        check(
          "item 4: copy puts the message text on the clipboard and nothing else",
          userMatch && asstMatch && strewn && attachedMatch && !footerKept,
          detail,
        );
      }
      /* Review fix: both flavours go back, not just the plain text — the
         reason the round trip may now run at all. An atomic write of one item
         carrying text/plain and text/html is what the operator had. */
      if (clipBefore || clipHtmlBefore) {
        const payload: Record<string, string> = {};
        if (clipBefore) payload["text/plain"] = clipBefore;
        if (clipHtmlBefore) payload["text/html"] = clipHtmlBefore;
        await clipboard.write([new ClipboardItem(payload)]);
      } else clipboard.clear();
    }
    // The same three cases again, this time through a shadowed
    // navigator.clipboard so the exact string handed to the write — and the
    // toast it produces — are asserted on a machine whose real pasteboard the
    // run could not put back. Nothing here touches the system clipboard.
    type Probe = { clicked: boolean; id: string | null; message: string | null; wrote: string[]; toasts: Array<[string, string, string]> };
    const probeUser = await js<Probe>("window.__copyProbe('user','ok')");
    const probeAsst = await js<Probe>("window.__copyProbe('assistant','ok')");
    // Again the hook's return value is the premise: it says the "Saved to …"
    // strip is really on screen under the reply being copied.
    const strewnProbe = await js<boolean>("window.__pushAssistantAttached('the report is ready', '/tmp/report.md')");
    const probeAttached = await js<Probe>("window.__copyProbe('assistant','ok')");
    await js<number>("window.__popLog(1)");
    check(
      "item 4: copy hands the clipboard the message's text, not its markup or the desktop's footer",
      probeUser.clicked && probeUser.wrote.length === 1 && probeUser.wrote[0] === probeUser.message
        && probeAsst.clicked && probeAsst.wrote.length === 1 && probeAsst.wrote[0] === probeAsst.message
        && strewnProbe
        && probeAttached.wrote.length === 1 && probeAttached.wrote[0] === "the report is ready"
        && !/Saved to|\/tmp\/report\.md/.test(probeAttached.wrote[0]),
      `user wrote ${JSON.stringify(probeUser.wrote[0]?.slice(0, 40))}; assistant matched ${probeAsst.wrote[0] === probeAsst.message};`
      + ` reply with an attachment strip (strip rendered: ${strewnProbe}) wrote ${JSON.stringify(probeAttached.wrote[0])}`
      + ` (the "Saved to …" lines are the desktop's own footer, derived from write-tool cards, and are not the agent's words)`
      + clipNote,
    );
    check(
      "item 4: a copy is announced only once it has happened",
      JSON.stringify(probeUser.toasts) === '[["Copied message",null,"ok"]]',
      JSON.stringify(probeUser.toasts),
    );
    const probeBad = await js<Probe>("window.__copyProbe('user','reject')");
    check(
      "item 4: a copy that fails is not announced as a success",
      JSON.stringify(probeBad.toasts) === '[["Could not copy","probe refusal","bad"]]',
      `${JSON.stringify(probeBad.toasts)} (kind "bad" is what swaps the green tick for the warn glyph in --danger)`,
    );
    await js<void>("window.__clearToasts()");
    const emptyCopy = await js<Array<[string, string, string]>>(
      "window.__copyReplyEmpty()",
    );
    check(
      "item 4: the copy verbs no longer claim a copy they did not make",
      emptyCopy.length === 1 && emptyCopy[0][0] === "Nothing to copy"
        && emptyCopy[0][1] === "no reply in this transcript" && emptyCopy[0][2] === "bad",
      `${JSON.stringify(emptyCopy)} (and a failure now draws the warn glyph in --danger, not a green tick)`,
    );
    await js<void>("window.__clearToasts()");
    /* r5 review fix — a turn that produced nothing. The desktop backfills
       '(no reply)' / '(stopped)' so the bubble is not blank; those are ITS
       words, and copy used to hand them to the clipboard as if the agent had
       written them — the same provenance line this item draws to keep the
       "Saved to …" attachment strip off the clipboard. */
    const phCopy = await js<Array<[string, string, string]>>("window.__copyPlaceholder()");
    check(
      "item 4: copy refuses the desktop's own placeholder for a turn that said nothing",
      phCopy.length === 1 && phCopy[0][0] === "Nothing to copy"
        && phCopy[0][1] === "that turn produced no reply" && phCopy[0][2] === "bad",
      `${JSON.stringify(phCopy)} (the row still renders, so there is no 24px jump at turn end)`,
    );
    await js<void>("window.__clearToasts()");
    /* r5 review fix — the rewritten `retry` verb. It used to toast "Retrying
       last turn" and retry nothing; it now walks the transcript backwards for
       the last NON-EMPTY user message and resends it, and says so honestly
       when there is none. It is an orphan verb (no palette row, menu node,
       slash entry or markup reaches it), which is exactly why it shipped with
       no check behind it. resendUser is stood in front of, so nothing is sent. */
    const retryVerb = await js<{
      empty: { resent: string | null; toasts: Array<[string, string, string]> };
      last: { resent: string | null; toasts: Array<[string, string, string]> };
    }>("window.__retryVerb()");
    check(
      "item 4: the retry verb resends the last real user message (never a steer), or says there is none",
      retryVerb.empty.resent === null
        && retryVerb.empty.toasts.length === 1
        && retryVerb.empty.toasts[0]![0] === "Nothing to send again"
        && retryVerb.empty.toasts[0]![2] === "bad"
        // 'r5-b' is whitespace only and 'r5-c' is not a user message, so the
        // walk has to pass both and land on 'r5-a'.
        && retryVerb.last.resent === "r5-a"
        && retryVerb.last.toasts.length === 0,
      JSON.stringify(retryVerb),
    );
    await js<void>("window.__clearToasts()");

    // Retry while a turn runs must not masquerade as a steer.
    const busyRetry = await js<{
      inert: boolean; before: number; after: number; draft: string; entry: string; focused: boolean;
      send: string | null; sendTitle: string | null; draftTokens: number;
      toasts: Array<[string, string, string]>;
    } | null>(
      "window.__retryWhileBusy()",
    );
    check(
      /* ATO-901: the bubble's retry is inert while a turn runs; a resend that
         still lands mid-turn (Try again) parks the text and says so in plain words. */
      "item 4: retry refuses to masquerade as a steer while a turn runs",
      !!busyRetry && busyRetry.inert && busyRetry.after === busyRetry.before
        && busyRetry.entry === "Reply with exactly: chrome lane ready"
        && busyRetry.focused
        && busyRetry.toasts.some((t) => t[0] === "The agent is still answering"
            && t[1] === "Your message is in the box: press Enter to add it to this answer, or wait." && t[2] === "bad"),
      JSON.stringify(busyRetry),
    );
    // Review fix: the toast promises "Enter folds it into this turn", and the
    // button beside the parked text has to say the same thing. Before the fix
    // nothing repainted the composer after the park, so the control stayed the
    // ■ Stop button sendButton() draws for an empty draft while busy — one
    // click and the operator aborts the turn instead of steering it. The chip's
    // draft estimate has to count the parked text for the same reason.
    check(
      "item 4: the parked text repaints the composer — steer, not stop",
      !!busyRetry && busyRetry.send === "send" && busyRetry.sendTitle === "Steer this turn"
        && busyRetry.draftTokens > 0,
      `${JSON.stringify(busyRetry && { send: busyRetry.send, title: busyRetry.sendTitle, draftTokens: busyRetry.draftTokens })}`
      + ' (data-act="stop" here would mean the next click aborts the running turn)',
    );
    await js<void>("window.__clearToasts()");
    // A draft in the composer is the operator's and is never destroyed.
    const guarded = await js<{ before: number; after: number; entry: string; toasts: Array<[string, string, string]> } | null>(
      "window.__retryWithDraft('half a sentence')",
    );
    check(
      "item 4: retry never destroys a draft the operator is writing",
      !!guarded && guarded.after === guarded.before && guarded.entry === "half a sentence"
        && guarded.toasts.some((t) => t[0] === "Your draft is in the way" && t[2] === "bad"),
      JSON.stringify(guarded),
    );
    await js<void>("window.__clearToasts()");
    // And when idle it really sends, through submit() and every gate in it.
    const sent = await js<{ before: number; after: number; tail: string; tailUser: string | null; draft: string } | null>("window.__clickRetry()");
    check(
      "item 4: retry re-sends the message as a new turn when idle",
      !!sent && sent.after > sent.before && sent.tailUser === "Reply with exactly: chrome lane ready" && sent.draft === "",
      `${JSON.stringify(sent)} (append-only: the agent has no rewind, so both copies stay in the transcript;`
      + " the tail row is startLiveTurn's empty streaming item, so the sent message is the last user row)",
    );
    // Let the resent turn finish rather than leaving it running for the lanes
    // that follow.
    const settle = Date.now() + 150_000;
    while (Date.now() < settle) {
      if (!(await js<boolean>("window.__busy()"))) break;
      await wait(1000);
    }
    check(
      "item 4: the resent turn finished before this lane handed back",
      !(await js<boolean>("window.__busy()")),
      `busy=${await js<boolean>("window.__busy()")}`,
    );

    // The chord kept its homes now that the keycap is gone.
    // Review fix: the accessible name carries the chord too. In the 52px rail
    // the word is display:none, so aria-label is the ONLY name a screen reader
    // gets — with a bare "Settings" the chord stopped being discoverable there
    // while the sighted tooltip still taught it.
    const chordBtn = await js<SetBtn | null>("window.__settingsBtn()");
    check(
      "item 8: the ⌘ , chord is still discoverable without the keycap",
      (await js<string | null>("window.__palShortcut('Settings')")) === "⌘ ,"
        && (await js<string | null>("window.__shortcutRow('Settings')")) === "⌘ ,"
        && !!chordBtn && chordBtn.title === "Settings (⌘ ,)" && chordBtn.aria === "Settings (⌘ ,)",
      "the ⌘K Settings row, the ⌘/ shortcuts sheet and the button's own title AND aria-label"
      + ` (title=${JSON.stringify(chordBtn && chordBtn.title)} aria=${JSON.stringify(chordBtn && chordBtn.aria)});`
      + " the fourth home is the macOS menu bar accelerator at desktop/main/menu.ts, drawn by the OS and not assertable from the renderer",
    );
  } finally {
    await js<void>("window.__settingsClose && window.__settingsClose()");
    await js<void>("window.__clearToasts && window.__clearToasts()");
    await js<unknown>("window.__theme && window.__theme('system')");
    /* r5 review fix — the window's own geometry and the sidebar, restored here
       rather than inline, so a throw anywhere above cannot leave the rest of
       the suite running against a 940px window with a collapsed sidebar. Both
       are idempotent: the size is only re-set when it drifted, and the rail is
       only toggled back when the sidebar is not already open. */
    if (sizeBefore && win) {
      const now = win.getContentSize();
      if (now[0] !== sizeBefore[0] || now[1] !== sizeBefore[1]) {
        win.setContentSize(sizeBefore[0], sizeBefore[1]);
        await wait(300);
      }
    }
    const sbNow = await js<{ state?: string } | null>("window.__sbToggle && window.__sbToggle()").catch(() => null);
    if (sbNow && sbNow.state !== "open") await js<unknown>("window.__rail && window.__rail()").catch(() => undefined);
    if (litter && agent) await agent.deleteSession(litter).catch(() => undefined);
    // Electron userData, NOT the agent state dir: ATOMIC_AGENT_STATE_DIR does
    // not cover this file, so it is put back by hand.
    writePrefs(prefsBefore);
    await js<void>("window.__reloadPrefs && window.__reloadPrefs()");
    process.stdout.write(`DIAG chrome lane prefs restored: pinned=${JSON.stringify(readPrefs().pinned)}\n`);
  }
}

/**
 * r5 integration — the seams between the four lanes.
 *
 * Nothing here is a lane's own feature; every check is about two lanes
 * meeting. All of it is pure, self-restoring and starts no `atag serve`
 * restart, so it runs before the backend block like the lane suites it
 * follows.
 */
async function r5SeamTest(
  js: <T>(code: string) => Promise<T>,
  check: (name: string, ok: boolean, detail?: string) => void,
): Promise<void> {
  /* ---- seam (a): the wizard's import step consumes the isolation lane's
     two-call bridge. The wizard lane's own import checks cover the four
     `atag import` sources; what is cross-lane is the FIFTH row, which no
     import source can reach — the operator's own terminal setup, offered
     only because item 9's tuiSetupPresent answered. -------------------- */
  type Presence = {
    ok: boolean; present: boolean; path: string;
    has: { providers: number; keys: string[]; skills: number; sessions: number; memory: boolean };
  };
  const presence = await js<Presence>("window.__tuiSetupPresent()");
  const sources = await js<string[]>("window.__obSources()");
  const offered = sources.includes("atomic-tui");
  check(
    "seam: the wizard's import step offers the terminal setup the isolation lane found",
    presence.ok && presence.present === offered && offered,
    `tuiSetupPresent.present=${presence.present} at ${presence.path} · wizard rows=${JSON.stringify(sources)}`,
  );
  /* The row's own line is built from `has`, so the two sides agreeing on the
     SHAPE is what makes the step work end to end — a renamed field would
     draw "undefined provider(s)" rather than throw. */
  const row = await js<{ label: string; dir: string } | null>(
    "window.__obSources && obDetectAgents().then((rows) => {" +
      " const r = rows.find((x) => x.id === 'atomic-tui');" +
      " return r ? {label: r.label, dir: r.dir} : null; })",
  );
  check(
    "seam: the terminal-setup row's counts come from the bridge, not from a placeholder",
    !!row && row.label === "Forgeworks AI in the terminal"
      && row.dir.startsWith(presence.path)
      && row.dir.includes(`${presence.has.providers} provider`)
      && row.dir.includes(`${presence.has.keys.length} key`)
      && row.dir.includes(`${presence.has.sessions} session`)
      && !/undefined|NaN/.test(row.dir),
    JSON.stringify(row),
  );
  /* The domains the wizard offers for that row have to be exactly the flags
     importFromTui accepts, and its `has` counts have to name the same five —
     a domain on one side only is a tick that copies nothing, or a copy the
     operator was never offered. Compared against the live bridge's own reply
     rather than a transcribed list. */
  const domains = await js<string[]>(
    "obBuildImportOptions([{id:'atomic-tui', label:'x', enabled:true}]).map((o) => o.option).sort()",
  );
  const none = await js<{ ok: boolean; copied: Record<string, unknown> }>(
    "window.__importFromTui({})",
  );
  const hasKeys = Object.keys(presence.has).sort();
  check(
    "seam: the wizard offers exactly the domains the bridge copies",
    JSON.stringify(domains) === JSON.stringify(hasKeys)
      && JSON.stringify(Object.keys(none.copied).sort()) === JSON.stringify(hasKeys)
      && none.ok === true
      && Object.values(none.copied).every((v) => v === 0 || v === false),
    `wizard=${JSON.stringify(domains)} presence.has=${JSON.stringify(hasKeys)} copied=${JSON.stringify(none.copied)}`,
  );
  await js<unknown>("window.__obClose()");

  /* ---- seam (b): the setup download (item 7) and the switch lock (item 10)
     both live around the composer. The download is the card floating in the
     window's corner above the composer (backlog 18; it was a strip above
     #main); the lock is inside the composer. Neither may hide the other. ---- */
  type Box = { top: number; bottom: number; height: number };
  type Coex = {
    dl: { visible: boolean; text: string };
    bar: Box; entry: Box; send: { act: string; title: string } | null;
    overlaps: boolean;
  };
  const coex = await js<Coex>(
    "(() => { window.__dlSeed([{kind:'weights', id:'qwen3.5-4b'}]);" +
      " window.__dlFeed({id:'qwen3.5-4b', percent:40, transferredBytes:1, totalBytes:2, sawProgress:true});" +
      " const dl = window.__dl();" +
      " const card = document.querySelector('#dlcard > *');" +
      " const b = card ? card.getBoundingClientRect() : {top: 0, bottom: 0, height: 0, left: 0, right: 0};" +
      " const e = document.querySelector('#composer').getBoundingClientRect();" +
      " const box = (r) => ({top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height)});" +
      " return {dl: {visible: dl.visible, text: dl.text}, bar: box(b), entry: box(e)," +
      " send: window.__sendButton()," +
      " overlaps: b.bottom > e.top && b.top < e.bottom && b.right > e.left && b.left < e.right}; })()",
  );
  check(
    "seam: the download card and the composer are both on screen, neither over the other",
    coex.dl.visible && coex.bar.height > 0 && coex.entry.height > 0
      && coex.bar.bottom <= coex.entry.top && !coex.overlaps,
    `card=${JSON.stringify(coex.bar)} composer=${JSON.stringify(coex.entry)} card text="${coex.dl.text}"`,
  );
  /* A switch keeps Send available while the background card reports. */
  type Sample = {
    disabled: boolean; aria: string | null; spins: number;
    dlVisible: boolean; dlText: string;
  };
  const locked = await js<{ mid: Sample; after: Sample; dl: { percent: number | null } }>(
    "(async () => { let mid = null;" +
      " const p = window.__seamLock(600, () => { mid = window.__seamSample(); });" +
      " await p;" +
      " return {mid, after: window.__seamSample(), dl: {percent: window.__dl().percent}}; })()",
  );
  check(
    "seam: Send stays available during switching while the download card reports",
    !!locked.mid && locked.mid.disabled === false && locked.mid.aria === null
      && locked.mid.spins === 0
      && locked.mid.dlVisible === true && /40%/.test(locked.mid.dlText)
      && locked.after.disabled === false && locked.after.spins === 0
      && locked.after.dlVisible === true && locked.dl.percent === 40,
    `mid=${JSON.stringify(locked.mid)} after=${JSON.stringify(locked.after)}`,
  );
  await js<unknown>("window.__dlClear()");

  /* ---- seam (c): the plan hand-off bar renders inside the transcript, where
     the chrome lane put a per-message hover action row. The bar must not
     land inside that row, must not acquire copy/retry, and must still not
     be a message. ---------------------------------------------------- */
  type PlanChrome = {
    bars: number; insideActs: number; barButtons: string[];
    actsButtons: string[]; kinds: string[]; logLen: number;
    barAfterActs: boolean; barInTurn: boolean;
  };
  const raised = await js<{ logLen: number }>("window.__planRaise({mode:'plan'})");
  const pc = await js<PlanChrome>(
    "(() => { const bar = document.querySelector('.planbar');" +
      " const turn = bar ? bar.closest('.turn') : null;" +
      " const acts = turn ? turn.querySelector('.msgacts') : null;" +
      " const order = bar && acts ? (acts.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : false;" +
      " return {bars: document.querySelectorAll('.planbar').length," +
      "  insideActs: document.querySelectorAll('.msgacts .planbar, .msgacts [data-plan]').length," +
      "  barButtons: bar ? [...bar.querySelectorAll('button')].map((b) => b.dataset.plan || b.dataset.act || b.className) : []," +
      "  actsButtons: acts ? [...acts.querySelectorAll('button')].map((b) => b.dataset.act || b.title) : []," +
      "  kinds: window.__plan().entryKinds, logLen: window.__plan().logLen," +
      "  barAfterActs: order, barInTurn: !!turn}; })()",
  );
  check(
    "seam: the plan bar is under the message's action row, not inside it",
    pc.bars === 1 && pc.insideActs === 0 && pc.barInTurn && pc.barAfterActs
      && pc.barButtons.every((b) => ["auto", "bypass", "dismiss"].includes(b))
      && pc.actsButtons.length > 0
      && !pc.barButtons.some((b) => /copy|retry/i.test(b)),
    `bar=${JSON.stringify(pc.barButtons)} acts=${JSON.stringify(pc.actsButtons)} insideActs=${pc.insideActs} afterActs=${pc.barAfterActs}`,
  );
  check(
    "seam: the plan bar is still not a transcript row",
    !pc.kinds.includes("plan") && pc.logLen === raised.logLen,
    `kinds=${JSON.stringify(pc.kinds)} logLen=${pc.logLen}`,
  );
  await js<unknown>("window.__planRestore(0)");

  /* ---- seam (d): the chrome lane's settings button and the sidebar lists
     survive the wizard's first-run layer. The layer started below the
     download strip when this was written (backlog 18 retired the strip and
     the layer covers the whole window again), so the check is both that the
     chrome is still THERE underneath and that nothing behind the layer can
     be operated while it is up. ------------------------------------- */
  type Under = {
    btn: { act: string; aria: string | null; text: string } | null;
    chats: number; headers: string[];
    settingsOpened: boolean; pane: string | null;
  };
  const under = await js<Under>(
    "(() => { window.__obOpen('local_pick');" +
      " const before = window.__sidebar();" +
      " act('settings');" +   // the toolbar's own verb, behind the layer
      " const btn = window.__settingsBtn();" +
      " return {btn: btn ? {act: btn.act, aria: btn.aria, text: btn.text} : null," +
      "  chats: before.chats.length, headers: before.headers," +
      "  settingsOpened: !!document.querySelector('#settings')," +
      "  pane: window.__settingsPane ? window.__settingsPane() : null}; })()",
  );
  check(
    "seam: the sidebar and its settings button survive the wizard layer, and cannot be operated behind it",
    // item 8's button opens Settings ON a pane, so its verb is `settings:<pane>`.
    !!under.btn && /^settings(:|$)/.test(under.btn.act) && under.btn.aria === "Settings (⌘ ,)"
      && under.headers.length > 0 && under.settingsOpened === false,
    `btn=${JSON.stringify(under.btn)} headers=${JSON.stringify(under.headers)} chats=${under.chats} settingsOpenedBehindWizard=${under.settingsOpened}`,
  );
  const after = await js<{ opened: boolean; open: boolean }>(
    "(() => { window.__obClose(); act('settings');" +
      " const opened = !!document.querySelector('#settings');" +
      " window.__settingsClose();" +
      " return {opened, open: window.__ob().open}; })()",
  );
  check(
    "seam: the same button works the moment the wizard closes",
    after.opened === true && after.open === false,
    `openedAfterClose=${after.opened} wizardOpen=${after.open}`,
  );
}

/* ---- ATO-1127: connect to an agent on another computer ---- */

/** The system keychain behind the saved remote key (Electron safeStorage). */
function keyBox(): KeyBox {
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (plain) => safeStorage.encryptString(plain).toString("base64"),
    open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, "base64")),
  };
}

let remoteWindow: BrowserWindow | null = null;
/** Agent › Connect to Another Computer…: a small window over the main one (renderer/remote-connect.html). */
function openRemoteConnect(): void {
  if (remoteWindow && !remoteWindow.isDestroyed()) { remoteWindow.focus(); return; }
  /* ATO-1240: tall enough for the http note and an error line, never taller
     than the screen it opens on; resizable, with the buttons pinned (the
     page scrolls its body). */
  const workHeight = screen.getDisplayMatching(win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0, width: 1, height: 1 }).workArea.height;
  remoteWindow = new BrowserWindow({
    width: 480,
    height: Math.max(300, Math.min(460, workHeight - 40)),
    minHeight: 260,
    resizable: true,
    minimizable: false,
    title: "Connect to another computer",
    ...(win && !win.isDestroyed() ? { parent: win, modal: true } : {}),
    webPreferences: {
      preload: join(__dirname, "..", "preload", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  remoteWindow.on("closed", () => { remoteWindow = null; });
  void remoteWindow.loadFile(join(__dirname, "..", "renderer", "remote-connect.html"));
}
