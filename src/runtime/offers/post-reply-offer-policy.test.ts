import { describe, expect, it } from "vitest";

import {
  OFFER_COOLDOWN_DAYS,
  OFFER_MAX_SHOWS,
  choosePostReplyOffer,
  emptyPostReplyOfferState,
  mergePostReplyOfferStates,
  parsePostReplyOfferState,
  postReplyOfferBlockedBy,
  recordOfferDeclined,
  recordOfferShown,
  type PostReplyOfferContext,
} from "./post-reply-offer-policy.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function ctx(over: Partial<PostReplyOfferContext> = {}): PostReplyOfferContext {
  return {
    now: NOW,
    state: emptyPostReplyOfferState(),
    turn: { replied: true, stoppedByCeiling: false, okTools: 2, failedTools: 0, request: "summarize my inbox" },
    busy: false,
    shownInChat: false,
    channelConnected: false,
    tasksEnabled: true,
    ...over,
  };
}

/** ATO-4569 / ATO-4570: when a post-reply offer may show. */
describe("post-reply offer policy", () => {
  it("offers the repeat first after a task whose tools all ran fine", () => {
    expect(choosePostReplyOffer(ctx())).toBe("repeat_task");
  });

  it("offers Telegram after a plain answer (no tools)", () => {
    expect(choosePostReplyOffer(ctx({ turn: { ...ctx().turn, okTools: 0 } }))).toBe("connect_channel");
  });

  it("never offers anything while a turn runs or after an offer in this chat", () => {
    expect(choosePostReplyOffer(ctx({ busy: true }))).toBeNull();
    expect(choosePostReplyOffer(ctx({ shownInChat: true }))).toBeNull();
  });

  it("needs a real reply that the model wrote", () => {
    expect(choosePostReplyOffer(ctx({ turn: { ...ctx().turn, replied: false } }))).toBeNull();
    expect(choosePostReplyOffer(ctx({ turn: { ...ctx().turn, stoppedByCeiling: true } }))).toBeNull();
  });

  it("does not offer a repeat when a tool failed, but may offer Telegram", () => {
    const failed = ctx({ turn: { ...ctx().turn, failedTools: 1 } });
    expect(postReplyOfferBlockedBy("repeat_task", failed)).toBe("tool_failed");
    expect(choosePostReplyOffer(failed)).toBe("connect_channel");
  });

  it("does not offer a repeat with tasks off or a request too long to repeat", () => {
    expect(postReplyOfferBlockedBy("repeat_task", ctx({ tasksEnabled: false }))).toBe("tasks_off");
    const long = ctx({ turn: { ...ctx().turn, request: "x".repeat(2001) } });
    expect(postReplyOfferBlockedBy("repeat_task", long)).toBe("no_request");
  });

  it("does not offer Telegram once a channel is paired", () => {
    expect(postReplyOfferBlockedBy("connect_channel", ctx({ channelConnected: true }))).toBe("connected");
  });

  it("waits a week between shows of the same offer", () => {
    const state = recordOfferShown(emptyPostReplyOfferState(), "repeat_task", NOW - (OFFER_COOLDOWN_DAYS * DAY - 1));
    expect(postReplyOfferBlockedBy("repeat_task", ctx({ state }))).toBe("cooldown");
    // The other offer has its own clock.
    expect(choosePostReplyOffer(ctx({ state }))).toBe("connect_channel");
    const weekAgo = recordOfferShown(emptyPostReplyOfferState(), "repeat_task", NOW - OFFER_COOLDOWN_DAYS * DAY);
    expect(postReplyOfferBlockedBy("repeat_task", ctx({ state: weekAgo }))).toBeNull();
  });

  it("treats a show in the future (clock went back) as recent", () => {
    const state = recordOfferShown(emptyPostReplyOfferState(), "connect_channel", NOW + DAY);
    expect(postReplyOfferBlockedBy("connect_channel", ctx({ state }))).toBe("cooldown");
  });

  it("stops after three shows in total", () => {
    let state = emptyPostReplyOfferState();
    for (let i = 0; i < OFFER_MAX_SHOWS; i += 1) state = recordOfferShown(state, "repeat_task", NOW - (30 + i * 10) * DAY);
    expect(postReplyOfferBlockedBy("repeat_task", ctx({ state }))).toBe("max_shows");
  });

  it("never offers again after no thanks", () => {
    const state = recordOfferDeclined(emptyPostReplyOfferState(), "connect_channel", NOW - 400 * DAY);
    expect(postReplyOfferBlockedBy("connect_channel", ctx({ state, turn: { ...ctx().turn, okTools: 0 } }))).toBe("declined");
  });

  it("reads a corrupt file as nothing yet but keeps a refusal in any truthy form", () => {
    expect(parsePostReplyOfferState("nope")).toEqual(emptyPostReplyOfferState());
    const parsed = parsePostReplyOfferState({ repeat_task: { shownAt: [3, "x", 1], declinedAt: "yes" } });
    expect(parsed.repeat_task).toEqual({ shownAt: [1, 3], declinedAt: 0 });
    expect(parsed.connect_channel).toEqual({ shownAt: [], declinedAt: null });
  });

  it("merges two copies: every show once, the earliest refusal wins", () => {
    const a = recordOfferDeclined(recordOfferShown(emptyPostReplyOfferState(), "repeat_task", 5), "repeat_task", 9);
    const b = recordOfferDeclined(recordOfferShown(emptyPostReplyOfferState(), "repeat_task", 5), "repeat_task", 7);
    expect(mergePostReplyOfferStates(a, b).repeat_task).toEqual({ shownAt: [5], declinedAt: 7 });
  });
});
