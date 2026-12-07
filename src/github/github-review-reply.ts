/**
 * Reply in a pull request's review-comment thread (ATO-2516):
 * `POST /repos/{owner}/{repo}/pulls/{number}/comments/{comment_id}/replies`.
 *
 * GitHub accepts a reply only to a top-level inline review comment
 * (replies to replies are not supported); a review body or a
 * conversation comment has no thread, and is answered with a plain
 * issue comment instead. Precedent: `gh api .../comments/{id}/replies`,
 * and Copilot / the Claude Code GitHub Action answering in the thread.
 */

import type { GithubApi } from "./github-api.js";
import { GithubApiError, type GithubComment } from "./github-api-types.js";
import { asRecord } from "./github-api-parse.js";
import type { GithubRepoRef } from "./parse-github-remote.js";

export interface ReviewReplyInput extends GithubRepoRef {
  /** The pull request the comment is on. */
  number: number;
  /** The inline review comment being answered. */
  commentId: number;
  body: string;
}

export function reviewReplyPath(input: Omit<ReviewReplyInput, "body">): string {
  return `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.number}/comments/${input.commentId}/replies`;
}

export async function replyToReviewComment(
  api: Pick<GithubApi, "postJson">,
  input: ReviewReplyInput,
): Promise<GithubComment> {
  const rec = asRecord(await api.postJson(reviewReplyPath(input), { body: input.body }));
  if (typeof rec?.id !== "number") {
    throw new GithubApiError("GitHub returned a malformed review comment.", 0);
  }
  return { id: rec.id, htmlUrl: typeof rec.html_url === "string" ? rec.html_url : "" };
}
