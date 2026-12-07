/**
 * Launch, health and quit: `app_opened`, `app_ready`, `agent_start_failed`,
 * `agent_restarted`, `window_crashed`, `app_closed`.
 *
 * `prev_session_crashed` comes from desktop-analytics.json's `sessionOpen`
 * marker: set at launch, cleared on a clean quit — still set at the next
 * launch means the last session never reached its quit (crash, Force Quit,
 * power loss). The agent client's orphan reap is the same fact seen from
 * the agent's side and also counts when it lands before `app_opened`.
 *
 * ATO-4757: every `app_opened` gets one `app_closed`, with `how` and the last
 * actions. On macOS closing the last window does not quit the app, so that
 * close sends it (`window_closed`); a window opened again (`app_opened`
 * reopen) arms the next one, whose minutes and turns count from the reopen.
 * A Quit with no reopen in between sends nothing more. The clean-quit marker
 * is cleared only by the quit itself.
 */

import type { AppClosedHow, RestartTrigger } from "./catalog-values.js";
import { prevSessionEnd } from "./classify.js";
import { analyticsEnabled, flagsStore, flushAnalytics, lastActionsSnapshot, refreshRunMode, shutdownAnalytics, track } from "./core.js";

/** Process start, as near as Node can tell. */
const PROCESS_START = Date.now() - Math.round(process.uptime() * 1000);

const L = {
  prevCrashed: false,
  /** ATO-1030: how the last session ended when it did not quit cleanly. */
  prevTrouble: null as "crashed" | "os_shutdown" | null,
  trouble: null as "crashed" | "os_shutdown" | null,
  orphanReaped: false,
  openedSent: false,
  windowAt: null as number | null,
  agentAt: null as number | null,
  agentFailed: false,
  backendUp: null as boolean | null,
  readySent: false,
  turns: 0,
  lastAgentStart: null as number | null,
  restartTrigger: null as RestartTrigger | null,
  connectedOnce: false,
  closedSent: false,
  /** ATO-4757: where the stretch the next app_closed describes began: the process start, or the last reopen after a sent app_closed. */
  stretchStart: PROCESS_START,
  markerCleared: false,
};

/** Before the first window: read last session's marker, set this one's. */
export function beginSession(): void {
  try {
    const store = flagsStore();
    if (!store) return;
    L.prevCrashed = store.get().sessionOpen === true;
    L.prevTrouble = L.prevCrashed ? store.get().sessionTrouble : null;
    store.set({ sessionOpen: true, sessionTrouble: null });
  } catch {
    /* never */
  }
}

/**
 * ATO-1030: something this session saw that explains an unclean end: a crashed
 * process, or the OS logging off or shutting down. An OS shutdown is the last
 * word; a crash after it is part of it.
 */
export function noteSessionTrouble(kind: "crashed" | "os_shutdown"): void {
  try {
    if (L.trouble === "os_shutdown" || L.trouble === kind) return;
    L.trouble = kind;
    flagsStore()?.set({ sessionTrouble: kind });
  } catch {
    /* never */
  }
}

export function noteOrphanReaped(): void {
  L.orphanReaped = true;
}

/**
 * `inApplications` (ATO-370): whether the mac app runs from /Applications,
 * the only place it can update itself from. Left out off macOS (null).
 */
export function appOpened(kind: "cold" | "reopen", freshState: boolean, inApplications: boolean | null = null): void {
  if (kind === "cold") {
    if (L.openedSent) return;
    L.openedSent = true;
  } else if (L.closedSent && !L.markerCleared) {
    // ATO-4757: macOS, back after the last window's close: a new stretch, with its own app_closed.
    L.closedSent = false;
    L.stretchStart = Date.now();
    L.turns = 0;
  }
  refreshRunMode();
  track("app_opened", {
    launch_kind: kind,
    fresh_state: freshState,
    prev_session_crashed: kind === "cold" && (L.prevCrashed || L.orphanReaped),
    ...(kind === "cold" ? { prev_session_end: prevSessionEnd(L.prevCrashed || L.orphanReaped, L.prevTrouble) } : {}),
    ...(inApplications === null ? {} : { in_applications: inApplications }),
  });
}

export function windowShown(): void {
  if (L.windowAt === null) L.windowAt = Date.now();
  maybeReady();
}

/** How the launch-time local backend check ended: true = a model server is up (or none was needed). */
export function launchBackendSettled(up: boolean): void {
  if (L.backendUp === null) L.backendUp = up;
  maybeReady();
}

function maybeReady(): void {
  if (L.readySent || L.windowAt === null || L.backendUp === null) return;
  if (L.agentAt === null && !L.agentFailed) return;
  L.readySent = true;
  refreshRunMode();   // app_ready carries the mode the launch settled in
  track("app_ready", {
    ms_to_window: L.windowAt - PROCESS_START,
    ms_to_agent: L.agentAt === null ? null : L.agentAt - PROCESS_START,
    backend_up_at_launch: L.backendUp,
  });
}

/** `agent:restart` (manual, or setup finishing), a switch's restart, an automatic one after a crash (ATO-767), a workspace change or an import (ATO-274), said just before the start. */
export function agentRestarting(trigger: RestartTrigger): void {
  L.restartTrigger = trigger;
}

/** Every AgentClient status: the restart's trigger, the first connect, a missing binary. */
export function agentStatus(status: { state?: string }): void {
  try {
    const now = Date.now();
    if (status.state === "starting") {
      L.lastAgentStart = now;
      if (L.restartTrigger) {
        track("agent_restarted", { trigger: L.restartTrigger });
        L.restartTrigger = null;
      }
    } else if (status.state === "connected" && !L.connectedOnce) {
      L.connectedOnce = true;
      L.agentAt = now;
      maybeReady();
    } else if (status.state === "missing-binary") {
      agentStartFailed({ reason: "missing_binary" });
    }
  } catch {
    /* never */
  }
}

/** AgentClient's `start-failed`: the child exited while starting, or never answered /health. */
export function agentStartFailed(detail: { reason?: string; exitCode?: number | null; signal?: string | null }): void {
  try {
    track("agent_start_failed", {
      reason: detail.reason ?? "other",
      exit_code: detail.exitCode ?? null,
      signal: detail.signal ?? null,
      ms: L.lastAgentStart === null ? 0 : Date.now() - L.lastAgentStart,
    });
    if (!L.connectedOnce) {
      L.agentFailed = true;
      maybeReady();
    }
  } catch {
    /* never */
  }
}

export function turnEnded(): void {
  L.turns += 1;
}

export function windowCrashed(kind: "gone" | "unresponsive", reason: string | null, exitCode: number | null): void {
  track("window_crashed", { kind, reason, exit_code: exitCode });
}

/**
 * What ended the session, from what main.ts saw at the quit (ATO-4757): an
 * update's install first, then the OS ending, then a quit the last window's
 * close started; anything else is the app's own Quit.
 */
export function quitHow(f: { installing: boolean; osEnding: boolean; lastWindow: boolean }): AppClosedHow {
  if (f.installing) return "update";
  if (f.osEnding) return "os_shutdown";
  if (f.lastWindow) return "window_closed";
  return "quit";
}

/**
 * ATO-4757: whether the last window's close sends `app_closed` itself: macOS
 * only (elsewhere the app quits with it, or waits in the tray), and not while
 * the OS is ending or an update's install is under way (their quit follows and
 * says os_shutdown / update). A failed or stalled install is not under way.
 */
export function macCloseSends(f: { platform: string; osEnding: boolean; installUnderway: boolean }): boolean {
  return f.platform === "darwin" && !f.osEnding && !f.installUnderway;
}

/** `app_closed`, at most once per stretch; spent only when it was handed over (analytics on). */
function sendClosed(how: AppClosedHow): void {
  if (L.closedSent || !analyticsEnabled()) return;
  L.closedSent = true;
  track("app_closed", {
    session_minutes: (Date.now() - L.stretchStart) / 60_000,
    turns_in_session: L.turns,
    how,
    last_actions: lastActionsSnapshot(),
  });
}

/** The quit: `app_closed` (unless the last window's close sent it), the clean-quit marker, and a bounded last flush. */
export async function appClosing(how: AppClosedHow = "quit", timeoutMs = 2_000): Promise<void> {
  try {
    sendClosed(how);
    if (!L.markerCleared) {
      L.markerCleared = true;
      flagsStore()?.set({ sessionOpen: false });
    }
    await shutdownAnalytics(timeoutMs);
  } catch {
    /* quitting wins */
  }
}

/**
 * ATO-4757, macOS: the last window closed and the app keeps running.
 * `app_closed` with `window_closed` once, then a bounded flush; the timer keeps
 * running and the clean-quit marker stays set (the app has not quit). A window
 * opened again later (appOpened "reopen") arms the next app_closed.
 */
export async function lastWindowClosedKeptRunning(timeoutMs = 2_000): Promise<void> {
  try {
    if (L.closedSent) return;
    sendClosed("window_closed");
    await flushAnalytics(timeoutMs, 5);
  } catch {
    /* never */
  }
}
