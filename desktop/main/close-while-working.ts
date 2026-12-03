/**
 * ATO-1699 (ATO-1688): closing the window does not stop work that is still
 * running.
 *
 * With Keep Running on, the app already outlives its window (ATO-598,
 * background-mode.ts) and a running turn finishes in the background. With it
 * off, on Windows and Linux, closing the last window was the quit: before-quit
 * cannot ask then (a Cancel would leave an app with no window), so a reply the
 * person had just watched start was cut off without a word, and so was a
 * scheduled task or a reply the agent was writing to Telegram or Discord.
 *
 * Now the close waits for them, as Claude Desktop and Slack keep working in the
 * tray after their window closes: the app stays in the tray / notification
 * area while the window's chats and the agent's background turns (the ones
 * quit-question.ts counts: running tasks, channel replies) finish, the icon
 * says how many are left, and the app quits by itself once the last one ends.
 * Background turns send main no frame when they end, so the wait asks the
 * agent again every few seconds. The icon's menu opens the window again (which
 * cancels the pending quit) or quits now (which asks, as any quit with work
 * running does).
 *
 * Nothing running, or no tray icon on this system (no way back to an app with
 * no window, ATO-598's rule): `begin` resolves false and the caller quits.
 *
 * Pure apart from the tray, the agent's answer and the timer handed in.
 */

import { quitsOnLastWindow, type BackgroundPrefs } from "./background-mode.js";

/** How often the wait asks the agent whether its background turns are done. */
export const CLOSE_WAIT_POLL_MS = 5_000;

/** What closing the last window does. */
export type LastWindowAction =
  /** The app stays (macOS, or Keep Running with its tray icon). */
  | "stay"
  /** The app quits, after waiting in the tray for whatever is still running (CloseWhileWorking.begin). */
  | "quit-when-done";

export interface LastWindowFacts {
  platform: NodeJS.Platform;
  prefs: BackgroundPrefs;
  /** Keep Running's own tray icon exists. */
  keepRunningTray: boolean;
}

export function lastWindowAction(f: LastWindowFacts): LastWindowAction {
  if (f.platform === "darwin") return "stay";
  if (!quitsOnLastWindow(f.platform, f.prefs) && f.keepRunningTray) return "stay";
  return "quit-when-done";
}

/** The icon's tooltip while the close waits: chats (the window's) and tasks (the agent's background turns). */
export function finishingTooltip(chats: number, tasks: number = 0): string {
  const c = Math.max(0, Math.floor(chats));
  const t = Math.max(0, Math.floor(tasks));
  const part = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const what = c && t ? `${part(c, "chat", "chats")} and ${part(t, "task", "tasks")}`
    : t ? part(t, "task", "tasks") : part(Math.max(1, c), "chat", "chats");
  return `Atomic Agent: finishing ${what}, then it quits`;
}

export interface FinishTray {
  setToolTip(text: string): void;
  destroy(): void;
}

export interface CloseWhileWorkingDeps {
  /** Makes the tray icon with "Open Atomic Agent" and "Quit" in its menu; null when none can be shown. */
  makeTray(): Promise<FinishTray | null>;
  /** Chats of the window whose turn is running now. */
  working(): number;
  /** The agent's turns this window does not stream (running tasks, channel replies); 0 when it cannot say. */
  background(): Promise<number>;
  /** The main window is open. */
  windowOpen(): boolean;
  quit(): void;
  /** A repeating timer; returns its stop. */
  every(fn: () => void, ms: number): () => void;
}

/**
 * The wait after the window closed. `begin` when the last window closes;
 * `turnsChanged` whenever a window turn ends; `cancel` when the window opens
 * again.
 */
export class CloseWhileWorking {
  private tray: FinishTray | null = null;
  private stopTimer: (() => void) | null = null;
  private waiting = false;

  constructor(private readonly deps: CloseWhileWorkingDeps) {}

  /** The app is waiting in the tray for work to finish. */
  active(): boolean {
    return this.waiting;
  }

  /** Starts the wait. Resolves false when nothing runs or no icon could be shown (the caller quits). */
  async begin(): Promise<boolean> {
    if (this.waiting) return true;
    this.waiting = true;
    const left = await this.left();
    if (!this.waiting) return true;   // the window came back meanwhile
    if (left.chats + left.tasks === 0) { this.waiting = false; return false; }
    const tray = await this.deps.makeTray().catch(() => null);
    if (!this.waiting) { tray?.destroy(); return true; }
    if (!tray) { this.waiting = false; return false; }
    this.tray = tray;
    tray.setToolTip(finishingTooltip(left.chats, left.tasks));
    this.stopTimer = this.deps.every(() => { void this.recheck(); }, CLOSE_WAIT_POLL_MS);
    return true;
  }

  /** A window turn ended: the tooltip follows, and the last piece of work's end quits. */
  turnsChanged(): void {
    if (this.waiting && this.tray) void this.recheck();
  }

  /** The window opened again, or the app quits another way: no icon, no timer, no pending quit. */
  cancel(): void {
    this.waiting = false;
    this.stopTimer?.();
    this.stopTimer = null;
    this.tray?.destroy();
    this.tray = null;
  }

  private async left(): Promise<{ chats: number; tasks: number }> {
    const tasks = await this.deps.background().catch(() => 0);
    return { chats: this.deps.working(), tasks: Number.isFinite(tasks) && tasks > 0 ? Math.floor(tasks) : 0 };
  }

  private async recheck(): Promise<void> {
    if (!this.waiting) return;
    if (this.deps.windowOpen()) { this.cancel(); return; }
    const left = await this.left();
    if (!this.waiting) return;   // cancelled, or another check already quit
    if (this.deps.windowOpen()) { this.cancel(); return; }
    if (left.chats + left.tasks > 0) { this.tray?.setToolTip(finishingTooltip(left.chats, left.tasks)); return; }
    this.cancel();
    this.deps.quit();
  }
}
