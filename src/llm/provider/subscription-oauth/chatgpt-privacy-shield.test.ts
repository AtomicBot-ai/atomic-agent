import { afterEach, describe, expect, it } from "vitest";

import { privacyVaultFor, resetPrivacyVaults } from "../../../privacy/index.js";
import { maskResponsesBody, responsesInputAsMessages } from "./chatgpt-privacy-shield.js";

afterEach(() => resetPrivacyVaults());

describe("maskResponsesBody (ATO-3034)", () => {
  it("masks instructions, message text, call arguments and outputs, never ids or names", () => {
    const body: Record<string, unknown> = {
      instructions: "### persona\nwrite as ops@ours.io\nworking_dir: /Users/ivan/work",
      tools: [{ type: "function", name: "send", description: "to x@y.io" }],
      input: [
        { type: "message", role: "developer", content: [{ type: "input_text", text: "cc ops@ours.io" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "to a@b.io" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok a@b.io" }] },
        { type: "function_call", call_id: "c@d.io", name: "send", arguments: '{"to":"a@b.io"}' },
        { type: "function_call_output", call_id: "c@d.io", output: "sent to a@b.io" },
      ],
    };
    maskResponsesBody(body, privacyVaultFor("s"));
    const input = body.input as Array<{
      content?: Array<{ text: string }>;
      arguments?: string;
      call_id?: string;
      output?: string;
    }>;
    // The system prompt shares the vault with the input: one value, one placeholder.
    expect(body.instructions).not.toContain("ops@ours.io");
    expect(body.instructions).toContain("[EMAIL_1]");
    expect(input[0]!.content![0]!.text).toBe("cc [EMAIL_1]");
    expect(input[1]!.content![0]!.text).toBe("to [EMAIL_2]");
    expect(input[2]!.content![0]!.text).toBe("ok [EMAIL_2]");
    expect(input[3]!.arguments).toBe('{"to":"[EMAIL_2]"}');
    expect(input[3]!.call_id).toBe("c@d.io");
    expect(input[4]!.output).toBe("sent to [EMAIL_2]");
    expect(JSON.stringify(body.tools)).toContain("x@y.io");
    expect(privacyVaultFor("s").stats().lastRequest).toBe(2);
  });

  it("masks the instructions with no input at all", () => {
    const body: Record<string, unknown> = { instructions: "reply to ops@ours.io" };
    maskResponsesBody(body, privacyVaultFor("s"));
    expect(body.instructions).toBe("reply to [EMAIL_1]");
  });

  it("gives the name pass user text, tool output and replies in the chat shape", () => {
    const messages = responsesInputAsMessages([
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      { type: "function_call", call_id: "1", name: "x", arguments: "{}" },
      { type: "function_call_output", call_id: "1", output: "done" },
    ]);
    expect(messages).toEqual([
      { role: "user", content: [{ type: "input_text", text: "hi" }] },
      { role: "tool", content: "done" },
    ]);
  });
});
