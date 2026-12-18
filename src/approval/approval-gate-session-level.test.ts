import { describe, expect, it } from "vitest";
import { ApprovalGate, type ApprovalRequest } from "./approval-gate.js";

/**
 * ATO-4205: the desktop's mode chip picks a stance for the chat it sits
 * in. Bypass in chat A must leave chat B asking, and the hard limits
 * (`askEveryLevel`) hold in A exactly as they do at the standing level.
 */
describe("ApprovalGate per-session level", () => {
  const shell = (sessionId: string) => ({
    sessionId,
    tool: "os.shell.run",
    category: "shell" as const,
    reason: "runs a command",
    preview: "make build",
  });

  /** A gate at level 1 that records every prompt and denies it. */
  function askingGate(): { gate: ApprovalGate; asked: ApprovalRequest[] } {
    const asked: ApprovalRequest[] = [];
    const gate: ApprovalGate = new ApprovalGate({
      level: 1,
      emit: (req) => {
        asked.push(req);
        gate.resolve({ approvalId: req.approvalId, approved: false, reason: "no" });
      },
    });
    return { gate, asked };
  }

  it("Bypass in one chat runs it unasked while another chat still asks", async () => {
    const { gate, asked } = askingGate();
    gate.setSessionLevel("chat-a", 5);

    const inA = await gate.request(shell("chat-a"));
    expect(inA).toMatchObject({ approved: true, reason: "auto-approved (level 5)" });

    const inB = await gate.request(shell("chat-b"));
    expect(inB.approved).toBe(false);
    expect(asked.map((r) => r.sessionId)).toEqual(["chat-b"]);

    // The standing level, the default for every other chat, did not move.
    expect(gate.getLevel()).toBe(1);
    expect(gate.getLevel("chat-a")).toBe(5);
    expect(gate.getLevel("chat-b")).toBe(1);
  });

  it("a chat can be stricter than the standing level", async () => {
    const { gate, asked } = askingGate();
    gate.setLevel(5);
    gate.setSessionLevel("careful", 1);
    expect((await gate.request(shell("careful"))).approved).toBe(false);
    expect((await gate.request(shell("other"))).approved).toBe(true);
    expect(asked.map((r) => r.sessionId)).toEqual(["careful"]);
  });

  it("askEveryLevel still asks in a chat set to Bypass", async () => {
    const { gate, asked } = askingGate();
    gate.setSessionLevel("chat-a", 5);
    const decision = await gate.request({ ...shell("chat-a"), category: "shell_dangerous", askEveryLevel: true });
    expect(decision.approved).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it("null drops the chat's own level and clearSessionGrants does too", async () => {
    const { gate } = askingGate();
    gate.setSessionLevel("chat-a", 5);
    gate.setSessionLevel("chat-a", null);
    expect(gate.sessionLevel("chat-a")).toBeUndefined();
    expect(gate.getLevel("chat-a")).toBe(1);

    gate.setSessionLevel("chat-a", 4);
    gate.clearSessionGrants("chat-a");
    expect(gate.getLevel("chat-a")).toBe(1);
  });

  it("a fusion worker runs at its orchestrator chat's level", async () => {
    const { gate, asked } = askingGate();
    gate.setSessionLevel("chat-a", 5);
    gate.followDeclined("s-w-1", "chat-a");
    expect((await gate.request(shell("s-w-1"))).approved).toBe(true);
    gate.followDeclined("s-w-2", "chat-b");
    expect((await gate.request(shell("s-w-2"))).approved).toBe(false);
    expect(asked.map((r) => r.sessionId)).toEqual(["s-w-2"]);
  });

  it("wouldPrompt answers per chat", () => {
    const { gate } = askingGate();
    gate.setSessionLevel("chat-a", 5);
    expect(gate.wouldPrompt("chat-a", "shell")).toBe(false);
    expect(gate.wouldPrompt("chat-b", "shell")).toBe(true);
  });
});
