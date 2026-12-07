import { describe, expect, it } from "vitest";

import {
  assistantReplyTurn,
  assistantToolCallTurn,
  toolResultTurn,
  userTurn,
  type ConversationTurn,
} from "../session/conversation-turn.js";
import { countTurnToolCalls } from "./count-turn-tool-calls.js";

const call = (tool: string): ConversationTurn => assistantToolCallTurn({ tool, args: {} });
const result = (tool: string): ConversationTurn =>
  toolResultTurn({ tool, status: "ok", summary: "done" });

describe("countTurnToolCalls (ATO-4571)", () => {
  it("counts only the calls of the turn that just ended", () => {
    const turns = [
      userTurn("earlier"),
      call("os.fs.read"),
      result("os.fs.read"),
      assistantReplyTurn("earlier answer"),
      userTurn("now"),
      call("os.fs.list"),
      result("os.fs.list"),
      call("os.fs.read"),
      result("os.fs.read"),
      call("os.shell.run"),
      result("os.shell.run"),
      assistantReplyTurn("answer"),
    ];
    expect(countTurnToolCalls(turns)).toBe(3);
  });

  it("is 0 for a turn that replied straight away", () => {
    const turns = [
      userTurn("earlier"),
      call("os.fs.read"),
      result("os.fs.read"),
      assistantReplyTurn("earlier answer"),
      userTurn("hi"),
      assistantReplyTurn("hello"),
    ];
    expect(countTurnToolCalls(turns)).toBe(0);
  });

  it("does not count the previous turn when this one stopped before any reply", () => {
    const turns = [
      userTurn("earlier"),
      call("os.fs.read"),
      result("os.fs.read"),
      assistantReplyTurn("earlier answer"),
      userTurn("stopped at once"),
    ];
    expect(countTurnToolCalls(turns)).toBe(0);
  });

  it("keeps counting across a steer and a progress note", () => {
    const turns = [
      userTurn("go"),
      call("os.fs.read"),
      result("os.fs.read"),
      assistantReplyTurn("(still reading)", { progressNote: true }),
      userTurn("also check the tests"),
      call("os.shell.run"),
      result("os.shell.run"),
      assistantReplyTurn("done"),
    ];
    expect(countTurnToolCalls(turns)).toBe(2);
  });

  it("counts a failed turn that left no reply", () => {
    const turns = [userTurn("go"), call("os.fs.read"), result("os.fs.read"), call("os.fs.read")];
    expect(countTurnToolCalls(turns)).toBe(2);
  });
});
