import { describe, expect, it, vi } from "vitest";

import { createEmptySessionState } from "../../session/index.js";
import type { PostReplyOfferService } from "../../runtime/offers/index.js";
import { PostReplyOfferOrchestrator, type PostReplyOfferDeps } from "./post-reply-offer-orchestrator.js";

const session = { ...createEmptySessionState({ id: "chat-1", workingDir: "/work" }) };

function make(offer: ReturnType<PostReplyOfferService["next"]>, paired = false, upgradePromptUp?: () => boolean) {
  const emit = vi.fn();
  const report = vi.fn();
  const startTelegramSetup = vi.fn();
  const create = vi.fn(() => ({ id: "task-9" }));
  const service = { next: vi.fn(() => offer), decline: vi.fn(() => true), pending: vi.fn(() => null), settle: vi.fn(() => null) };
  const runtime = {
    config: { paths: { stateDir: "/state" }, tasks: { enabled: true } },
    taskRunner: { create },
    createSession: vi.fn(() => createEmptySessionState({ id: "task-session", workingDir: "/default" })),
    sessionStore: { save: vi.fn(), delete: vi.fn() },
    telegramChannel: { hasToken: () => paired, getOwnerUserId: () => (paired ? 1 : null) },
    discordChannel: null,
    reportPostReplyOffer: report,
  } as unknown as PostReplyOfferDeps["runtime"];
  const o = new PostReplyOfferOrchestrator({
    runtime, emit, startTelegramSetup, service, ...(upgradePromptUp ? { upgradePromptUp } : {}),
  });
  return { o, emit, report, startTelegramSetup, create, service };
}

const repeatOffer = {
  kind: "repeat_task" as const,
  question: "Repeat this every day at 09:00?",
  detail: "d",
  cadence: "daily" as const,
  hour: 9,
  request: "summarize my inbox",
};

/** ATO-4569 / ATO-4570. */
describe("PostReplyOfferOrchestrator", () => {
  it("shows the offer for the chat and reports it", () => {
    const { o, emit, report, service } = make(repeatOffer);
    o.afterTurn(session, false);
    expect(service.next).toHaveBeenCalledWith({ chatId: "chat-1", session, busy: false });
    expect(emit).toHaveBeenCalledWith({
      type: "post_reply_offer_shown",
      prompt: { kind: "repeat_task", question: "Repeat this every day at 09:00?", detail: "d", sessionId: "chat-1", cadence: "daily", hour: 9 },
    });
    expect(report).toHaveBeenCalledWith("shown", { offer: "repeat_task" });
  });

  it("offers nothing and spends nothing while the bigger-model line is up (ATO-4567)", () => {
    let up = true;
    const { o, emit, report, service } = make(repeatOffer, false, () => up);
    o.afterTurn(session, false);
    // No show recorded, so no cooldown starts; nothing drawn, nothing reported.
    expect(service.next).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    // A later answer has nothing to act on.
    o.answer("accept");
    expect(emit).not.toHaveBeenCalled();

    up = false;
    o.afterTurn(session, false);
    expect(service.next).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "post_reply_offer_shown" }));
  });

  it("accepting the repeat schedules the request at the picked cadence, reporting to Telegram when paired", () => {
    const { o, create, report, emit } = make(repeatOffer, true);
    o.afterTurn(session, false);
    o.answer("accept", "weekly");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      userMessage: "summarize my inbox",
      origin: "tui",
      notify: "telegram",
      schedule: { kind: "cron", expression: "0 9 * * 1" },
    }));
    expect(report).toHaveBeenCalledWith("accepted", { offer: "repeat_task", cadence: "weekly" });
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "system_message" }));
    // Answered once: a second answer does nothing.
    o.answer("accept", "weekly");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("schedules at the hour picked on the line, in local time", () => {
    const { o, create, emit } = make(repeatOffer);
    o.afterTurn(session, false);
    o.answer("accept", "weekdays", 7);
    const schedule = (create.mock.calls[0] as unknown as [{ schedule: unknown }])[0].schedule;
    expect(schedule).toEqual({ kind: "cron", expression: "0 7 * * 1-5" });
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ text: expect.stringContaining("every weekday at 07:00") }));
  });

  it("accepting Telegram opens the Integrations tab and starts the one-step setup", () => {
    const { o, emit, startTelegramSetup, report } = make({ kind: "connect_channel", question: "q", detail: "d" });
    o.afterTurn(session, false);
    o.answer("accept");
    expect(emit).toHaveBeenCalledWith({ type: "tab_changed", tab: "integrations" });
    expect(startTelegramSetup).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("accepted", { offer: "connect_channel" });
  });

  it("no thanks is remembered; not now is only reported", () => {
    const first = make(repeatOffer);
    first.o.afterTurn(session, false);
    first.o.answer("no_thanks");
    expect(first.service.decline).toHaveBeenCalledWith("repeat_task");
    expect(first.report).toHaveBeenCalledWith("dismissed", { offer: "repeat_task", reason: "no_thanks" });
    const second = make(repeatOffer);
    second.o.afterTurn(session, false);
    second.o.answer("later");
    expect(second.service.decline).not.toHaveBeenCalled();
    expect(second.create).not.toHaveBeenCalled();
    expect(second.report).toHaveBeenLastCalledWith("dismissed", { offer: "repeat_task", reason: "later" });
  });

  it("shows nothing when the rules say no", () => {
    const { o, emit, report } = make(null);
    o.afterTurn(session, true);
    expect(emit).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
