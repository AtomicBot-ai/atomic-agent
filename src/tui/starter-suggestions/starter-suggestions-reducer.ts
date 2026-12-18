import type { TuiState } from "../tui-state.js";
import type { StarterSuggestionsAction } from "./starter-suggestions-actions.js";

function isStarterSuggestionsAction(
  action: { type: string },
): action is StarterSuggestionsAction {
  return action.type.startsWith("starter_suggestion");
}

/**
 * Next highlight for a move. `null` is "the composer": ↓ from there lands
 * on the first row, ↑ from the first row goes back to it, and the list
 * never wraps (a wrap would hide the way back to typing).
 */
export function moveStarterCursor(
  cursor: number | null,
  delta: 1 | -1,
  length: number,
): number | null {
  if (length === 0) return null;
  if (cursor === null) return delta === 1 ? 0 : null;
  const next = cursor + delta;
  if (next < 0) return null;
  return Math.min(next, length - 1);
}

/**
 * Slice reducer for the empty chat's starter suggestions (ATO-4566).
 * Returns `null` for actions it does not own. Picking fills the composer
 * the way Tab takes the next-step suggestion: the text lands in the
 * buffer and the operator presses Enter to send it.
 */
export function reduceStarterSuggestionsAction(
  state: TuiState,
  action: { type: string },
): TuiState | null {
  if (!isStarterSuggestionsAction(action)) return null;
  const items = state.starterSuggestions?.items ?? [];
  const cursor = state.starterSuggestionCursor ?? null;
  switch (action.type) {
    case "starter_suggestions_loaded":
      return { ...state, starterSuggestions: action.view, starterSuggestionCursor: null };
    case "starter_suggestion_moved": {
      const next = moveStarterCursor(cursor, action.delta, items.length);
      return next === cursor ? state : { ...state, starterSuggestionCursor: next };
    }
    case "starter_suggestion_picked": {
      const item = items[action.index ?? cursor ?? -1];
      if (!item || state.inputValue.length > 0) {
        return cursor === null ? state : { ...state, starterSuggestionCursor: null };
      }
      return {
        ...state,
        inputValue: item.prompt,
        inputHistoryCursor: null,
        nextStepSuggestion: null,
        starterSuggestionCursor: null,
        chatFocus: "editor",
      };
    }
    case "starter_suggestion_cleared":
      return cursor === null ? state : { ...state, starterSuggestionCursor: null };
  }
}
