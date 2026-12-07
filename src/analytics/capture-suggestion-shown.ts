import type { AnalyticsClient } from "./analytics-client.js";

/**
 * Same name as the desktop's event (desktop/ANALYTICS.md), so a dashboard
 * can union both surfaces and split them by the `surface` the client
 * stamps on every event.
 */
export const SUGGESTION_SHOWN_EVENT = "suggestion_shown";

/**
 * Emit `suggestion_shown` when the TUI's empty chat draws its starter
 * suggestions (ATO-4566). No properties, like the desktop's: never the
 * folder, a file name or a suggestion's text. No-op when analytics is off.
 */
export function captureSuggestionShown(client: AnalyticsClient | null): void {
  if (!client) return;
  client.capture(SUGGESTION_SHOWN_EVENT, {});
}
