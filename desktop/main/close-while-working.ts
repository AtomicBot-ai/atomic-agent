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
 * Review round 1 (#2222): an agent that does not answer in time is not an
 * agent with nothing to do. A busy agent is exactly the one whose /health is
 * slow, so a missing answer is "unknown": the wait keeps the last count it
 * knew and goes on. It gives up on unknowns only when the agent process is
 * gone (CLOSE_WAIT_GONE_POLLS in a row: a stopped agent runs no task) or after
 * CLOSE_WAIT_SILENT_POLLS in a row from one that is up but never answers, so
 * a wedged agent cannot hold an invisible app forever. And a chat parked on an
 * approval card cannot finish with nobody to answer it: the icon says it waits
 * for the person, and the person is asked once (a notification that opens the
 * window), instead of "finishing" for good.
 *
 * Pure apart from the tray, the agent's answer and the timer handed in.
 */

import { quitsOnLastWindow, type BackgroundPrefs } from "./background-mode.js";

/** How often the wait asks the agent whether its background turns are done. */
export const CLOSE_WAIT_POLL_MS = 5_000;
/** Unanswered asks in a row, with the agent process gone, before the wait gives up (~15 s: a restart that is coming has come). */
export const CLOSE_WAIT_GONE_POLLS = 3;
/**
 * Unanswered asks in a row from an agent that is up, before the wait gives up
 * (10 min). Far past a /health stalled by a busy model (seconds), short enough
 * that a wedged agent does not keep an app nobody sees running all day.
 */
export const CLOSE_WAIT_SILENT_POLLS = 120;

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
    : t ? part(t, "task", "tasks") : c ? part(c, "chat", "chats") : "its background work";
  return `Atomic Agent: finishing ${what}, then it quits`;
}

/** The icon's tooltip while a chat waits on an approval card: it cannot finish until the person answers. */
export function waitingTooltip(chats: number): string {
  const n = Math.max(1, Math.floor(chats));
  return n === 1 ? "Atomic Agent: a chat is waiting for your answer" : `Atomic Agent: ${n} chats are waiting for your answer`;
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
  /** The agent's turns this window does not stream (running tasks, channel replies); null when it gave no answer. */
  background(): Promise<number | null>;
  /** The agent process is running (or starting again); false when it is gone, so its tasks are too. */
  agentAlive(): boolean;
  /** Chats of the window whose turn waits on the person's answer (an approval card). */
  waitingForYou(): number;
  /** Tells the person, once per stretch of waiting, that a chat needs their answer (a notification that opens the window). */
  askForAnswer(): void;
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
  /** The last background count the agent gave; kept while it does not answer. */
  private lastTasks = 0;
  /** Asks in a row the agent did not answer. */
  private unknown = 0;
  /** The person was told a chat waits for them, and it still does. */
  private asked = false;

  constructor(private readonly deps: CloseWhileWorkingDeps) {}

  /** The app is waiting in the tray for work to finish. */
  active(): boolean {
    return this.waiting;
  }

  /** Starts the wait. Resolves false when nothing runs or no icon could be shown (the caller quits). */
  async begin(): Promise<boolean> {
    if (this.waiting) return true;
    this.waiting = true;
    this.lastTasks = 0;
    this.unknown = 0;
    this.asked = false;
    const left = await this.left();
    if (!this.waiting) return true;   // the window came back meanwhile
    // Known to be idle, or no answer from an agent that is not running at all: nothing to wait for.
    if (left.chats === 0 && (left.tasks === 0 || (left.tasks === null && !this.deps.agentAlive()))) { this.waiting = false; return false; }
    const tray = await this.deps.makeTray().catch(() => null);
    if (!this.waiting) { tray?.destroy(); return true; }
    if (!tray) { this.waiting = false; return false; }
    this.tray = tray;
    this.note(left.tasks);
    this.show(left.chats);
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

  private async left(): Promise<{ chats: number; tasks: number | null }> {
    const tasks = await this.deps.background().catch(() => null);
    return { chats: this.deps.working(), tasks: typeof tasks === "number" && Number.isFinite(tasks) ? Math.max(0, Math.floor(tasks)) : null };
  }

  /** Folds one answer (or its absence) into the count the wait goes by. */
  private note(tasks: number | null): void {
    if (tasks === null) { this.unknown += 1; return; }
    this.unknown = 0;
    this.lastTasks = tasks;
  }

  /** The tooltip, and the one ask when a chat waits on the person. */
  private show(chats: number): void {
    const waiting = Math.max(0, Math.floor(this.deps.waitingForYou()));
    if (waiting > 0) {
      this.tray?.setToolTip(waitingTooltip(waiting));
      if (!this.asked) { this.asked = true; this.deps.askForAnswer(); }
      return;
    }
    this.asked = false;
    this.tray?.setToolTip(finishingTooltip(chats, this.lastTasks));
  }

  private async recheck(): Promise<void> {
    if (!this.waiting) return;
    if (this.deps.windowOpen()) { this.cancel(); return; }
    const left = await this.left();
    if (!this.waiting) return;   // cancelled, or another check already quit
    if (this.deps.windowOpen()) { this.cancel(); return; }
    this.note(left.tasks);
    if (left.chats === 0) {
      const idle = left.tasks === 0;
      const givenUp = left.tasks === null
        && ((!this.deps.agentAlive() && this.unknown >= CLOSE_WAIT_GONE_POLLS) || this.unknown >= CLOSE_WAIT_SILENT_POLLS);
      if (idle || givenUp) { this.cancel(); this.deps.quit(); return; }
    }
    this.show(left.chats);
  }
}
