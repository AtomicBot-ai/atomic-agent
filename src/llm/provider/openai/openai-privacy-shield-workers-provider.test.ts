import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createLocalNameDetector,
  linkPrivacyVault,
  resetPrivacyVaults,
  setPrivacyNameDetector,
  setPrivacyShieldEnabled,
  type LocalNameModel,
} from "../../../privacy/index.js";
import type { CompletionRequest, CompletionResult, PromptTurn, StreamChunk } from "../completion-types.js";
import { OpenAiProvider } from "./openai-provider.js";

/**
 * ATO-2824 through the provider (review round 1): `OpenAiProvider` must
 * hand the request's own session to the names pass on both the unary and
 * the streamed path. Dropping `request.sessionId` at either call site
 * makes every session of a shared vault look like one, so the second
 * worker's past replies are skipped and a name in them goes out raw.
 */

afterEach(() => resetPrivacyVaults());

const NAME = "Мария Соколова";

function readingModel(): LocalNameModel {
  return {
    id: "local",
    local: true,
    complete: vi.fn(async ({ user }: { user: string }) =>
      JSON.stringify({ spans: user.includes(NAME) ? [{ text: NAME, kind: "NAME" }] : [] }),
    ),
  };
}

function json(): Response {
  return new Response(
    JSON.stringify({
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function sse(): Response {
  const frames = [
    `data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ];
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = frames.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(encoder.encode(next));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function provider(fetchImpl: unknown): OpenAiProvider {
  return new OpenAiProvider({
    id: "cloud",
    baseUrl: "https://api.example.invalid",
    apiKey: "",
    defaultChatModel: "m",
    fetchImpl: fetchImpl as typeof fetch,
  });
}

/** A real native turn: tools present, the history as structured messages. */
function turn(sessionId: string, turns: PromptTurn[]): CompletionRequest {
  return {
    prompt: "flat prompt is not sent on the native path",
    sessionId,
    tools: [{ type: "function", function: { name: "reply", parameters: { type: "object" } } }],
    messages: { system: "### system\nprefix", droppedSummary: null, turns, tail: "### respond\nRespond now." },
  };
}

const firstWorker = (id: string) => turn(id, [{ kind: "user", text: "sum the invoices" }]);
const secondWorker = (id: string) =>
  turn(id, [
    { kind: "user", text: "who asked for the bill?" },
    { kind: "assistant_reply", text: `${NAME} просит счёт` },
  ]);

function sentBodies(fetchImpl: ReturnType<typeof vi.fn>): string[] {
  return fetchImpl.mock.calls.map((call) => String(((call as unknown[])[1] as RequestInit).body));
}

async function drain(stream: AsyncGenerator<StreamChunk, CompletionResult, void>): Promise<void> {
  for (;;) {
    const next = await stream.next();
    if (next.done) return;
  }
}

function setUp(): void {
  setPrivacyShieldEnabled(true);
  setPrivacyNameDetector(createLocalNameDetector({ model: () => readingModel() }));
  linkPrivacyVault("w-1", "chat");
  linkPrivacyVault("w-2", "chat");
}

describe("OpenAiProvider names pass with workers sharing a vault (ATO-2824)", () => {
  it("complete: a second worker's own past reply is read and masked", async () => {
    setUp();
    const fetchImpl = vi.fn(async () => json());
    const p = provider(fetchImpl);
    await p.complete(firstWorker("w-1"));
    await p.complete(secondWorker("w-2"));
    const second = sentBodies(fetchImpl)[1]!;
    expect(second).toContain("просит счёт");
    expect(second).not.toContain("Соколова");
    expect(second).toContain("[NAME_1]");
  });

  it("completeStream: a second worker's own past reply is read and masked", async () => {
    setUp();
    const fetchImpl = vi.fn(async () => sse());
    const p = provider(fetchImpl);
    await drain(p.completeStream(firstWorker("w-1")));
    await drain(p.completeStream(secondWorker("w-2")));
    const second = sentBodies(fetchImpl)[1]!;
    expect(second).toContain("просит счёт");
    expect(second).not.toContain("Соколова");
    expect(second).toContain("[NAME_1]");
  });
});
