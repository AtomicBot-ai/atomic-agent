import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfig, resetConfigCache } from "../../config/index.js";
import * as analytics from "../../analytics/index.js";
import { SentryClient, parseSentryDsn } from "../../error-reporting/index.js";
import { createRuntimeObservability } from "./runtime-observability.js";

function clients(events: string[], label: string) {
  const dsn = parseSentryDsn("https://test@example.test/1");
  if (!dsn) throw new Error("invalid test DSN");
  const client = new analytics.AnalyticsClient({
    installId: "test-install", platform: process.platform, version: "test",
    posthog: {
      capture: () => { events.push(`${label}:capture`); },
      shutdown: async () => { events.push(`${label}:analytics-stop`); },
    },
  });
  const reporter = new SentryClient({
    dsn, installId: "test-install", release: "test", platform: process.platform,
    fetchImpl: async () => ({ ok: true, status: 200 }),
  });
  vi.spyOn(reporter, "shutdown").mockImplementation(async () => { events.push(`${label}:reporter-stop`); });
  return { analytics: client, errorReporter: reporter };
}

describe("runtime observability construction phases", () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), "atomic-runtime-observability-"));
    vi.stubEnv("ATOMIC_AGENT_STATE_DIR", stateDir);
    resetConfigCache();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetConfigCache();
    await rm(stateDir, { recursive: true, force: true });
  });

  it("leaves the process-handler installation between client creation and controls", () => {
    const phases: string[] = [];
    const config = getConfig();
    Object.defineProperty(config.analytics, "enabled", { get: () => { phases.push("enabled"); return false; } });
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockImplementation(() => {
      phases.push("clients"); return { analytics: null, errorReporter: null };
    });
    const component = createRuntimeObservability(config, {});
    expect(phases).toEqual(["enabled", "clients"]);
    phases.push("process-handlers");
    component.createControls();
    expect(phases).toEqual(["enabled", "clients", "process-handlers", "enabled"]);
    expect(component.getAnalytics()).toBeNull();
    expect(component.getErrorReporter()).toBeNull();
  });

  it("detaches clients before stopping them and exposes rebuilt clients through late getters", async () => {
    const events: string[] = [];
    const first = clients(events, "first");
    const next = clients(events, "next");
    const builder = vi.spyOn(analytics, "buildRuntimeTelemetry").mockReturnValueOnce(first).mockReturnValue(next);
    const config = getConfig();
    config.analytics.enabled = true;
    const component = createRuntimeObservability(config, {});
    const controls = component.createControls();
    expect(component.getAnalytics()).toBe(first.analytics);
    expect(component.getErrorReporter()).toBe(first.errorReporter);
    const stop = controls.setAnalyticsEnabled(false);
    expect(component.getAnalytics()).toBeNull();
    expect(component.getErrorReporter()).toBeNull();
    await stop;
    expect(events.slice(-2)).toEqual(["first:analytics-stop", "first:reporter-stop"]);
    await controls.setAnalyticsEnabled(true);
    expect(component.getAnalytics()).toBe(next.analytics);
    expect(component.getErrorReporter()).toBe(next.errorReporter);
    expect(builder).toHaveBeenCalledTimes(2);
    await controls.setAnalyticsEnabled(true);
    expect(builder).toHaveBeenCalledTimes(2);
    await controls.setAnalyticsEnabled(false);
  });

  it("uses current analytics for reports after a toggle and retains interactive launch gating", async () => {
    const events: string[] = [];
    const first = clients(events, "first");
    const next = clients(events, "next");
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockReturnValueOnce(first).mockReturnValue(next);
    const opened = vi.spyOn(analytics, "captureAppOpened");
    const report = vi.spyOn(analytics, "captureOnboardingStep");
    const config = getConfig();
    config.analytics.enabled = true;
    const component = createRuntimeObservability(config, { interactiveLaunch: true });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith(first.analytics);
    const controls = component.createControls();
    await controls.setAnalyticsEnabled(false);
    controls.reportOnboardingStep("download_started");
    expect(report).toHaveBeenLastCalledWith(null, "download_started", undefined);
    await controls.setAnalyticsEnabled(true);
    controls.reportOnboardingStep("download_started");
    expect(report).toHaveBeenLastCalledWith(next.analytics, "download_started", undefined);
    await controls.setAnalyticsEnabled(false);
  });

  it("sends ui_action through the live client, and to no client while analytics is off (ATO-1465)", async () => {
    const events: string[] = [];
    const first = clients(events, "first");
    const next = clients(events, "next");
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockReturnValueOnce(first).mockReturnValue(next);
    const report = vi.spyOn(analytics, "captureUiAction");
    const config = getConfig();
    config.analytics.enabled = true;
    const component = createRuntimeObservability(config, {});
    const controls = component.createControls();
    controls.reportUiAction("/report", "slash");
    expect(report).toHaveBeenLastCalledWith(first.analytics, "/report", "slash");
    await controls.setAnalyticsEnabled(false);
    controls.reportUiAction("/report", "slash");
    expect(report).toHaveBeenLastCalledWith(null, "/report", "slash");
  });

  it("stops sending ui_action after 200 in one run, like the desktop (ATO-4756)", async () => {
    const events: string[] = [];
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockImplementation(() => clients(events, "c"));
    const report = vi.spyOn(analytics, "captureUiAction").mockReturnValue(true);
    const config = getConfig();
    config.analytics.enabled = true;
    const controls = createRuntimeObservability(config, {}).createControls();
    for (let i = 0; i < 205; i += 1) controls.reportUiAction("tab:models", "shortcut");
    expect(report).toHaveBeenCalledTimes(200);
  });

  it("caps only navigation: a slash command still sends after 200 navigation events (ATO-4756)", async () => {
    const events: string[] = [];
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockImplementation(() => clients(events, "c"));
    const report = vi.spyOn(analytics, "captureUiAction").mockReturnValue(true);
    const config = getConfig();
    config.analytics.enabled = true;
    const controls = createRuntimeObservability(config, {}).createControls();
    for (let i = 0; i < 200; i += 1) controls.reportUiAction("tab:models", "shortcut");
    controls.reportUiAction("menu:go.observe.llm-logs", "menu");
    expect(report).toHaveBeenCalledTimes(200);
    for (let i = 0; i < 3; i += 1) controls.reportUiAction("/report", "slash");
    expect(report).toHaveBeenCalledTimes(203);
    expect(report).toHaveBeenLastCalledWith(expect.anything(), "/report", "slash");
  });

  it("does not count a dropped ui_action against the cap (ATO-4756)", async () => {
    const events: string[] = [];
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockImplementation(() => clients(events, "c"));
    const report = vi.spyOn(analytics, "captureUiAction").mockReturnValue(false);
    const config = getConfig();
    config.analytics.enabled = true;
    const controls = createRuntimeObservability(config, {}).createControls();
    for (let i = 0; i < 205; i += 1) controls.reportUiAction("tab:models", "shortcut");
    expect(report).toHaveBeenCalledTimes(205);
  });

  it("feeds app_closed's last actions from ui_action, onboarding_step and model_download_finished (ATO-4755)", async () => {
    const events: string[] = [];
    const c = clients(events, "c");
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockReturnValue(c);
    const capture = vi.spyOn(c.analytics, "capture");
    const config = getConfig();
    config.analytics.enabled = true;
    const component = createRuntimeObservability(config, {});
    const controls = component.createControls();
    controls.reportUiAction("/report", "slash");
    controls.reportUiAction("/discord secret-arg", "slash");
    controls.reportOnboardingStep("local_pick");
    controls.reportProductEvent({
      name: "model_download_finished", modelId: "qwen-3.5-4b", source: "curated", hasProjector: false,
      trigger: "settings", projectorOnly: false, result: "failed", ms: 1, percentReached: 3, projectorSkipped: false,
    });
    controls.reportUiAction("tab:models", "shortcut");
    component.appSession.beginTurn()("reply");
    component.appSession.noteClosing("ctrl_c");
    const closed = capture.mock.calls.find(([name]) => name === "app_closed");
    expect(closed?.[1]).toMatchObject({
      turns_in_session: 1,
      how: "ctrl_c",
      last_actions: ["cmd:report", "onb:local_pick", "download:failed", "tab:models", "turn:reply"],
    });
  });

  it("puts the article from the install-page marker on app_installed, and nothing without one", async () => {
    const events: string[] = [];
    vi.spyOn(analytics, "buildRuntimeTelemetry").mockImplementation(() => clients(events, "c"));
    const installed = vi.spyOn(analytics, "captureAppInstalled").mockResolvedValue(undefined);
    vi.stubEnv("ATOMIC_AGENT_INSTALL_PAGE", "");
    const config = getConfig();
    config.analytics.enabled = true;

    createRuntimeObservability(config, {});
    expect(installed.mock.calls.at(-1)?.[2]).not.toHaveProperty("installPage");

    await writeFile(join(stateDir, "install-page"), "/blog/amazon-ergo/\n");
    createRuntimeObservability(config, {});
    expect(installed.mock.calls.at(-1)?.[2]).toMatchObject({ installPage: "/blog/amazon-ergo/" });
  });
});
