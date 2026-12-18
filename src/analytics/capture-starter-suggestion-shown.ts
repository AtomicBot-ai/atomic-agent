import type { AnalyticsClient } from "./analytics-client.js";

/**
 * Not the desktop's `suggestion_shown`: that one counts the next-step
 * suggestion (ATO-1096), this one the empty chat's starter suggestions.
 */
export const STARTER_SUGGESTION_SHOWN_EVENT = "starter_suggestion_shown";

/**
 * Emit `starter_suggestion_shown` when the TUI's empty chat draws its starter
 * suggestions (ATO-4566). No properties: never the
 * folder, a file name or a suggestion's text. No-op when analytics is off.
 */
export function captureStarterSuggestionShown(client: AnalyticsClient | null): void {
  if (!client) return;
  client.capture(STARTER_SUGGESTION_SHOWN_EVENT, {});
}
