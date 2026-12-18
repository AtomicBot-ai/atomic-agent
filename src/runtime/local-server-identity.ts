import { LOCAL_PROVIDER_KIND } from "../config/index.js";
import type { ResolvedLlmConfig } from "../llm/provider/index.js";
import { isOllamaEntry } from "../llm/provider/ollama/ollama-context-window.js";
import { isLocalProviderUrl } from "../llm/provider/presets/is-local-provider-url.js";
import type { LocalServerIdentity } from "../llm/reliability/local-server-not-answering.js";

/**
 * Which local server app a link is (`AgentLoopDependencies.describeLocalServer`,
 * ATO-4038): Ollama or LM Studio on this machine, by the preset id or the
 * app's default port (11434, 1234), the same reading `isOllamaEntry` and
 * the presets use. `undefined` means the active text provider. A server
 * on another computer is not one of these: starting an app here would be
 * the wrong advice (`network-server-address.ts` has its words). Our own
 * `llama-server` link has its own sentence (`LocalEngineDownError`).
 */
export function identifyLocalServer(
  providerId: string | undefined,
  llm: Pick<ResolvedLlmConfig, "activeTextProvider" | "providers">,
): LocalServerIdentity | null {
  const id = providerId ?? llm.activeTextProvider;
  const entry = llm.providers.find((provider) => provider.id === id);
  if (entry === undefined || entry.kind === LOCAL_PROVIDER_KIND) return null;
  const url = entry.baseUrl ?? entry.url;
  if (!url || !isLocalProviderUrl(url)) return null;
  if (isOllamaEntry({ id: entry.id, url })) return { app: "ollama", url };
  if (entry.id === "lmstudio" || portOf(url) === "1234") return { app: "lmstudio", url };
  return null;
}

function portOf(url: string): string | null {
  try {
    return new URL(url).port;
  } catch {
    return null;
  }
}
