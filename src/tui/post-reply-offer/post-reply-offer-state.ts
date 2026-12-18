import type { PostReplyOfferKind, RepeatCadence } from "../../runtime/offers/index.js";

/** ATO-4569 / ATO-4570: the one-line offer under the last reply; null when nothing is offered. */
export interface PostReplyOfferPrompt {
  kind: PostReplyOfferKind;
  question: string;
  detail: string;
  /** The chat the reply belongs to: the line shows only there. */
  sessionId: string;
  /** `repeat_task` only: the cadence picked now (←/→ change it). */
  cadence?: RepeatCadence;
  /** `repeat_task` only: the hour picked now, 0 to 23 local time (shift+←/→ change it). */
  hour?: number;
}

/** How the person answered the line. */
export type PostReplyOfferAnswer = "accept" | "no_thanks" | "later";
