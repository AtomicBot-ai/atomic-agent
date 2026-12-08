import type { AnalyticsClient } from "./analytics-client.js";
import { RECENT_ACTIONS_LIMIT } from "./recent-actions.js";

/**
 * `app_closed` from the terminal (ATO-4755): the desktop's event name and
 * its `session_minutes` / `turns_in_session`, plus two properties both
 * surfaces send (the desktop lane adds the same names):
 *
 *  - `how`: `quit` (`/quit`, the menu's Quit, an exit the app asked for),
 *    `ctrl_c` (Ctrl+C twice), `window_closed` (SIGHUP: the terminal window
 *    closed), `signal` (SIGTERM or SIGINT from outside the app).
 *  - `last_actions`: the run's last actions, oldest first, at most 15
 *    words from `recent-actions.ts`.
 *
 * Counts, fixed words and allowlisted action words only.
 */
export const APP_CLOSED_HOW = ["quit", "ctrl_c", "window_closed", "signal"] as const;
export type AppClosedHow = (typeof APP_CLOSED_HOW)[number];

export const APP_CLOSED_EVENT = "app_closed";

export interface AppClosedContext {
  sessionMinutes: number;
  turnsInSession: number;
  how: AppClosedHow;
  lastActions: readonly string[];
}

/** The event's properties, or `null` when `how` is outside its list. */
export function appClosedProperties(
  context: AppClosedContext,
): Record<string, string | number | string[]> | null {
  if (!(APP_CLOSED_HOW as readonly string[]).includes(context.how)) return null;
  const minutes = Number.isFinite(context.sessionMinutes) ? Math.max(0, context.sessionMinutes) : 0;
  const turns = Number.isFinite(context.turnsInSession) ? Math.max(0, Math.trunc(context.turnsInSession)) : 0;
  return {
    session_minutes: Math.round(minutes * 10) / 10,
    turns_in_session: turns,
    how: context.how,
    last_actions: context.lastActions.slice(-RECENT_ACTIONS_LIMIT),
  };
}

/** Send `app_closed`. No-ops when analytics is disabled (`client` null). */
export function captureAppClosed(client: AnalyticsClient | null, context: AppClosedContext): void {
  if (!client) return;
  const properties = appClosedProperties(context);
  if (properties === null) return;
  client.capture(APP_CLOSED_EVENT, properties);
}
