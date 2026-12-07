import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assistantReplyTurn, toolResultTurn, userTurn, type ConversationTurn } from "../../session/index.js";
import { emptyPostReplyOfferState, recordOfferDeclined } from "./post-reply-offer-policy.js";
import { postReplyOffersPath, readPostReplyOfferState } from "./post-reply-offer-store.js";
import { createPostReplyOfferService } from "./post-reply-offer-service.js";

const NOW = 1_800_000_000_000;

function taskTurns(request = "summarize my inbox"): ConversationTurn[] {
  return [userTurn(request), toolResultTurn({ tool: "os.email.inbox", status: "ok", summary: "3 mails" }), assistantReplyTurn("done")];
}

describe("post-reply offer service (ATO-4569, ATO-4570)", () => {
  let dir: string;
  let paired: boolean;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "offer-service-"));
    paired = false;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function service() {
    return createPostReplyOfferService({
      stateDir: () => dir,
      tasksEnabled: () => true,
      channelConnected: () => paired,
      telegramPaired: () => paired,
      now: () => NOW,
    });
  }

  it("offers the repeat, records the show, and offers nothing else in that chat", () => {
    const s = service();
    const offer = s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false });
    expect(offer).toMatchObject({ kind: "repeat_task", cadence: "daily", hour: 9, request: "summarize my inbox" });
    expect(offer?.question).toBe("Repeat this every day at 09:00?");
    expect(readPostReplyOfferState(dir).repeat_task.shownAt).toEqual([NOW]);
    expect(s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false })).toBeNull();
  });

  it("keeps the shown offer per chat, and the first answer wins", () => {
    const s = service();
    expect(s.pending("c1")).toBeNull();
    expect(s.settle("c1", { answer: "accept" })).toBeNull();
    s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false });
    expect(s.pending("c1")).toMatchObject({ offer: { kind: "repeat_task" }, outcome: null });
    expect(s.settle("c1", { answer: "accept", result: { id: "t1" } })).toEqual({ answer: "accept", result: { id: "t1" } });
    expect(s.settle("c1", { answer: "accept", result: { id: "t2" } })).toEqual({ answer: "accept", result: { id: "t1" } });
  });

  it("offers Telegram in another chat the same day, never both after one reply", () => {
    const s = service();
    s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false });
    const second = s.next({ chatId: "c2", session: { turns: taskTurns(), status: "pending" }, busy: false });
    expect(second?.kind).toBe("connect_channel");
  });

  it("says where the result goes when Telegram is paired, and skips the Telegram offer", () => {
    paired = true;
    const s = service();
    expect(s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false })?.detail).toContain("Telegram");
    expect(s.next({ chatId: "c2", session: { turns: taskTurns(), status: "pending" }, busy: false })).toBeNull();
  });

  it("does not show while busy, and does not count it", () => {
    const s = service();
    expect(s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: true })).toBeNull();
    expect(readPostReplyOfferState(dir).repeat_task.shownAt).toEqual([]);
  });

  it("does not show what it cannot record", () => {
    const blocked = join(dir, "file");
    writeFileSync(blocked, "x");
    const s = createPostReplyOfferService({
      stateDir: () => blocked,
      tasksEnabled: () => true,
      channelConnected: () => false,
      telegramPaired: () => false,
      now: () => NOW,
    });
    expect(s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false })).toBeNull();
  });

  it("remembers no thanks, and respects one written by the other surface", () => {
    writeFileSync(postReplyOffersPath(dir), JSON.stringify(recordOfferDeclined(emptyPostReplyOfferState(), "repeat_task", 1)));
    const s = service();
    expect(s.next({ chatId: "c1", session: { turns: taskTurns(), status: "pending" }, busy: false })?.kind).toBe("connect_channel");
    expect(s.decline("connect_channel")).toBe(true);
    expect(readPostReplyOfferState(dir).connect_channel.declinedAt).toBe(NOW);
  });
});
