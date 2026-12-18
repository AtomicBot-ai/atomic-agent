import type { StarterSuggestion } from "../../starter-suggestions/index.js";

/** The three first tasks the empty chat offers for one folder (ATO-4566). */
export interface StarterSuggestionsView {
  /** The working folder they were built for; a stale view is never shown. */
  dir: string;
  /** Last path segment, for "Try in Downloads". */
  folderName: string;
  /** False when every row is the generic fallback. */
  specific: boolean;
  items: readonly StarterSuggestion[];
}

export type StarterSuggestionsAction =
  | { type: "starter_suggestions_loaded"; view: StarterSuggestionsView }
  /** ↓ enters the list and walks it; ↑ walks back and leaves it from the top. */
  | { type: "starter_suggestion_moved"; delta: 1 | -1 }
  /** Enter on the highlighted row, or its number: fill the composer. */
  | { type: "starter_suggestion_picked"; index?: number }
  /** Esc: leave the list, nothing filled. */
  | { type: "starter_suggestion_cleared" };
