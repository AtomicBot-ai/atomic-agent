import { stepRepeatCadence } from "../../runtime/offers/index.js";
import type { TuiState } from "../tui-state.js";

/** ←/→ on the repeat offer: the next cadence, wrapping. A Telegram offer has none. */
export function moveOfferCadence(state: TuiState, delta: 1 | -1): TuiState {
  const offer = state.postReplyOffer;
  if (!offer || offer.cadence === undefined) return state;
  return { ...state, postReplyOffer: { ...offer, cadence: stepRepeatCadence(offer.cadence, delta) } };
}
