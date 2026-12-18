/**
 * Id tokens that name a model the chat route cannot talk to. A raw
 * `/v1/models` list carries every model the key can reach: Groq's holds
 * text-to-speech (`playai-tts`, `canopylabs/orpheus-*`), speech-to-text
 * (`whisper-large-v3`, `distil-whisper-*`) and prompt classifiers
 * (`meta-llama/llama-prompt-guard-2-22m`, `openai/gpt-oss-safeguard-20b`),
 * and picking one fails on the first message. Same family as the
 * OpenRouter picker's own exclusions (`openrouter-chat-score.ts`).
 *
 * Matched per token (the id split on anything not a letter or digit), so
 * `tts` hides `gpt-4o-mini-tts` but not an id that merely contains the
 * letters. `embed` and `rerank` are prefixes (`embedding`, `reranker`);
 * `guard` is a suffix (`llama-guard`, `safeguard`, `llamaguard`).
 *
 * Used by the model pickers and by the credential check's fallback probe
 * (`verify/pick-probe-models.ts`, ATO-3678).
 *
 * Applied to live ids only: the bundled catalog and an entry's
 * `userModels` are lists someone chose, and stay as they are.
 */
const NON_CHAT_TOKEN =
  /^(?:embed|rerank)|^(?:moderation|ocr|tts|transcribe|whisper|orpheus|playai)$|guard$/;

export function isNonChatModelId(id: string): boolean {
  return id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => token.length > 0 && NON_CHAT_TOKEN.test(token));
}
