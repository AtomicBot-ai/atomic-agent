import { afterEach, describe, expect, it, vi } from "vitest";

import { privacyVaultFor, resetPrivacyVaults, setPrivacyShieldEnabled } from "../../../privacy/index.js";
import { OpenAiProvider } from "./openai-provider.js";
import { describeShielded } from "./openai-privacy-shield-vision.js";

afterEach(() => {
  setPrivacyShieldEnabled(false);
  resetPrivacyVaults();
});

const EMAIL = "jane.doe@example.com";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function json(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function describeReply(text: string): Response {
  return json({ model: "m", choices: [{ index: 0, message: { role: "assistant", content: text } }] });
}

function provider(fetchImpl: unknown, baseUrl = "https://api.example.invalid"): OpenAiProvider {
  return new OpenAiProvider({
    id: "cloud",
    baseUrl,
    apiKey: "",
    defaultChatModel: "m",
    supportsVision: true,
    fetchImpl: fetchImpl as typeof fetch,
  });
}

function sentPrompt(fetchImpl: ReturnType<typeof vi.fn>): string {
  const body = JSON.parse(String((fetchImpl.mock.calls[0]?.[1] as RequestInit).body)) as {
    messages: Array<{ content: Array<{ type: string; text?: string }> }>;
  };
  return body.messages[0]!.content.find((part) => part.type === "text")!.text!;
}

describe("describeShielded (ATO-3948)", () => {
  it("masks the prompt with the vault and unmasks the description", async () => {
    const vault = privacyVaultFor("s1");
    vault.mask(`chat mentioned ${EMAIL}`);
    const send = vi.fn(async (request: { prompt: string }) => ({
      text: `Badge reads [EMAIL_1]; asked: ${request.prompt}`,
      durationMs: 1,
    }));
    const result = await describeShielded(vault, { prompt: `Is ${EMAIL} on the badge?` }, send);
    expect(send.mock.calls[0]![0].prompt).toBe("Is [EMAIL_1] on the badge?");
    expect(result.text).toBe(`Badge reads ${EMAIL}; asked: Is ${EMAIL} on the badge?`);
  });

  it("sends the request as it is without a vault", async () => {
    const request = { prompt: `Is ${EMAIL} on the badge?` };
    const send = vi.fn(async (_sent: typeof request) => ({ text: "ok", durationMs: 1 }));
    await describeShielded(null, request, send);
    expect(send.mock.calls[0]![0]).toBe(request);
  });
});

describe("OpenAiProvider.describeImage with Privacy Shield (ATO-3948)", () => {
  it("sends the prompt masked with the chat's vault and returns the description unmasked", async () => {
    setPrivacyShieldEnabled(true);
    const fetchImpl = vi.fn(async () => describeReply("The badge says [EMAIL_1]."));
    const result = await provider(fetchImpl).describeImage({
      prompt: `Does the badge say ${EMAIL}?`,
      images: [{ id: 1, bytes: PNG, mimeType: "image/png" }],
      sessionId: "chat-1",
    });
    expect(sentPrompt(fetchImpl)).toBe("Does the badge say [EMAIL_1]?");
    expect(sentPrompt(fetchImpl)).not.toContain(EMAIL);
    expect(result.text).toBe(`The badge says ${EMAIL}.`);
    // The chat's own vault holds the value: the same placeholder as in its turns.
    expect(privacyVaultFor("chat-1").mask(EMAIL)).toBe("[EMAIL_1]");
  });

  it("sends the prompt as written with the shield off", async () => {
    const fetchImpl = vi.fn(async () => describeReply("ok"));
    await provider(fetchImpl).describeImage({
      prompt: `Does the badge say ${EMAIL}?`,
      images: [{ id: 1, bytes: PNG, mimeType: "image/png" }],
      sessionId: "chat-1",
    });
    expect(sentPrompt(fetchImpl)).toBe(`Does the badge say ${EMAIL}?`);
  });

  it("never masks for a server on this machine", async () => {
    setPrivacyShieldEnabled(true);
    const fetchImpl = vi.fn(async () => describeReply("ok"));
    await provider(fetchImpl, "http://127.0.0.1:1234").describeImage({
      prompt: `Does the badge say ${EMAIL}?`,
      images: [{ id: 1, bytes: PNG, mimeType: "image/png" }],
      sessionId: "chat-1",
    });
    expect(sentPrompt(fetchImpl)).toBe(`Does the badge say ${EMAIL}?`);
  });
});
