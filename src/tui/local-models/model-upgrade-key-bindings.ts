import type { Key } from "ink";
import type { AppKeyContext } from "../app-key-bindings.js";
import type { TuiState } from "../tui-state.js";
import { MODEL_UPGRADE_CHORDS, type ModelUpgradeAnswer } from "./model-upgrade-prompt.js";

type ModelUpgradeKeyContext = Pick<AppKeyContext, "state" | "dispatch" | "callbacks">;

/**
 * The line shows (and answers keys) only on the chat screen with nothing
 * else asking: no turn running, no approval or startup question, no menu,
 * picker or palette open. Those win.
 */
export function modelUpgradePromptVisible(state: TuiState): boolean {
  if (!state.modelUpgradePrompt) return false;
  if (state.uiMode !== "chat" || state.status !== "idle") return false;
  if (state.pendingApproval || state.projectTrustPrompt || state.appendLocalPrompt || state.updatePrompt) return false;
  if (state.menuOpen || state.codingModeMenu || state.slashPaletteOpen) return false;
  if (state.sessionPickerOpen || state.rewindPicker || state.themePickerOpen) return false;
  return true;
}

/**
 * Resolve a keystroke against the line (ATO-4567). Only ctrl chords
 * answer, so a typed "y" stays text; Esc means "later" only with an empty
 * composer (otherwise Esc clears the draft as usual). Consulted by the app
 * key handler (to act) and the composer's `claimKey` guard (to stand down).
 */
export function modelUpgradeHotkey(state: TuiState, input: string, key: Key): ModelUpgradeAnswer | null {
  const prompt = state.modelUpgradePrompt;
  if (!prompt || !modelUpgradePromptVisible(state)) return null;
  if (key.escape) return state.inputValue.length === 0 ? "later" : null;
  if (!key.ctrl || key.meta) return null;
  const lower = input.toLowerCase();
  if (lower === MODEL_UPGRADE_CHORDS.yes) return "yes";
  if (lower === MODEL_UPGRADE_CHORDS.never && prompt.phase === "ask") return "never";
  return null;
}

/** Act on the line's keys; other input passes through. */
export function handleModelUpgradeKey(input: string, key: Key, ctx: ModelUpgradeKeyContext): boolean {
  const answer = modelUpgradeHotkey(ctx.state, input, key);
  if (answer === null) return false;
  ctx.callbacks.onModelUpgradeAnswered?.(answer);
  ctx.dispatch({ type: "model_upgrade_prompt_set", prompt: null });
  return true;
}
