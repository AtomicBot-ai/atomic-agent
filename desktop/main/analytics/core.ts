/**
 * The desktop's analytics client: the live gate on `analytics.enabled`, the
 * shared install id, the global properties, the renderer's channel (with the
 * `ui_action` cap) and the PostHog transport behind them.
 *
 * Every entry point is safe to call before init() and never throws: a
 * failure in here must never become a failure of the app.
 */

import { join } from "node:path";

import { app } from "electron";

import { validateEvent, type Props } from "./validate.js";
import { LastActions } from "./last-actions.js";
import { daysSince, DesktopFlagsStore, readSupportId, resolveInstallId, seedDesktopFlags, sharedIdPath } from "./identity.js";
import {
  analyticsEnabledFor, analyticsOffByEnv, desktopVersion, explicitAnalyticsEnabled, inheritedOptOut, installChannelFor, isTestRun,
  readConfigFile, runModeIn, setAgentGate, teamRunIn,
} from "./environment.js";
import { writeAnalyticsSwitch } from "./opt-out.js";
import { PostHogTransport, type QueuedEvent } from "./transport.js";
import { desktopOffline, onDesktopOfflineChange } from "../offline-state.js";

const UI_ACTION_CAP = 200;
/** The quit drains at most this many batches (of 100) inside its 2 s. */
const QUIT_BATCHES = 5;

export { isTestRun };

interface State {
  stateDir: string;
  tuiStateDir: string;
  testRun: boolean;
  enabled: boolean;
  /** The terminal agent's config said analytics.enabled false and the desktop's says nothing. */
  inheritedOff: boolean;
  /** The terminal agent's config opted out: its analytics.json id is not adopted. */
  tuiOptedOut: boolean;
  installId: string | null;
  flags: DesktopFlagsStore | null;
  runMode: "local" | "cloud" | "fusion" | null;
  uiActions: number;
}

const S: State = {
  stateDir: "",
  tuiStateDir: "",
  testRun: true,
  enabled: false,
  inheritedOff: false,
  tuiOptedOut: false,
  installId: null,
  flags: null,
  runMode: null,
  uiActions: 0,
};

const enabledListeners: Array<(on: boolean) => void> = [];

/* ATO-4757: the last actions for app_closed, fed only below, after validation. */
const lastActions = new LastActions();

/** The last actions recorded this app session (oldest first); empty while analytics is off. */
export function lastActionsSnapshot(): string[] {
  return S.enabled ? lastActions.snapshot() : [];
}

const TEAM_RUN = teamRunIn();
const transport = new PostHogTransport({
  // ATO-1085: offline mode (offline-state.ts) stops sending like the switch does.
  canSend: () => S.enabled && !S.testRun && !desktopOffline(),
  distinctId: () => installId(),
  // ATO-1247: read once; a marker file made while the app runs counts from the next launch.
  team: () => TEAM_RUN,
  echo: process.env.ATOMIC_DESKTOP_ANALYTICS_LOG === "1"
    ? (e: QueuedEvent) => process.stderr.write(`[analytics] ${e.event} ${JSON.stringify(e.properties)}\n`)
    : undefined,
});

/** Read both config files and set the gate from them (init, and after every analytics.enabled write). */
function readGate(): boolean {
  const cfg = readConfigFile(S.stateDir);
  const tuiCfg = readConfigFile(S.tuiStateDir);
  S.inheritedOff = inheritedOptOut(cfg, tuiCfg);
  S.tuiOptedOut = explicitAnalyticsEnabled(tuiCfg) === false;
  // DO_NOT_TRACK=1 or ATOMIC_AGENT_ANALYTICS=off in the environment wins
  // over both files (ATO-1189, ATO-760).
  if (analyticsOffByEnv()) return false;
  return analyticsEnabledFor(cfg, tuiCfg);
}

/**
 * Call once, at module level in main.ts, BEFORE the agent is spawned: the
 * install id is resolved here, so the agent's first run finds the shared
 * file already written and adopts the same id.
 */
export function initAnalytics(opts: { stateDir: string; tuiStateDir: string; freshState: boolean; testRun?: boolean }): void {
  try {
    S.stateDir = opts.stateDir;
    S.tuiStateDir = opts.tuiStateDir;
    S.testRun = opts.testRun ?? isTestRun();
    setAgentGate(() => ({ testRun: S.testRun, inheritedOff: S.inheritedOff }));
    S.enabled = readGate();
    S.flags = new DesktopFlagsStore(join(opts.stateDir, "desktop-analytics.json"), () => !S.testRun);
    seedDesktopFlags(S.flags, opts.freshState);
    if (S.enabled) {
      S.runMode = runModeIn(readConfigFile(opts.stateDir));
      installId();
    }
    transport.start();
  } catch {
    S.enabled = false;
  }
}

/**
 * Where an install id is adopted from, in order (the shared file is read
 * before all of them): the terminal agent's analytics.json, unless its
 * config opted out, then the desktop state dir's.
 */
export function installIdSources(tuiStateDir: string, stateDir: string, tuiOptedOut: boolean): string[] {
  return [...(tuiOptedOut ? [] : [join(tuiStateDir, "analytics.json")]), join(stateDir, "analytics.json")];
}

/** The shared install id. Null while analytics is off (nothing needs one). */
export function installId(): string | null {
  if (S.installId) return S.installId;
  if (!S.enabled || !S.stateDir) return null;
  try {
    S.installId = resolveInstallId({
      sharedPath: sharedIdPath(),
      localFiles: installIdSources(S.tuiStateDir, S.stateDir, S.tuiOptedOut),
      // Tests and dev runs never write to the real home.
      allowWrite: !S.testRun,
    }).id;
  } catch {
    S.installId = null;
  }
  return S.installId;
}

/**
 * ATO-1466: the support id (Settings › Diagnostics, Help › Report an Issue…).
 * With analytics on it is the install id itself; with it off, whatever id is
 * already on disk, read only. Null before `initAnalytics` or on a machine
 * that never had one.
 */
export function supportId(): string | null {
  const live = installId();
  if (live) return live;
  if (!S.stateDir) return null;
  try {
    return readSupportId(sharedIdPath(), installIdSources(S.tuiStateDir, S.stateDir, S.tuiOptedOut));
  } catch {
    return null;
  }
}

/** The desktop state dir analytics was set up with; empty before `initAnalytics`. */
export function analyticsStateDir(): string {
  return S.stateDir;
}

export function analyticsEnabled(): boolean {
  return S.enabled;
}

/** Analytics on, not a test run, and not offline (ATO-1085): Sentry and the flag reads follow it too. */
export function sendingAllowed(): boolean {
  return S.enabled && !S.testRun && !desktopOffline();
}

// ATO-1085: what was queued before offline mode went on never leaves later.
onDesktopOfflineChange((on) => {
  if (on) transport.clear();
});

export function flagsStore(): DesktopFlagsStore | null {
  return S.flags;
}

/** Subscribe to the live switch (the crash reporter's upload follows it). */
export function onAnalyticsEnabledChange(cb: (on: boolean) => void): void {
  enabledListeners.push(cb);
}

function setEnabled(on: boolean): void {
  if (S.enabled === on) return;
  S.enabled = on;
  if (!on) { transport.clear(); lastActions.clear(); }
  else refreshRunMode();   // not read while it was off
  for (const cb of enabledListeners) {
    try {
      cb(on);
    } catch {
      /* a listener's failure is not the switch's */
    }
  }
}

/* ATO-252: an x64 build on a Windows on ARM PC (or a Mac under Rosetta)
   runs translated and its `arch` says x64. This says the hardware is ARM,
   so the people still on the x64 build of an ARM machine can be counted.
   Read once: it cannot change while the app runs. `app` is absent where
   this module runs in plain Node (the unit tests), which reads as false. */
let arm64Translation: boolean | null = null;
function runningUnderArm64Translation(): boolean {
  if (arm64Translation === null) {
    try {
      arm64Translation = app?.runningUnderARM64Translation === true;
    } catch {
      arm64Translation = false;
    }
  }
  return arm64Translation;
}

export function globalProps(): Props {
  return {
    surface: "desktop",
    platform: process.platform,
    arch: process.arch,
    arm64_translation: runningUnderArm64Translation(),
    desktop_version: desktopVersion(),
    install_channel: installChannelFor(process.platform, process.env),
    ...(S.runMode ? { run_mode: S.runMode } : {}),
  };
}

export function currentRunMode(): "local" | "cloud" | "fusion" | null {
  return S.runMode;
}

/** Re-read the run mode from the config file (after a switch, at launch). No read while analytics is off. */
export function refreshRunMode(): "local" | "cloud" | "fusion" | null {
  if (!S.enabled) return S.runMode;
  try {
    S.runMode = runModeIn(readConfigFile(S.stateDir));
  } catch {
    /* keep the last one */
  }
  return S.runMode;
}

/** Main-process events. Validated like the renderer's; global props win over the caller's. */
export function track(event: string, props: Props = {}): void {
  try {
    if (!S.enabled) return;
    const v = validateEvent(event, props, "main");
    if (!v) return;
    lastActions.note(v.event, v.props);
    transport.enqueue(v.event, { ...v.props, ...globalProps() });
  } catch {
    /* never */
  }
}

/** `analytics:track` from the renderer: UI-owned events only, `ui_action` capped per app session. */
export function trackFromRenderer(payload: unknown): void {
  try {
    if (!S.enabled || !payload || typeof payload !== "object") return;
    const { event, props } = payload as { event?: unknown; props?: unknown };
    const v = validateEvent(event, props, "ui");
    if (!v) return;
    if (v.event === "ui_action") {
      // An action the renderer could not name is noise, not usage: dropped, and not counted.
      if (typeof v.props.action !== "string" || v.props.action === "other") return;
      // ATO-4757: past the cap the event is not sent, but it still counts as the latest thing done.
      lastActions.note(v.event, v.props);
      if (S.uiActions >= UI_ACTION_CAP) return;
      S.uiActions += 1;
    } else {
      lastActions.note(v.event, v.props);
    }
    transport.enqueue(v.event, { ...v.props, ...globalProps() });
  } catch {
    /* never */
  }
}

/** Send what is queued; the whole thing (an in-flight batch included) resolves within `timeoutMs`. */
export function flushAnalytics(timeoutMs = 2_000, maxBatches = 1): Promise<void> {
  try {
    return transport.flush(timeoutMs, maxBatches).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/**
 * Any config write from the window (`cli:configSet` / `cli:configUnset`).
 * For `analytics.enabled` (opt-out.ts): the write first; only after it
 * succeeded, `analytics_disabled` + a bounded flush when going off, then the
 * live switch follows the files. Every other key is just the write.
 */
export function analyticsConfigWrite<T>(key: string, value: string | null, via: unknown, write: () => Promise<T>): Promise<T> {
  return writeAnalyticsSwitch(key, value, via, write, {
    enabledNow: () => S.enabled,
    enabledInFiles: () => readGate(),
    announceDisabled: (v) => {
      const days = daysSince(S.flags?.get().installedAt ?? null);
      track("analytics_disabled", { via: v, ...(days !== undefined ? { days_since_install: days } : {}) });
    },
    flush: () => flushAnalytics(2_000),
    setEnabled,
  });
}

/** Stop the timer and drain what is left (up to 5 batches), bounded — for the quit path. */
export async function shutdownAnalytics(timeoutMs = 2_000): Promise<void> {
  transport.stop();
  await flushAnalytics(timeoutMs, QUIT_BATCHES);
}
