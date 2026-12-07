import { describe, expect, it, vi } from "vitest";

import { approvalChoiceFor, createApprovalAnswerReporter, reportApprovalAnswered } from "./report-approval-answered.js";

describe("approval_answered from the TUI (ATO-4571)", () => {
  it("maps the TUI's answers to the desktop's choices", () => {
    expect(approvalChoiceFor(true)).toBe("allow_once");
    expect(approvalChoiceFor(true, "category")).toBe("allow_in_chat");
    expect(approvalChoiceFor(true, "shape")).toBe("allow_in_chat");
    expect(approvalChoiceFor(true, "always")).toBe("allow_always");
    expect(approvalChoiceFor(false)).toBe("deny");
  });

  it("sends the choice, the request's category and the level, nothing else", () => {
    const reportProductEvent = vi.fn();
    const runtime = {
      approvals: {
        pendingRequest: (id: string) =>
          id === "a1"
            ? { approvalId: "a1", tool: "os.shell.run", category: "shell", reason: "rm -rf /tmp/x", preview: "rm -rf /tmp/x" }
            : null,
      },
      getApprovalLevel: () => 2,
      reportProductEvent,
    } as never;
    reportApprovalAnswered(runtime, "a1", "allow_in_chat");
    reportApprovalAnswered(runtime, "gone", "deny");
    expect(reportProductEvent.mock.calls).toEqual([
      [{ name: "approval_answered", choice: "allow_in_chat", category: "shell", level: 2 }],
    ]);
  });
});

describe("createApprovalAnswerReporter (ATO-4571)", () => {
  function runtime() {
    const reportProductEvent = vi.fn();
    return {
      reportProductEvent,
      runtime: {
        approvals: { pendingRequest: (id: string) => ({ approvalId: id, category: "shell" }) },
        getApprovalLevel: () => 1,
        reportProductEvent,
      } as never,
    };
  }

  it("reports a Ctrl+C deny as abort, the desktop's word for stopping instead of answering", () => {
    const { runtime: rt, reportProductEvent } = runtime();
    const answers = createApprovalAnswerReporter(rt);
    answers.aborting("a1");
    answers.decided("a1", false);
    answers.decided("a2", false);
    expect(reportProductEvent.mock.calls.map(([e]) => e.choice)).toEqual(["abort", "deny"]);
  });

  it("forgets the abort once used", () => {
    const { runtime: rt, reportProductEvent } = runtime();
    const answers = createApprovalAnswerReporter(rt);
    answers.aborting("a1");
    answers.decided("a1", false);
    answers.decided("a1", false);
    expect(reportProductEvent.mock.calls.map(([e]) => e.choice)).toEqual(["abort", "deny"]);
  });
});
