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
