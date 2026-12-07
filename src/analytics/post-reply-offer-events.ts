import type { AnalyticsClient } from "./analytics-client.js";

/**
 * Post-reply offers (ATO-4569, ATO-4570): one event per offer shown,
 * accepted and dismissed. The desktop sends the same names with the same
 * properties, so a dashboard unions both and splits them by `surface`.
 * Fixed words only: never the request, the cadence's time, a chat id or
 * anything the person typed.
 */
export const POST_REPLY_OFFER_EVENTS = {
  shown: "post_reply_offer_shown",
  accepted: "post_reply_offer_accepted",
  dismissed: "post_reply_offer_dismissed",
} as const;

export type PostReplyOfferEventKind = keyof typeof POST_REPLY_OFFER_EVENTS;

export interface PostReplyOfferEventProps {
  /** Which offer. */
  offer: string;
  /** `repeat_task` accepted: `daily` / `weekdays` / `weekly`. */
  cadence?: string;
  /** Dismissed: `no_thanks` (never again) or `later`. */
  reason?: string;
}

const OFFERS = ["repeat_task", "connect_channel"];
const CADENCES = ["daily", "weekdays", "weekly"];
const REASONS = ["no_thanks", "later"];

/** The props that may leave the machine; anything else is dropped. */
export function postReplyOfferEventProps(
  kind: PostReplyOfferEventKind,
  props: PostReplyOfferEventProps,
): Record<string, string> | null {
  if (!OFFERS.includes(props.offer)) return null;
  const out: Record<string, string> = { offer: props.offer };
  if (kind === "accepted" && props.offer === "repeat_task" && props.cadence && CADENCES.includes(props.cadence)) {
    out.cadence = props.cadence;
  }
  if (kind === "dismissed") out.reason = props.reason && REASONS.includes(props.reason) ? props.reason : "later";
  return out;
}

/** Send one post-reply offer event; a no-op while analytics is off. */
export function capturePostReplyOffer(
  client: AnalyticsClient | null,
  kind: PostReplyOfferEventKind,
  props: PostReplyOfferEventProps,
): void {
  if (!client) return;
  const clean = postReplyOfferEventProps(kind, props);
  if (clean === null) return;
  client.capture(POST_REPLY_OFFER_EVENTS[kind], clean);
}
