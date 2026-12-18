/**
 * Desktop analytics (desktop/ANALYTICS.md).
 * main.ts reaches everything through this barrel as `A.*`, one line per hook.
 */

export {
  analyticsConfigWrite,
  analyticsEnabled,
  analyticsStateDir,
  currentRunMode,
  flushAnalytics,
  globalProps,
  initAnalytics,
  installId,
  isTestRun,
  onAnalyticsEnabledChange,
  refreshRunMode,
  sendingAllowed,
  supportId,
  track,
  trackFromRenderer,
} from "./core.js";
export { agentAnalyticsEnv, desktopVersion, installChannelFor } from "./environment.js";
export { restartTriggerFromWindow, type RestartTrigger } from "./catalog-values.js";
export {
  agentRestarting,
  agentStartFailed,
  agentStatus,
  appClosing,
  appOpened,
  beginSession,
  lastWindowClosedKeptRunning,
  launchBackendSettled,
  macCloseSends,
  noteOrphanReaped,
  noteSessionTrouble,
  quitHow,
  turnEnded,
  windowCrashed,
  windowShown,
} from "./lifecycle.js";
export { ChatTurnTracker, type TurnRoute, type TurnSummary } from "./chat-turns.js";
export {
  configureDownloads,
  downloadCancelRequested,
  downloadFinished,
  downloadProgress,
  downloadRefusedBusy,
  downloadStarted,
  hfLookupDone,
  runtimeUpdated,
} from "./downloads.js";
export {
  configureSetup,
  localBackendCrashed,
  localBackendStarted,
  localBackendSupervised,
  engineRecoveryShown,
  maybeModelConfigured,
  providerKeyChecked,
  readServerFaultWith,
  shouldReportSwitch,
  switchBegin,
  switchEnd,
  turnRoute,
} from "./setup.js";
export {
  agentImportDone,
  composioConfigWrite,
  composioStep,
  debugReportSaved,
  importFactsStep,
  overnightStarted,
  skillAction,
  skillInstalled,
  taskAction,
  taskCreated,
  telegramConfigWrite,
  telegramStep,
  telegramTokenChecked,
  tuiImportDone,
  voiceEnded,
  voiceFrame,
  voiceInstalled,
  voiceProbed,
  voiceStarted,
  workspaceChosen,
} from "./features.js";
