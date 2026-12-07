import { stepRepeatCadence, stepRepeatHour } from "../../runtime/offers/index.js";
import type { TuiAction } from "../tui-action.js";
import type { TuiState } from "../tui-state.js";

/** ←/→ on the repeat offer: the next cadence, wrapping. A Telegram offer has none. */
export function moveOfferCadence(state: TuiState, delta: 1 | -1): TuiState {
  const offer = state.postReplyOffer;
  if (!offer || offer.cadence === undefined) return state;
  return { ...state, postReplyOffer: { ...offer, cadence: stepRepeatCadence(offer.cadence, delta) } };
}

/** shift+←/→ on the repeat offer: one hour later or earlier, wrapping round midnight. */
export function moveOfferHour(state: TuiState, delta: 1 | -1): TuiState {
  const offer = state.postReplyOffer;
  if (!offer || offer.hour === undefined) return state;
  return { ...state, postReplyOffer: { ...offer, hour: stepRepeatHour(offer.hour, delta) } };
}

/**
 * Leaving the chat (another tab, the debug view) drops the offer: it was
 * about the reply on screen, and a line that came back later would answer
 * keys the person aimed at something else.
 */
export function dropOfferOnNavigation(state: TuiState, action: TuiAction): TuiState {
  if (state.postReplyOffer === null) return state;
  if (action.type !== "tab_changed" && action.type !== "ui_mode_set" && action.type !== "ui_mode_toggled") return state;
  return { ...state, postReplyOffer: null };
}
