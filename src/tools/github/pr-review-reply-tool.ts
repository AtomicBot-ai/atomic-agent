import { compressToolResult } from "../../compressor/result-compressor.js";
import {
  requireApproval,
  type DangerousToolOptions,
} from "../../approval/dangerous-tool.js";
import {
  formatRepoSlug,
  replyToReviewComment,
  type GithubApi,
} from "../../github/index.js";
import type { ToolDefinition } from "../tool-registry.js";
import { requireNumber, requireString, resolveRepo } from "./github-tool-args.js";

const TOOL = "github.pr.review.reply";

/**
 * `github.pr.review.reply` (ATO-2516): answer one inline review comment
 * in its own thread on GitHub, the way `github.issue.comment` answers a
 * top-level comment. The drafted reply is the approval preview, under
 * `publish` like every other text going out under the user's name: the
 * user reads the draft and it is posted only on yes. `commentId` is the
 * `#id` `github.pr.checks` shows on inline feedback. Precedent: Copilot
 * and the Claude Code GitHub Action reply in the review thread;
 * `gh api repos/{o}/{r}/pulls/{n}/comments/{id}/replies`.
 */
export function buildPrReviewReplyTool(
  client: () => Pick<GithubApi, "postJson">,
  options: DangerousToolOptions,
): ToolDefinition {
  return {
    name: TOOL,
    description:
      "Reply in a pull request's review-comment thread. Args: `number` (PR, required), `commentId` (the inline review comment's id, the `#id` github.pr.checks shows; required), `body` (required, markdown), `repo` (owner/name; default: origin). For a review body or a conversation comment use github.issue.comment. May require approval.",
    readonly: false,
    async run(rawArgs, ctx) {
      const ref = await resolveRepo(rawArgs.repo, ctx, TOOL);
      const number = requireNumber(rawArgs.number, TOOL, "number");
      const commentId = requireNumber(rawArgs.commentId, TOOL, "commentId");
      const body = requireString(rawArgs.body, TOOL, "body");
      const slug = formatRepoSlug(ref);

      await requireApproval(
        options,
        {
          sessionId: ctx.sessionId,
          tool: TOOL,
          category: "publish",
          reason: `reply to review comment ${commentId} on ${slug}#${number}`,
          preview: body.slice(0, 2000),
          affectedResources: [`github:${slug}#${number}`],
        },
        ctx.signal,
      );

      const reply = await replyToReviewComment(client(), { ...ref, number, commentId, body });
      return compressToolResult({
        tool: TOOL,
        status: "ok",
        output: `replied: ${reply.htmlUrl}`,
        details: { repo: slug, number, commentId, reply },
      });
    },
  };
}
