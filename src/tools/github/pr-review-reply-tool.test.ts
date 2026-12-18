import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ApprovalGate, type ApprovalRequest } from "../../approval/approval-gate.js";
import { makeCtx } from "../os/git/test-helpers.js";
import { buildPrReviewReplyTool } from "./pr-review-reply-tool.js";

function gateThat(approve: boolean, seen: ApprovalRequest[]): ApprovalGate {
  const gate = new ApprovalGate({
    emit: (req) => {
      seen.push(req);
      if (approve) gate.resolve({ approvalId: req.approvalId, approved: true });
      else gate.reject(req.approvalId, "denied by test");
    },
  });
  return gate;
}

function fakeClient() {
  const posts: { path: string; payload: unknown }[] = [];
  const api = {
    postJson: async (path: string, payload: unknown) => {
      posts.push({ path, payload });
      return { id: 555, html_url: "https://github.com/acme/widgets/pull/42#discussion_r555" };
    },
  };
  return { client: () => api, posts };
}

const args = { number: 42, commentId: 777, body: "Renamed `x` to `count` in abc123.", repo: "acme/widgets" };

describe("github.pr.review.reply (ATO-2516)", () => {
  it("shows the drafted reply as a publish approval, then posts it in the thread", async () => {
    const seen: ApprovalRequest[] = [];
    const { client, posts } = fakeClient();
    const tool = buildPrReviewReplyTool(client, { approvals: gateThat(true, seen), approvalRequired: true });
    const res = await tool.run(args, makeCtx(tmpdir()));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      tool: "github.pr.review.reply",
      category: "publish",
      preview: "Renamed `x` to `count` in abc123.",
    });
    expect(posts).toEqual([
      {
        path: "/repos/acme/widgets/pulls/42/comments/777/replies",
        payload: { body: "Renamed `x` to `count` in abc123." },
      },
    ]);
    expect(res.status).toBe("ok");
    expect(res.summary).toContain("replied: https://github.com/acme/widgets/pull/42#discussion_r555");
    expect(res.details).toMatchObject({ repo: "acme/widgets", number: 42, commentId: 777 });
  });

  it("posts nothing when the user declines the draft", async () => {
    const seen: ApprovalRequest[] = [];
    const { client, posts } = fakeClient();
    const tool = buildPrReviewReplyTool(client, { approvals: gateThat(false, seen), approvalRequired: true });
    await expect(tool.run(args, makeCtx(tmpdir()))).rejects.toThrow();
    expect(seen).toHaveLength(1);
    expect(posts).toEqual([]);
  });

  it("validates commentId and body before asking", async () => {
    const seen: ApprovalRequest[] = [];
    const { client, posts } = fakeClient();
    const tool = buildPrReviewReplyTool(client, { approvals: gateThat(true, seen), approvalRequired: true });
    await expect(tool.run({ ...args, commentId: undefined }, makeCtx(tmpdir()))).rejects.toThrow(/`commentId`/);
    await expect(tool.run({ ...args, body: " " }, makeCtx(tmpdir()))).rejects.toThrow(/`body`/);
    expect(seen).toEqual([]);
    expect(posts).toEqual([]);
  });
});
