import type { Key } from "ink";
import type { AppKeyContext } from "../app-key-bindings.js";
import type { TuiState } from "../tui-state.js";
import { modelUpgradePromptVisible } from "../local-models/model-upgrade-key-bindings.js";
import type { PostReplyOfferAnswer } from "./post-reply-offer-state.js";

type PostReplyOfferKeyContext = Pick<AppKeyContext, "state" | "dispatch" | "callbacks">;

/** What a keystroke means to the offer line, if anything. */
export type PostReplyOfferHotkey = PostReplyOfferAnswer | "cadence_prev" | "cadence_next" | "hour_up" | "hour_down";

/**
 * Same chords as the approval card and the fallback question
 * (`APPROVAL_CHORDS`, ATO-2760): the composer stays live under the line,
 * so a bare letter is text and "yes, and also..." is a message, not an
 * answer.
 */
export const POST_REPLY_OFFER_CHORDS = { accept: "y", noThanks: "d" } as const;

/**
 * Resolve a keystroke against the offer (ATO-4569, ATO-4570). Only ctrl
 * chords answer. Esc ("not now"), ←/→ (another cadence) and shift+←/→
 * (another hour) act only with an empty composer: Esc also clears a
 * draft and the arrows move its caret. In vim mode Esc is never taken:
 * it leaves insert mode there. Consulted by the app key handler (to act)
 * and the composer's `claimKey` guard (to stand down), so the two never
 * both handle a key. A pending approval, a question or an open menu wins.
 */
export function postReplyOfferHotkey(state: TuiState, input: string, key: Key): PostReplyOfferHotkey | null {
  const offer = state.postReplyOffer;
  if (!offer || !postReplyOfferVisible(state)) return null;
  const empty = state.inputValue.length === 0;
  if (key.escape) return empty && !state.vimMode ? "later" : null;
  if (empty && offer.cadence !== undefined && !key.ctrl && !key.meta && !key.shift) {
    if (key.leftArrow) return "cadence_prev";
    if (key.rightArrow) return "cadence_next";
  }
  // The hour is on shift+←/→: ↑/↓ on an empty composer recall history
  // and scroll the chat, and shift+←/→ only extends a selection, which an
  // empty composer does not have. Nothing else in handleAppKey uses them.
  if (empty && offer.hour !== undefined && key.shift && !key.ctrl && !key.meta) {
    if (key.leftArrow) return "hour_down";
    if (key.rightArrow) return "hour_up";
  }
  if (!key.ctrl || key.meta) return null;
  const lower = input.toLowerCase();
  if (lower === POST_REPLY_OFFER_CHORDS.accept) return "accept";
  if (lower === POST_REPLY_OFFER_CHORDS.noThanks) return "no_thanks";
  return null;
}

/**
 * The line shows (and answers keys) only in its own chat, on the chat
 * view with the composer focused, with no turn running and nothing else
 * on screen that owns keys: an approval, a startup question, the menu,
 * the slash palette, the context panel or menu, a picker or a confirm.
 * Every panel modal lives on the debug view, which `uiMode` already
 * rules out. One offer line at a time: approval card first, then the
 * bigger-model line (ATO-4567), then this one, which comes back once that
 * line is answered.
 */
export function postReplyOfferVisible(state: TuiState): boolean {
  const offer = state.postReplyOffer;
  if (!offer || offer.sessionId !== state.session.sessionId) return false;
  if (modelUpgradePromptVisible(state)) return false;
  if (state.uiMode !== "chat" || state.chatFocus !== "editor") return false;
  if (state.pendingApproval || state.projectTrustPrompt || state.appendLocalPrompt || state.updatePrompt) return false;
  if (state.menuOpen || state.slashPaletteOpen || state.contextPanelOpen || state.contextMenu) return false;
  if (state.composerSwitch || state.sessionPickerOpen || state.rewindPicker || state.themePickerOpen) return false;
  if (state.uninstall || state.sessionDelete || state.issueReport || state.codingModeMenu) return false;
  return state.status === "idle";
}

/** Act on the offer's keys; other input passes through to the composer. */
export function handlePostReplyOfferKey(input: string, key: Key, ctx: PostReplyOfferKeyContext): boolean {
  const hotkey = postReplyOfferHotkey(ctx.state, input, key);
  if (hotkey === null) return false;
  if (hotkey === "cadence_prev" || hotkey === "cadence_next") {
    ctx.dispatch({ type: "post_reply_offer_cadence_moved", delta: hotkey === "cadence_next" ? 1 : -1 });
    return true;
  }
  if (hotkey === "hour_up" || hotkey === "hour_down") {
    ctx.dispatch({ type: "post_reply_offer_hour_moved", delta: hotkey === "hour_up" ? 1 : -1 });
    return true;
  }
  const offer = ctx.state.postReplyOffer;
  ctx.callbacks.onPostReplyOfferAnswered?.(hotkey, offer?.cadence, offer?.hour);
  ctx.dispatch({ type: "post_reply_offer_closed" });
  return true;
}
