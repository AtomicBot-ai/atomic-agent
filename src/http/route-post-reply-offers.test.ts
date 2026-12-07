import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { assistantReplyTurn, toolResultTurn, userTurn } from "../session/index.js";
import { readPostReplyOfferState } from "../runtime/offers/post-reply-offer-store.js";
import { startTestHarness, type Harness } from "./test-harness.js";

/** ATO-4569 / ATO-4570: the desktop's side of the post-reply offers. */
describe("/api/offers/post-reply", () => {
  let harness: Harness;
  beforeEach(async () => { harness = await startTestHarness(); });
  afterEach(async () => { await harness.cleanup(); });

  const post = (path: string, body: Record<string, unknown>) => fetch(`${harness.baseUrl}${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  function chatWithTask(request = "Check the weekly report folder") {
    const session = harness.runtime.createSession();
    harness.runtime.sessionStore.save({
      ...session,
      workingDir: harness.workingDir,
      turns: [
        userTurn(request),
        toolResultTurn({ tool: "os.fs.list", status: "ok", summary: "4 files" }),
        assistantReplyTurn("Done"),
      ],
    });
    return session.id;
  }

  it("offers the repeat once per chat and counts the show", async () => {
    const id = chatWithTask();
    const first = await post("/api/offers/post-reply", { sessionId: id });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { offer: { kind: string; cadence: string } | null };
    expect(body.offer).toMatchObject({ kind: "repeat_task", cadence: "weekly" });
    expect(readPostReplyOfferState(harness.stateDir).repeat_task.shownAt).toHaveLength(1);
    const again = (await (await post("/api/offers/post-reply", { sessionId: id })).json()) as { offer: unknown };
    expect(again.offer).toBeNull();
  });

  it("accepting creates the scheduled task from the request the offer was shown for, at the chosen hour", async () => {
    const id = chatWithTask();
    await post("/api/offers/post-reply", { sessionId: id });
    const res = await post("/api/offers/post-reply/answer", {
      offer: "repeat_task", answer: "accept", cadence: "weekdays", hour: 7, sessionId: id, request: "something else",
    });
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as { task: { id: string; hour: number } };
    expect(task.hour).toBe(7);
    const stored = harness.runtime.taskStore.get(task.id);
    expect(stored?.userMessage).toBe("Check the weekly report folder");
    expect(stored?.schedule).toEqual({ kind: "cron", expression: "0 7 * * 1-5" });
    expect(stored?.sessionId).not.toBe(id);
    expect(harness.runtime.sessionStore.load(stored?.sessionId ?? "")?.workingDir).toBe(harness.workingDir);
  });

  it("a repeated accept returns the same task and creates no second one", async () => {
    const id = chatWithTask();
    await post("/api/offers/post-reply", { sessionId: id });
    const accept = { offer: "repeat_task", answer: "accept", cadence: "daily", sessionId: id };
    const first = (await (await post("/api/offers/post-reply/answer", accept)).json()) as { task: { id: string } };
    const second = await post("/api/offers/post-reply/answer", { ...accept, cadence: "weekly", hour: 20 });
    expect(second.status).toBe(200);
    expect(((await second.json()) as { task: { id: string } }).task.id).toBe(first.task.id);
    expect(harness.runtime.taskStore.list({}).filter((t) => t.userMessage === "Check the weekly report folder")).toHaveLength(1);
    // A different answer to an offer already answered is refused.
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "no_thanks", sessionId: id })).status).toBe(409);
  });

  it("refuses an answer to an offer that was never shown in that chat", async () => {
    const id = chatWithTask();
    const res = await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "accept", cadence: "daily", sessionId: id });
    expect(res.status).toBe(409);
    expect(harness.runtime.taskStore.list({})).toHaveLength(0);
    await post("/api/offers/post-reply", { sessionId: id });
    // Shown was the repeat, not Telegram.
    expect((await post("/api/offers/post-reply/answer", { offer: "connect_channel", answer: "accept", sessionId: id })).status).toBe(409);
  });

  it("keeps a no thanks for an offer this agent has no record of (shown before a restart)", async () => {
    const id = chatWithTask();
    const res = await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "no_thanks", sessionId: id });
    expect(res.status).toBe(200);
    expect(readPostReplyOfferState(harness.stateDir).repeat_task.declinedAt).not.toBeNull();
  });

  it("offers nothing and counts nothing while that chat has a turn running", async () => {
    const id = chatWithTask();
    let release!: () => void;
    const running = harness.runtime.turnController.enqueue({
      sessionId: id,
      origin: "http",
      run: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await new Promise((r) => setTimeout(r, 10));
    const busy = (await (await post("/api/offers/post-reply", { sessionId: id })).json()) as { offer: unknown; busy?: boolean };
    expect(busy).toEqual({ offer: null, busy: true });
    expect(readPostReplyOfferState(harness.stateDir).repeat_task.shownAt).toHaveLength(0);
    release();
    await running;
    const after = (await (await post("/api/offers/post-reply", { sessionId: id })).json()) as { offer: { kind: string } | null };
    expect(after.offer?.kind).toBe("repeat_task");
  });

  it("no thanks is remembered; bad input is a 400", async () => {
    const id = chatWithTask();
    await post("/api/offers/post-reply", { sessionId: id });
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "no_thanks", sessionId: id })).status).toBe(200);
    expect(readPostReplyOfferState(harness.stateDir).repeat_task.declinedAt).not.toBeNull();
    expect((await post("/api/offers/post-reply/answer", { offer: "x", answer: "accept" })).status).toBe(400);
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "accept" })).status).toBe(400);
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "accept", sessionId: id, cadence: "hourly" })).status).toBe(400);
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "accept", sessionId: id, cadence: "daily", hour: 24 })).status).toBe(400);
    expect((await post("/api/offers/post-reply", {})).status).toBe(400);
    expect((await post("/api/offers/post-reply", { sessionId: "nope" })).status).toBe(404);
  });
});
