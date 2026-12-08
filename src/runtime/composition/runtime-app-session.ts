import {
  captureAppClosed,
  createRecentActions,
  messageOutcomeWord,
  type AnalyticsClient,
  type AppClosedHow,
} from "../../analytics/index.js";

/**
 * One run of the app, for `app_closed` (ATO-4755): when it started, how
 * many of the person's TUI turns it ran, its last actions, and how the
 * host says it is ending. The TUI is the host that says so
 * (`runtime.reportAppClosing`), and the event is captured at that moment,
 * while the analytics client is still open; shutdown's flush then sends
 * it. A TUI turn still running at that moment counts as a turn and ends
 * the ring with `turn:cancelled`: the quit is what stops it. A host that
 * never says how it ends (serve, the sidecar, one-shot `run`) sends no
 * `app_closed`.
 */
export interface RuntimeAppSession {
  /** An allowlisted action word (`recent-actions.ts`); `null` is ignored. */
  noteAction(word: string | null): void;
  /**
   * A TUI turn began. The returned call settles it with its
   * `message_sent` outcome, or drops it uncounted with `null`; a settle
   * after `app_closed` went out, or a second one, does nothing.
   */
  beginTurn(): (outcome: string | undefined | null, errorCategory?: string) => void;
  /** How the app is ending; the first call wins and captures `app_closed`. */
  noteClosing(how: AppClosedHow): void;
  /**
   * Capture `app_closed` if the host said how it ends and it has not gone
   * out yet. Shutdown calls it before the flush, for a `how` whose capture
   * on the spot threw; otherwise it does nothing.
   */
  captureClosed(): void;
}

export function createRuntimeAppSession(
  getAnalytics: () => AnalyticsClient | null,
  now: () => number = Date.now,
): RuntimeAppSession {
  const startedAt = now();
  const recent = createRecentActions();
  let turns = 0;
  const inFlight = new Set<symbol>();
  let how: AppClosedHow | null = null;
  let sent = false;
  const captureClosed = (): void => {
    if (sent || how === null) return;
    // The quit stops whatever is still running: count it as stopped.
    const running = inFlight.size;
    try {
      captureAppClosed(getAnalytics(), {
        sessionMinutes: (now() - startedAt) / 60_000,
        turnsInSession: turns + running,
        how,
        lastActions: running > 0 ? [...recent.list(), "turn:cancelled"] : recent.list(),
      });
      sent = true;
    } catch {
      // Analytics never holds up the exit; shutdown tries once more.
    }
  };
  return {
    noteAction: (word) => recent.push(word),
    beginTurn() {
      const token = Symbol("turn");
      inFlight.add(token);
      return (outcome, errorCategory) => {
        if (!inFlight.delete(token) || sent || outcome === null) return;
        turns += 1;
        recent.push(messageOutcomeWord(outcome, errorCategory));
      };
    },
    noteClosing(next) {
      if (how !== null) return;
      how = next;
      captureClosed();
    },
    captureClosed,
  };
}
