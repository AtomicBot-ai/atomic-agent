import type { PrivacyVault } from "../../../privacy/index.js";
import type { VisionResult } from "../llm-provider.js";

/**
 * Privacy Shield on the describe calls (ATO-3948). `vision.describe` and
 * `audio.listen` send their own prompt to the provider beside the image,
 * outside the turn body `maskOpenAiBody` covers. The model wrote that
 * prompt from the conversation, and its tool arguments were unmasked on
 * the way back (`unmaskToolCalls`), so it can carry the real values the
 * turn itself only ever sent as placeholders.
 *
 * Out: the prompt is masked with the session's vault, so a value gets the
 * same placeholder it has in the chat. Back: the description is unmasked
 * before the tool result is shown or stored. The image bytes are not
 * touched: the shield masks text, not pixels or sound.
 */
export async function describeShielded<R extends { prompt: string }>(
  vault: PrivacyVault | null,
  request: R,
  send: (request: R) => Promise<VisionResult>,
): Promise<VisionResult> {
  if (vault === null) return send(request);
  vault.beginRequest();
  const prompt = vault.mask(request.prompt);
  vault.endRequest();
  const result = await send(prompt === request.prompt ? request : { ...request, prompt });
  if (vault.isEmpty) return result;
  const text = vault.unmask(result.text);
  return text === result.text ? result : { ...result, text };
}
