import type {
  CompletionResult,
  CompletionUsage,
  OpenAiToolCall,
  StreamChunk,
} from "../completion-types.js";
import { OpenAiHttpError } from "../openai/openai-http.js";
import type { RateLimitWindow } from "../rate-limits.js";
import { parseChatgptEvent, readSseEvents } from "./chatgpt-responses.js";

/** What the fold needs from the provider that opened the stream. */
export interface ChatgptStreamFoldContext {
  readonly providerId: string;
  readonly url: string;
  readonly modelId: string;
  readonly started: number;
  readonly now: () => number;
  /** The provider's latest rate-limit windows (header or stream). */
  readonly rateLimits: () => readonly RateLimitWindow[];
  readonly setRateLimits: (windows: RateLimitWindow[]) => void;
}

/**
 * The ChatGPT backend's Responses SSE folded into stream chunks and one
 * `CompletionResult` (ATO-1448). Moved out of `subscription-oauth-provider.ts`
 * unchanged so that file stays within the size rule.
 */
export async function* foldChatgptStream(
  body: ReadableStream<Uint8Array>,
  ctx: ChatgptStreamFoldContext,
): AsyncGenerator<StreamChunk, CompletionResult, void> {
  let content = "";
  let reasoning = "";
  let messageText = "";
  const toolCalls: OpenAiToolCall[] = [];
  let generationId: string | undefined;
  let usage: CompletionUsage | undefined;
  let modelId: string | null = ctx.modelId;
  let incompleteReason: string | undefined;
  let finished = false;

  for await (const event of readSseEvents(body)) {
    const step = parseChatgptEvent(event.data, ctx.now());
    switch (step.kind) {
      case "text":
        content += step.delta;
        yield { delta: step.delta, reasoningDelta: "", done: false };
        break;
      case "reasoning":
        reasoning += step.delta;
        yield { delta: "", reasoningDelta: step.delta, done: false };
        break;
      case "message_text":
        messageText += step.text;
        break;
      case "tool_call":
        toolCalls.push(step.call);
        break;
      case "created":
        generationId = step.id;
        break;
      case "rate_limits":
        if (step.windows.length > 0) ctx.setRateLimits(step.windows);
        break;
      case "done":
        finished = true;
        incompleteReason = step.incompleteReason;
        usage = step.usage;
        if (step.model) modelId = step.model;
        break;
      case "failure":
        throw new OpenAiHttpError(
          `ChatGPT reported an error in its reply: ${step.failure.message}`,
          step.failure.code === "rate_limit_exceeded" || step.failure.code === "usage_limit_reached" ? 429 : 500,
          ctx.url,
          false,
          null,
          ctx.providerId,
          undefined,
          {
            streamError: step.failure.message,
            ...(generationId ? { generationId } : {}),
          },
        );
      case "ignore":
        break;
    }
    if (finished) break;
  }
  if (!finished) {
    throw new OpenAiHttpError(
      "ChatGPT closed the stream before the reply was complete",
      null,
      ctx.url,
      false,
      null,
      ctx.providerId,
      undefined,
      { streamError: "stream ended early", ...(generationId ? { generationId } : {}) },
    );
  }
  // A reply sent whole, without deltas, still counts.
  if (content.length === 0 && messageText.length > 0) {
    content = messageText;
    yield { delta: messageText, reasoningDelta: "", done: false };
  }
  const truncated = incompleteReason === "max_output_tokens";
  yield { delta: "", reasoningDelta: "", done: true };
  const elapsed = ctx.now() - ctx.started;
  const rateLimits = ctx.rateLimits();
  return {
    content,
    reasoningContent: reasoning,
    stop: !truncated,
    truncated,
    timing: {
      promptMs: 0,
      predictedMs: elapsed,
      promptTokens: usage?.promptTokens ?? 0,
      predictedTokens: usage?.completionTokens ?? 0,
    },
    cacheHitTokens: usage?.cachedTokens ?? 0,
    slotId: -1,
    modelId,
    ...(usage ? { usage } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    finishReason: truncated ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop",
    sentMaxTokens: null,
    ...(rateLimits.length > 0 ? { rateLimits: [...rateLimits] } : {}),
    ...(generationId ? { generationId } : {}),
  };
}
