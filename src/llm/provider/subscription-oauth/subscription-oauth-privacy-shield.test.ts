import { afterEach, describe, expect, it, vi } from "vitest";

import {
  privacyShieldTotals,
  resetPrivacyVaults,
  setPrivacyShieldEnabled,
} from "../../../privacy/index.js";
import type { StreamChunk } from "../completion-types.js";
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

afterEach(() => resetPrivacyVaults());

describe("Privacy Shield on the ChatGPT sign-in (ATO-3034)", () => {
  it("masks the input before it leaves and leaves instructions alone", async () => {
    setPrivacyShieldEnabled(true);
    const { provider, fetchImpl } = setup([COMPLETED]);
    await provider.complete({ prompt: PROMPT, sessionId: "s-1" });
    const sent = fetchImpl.mock.calls[0]![1].body;
    expect(sent).not.toContain("ivan@example.org");
    expect(sent).not.toContain("4111111111111111");
    expect(sent).toContain("[EMAIL_1]");
    expect(sent).toContain("[CARD_1]");

    resetPrivacyVaults();
    const off = setup([COMPLETED]);
    await off.provider.complete({ prompt: PROMPT, sessionId: "s-1" });
    const plain = JSON.parse(off.fetchImpl.mock.calls[0]![1].body) as { instructions: unknown };
    expect((JSON.parse(sent) as { instructions: unknown }).instructions).toEqual(plain.instructions);
    expect(privacyShieldTotals().masked).toBe(0);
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
