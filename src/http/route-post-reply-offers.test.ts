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

  it("accepting creates the scheduled task from the saved request", async () => {
    const id = chatWithTask();
    const res = await post("/api/offers/post-reply/answer", {
      offer: "repeat_task", answer: "accept", cadence: "weekdays", sessionId: id, request: "something else",
    });
    expect(res.status).toBe(200);
    const { task } = (await res.json()) as { task: { id: string } };
    const stored = harness.runtime.taskStore.get(task.id);
    expect(stored?.userMessage).toBe("Check the weekly report folder");
    expect(stored?.schedule).toEqual({ kind: "cron", expression: "0 9 * * 1-5" });
    expect(stored?.sessionId).not.toBe(id);
    expect(harness.runtime.sessionStore.load(stored?.sessionId ?? "")?.workingDir).toBe(harness.workingDir);
  });

  it("no thanks is remembered; bad input is a 400", async () => {
    expect((await post("/api/offers/post-reply/answer", { offer: "connect_channel", answer: "no_thanks" })).status).toBe(200);
    expect(readPostReplyOfferState(harness.stateDir).connect_channel.declinedAt).not.toBeNull();
    expect((await post("/api/offers/post-reply/answer", { offer: "x", answer: "accept" })).status).toBe(400);
    expect((await post("/api/offers/post-reply/answer", { offer: "repeat_task", answer: "accept", cadence: "hourly" })).status).toBe(400);
    expect((await post("/api/offers/post-reply", {})).status).toBe(400);
    expect((await post("/api/offers/post-reply", { sessionId: "nope" })).status).toBe(404);
  });
});
