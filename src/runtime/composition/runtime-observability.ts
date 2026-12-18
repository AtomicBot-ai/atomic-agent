import { resolve } from "node:path";
import type { AtomicAgentConfig } from "../../config/index.js";
import type { CreateAgentRuntimeOptions } from "../runtime-contract.js";
import { StructuredLogger, type LogSink } from "../../tracing/structured-logger.js";
import { MetricsCollector, type MetricSink } from "../../tracing/metrics-collector.js";
import { AgentMetrics } from "../../tracing/agent-metrics.js";
import {
  AnalyticsStateStore,
  buildRuntimeTelemetry,
  captureAppInstalled,
  captureAppOpened,
  captureLocalEngineFailed,
  captureModelConfigured,
  captureOnboardingStep,
  captureStarterSuggestionShown,
  captureUiAction,
  createUiActionCap,
  isNavigationAction,
  captureUpdateChecked,
  captureUpdateInstalled,
  createTelemetryToggle,
  INTERVIEW_INVITE_EVENTS,
  detectOtherSurfaceInstalled,
  resolveAnalyticsDimensions,
  resolveInstallPage,
  type AnalyticsDisabledVia,
  type LocalEngineFailedContext,
  type UiActionVia,
  type UpdateCheckedContext,
  type UpdateInstalledContext,
} from "../../analytics/index.js";
import {
  capturePostReplyOffer,
  type PostReplyOfferEventKind,
  type PostReplyOfferEventProps,
} from "../../analytics/post-reply-offer-events.js";
import { getAppVersion } from "../../version.js";
import { captureTerminalProductEvent, type TerminalProductEvent } from "../../analytics/index.js";
import { downloadResultWord, onboardingStepWord, uiActionWord } from "../../analytics/index.js";
import { createRuntimeAppSession } from "./runtime-app-session.js";
import { SENTRY_RATE_LIMIT_FILE } from "../../error-reporting/index.js";

export function createRuntimeObservability(
  config: AtomicAgentConfig,
  options: Pick<CreateAgentRuntimeOptions, "handlers" | "analyticsSurface" | "interactiveLaunch">,
) {

  const logSinks: LogSink[] = options.handlers?.logSinks ?? [];
  const metricSinks: MetricSink[] = options.handlers?.metricSinks ?? [];
  const logger = new StructuredLogger({
    level: config.log.level,
    sinks: logSinks,
  });
  const metrics = new AgentMetrics(
    new MetricsCollector({ sinks: metricSinks }),
  );

  // Anonymous product analytics (PostHog). Opt-out via
  // `config.analytics.enabled = false`. The client is `null` when
  // disabled; every event carries only an anonymous install id plus
  // `{ provider, model }` — never message content, paths, args, or IP
  // (see `src/analytics/`). Fire the one-time `app_installed` event on
  // the first boot of a fresh install.
  // Surface / arch / install channel / desktop version, stamped on every
  // event and error report. The install id is the machine-wide one
  // shared with the other surface (desktop <-> terminal).
  const analyticsDimensions = resolveAnalyticsDimensions({
    stateDir: config.paths.stateDir,
    ...(options.analyticsSurface ? { surface: options.analyticsSurface } : {}),
  });
  // The store knows the surface so `first_message_sent` and
  // `model_configured` use that surface's own flag in the shared file
  // (ATO-1262), the way `app_installed` does (ATO-1227).
  const analyticsStateStore = new AnalyticsStateStore(
    resolve(config.paths.stateDir, "analytics.json"),
    { surface: analyticsDimensions.surface },
  );
  // `surface` picks the "sent" flag: desktop and terminal share the state
  // file but each reports its own `app_installed` once (ATO-1227).
  // `installPage` (which atomicagent.io article the install came from) is
  // read on every attempt, so a retry after a failed delivery sees the
  // marker as it is now. Sent on `app_installed` only.
  const appInstalledContext = () => {
    const installPage = resolveInstallPage(config.paths.stateDir);
    return {
      installChannel: analyticsDimensions.installChannel,
      ...(installPage !== undefined ? { installPage } : {}),
      surface: analyticsDimensions.surface,
      otherSurfaceInstalled: detectOtherSurfaceInstalled(
        analyticsDimensions.surface,
        undefined,
        undefined,
        config.paths.stateDir,
      ),
    };
  };
  // Both clients are `let` (not `const`) so `setAnalyticsEnabled` can
  // hot-swap them without a process restart. The `runTurn` / `onEvent` /
  // `shutdown` closures read these variables at call time, so a reassign
  // is picked up on the next event.
  //
  // Anonymous error reporting (Sentry) shares the opt-out flag
  // (`config.analytics.enabled`, or `ATOMIC_AGENT_ANALYTICS=off` for the
  // process) and the anonymous install id with product analytics. Strict
  // allowlist: only error type / category / safe scalar codes /
  // path-stripped stack frames ever leave the machine — never message
  // content, paths, tool args, or IP (see `src/error-reporting/`). Each
  // client is `null` when disabled or its key/DSN is the placeholder.
  const buildTelemetry = (enabled: boolean) =>
    buildRuntimeTelemetry({
      enabled,
      store: analyticsStateStore,
      dimensions: analyticsDimensions,
      version: getAppVersion(),
      logger,
      // ATO-1286: the "10 identical per hour" budget survives restarts.
      sentryRateLimitPath: resolve(config.paths.stateDir, SENTRY_RATE_LIMIT_FILE),
    });
  let { analytics, errorReporter } = buildTelemetry(config.analytics.enabled);
  // Not awaited: delivery is confirmed in the background, and only then
  // is the install marked as sent (see `captureAppInstalled`).
  void captureAppInstalled(analytics, analyticsStateStore, appInstalledContext());
  // Every interactive launch, not just the first: `app_installed` alone
  // cannot tell a download that never ran from one that ran and stalled.
  // Gated on the entry point opting in, so a cron task or a `serve`
  // process does not read as somebody opening the app.
  if (options.interactiveLaunch === true) {
    captureAppOpened(analytics);
  }

  // ATO-4755: this run's turns and last actions, for `app_closed`.
  const appSession = createRuntimeAppSession(() => analytics);

  const createControls = () => {

    /**
     * Hot-toggle anonymous analytics (PostHog) and error reporting
     * (Sentry). Persisting the flag to `config.json` is the caller's job
     * (the TUI settings tab); this only rebuilds the in-memory clients so
     * the change applies without a restart. Idempotent against the live
     * intent; turning off sends `analytics_disabled` first (see
     * `createTelemetryToggle`).
     */
    const toggleTelemetry = createTelemetryToggle({
      initialEnabled: config.analytics.enabled,
      store: analyticsStateStore,
      get: () => ({ analytics, errorReporter }),
      set: (next) => {
        ({ analytics, errorReporter } = next);
      },
      rebuild: () => buildTelemetry(true),
      // Fire the one-time `app_installed` event if it never went out
      // while analytics was disabled (guarded by the state store).
      onEnabled: () => {
        void captureAppInstalled(
          analytics,
          analyticsStateStore,
          appInstalledContext(),
        );
      },
    });
    const setAnalyticsEnabled = async (
      enabled: boolean,
      via?: AnalyticsDisabledVia,
    ): Promise<void> => {
      if (await toggleTelemetry(enabled, via)) {
        logger.info("analytics toggled", { enabled });
      }
    };

    // Both read `analytics` at call time, so a hot-toggle is picked up
    // without re-registering anything.
    const reportOnboardingStep = (step: string, outcome?: string): void => {
      captureOnboardingStep(analytics, step, outcome);
      appSession.noteAction(onboardingStepWord(step));
    };
    const reportModelConfigured = (
      provider: string,
      kind: "local" | "cloud",
    ): void => {
      captureModelConfigured(analytics, analyticsStateStore, { provider, kind });
    };
    const reportLocalEngineFailed = (context: LocalEngineFailedContext): void => {
      captureLocalEngineFailed(analytics, context);
    };
    // ATO-4756: at most 200 navigation `ui_action` (`tab:` / `menu:` /
    // `backend:`) per process, as the desktop caps it per app session;
    // navigation can fire one per key. Slash commands stay uncapped.
    const uiActionCap = createUiActionCap();
    const reportUiAction = (action: string, via: UiActionVia): void => {
      appSession.noteAction(uiActionWord(action));
      if (!isNavigationAction(action)) {
        captureUiAction(analytics, action, via);
        return;
      }
      if (!uiActionCap.allows()) return;
      if (captureUiAction(analytics, action, via)) uiActionCap.count();
    };
    const reportUpdateChecked = (context: UpdateCheckedContext): void => {
      captureUpdateChecked(analytics, context);
    };
    const reportStarterSuggestionShown = (): void => {
      captureStarterSuggestionShown(analytics);
    };
    const reportUpdateInstalled = (context: UpdateInstalledContext): void => {
      captureUpdateInstalled(analytics, context);
    };
    // ATO-1467: the interview invite reads the id and the install age
    // only while analytics is on; its events carry fixed words only.
    const interviewInviteIdentity = () => {
      if (!analytics) return null;
      return {
        installId: analyticsStateStore.getSharedInstallId(true, analyticsDimensions.surface),
        daysSinceInstall: analyticsStateStore.getDaysSinceInstall(),
      };
    };
    const reportInterviewInvite = (
      kind: keyof typeof INTERVIEW_INVITE_EVENTS,
      props: { via?: string; reason?: string },
    ): void => {
      analytics?.capture(INTERVIEW_INVITE_EVENTS[kind], { ...props });
    };
    // ATO-4571: the terminal's side of the desktop's product events.
    const reportProductEvent = (event: TerminalProductEvent): void => {
      captureTerminalProductEvent(analytics, event);
      if (event.name === "model_download_finished") appSession.noteAction(downloadResultWord(event.result));
    };
    // ATO-4569 / ATO-4570: the post-reply offers, fixed words only.
    const reportPostReplyOffer = (
      kind: PostReplyOfferEventKind,
      props: PostReplyOfferEventProps,
    ): void => {
      capturePostReplyOffer(analytics, kind, props);
    };
    return {
      setAnalyticsEnabled,
      reportOnboardingStep,
      reportModelConfigured,
      reportLocalEngineFailed,
      reportUiAction,
      reportUpdateChecked,
      reportStarterSuggestionShown,
      reportUpdateInstalled,
      interviewInviteIdentity,
      reportInterviewInvite,
      reportProductEvent,
      reportPostReplyOffer,
    };
  };

  return {
    logger,
    metrics,
    analyticsStateStore,
    getAnalytics: () => analytics,
    getErrorReporter: () => errorReporter,
    appSession,
    createControls,
  };
}
