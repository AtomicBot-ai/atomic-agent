import { describe, expect, it } from "vitest";

import {
  assistantReplyTurn,
  stoppedTurnMarker,
  steeredUserTurn,
  toolResultTurn,
  userTurn,
  type ConversationTurn,
} from "../../session/index.js";
import { readPostReplyTurnFacts } from "./post-reply-turn-facts.js";

function ok(tool: string): ConversationTurn {
  return toolResultTurn({ tool, status: "ok", summary: "fine" });
}

describe("post-reply turn facts", () => {
  it("counts only the last macro-turn's tools and finds its request", () => {
    const turns: ConversationTurn[] = [
      userTurn("old"),
      toolResultTurn({ tool: "os.fs.read", status: "error", summary: "nope" }),
      assistantReplyTurn("done"),
      userTurn("summarize my inbox"),
      ok("os.email.inbox"),
      steeredUserTurn("only unread"),
      ok("os.fs.write"),
      ok("reply"),
      assistantReplyTurn("here it is"),
    ];
    expect(readPostReplyTurnFacts({ turns, status: "pending" })).toEqual({
      replied: true,
      stoppedByCeiling: false,
      okTools: 2,
      failedTools: 0,
      request: "summarize my inbox",
    });
  });

  it("is not a reply when the turn was stopped or failed", () => {
    const stopped = [userTurn("x"), ok("os.fs.read"), stoppedTurnMarker()];
    expect(readPostReplyTurnFacts({ turns: stopped, status: "pending" }).replied).toBe(false);
    const failed = [userTurn("x"), assistantReplyTurn("Turn failed")];
    expect(readPostReplyTurnFacts({ turns: failed, status: "failed" }).replied).toBe(false);
    expect(readPostReplyTurnFacts({ turns: [userTurn("x")], status: "pending" }).replied).toBe(false);
  });

  it("carries a ceiling stop from the caller", () => {
    const turns = [userTurn("x"), assistantReplyTurn("partial")];
    expect(readPostReplyTurnFacts({ turns, status: "pending" }, true).stoppedByCeiling).toBe(true);
  });

  it("repeats a slash command's whole rendered text, not only the typed arguments", () => {
    const rendered = "Review the changes in src/foo for bugs and list them by file.";
    const turns: ConversationTurn[] = [
      { kind: "user", text: rendered, namedPathsText: "src/foo", at: 1 },
      ok("os.git.diff"),
      assistantReplyTurn("3 issues"),
    ];
    expect(readPostReplyTurnFacts({ turns, status: "pending" }).request).toBe(rendered);
  });
});
