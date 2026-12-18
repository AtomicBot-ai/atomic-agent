import type { CompletionRequest, CompletionResult, StreamChunk } from "../completion-types.js";
import { learnNamesForRequest, shieldVaultFor } from "../openai/openai-privacy-shield.js";
import type { PrivacyVault } from "../../../privacy/index.js";
import { buildChatgptResponsesBody } from "./chatgpt-responses.js";
import {
  maskResponsesBody,
  responsesInputAsMessages,
  shieldResponsesStream,
} from "./chatgpt-privacy-shield.js";

/**
 * The request body as it goes out: built, then masked with the session's
 * vault when Privacy Shield is on (ATO-3034). Off, it is byte for byte the
 * body the provider always sent.
 */
export function chatgptWireBody(
  request: CompletionRequest,
  model: string,
  vault: PrivacyVault | null,
): string {
  const built = buildChatgptResponsesBody(request, { model });
  if (vault) maskResponsesBody(built, vault);
  return JSON.stringify(built);
}

/**
 * Privacy Shield around one ChatGPT turn (ATO-3034): one vault for the
 * body and the reply, as `OpenAiProvider` does. The local name pass reads
 * the unmasked input first; `send` builds and masks the body with the
 * same vault; the reply comes back with the values put in again.
 */
export async function* shieldChatgptTurn(
  request: CompletionRequest,
  model: string,
  send: (vault: PrivacyVault | null) => AsyncGenerator<StreamChunk, CompletionResult, void>,
): AsyncGenerator<StreamChunk, CompletionResult, void> {
  const vault = shieldVaultFor(request.sessionId, false);
  if (vault === null) return yield* send(null);
  await learnNamesForRequest(
    vault,
    () => responsesInputAsMessages(buildChatgptResponsesBody(request, { model }).input),
    request.signal,
    request.sessionId,
  );
  return yield* shieldResponsesStream(send(vault), vault);
}
