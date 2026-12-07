import type { ApprovalChoice } from "../analytics/index.js";
import type { ApprovalGrantScope } from "../approval/approval-gate.js";
import type { AgentRuntime } from "../runtime/runtime-contract.js";

/**
 * `approval_answered.choice` for a TUI answer (ATO-4571), the desktop's
 * words: `y` is allow_once; `s` / `a` (this kind / this command for the
 * session) are allow_in_chat; a saved rule is allow_always; `n` / Esc is
 * deny.
 */
export function approvalChoiceFor(
  approved: boolean,
  grant?: ApprovalGrantScope,
): ApprovalChoice {
  if (!approved) return "deny";
  if (grant === "always") return "allow_always";
  if (grant === "category" || grant === "shape") return "allow_in_chat";
  return "allow_once";
}

/**
 * Count one answered approval prompt (`approval_answered`): the choice,
 * the request's category and the approval level. Called BEFORE the
 * resolve, while the gate still holds the request; a prompt that is no
 * longer pending sends nothing. Never the tool, its arguments or a path.
 */
export function reportApprovalAnswered(
  runtime: Pick<AgentRuntime, "approvals" | "reportProductEvent" | "getApprovalLevel">,
  approvalId: string,
  choice: ApprovalChoice,
): void {
  if (!runtime.reportProductEvent) return;
  const request = runtime.approvals.pendingRequest(approvalId);
  if (!request) return;
  runtime.reportProductEvent({
    name: "approval_answered",
    choice,
    category: request.category,
    level: runtime.getApprovalLevel(),
  });
}

/**
 * Tracks the prompts Ctrl+C is closing. Ctrl+C on an approval prompt
 * denies it and stops the turn; the desktop counts the same "stop
 * instead of answering" as `abort` (renderer/analytics.js, Esc on its
 * card), so the deny that follows is reported as `abort`, not `deny`.
 * `n` / Esc in the TUI only deny and stay `deny`.
 */
export function createApprovalAnswerReporter(
  runtime: Pick<AgentRuntime, "approvals" | "reportProductEvent" | "getApprovalLevel">,
) {
  const aborting = new Set<string>();
  return {
    aborting(approvalId: string): void {
      aborting.add(approvalId);
    },
    decided(approvalId: string, approved: boolean, grant?: ApprovalGrantScope): void {
      const choice = aborting.delete(approvalId) ? "abort" : approvalChoiceFor(approved, grant);
      reportApprovalAnswered(runtime, approvalId, choice);
    },
  };
}
