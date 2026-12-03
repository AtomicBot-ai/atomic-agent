/**
 * ATO-1699 (ATO-1688): closing the window does not stop chats that are still
 * working.
 *
 * With Keep Running on, the app already outlives its window (ATO-598,
 * background-mode.ts) and a running turn finishes in the background. With it
 * off, on Windows and Linux, closing the last window was the quit: before-quit
 * cannot ask then (a Cancel would leave an app with no window), so a reply the
 * person had just watched start was cut off without a word.
 *
 * Now the close waits for them, as Claude Desktop and Slack keep working in the
 * tray after their window closes: the app stays in the tray / notification
 * area while the window's chats finish, the icon says how many are left, and
 * the app quits by itself once the last one ends. The icon's menu opens the
 * window again (which cancels the pending quit) or quits now (which asks, as
 * any quit with chats working does).
 *
 * With no tray icon on this system there is no way back to an app with no
 * window, so the close quits as before (ATO-598's rule): `begin` resolves
 * false and the caller quits.
 *
 * Pure apart from the tray handed in.
 */

import { quitsOnLastWindow, type BackgroundPrefs } from "./background-mode.js";

/** What closing the last window does. */
export type LastWindowAction =
  /** The app stays (macOS, or Keep Running with its tray icon). */
  | "stay"
  /** The app quits now (nothing is working, or there is no tray to come back through). */
  | "quit"
  /** The app stays in the tray until the window's working chats end, then quits. */
  | "finish-then-quit";

export interface LastWindowFacts {
  platform: NodeJS.Platform;
  prefs: BackgroundPrefs;
  /** Keep Running's own tray icon exists. */
  keepRunningTray: boolean;
  /** Chats whose turn is running now (main's liveTurns, counted by chat). */
  working: number;
}

export function lastWindowAction(f: LastWindowFacts): LastWindowAction {
  if (f.platform === "darwin") return "stay";
  if (!quitsOnLastWindow(f.platform, f.prefs) && f.keepRunningTray) return "stay";
  if (f.working > 0) return "finish-then-quit";
  return "quit";
}

/** The icon's tooltip while the close waits. */
export function finishingTooltip(working: number): string {
  const n = Math.max(1, Math.floor(working));
  return n === 1
    ? "Atomic Agent: finishing 1 chat, then it quits"
    : `Atomic Agent: finishing ${n} chats, then it quits`;
}

export interface FinishTray {
  setToolTip(text: string): void;
  destroy(): void;
}

export interface CloseWhileWorkingDeps {
  /** Makes the tray icon with "Open Atomic Agent" and "Quit" in its menu; null when none can be shown. */
  makeTray(): Promise<FinishTray | null>;
  /** Chats whose turn is running now. */
  working(): number;
  /** The main window is open. */
  windowOpen(): boolean;
  quit(): void;
}

/**
 * The wait after the window closed. `begin` when the last window closes with
 * chats working; `turnsChanged` whenever a turn ends; `cancel` when the window
 * opens again.
 */
export class CloseWhileWorking {
  private tray: FinishTray | null = null;
  private waiting = false;

  constructor(private readonly deps: CloseWhileWorkingDeps) {}

  /** The app is waiting in the tray for chats to finish. */
  active(): boolean {
    return this.waiting;
  }

  /** Starts the wait. Resolves false when no icon could be shown (the caller quits as before). */
  async begin(): Promise<boolean> {
    if (this.waiting) return true;
    this.waiting = true;
    const tray = await this.deps.makeTray().catch(() => null);
    if (!this.waiting) { tray?.destroy(); return true; }   // the window came back while the icon was made
    if (!tray) { this.waiting = false; return false; }
    this.tray = tray;
    this.turnsChanged();
    return true;
  }

  /** A turn ended (or started): the tooltip follows, and the last one's end quits. */
  turnsChanged(): void {
    if (!this.waiting) return;
    if (this.deps.windowOpen()) { this.cancel(); return; }
    const n = this.deps.working();
    if (n > 0) { this.tray?.setToolTip(finishingTooltip(n)); return; }
    this.cancel();
    this.deps.quit();
  }

  /** The window opened again, or the app quits another way: no icon, no pending quit. */
  cancel(): void {
    this.waiting = false;
    this.tray?.destroy();
    this.tray = null;
  }
}
