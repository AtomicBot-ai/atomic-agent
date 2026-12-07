export {
  POSTHOG_HOST,
  POSTHOG_PLACEHOLDER_KEY,
  POSTHOG_PROJECT_KEY,
} from "./posthog-config.js";
export { AnalyticsStateStore } from "./analytics-state-store.js";
export type { AnalyticsState } from "./analytics-state-store.js";
export { AnalyticsClient, createAnalyticsClient } from "./analytics-client.js";
export type {
  AnalyticsClientOptions,
  AnalyticsLogger,
} from "./analytics-client.js";
export {
  ANALYTICS_EVENTS,
  captureAnalyticsDisabled,
  captureAppInstalled,
  captureAppOpened,
  captureLocalEngineFailed,
  captureMessageSent,
  captureModelConfigured,
  captureOnboardingStep,
  captureUiAction,
  captureUpdateChecked,
} from "./analytics-events.js";
export type {
  AnalyticsDisabledVia,
  AppInstalledContext,
  LocalEngine,
  LocalEngineFailedContext,
  MessageEventContext,
  UiActionVia,
  UpdateCheckedContext,
} from "./analytics-events.js";
export { reportLocalEngineFailed } from "./report-local-engine-failed.js";
export { reportUpdateInstalled } from "./report-update-installed.js";
export {
  captureUpdateInstalled,
  UPDATE_INSTALLED_EVENT,
} from "./capture-update-installed.js";
export type {
  UpdateInstalledContext,
  UpdateInstalledVia,
} from "./capture-update-installed.js";
export {
  parseSurface,
  resolveSurface,
  SURFACE_ENV,
} from "./resolve-surface.js";
export type { AnalyticsSurface } from "./resolve-surface.js";
export {
  DESKTOP_VERSION_ENV,
  detectOtherSurfaceInstalled,
  INSTALL_CHANNEL_ENV,
  INSTALL_CHANNEL_FILE,
  INSTALL_CHANNELS,
  INSTALL_SOURCE_ENV,
  INSTALL_SOURCE_FILE,
  INSTALL_SOURCE_TAGS,
  otherSurfaceAnalyticsExists,
  parseInstallChannel,
  parseInstallSourceTag,
  resolveAnalyticsDimensions,
  resolveDesktopVersion,
  resolveInstallChannel,
  resolveInstallSource,
} from "./resolve-analytics-dimensions.js";
export type {
  AnalyticsDimensions,
  InstallChannel,
  InstallSourceTag,
} from "./resolve-analytics-dimensions.js";
export {
  INSTALL_PAGE_ENV,
  INSTALL_PAGE_FILE,
  parseInstallPage,
  resolveInstallPage,
} from "./resolve-install-page.js";
export {
  INSTALL_ID_FILE_ENV,
  isValidInstallId,
  resolveSharedInstallId,
  resolveSharedInstallIdPath,
} from "./resolve-shared-install-id.js";
export { readSupportId } from "./read-support-id.js";
export {
  ANALYTICS_KILL_SWITCH_ENV,
  DO_NOT_TRACK_ENV,
  isAnalyticsKilledByEnv,
  isDoNotTrackSet,
} from "./read-analytics-kill-switch.js";
export { CI_ENV_VARS, isCiEnvironment } from "./read-ci-environment.js";
export { reportAnalyticsOptOut } from "./report-analytics-opt-out.js";
export {
  buildRuntimeTelemetry,
  createTelemetryToggle,
} from "./toggle-runtime-telemetry.js";
export type {
  RuntimeTelemetry,
  RuntimeTelemetryFactories,
} from "./toggle-runtime-telemetry.js";
export { TurnUsageMeter, completionUsageForTurn, generationMsFor } from "./turn-usage-meter.js";
export type { TurnUsageSnapshot } from "./turn-usage-meter.js";
export { sanitizeModelAlias } from "./sanitize-model-alias.js";
export {
  buildInterviewFormUrl,
  emptyInterviewInviteState,
  INTERVIEW_FORM_URL,
  INTERVIEW_INVITE_EVENTS,
  INTERVIEW_INVITE_FILE,
  INTERVIEW_INVITE_FLAG,
  interviewInviteBlockedBy,
  INVITE_COOLDOWN_DAYS,
  INVITE_MAX_SHOWS,
  INVITE_MIN_DAYS_AFTER_INSTALL,
  mayShareInstallId,
  mergeInterviewInviteStates,
  parseFeatureFlagReply,
  parseInterviewInviteState,
  recordInviteNever,
  recordInviteShown,
  shouldShowInterviewInvite,
  TERMINAL_INVITE_LINE,
} from "./interview-invite.js";
export type {
  InterviewInviteBlock,
  InterviewInviteContext,
  InterviewInviteDismissReason,
  InterviewInviteEventKind,
  InterviewInviteSource,
  InterviewInviteState,
  InterviewInviteVia,
} from "./interview-invite.js";
export {
  interviewInvitePath,
  readInterviewInviteState,
  updateInterviewInviteState,
} from "./interview-invite-store.js";
export {
  cachedFeatureFlag,
  FEATURE_FLAG_TIMEOUT_MS,
  fetchFeatureFlag,
  resetFeatureFlagCache,
} from "./fetch-feature-flag.js";
export type { FetchFeatureFlagOptions } from "./fetch-feature-flag.js";
export {
  captureTerminalProductEvent,
  terminalProductEventProperties,
} from "./terminal-product-events.js";
export type {
  ApprovalChoice,
  ChannelSetupStep,
  TerminalProductEvent,
  WorkspaceChosenVia,
} from "./terminal-product-events.js";
export { countTurnToolCalls } from "./count-turn-tool-calls.js";
export { captureStarterSuggestionShown, STARTER_SUGGESTION_SHOWN_EVENT } from "./capture-starter-suggestion-shown.js";
export {
  MESSAGE_ERROR_CATEGORIES,
  messageErrorCategoryProps,
} from "./message-error-category.js";
export type { MessageErrorCategory } from "./message-error-category.js";
export {
  MODEL_DOWNLOAD_RESULTS,
  MODEL_DOWNLOAD_TRIGGERS,
  modelDownloadEventProperties,
} from "./model-download-event-properties.js";
export type {
  ModelDownloadEvent,
  ModelDownloadFinishedEvent,
  ModelDownloadResult,
  ModelDownloadStartedEvent,
  ModelDownloadTrigger,
} from "./model-download-event-properties.js";
export {
  createRecentActions,
  downloadResultWord,
  messageOutcomeWord,
  onboardingStepWord,
  RECENT_ACTIONS_LIMIT,
  uiActionWord,
} from "./recent-actions.js";
export type { RecentActions } from "./recent-actions.js";
export {
  APP_CLOSED_EVENT,
  APP_CLOSED_HOW,
  appClosedProperties,
  captureAppClosed,
} from "./capture-app-closed.js";
export type { AppClosedContext, AppClosedHow } from "./capture-app-closed.js";
export {
  createUiActionCap,
  isNavigationAction,
  isUiActionWord,
  UI_ACTION_CAP_PER_RUN,
  UI_ACTION_VIA,
} from "./ui-action-words.js";
export type { UiActionCap } from "./ui-action-words.js";
