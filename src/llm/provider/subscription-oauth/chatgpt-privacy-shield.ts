import type { CompletionResult, StreamChunk } from "../completion-types.js";
import {
  createChunkUnmasker,
  unmaskCompletion,
} from "../openai/openai-privacy-shield.js";
import type { PrivacyVault } from "../../../privacy/index.js";

/**
 * Privacy Shield on the ChatGPT sign-in's Responses wire (ATO-3034), the
 * same contract as `openai-privacy-shield.ts` for chat completions:
 *
 *  - Out: `maskResponsesBody` swaps personal data and keys for the
 *    session's placeholders in `instructions` and in every message text
 *    part, function-call argument and function output in `input`. The
 *    system prompt is not only ours: it carries the user's `### persona`,
 *    `working_dir` and the agent's mail address, and the OpenAI wire masks
 *    the system message too (`maskOpenAiBody`). Placeholders are stable
 *    per session, so the prompt cache still holds. Not the tool schemas,
 *    not ids, names, roles or types. Nothing that goes out is unmasked.
 *  - Back: `shieldResponsesStream` puts the values back in the streamed
 *    text and reasoning, and in the final reply and tool-call arguments,
 *    before the runtime shows, stores or runs any of it.
 */

type Item = Record<string, unknown>;

function maskItem(item: Item, mask: (text: string) => string): Item {
  switch (item.type) {
    case "message": {
      if (!Array.isArray(item.content)) return item;
      const content = item.content.map((part: unknown) => {
        if (part === null || typeof part !== "object") return part;
        const text = (part as Item).text;
        return typeof text === "string" ? { ...(part as Item), text: mask(text) } : part;
      });
      return { ...item, content };
    }
    case "function_call":
      return typeof item.arguments === "string" ? { ...item, arguments: mask(item.arguments) } : item;
    case "function_call_output":
      return typeof item.output === "string" ? { ...item, output: mask(item.output) } : item;
    default:
      return item;
  }
}

/**
 * Mask `body.instructions` and `body.input` in place (the body is freshly
 * built per send) with one vault, and count what this request masked
 * (`vault.stats().lastRequest`).
 */
export function maskResponsesBody(body: Record<string, unknown>, vault: PrivacyVault): void {
  vault.beginRequest();
  try {
    const mask = (text: string): string => vault.mask(text);
    if (typeof body.instructions === "string") body.instructions = mask(body.instructions);
    if (Array.isArray(body.input)) {
      body.input = (body.input as unknown[]).map((item) =>
        item !== null && typeof item === "object" ? maskItem(item as Item, mask) : item,
      );
    }
  } finally {
    vault.endRequest();
  }
}

/**
 * `input` items in the chat-completions shape `messageTextsForNames`
 * reads, so the local name pass (ATO-2394) sees the same texts it sees on
 * the OpenAI-compatible wire: user text, tool output, and the replies.
 */
export function responsesInputAsMessages(input: unknown): unknown[] {
  if (!Array.isArray(input)) return [];
  const out: unknown[] = [];
  for (const raw of input) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Item;
    if (item.type === "message" && typeof item.role === "string") {
      out.push({ role: item.role, content: item.content });
    } else if (item.type === "function_call_output" && typeof item.output === "string") {
      out.push({ role: "tool", content: item.output });
    }
  }
  return out;
}

/**
 * `inner` with the placeholders put back: chunk by chunk (a placeholder
 * cut between two chunks is held back until it is whole), then the final
 * result, tool-call arguments included.
 */
export async function* shieldResponsesStream(
  inner: AsyncGenerator<StreamChunk, CompletionResult, void>,
  vault: PrivacyVault,
): AsyncGenerator<StreamChunk, CompletionResult, void> {
  const unmasker = createChunkUnmasker(vault);
  for (;;) {
    const next = await inner.next();
    if (next.done) return unmaskCompletion(next.value, vault);
    const chunk = next.value;
    if (chunk.done) {
      const tail = unmasker.flush();
      if (tail) yield tail;
      yield chunk;
      continue;
    }
    yield unmasker.push(chunk);
  }
}
