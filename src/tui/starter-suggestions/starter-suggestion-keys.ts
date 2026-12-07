import type { Key } from "ink";
import type { TuiAction } from "../tui-action.js";
import type { TuiState } from "../tui-state.js";

/**
 * Whether the empty chat's suggestion list may take arrow keys: the chat
 * is empty and on screen, the composer is focused and empty, nothing
 * else (palette, picker, approval, menu, history walk) owns the arrows,
 * and the loaded suggestions are for this session's folder.
 */
export function starterSuggestionsActive(state: TuiState): boolean {
  const view = state.starterSuggestions;
  return (
    view !== undefined &&
    view !== null &&
    view.items.length > 0 &&
    view.dir === state.session.workingDir &&
    state.messages.length === 0 &&
    state.status !== "running" &&
    state.updateBanner?.required !== "broken" &&
    state.uiMode === "chat" &&
    state.chatFocus === "editor" &&
    state.inputValue.length === 0 &&
    state.inputHistoryCursor === null &&
    !state.slashPaletteOpen &&
    !state.pendingApproval &&
    !state.menuOpen &&
    !state.contextPanelOpen &&
    !state.sessionPickerOpen &&
    !state.rewindPicker &&
    !state.themePickerOpen
  );
}

/**
 * The action a key means for the suggestion list, or `null` when the key
 * is not the list's. ↓ enters the list from the composer (an empty
 * composer's ↓ has nothing else to do), ↑ walks back and leaves it from
 * the top row, so ↑ from the composer still recalls history. Once a row
 * is highlighted: Enter or its number fills the composer, Esc leaves.
 * Digits only count inside the list, so typing "1" as a message is never
 * stolen.
 */
export function starterSuggestionKeyAction(
  state: TuiState,
  input: string,
  key: Key,
): TuiAction | null {
  if (!starterSuggestionsActive(state)) return null;
  if (key.ctrl || key.meta || key.shift) return null;
  const cursor = state.starterSuggestionCursor ?? null;
  if (key.downArrow) return { type: "starter_suggestion_moved", delta: 1 };
  if (cursor === null) return null;
  if (key.upArrow) return { type: "starter_suggestion_moved", delta: -1 };
  if (key.return) return { type: "starter_suggestion_picked" };
  if (key.escape) return { type: "starter_suggestion_cleared" };
  const count = state.starterSuggestions?.items.length ?? 0;
  if (/^[1-9]$/.test(input) && Number(input) <= count) {
    return { type: "starter_suggestion_picked", index: Number(input) - 1 };
  }
  return null;
}
