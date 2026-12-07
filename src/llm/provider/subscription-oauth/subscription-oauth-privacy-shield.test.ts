import { afterEach, describe, expect, it, vi } from "vitest";

import {
  privacyShieldTotals,
  privacyVaultFor,
  resetPrivacyVaults,
  setPrivacyShieldEnabled,
} from "../../../privacy/index.js";
import type { CompletionRequest, CompletionResult, StreamChunk } from "../completion-types.js";
import type { OAuthTokens, TokenStore } from "./oauth-types.js";
import { SubscriptionOAuthProvider, type ResponsesFetch } from "./subscription-oauth-provider.js";

// ATO-3034: the ChatGPT sign-in used to send personal data as written
// while Privacy Shield was on. These fail with the masking removed.

const jwt = (payload: Record<string, unknown>): string =>
  [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "sig",
  ].join(".");

const tokens: OAuthTokens = {
  accessToken: "access-1",
  refreshToken: "rt",
  idToken: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-9" } }),
};

function sse(...events: unknown[]): ReadableStream<Uint8Array> {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

const COMPLETED = {
  type: "response.completed",
  response: { id: "resp_1", usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } },
};

function setup(events: unknown[]) {
  const store: TokenStore = { load: async () => tokens, save: async () => {}, clear: async () => {} };
  const fetchImpl = vi.fn<ResponsesFetch>();
  fetchImpl.mockResolvedValueOnce({
    status: 200,
    ok: true,
    headers: new Headers(),
    body: sse(...events),
    text: async () => "",
  });
  const provider = new SubscriptionOAuthProvider({
    id: "chatgpt-sub",
    store,
    refresher: { getValidTokens: async () => tokens, refresh: async () => tokens },
    fetch: fetchImpl,
  });
  return { provider, fetchImpl };
}

const PROMPT = "mail ivan@example.org, card 4111111111111111";

const TOOL = {
  type: "function",
  function: { name: "email__send", description: "Send mail", parameters: { type: "object", properties: {} } },
};

/** A real turn's shape: tools present, so the stable prefix goes out as `instructions`. */
const NATIVE_TURN: CompletionRequest = {
  prompt: "flat",
  tools: [TOOL],
  sessionId: "s-1",
  messages: {
    system: [
      "### persona",
      "Sign every mail as Ivan Petrov, ivan@example.org, +1 415 555 0134.",
      "### capabilities",
      "working_dir: C:\\Users\\Ivan Petrov\\notes",
      "email: atag-1a2b3c@atomicmail.ai",
    ].join("\n"),
    droppedSummary: null,
    turns: [
      { kind: "user", text: "mail ivan@example.org the notes" },
      { kind: "assistant_tool_call", tool: "email.send", args: { to: "ivan@example.org" }, callId: "call_a" },
      { kind: "tool_result", tool: "email.send", status: "ok", body: "sent to ivan@example.org", truncated: false, callId: "call_a" },
    ],
    tail: "Respond now.",
  },
};

const RAW_VALUES = [
  "ivan@example.org",
  "+1 415 555 0134",
  "atag-1a2b3c@atomicmail.ai",
  "Ivan Petrov",
];

async function drain(stream: AsyncGenerator<StreamChunk, CompletionResult, void>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for (let next = await stream.next(); !next.done; next = await stream.next()) chunks.push(next.value);
  return chunks;
}

afterEach(() => resetPrivacyVaults());

describe("Privacy Shield on the ChatGPT sign-in (ATO-3034)", () => {
  it("masks the input before it leaves", async () => {
    setPrivacyShieldEnabled(true);
    const { provider, fetchImpl } = setup([COMPLETED]);
    await provider.complete({ prompt: PROMPT, sessionId: "s-1" });
    const sent = fetchImpl.mock.calls[0]![1].body;
    expect(sent).not.toContain("ivan@example.org");
    expect(sent).not.toContain("4111111111111111");
    expect(sent).toContain("[EMAIL_1]");
    expect(sent).toContain("[CARD_1]");
  });

  it("masks the instructions of a real turn with the same vault as the input (G2-2171-1)", async () => {
    setPrivacyShieldEnabled(true);
    // As if the local name pass had found the name in an earlier message.
    privacyVaultFor("s-1").learn([{ value: "Ivan Petrov", kind: "NAME" }]);
    const { provider, fetchImpl } = setup([COMPLETED]);
    await provider.complete(NATIVE_TURN);
    const sent = JSON.parse(fetchImpl.mock.calls[0]![1].body) as {
      instructions: string;
      input: Array<{ type: string; arguments?: string; output?: string }>;
      tools?: unknown[];
    };
    for (const raw of RAW_VALUES) {
      expect(sent.instructions).not.toContain(raw);
      expect(JSON.stringify(sent.input)).not.toContain(raw);
    }
    expect(sent.instructions).toContain("### persona");
    // One value, one placeholder, in the system prompt and in the history alike.
    const email = /\[EMAIL_\d+\]/.exec(sent.instructions)![0];
    expect(sent.input.find((i) => i.type === "function_call")!.arguments).toContain(email);
    expect(sent.input.find((i) => i.type === "function_call_output")!.output).toContain(email);
    expect(sent.tools).toHaveLength(1);
  });

  it("sends a real turn's instructions as written with the shield off", async () => {
    const { provider, fetchImpl } = setup([COMPLETED]);
    await provider.complete(NATIVE_TURN);
    const sent = JSON.parse(fetchImpl.mock.calls[0]![1].body) as { instructions: string };
    expect(sent.instructions).toBe(NATIVE_TURN.messages!.system);
    expect(privacyShieldTotals().masked).toBe(0);
  });

  it("puts the values back in the reasoning of a real turn", async () => {
    setPrivacyShieldEnabled(true);
    const { provider } = setup([
      { type: "response.reasoning_summary_text.delta", delta: "Mail goes to [EMAIL_1]" },
      COMPLETED,
    ]);
    const stream = provider.completeStream(NATIVE_TURN);
    const chunks = await drain(stream);
    expect(chunks.map((c) => c.reasoningDelta).join("")).toBe("Mail goes to ivan@example.org");
  });

  it("sends the body as before with the shield off", async () => {
    const { provider, fetchImpl } = setup([COMPLETED]);
    await provider.complete({ prompt: PROMPT, sessionId: "s-1" });
    expect(fetchImpl.mock.calls[0]![1].body).toContain("ivan@example.org");
  });

  it("puts the values back in the streamed text and the tool-call arguments", async () => {
    setPrivacyShieldEnabled(true);
    const { provider } = setup([
      // The placeholder is cut between two deltas on purpose.
      { type: "response.output_text.delta", delta: "Writing to [EMA" },
      { type: "response.output_text.delta", delta: "IL_1] now" },
      {
        type: "response.output_item.done",
        item: { type: "function_call", call_id: "call_1", name: "email__send", arguments: '{"to":"[EMAIL_1]"}' },
      },
      COMPLETED,
    ]);
    const stream = provider.completeStream({ prompt: PROMPT, sessionId: "s-1" });
    const chunks: StreamChunk[] = [];
    let next = await stream.next();
    while (!next.done) {
      chunks.push(next.value);
      next = await stream.next();
    }
    const streamed = chunks.map((c) => c.delta).join("");
    expect(streamed).toBe("Writing to ivan@example.org now");
    expect(streamed).not.toContain("[EMA");
    expect(next.value.content).toBe("Writing to ivan@example.org now");
    expect(next.value.toolCalls?.[0]?.function.arguments).toBe('{"to":"ivan@example.org"}');
    expect(privacyShieldTotals().masked).toBeGreaterThanOrEqual(2);
  });
});
