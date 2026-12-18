import { describe, expect, it } from "vitest";

import { GithubApi, GithubApiError } from "./github-api.js";
import { replyToReviewComment, reviewReplyPath } from "./github-review-reply.js";

function apiReturning(status: number, body: unknown) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { api: new GithubApi({ token: "ghp_test", fetchImpl }), calls };
}

const input = { owner: "acme", repo: "widgets", number: 42, commentId: 777, body: "Fixed in abc123." };

describe("replyToReviewComment (ATO-2516)", () => {
  it("posts the body to the thread's replies endpoint", async () => {
    const { api, calls } = apiReturning(201, { id: 9001, html_url: "https://github.com/acme/widgets/pull/42#discussion_r9001" });
    const reply = await replyToReviewComment(api, input);
    expect(reply).toEqual({ id: 9001, htmlUrl: "https://github.com/acme/widgets/pull/42#discussion_r9001" });
    expect(calls).toEqual([
      {
        url: "https://api.github.com/repos/acme/widgets/pulls/42/comments/777/replies",
        method: "POST",
        body: { body: "Fixed in abc123." },
      },
    ]);
  });

  it("encodes the owner and repo segments", () => {
    expect(reviewReplyPath({ owner: "a b", repo: "c/d", number: 1, commentId: 2 })).toBe(
      "/repos/a%20b/c%2Fd/pulls/1/comments/2/replies",
    );
  });

  it("rejects a malformed answer instead of reporting a reply that may not exist", async () => {
    const { api } = apiReturning(201, { message: "ok" });
    await expect(replyToReviewComment(api, input)).rejects.toBeInstanceOf(GithubApiError);
  });

  it("surfaces GitHub's 404 for a comment that is not a top-level review comment", async () => {
    const { api } = apiReturning(404, { message: "Not Found" });
    await expect(replyToReviewComment(api, input)).rejects.toThrow(/404/);
  });
});
