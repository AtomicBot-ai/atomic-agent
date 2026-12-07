import {
  captureAppClosed,
  createRecentActions,
  messageOutcomeWord,
  type AnalyticsClient,
  type AppClosedHow,
} from "../../analytics/index.js";

/**
 * One run of the app, for `app_closed` (ATO-4755): when it started, how
 * many person's turns it sent (`message_sent`), its last actions, and how
 * the host says it is ending. The TUI is the host that says so
 * (`runtime.reportAppClosing`); the event is sent once, from shutdown,
 * after stopped turns had their chance to settle and before analytics is
 * flushed, so it rides the same bounded flush. A host that never says how
 * it ends (serve, the sidecar, one-shot `run`) sends no `app_closed`.
 */
export interface RuntimeAppSession {
  /** An allowlisted action word (`recent-actions.ts`); `null` is ignored. */
  noteAction(word: string | null): void;
  /** A `message_sent` went out with `outcome`. */
  noteMessageSent(outcome: string | undefined): void;
  /** How the app is ending; the first call wins. */
  noteClosing(how: AppClosedHow): void;
  /** Send `app_closed`, at most once, and only after `noteClosing`. */
  captureClosed(): void;
}

export function createRuntimeAppSession(
  getAnalytics: () => AnalyticsClient | null,
  now: () => number = Date.now,
): RuntimeAppSession {
  const startedAt = now();
  const recent = createRecentActions();
  let turns = 0;
  let how: AppClosedHow | null = null;
  let sent = false;
  return {
    noteAction: (word) => recent.push(word),
    noteMessageSent(outcome) {
      turns += 1;
      recent.push(messageOutcomeWord(outcome));
    },
    noteClosing(next) {
      how ??= next;
    },
    captureClosed() {
      if (sent || how === null) return;
      sent = true;
      try {
        captureAppClosed(getAnalytics(), {
          sessionMinutes: (now() - startedAt) / 60_000,
          turnsInSession: turns,
          how,
          lastActions: recent.list(),
        });
      } catch {
        // Analytics never holds up the exit.
      }
    },
  };
}
