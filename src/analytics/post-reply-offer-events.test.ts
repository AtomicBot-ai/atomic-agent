import { describe, expect, it, vi } from "vitest";

import type { AnalyticsClient } from "./analytics-client.js";
import { capturePostReplyOffer, postReplyOfferEventProps } from "./post-reply-offer-events.js";

describe("post-reply offer events (ATO-4569, ATO-4570)", () => {
  it("sends fixed words only, under one name per outcome", () => {
    const capture = vi.fn();
    const client = { capture } as unknown as AnalyticsClient;
    capturePostReplyOffer(client, "shown", { offer: "repeat_task" });
    capturePostReplyOffer(client, "accepted", { offer: "repeat_task", cadence: "weekly" });
    capturePostReplyOffer(client, "dismissed", { offer: "connect_channel", reason: "no_thanks" });
    expect(capture.mock.calls).toEqual([
      ["post_reply_offer_shown", { offer: "repeat_task" }],
      ["post_reply_offer_accepted", { offer: "repeat_task", cadence: "weekly" }],
      ["post_reply_offer_dismissed", { offer: "connect_channel", reason: "no_thanks" }],
    ]);
  });

  it("drops anything outside the word lists", () => {
    expect(postReplyOfferEventProps("shown", { offer: "summarize my inbox" })).toBeNull();
    expect(postReplyOfferEventProps("accepted", { offer: "repeat_task", cadence: "0 9 * * *" })).toEqual({ offer: "repeat_task" });
    expect(postReplyOfferEventProps("dismissed", { offer: "repeat_task", reason: "typed text" })).toEqual({
      offer: "repeat_task",
      reason: "later",
    });
  });

  it("is a no-op while analytics is off", () => {
    expect(() => capturePostReplyOffer(null, "shown", { offer: "repeat_task" })).not.toThrow();
  });
});
