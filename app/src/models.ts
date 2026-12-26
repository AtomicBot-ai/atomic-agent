// Local models (the agent's `models list` table) and cloud providers.

export interface LocalModel { id: string; family: string; size: string; context: string; downloaded: boolean; active: boolean; note?: string }

/** Rows of `atomic-agent models list` (src/cli/models-handlers.ts runLocalModelsList). */
export function parseModelsList(text: string): LocalModel[] {
  return text.split("\n").slice(1).flatMap((line) => {
    const cells = line.split(" | ");
    if (cells.length < 6) return [];
    const [id, family, size, context, dl] = cells.map((c) => c.trim());
    const rest = cells.slice(5).join(" | ");
    const note = /\((.*)\)\s*$/.exec(rest)?.[1];
    return id ? [{ id, family, size, context, downloaded: dl === "yes", active: rest.trimStart().startsWith("*"), ...(note ? { note } : {}) }] : [];
  });
}

export const PROVIDER_KINDS = [
  { kind: "openai-compatible", label: "OpenAI-compatible (any /v1 server)", needsUrl: true },
  { kind: "openrouter", label: "OpenRouter", needsUrl: false },
  { kind: "gemini", label: "Google Gemini", needsUrl: false },
  { kind: "aimlapi", label: "AI/ML API", needsUrl: false },
] as const;

/** The environment name a provider's key is saved under (the agent accepts *_KEY names). */
export const secretNameFor = (id: string) => `FW_${id.toUpperCase().replace(/-/g, "_")}_API_KEY`;

export interface ProviderDraft { id: string; kind: string; baseUrl: string; model: string; key: string }

/** The provider entry to add, or what is wrong with the draft. */
export function providerEntry(d: ProviderDraft, taken: string[]): Record<string, unknown> | string {
  const id = d.id.trim();
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) return "Use a short id: lowercase letters, digits and dashes, starting with a letter.";
  if (id === "local-llama" || taken.includes(id)) return `A provider named ${id} already exists.`;
  const kind = PROVIDER_KINDS.find((k) => k.kind === d.kind);
  if (!kind) return "Choose a provider type.";
  const url = d.baseUrl.trim();
  if (kind.needsUrl && !/^https?:\/\/\S+$/.test(url)) return "Give the server's address, ending in /v1 (for example http://127.0.0.1:8080/v1).";
  if (!d.model.trim()) return "Give the model name the provider expects.";
  return {
    id, kind: d.kind, ...(url ? { baseUrl: url } : {}), defaultChatModel: d.model.trim(),
    ...(d.key.trim() ? { apiKeyEnvVar: secretNameFor(id) } : {}),
  };
}
