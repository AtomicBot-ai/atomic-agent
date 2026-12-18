import { getConfig } from "../../../config/index.js";
import { apiKeyForUrl } from "../../../local-llm/server/managed-api-key.js";
import { LlamaServerClient } from "../../llama-server-client.js";
import { isForeignLlamaServer } from "../../run-mode/foreign-llama-server.js";
import { LlamaServerProvider } from "../llama-server/llama-server-provider.js";
import type { LlmProvider } from "../llm-provider.js";
import type { ProviderFactoryContext } from "./provider-types.js";

/**
 * The client a `llama-server` entry completes through (ATO-3450).
 *
 * The runtime hands every `llama-server` entry one shared client, built
 * for the main local server (`localModels.url`); it also carries that
 * server's measured speed and slot pool. An entry on another server (a
 * second llama.cpp, another machine over the network) used that shared
 * client too, so its replies came from the main server while only its
 * health, vision and audio calls reached its own address. Such an entry
 * gets a client of its own, built once per provider instance, pointed at
 * its `url`: the same construction the worker label probe uses
 * (`servedModelOf`, ATO-1562).
 *
 * The key: the entry's own, else whatever `apiKeyForUrl` knows for that
 * address, else none. An empty string, not `undefined`, for none: the
 * client falls back to `localModels.apiKey` on a missing key, and the
 * managed daemons' key must not be sent to another host (#582).
 */
export function resolveLlamaServerClient(ctx: ProviderFactoryContext): {
  client: LlamaServerClient;
  foreign: boolean;
} {
  const config = getConfig();
  const url = ctx.entry.url;
  if (url === undefined || !isForeignLlamaServer(ctx.entry, config.localModels.url)) {
    return { client: ctx.llamaClient ?? new LlamaServerClient(), foreign: false };
  }
  const client = new LlamaServerClient({
    baseUrl: url,
    apiKey: ctx.entry.apiKey ?? apiKeyForUrl(url, config) ?? "",
    requestTimeoutMs:
      ctx.entry.requestTimeoutMs ?? config.localModels.requestTimeoutMs,
    logger: ctx.logger,
  });
  return { client, foreign: true };
}

/** The `llama-server` provider kind's factory. */
export function createLlamaServerProvider(ctx: ProviderFactoryContext): LlmProvider {
  const { client, foreign } = resolveLlamaServerClient(ctx);
  const getProfile =
    ctx.getProfile ??
    (() => {
      throw new Error("llama-server provider requires getProfile");
    });
  const config = getConfig();
  return new LlamaServerProvider(client, {
    id: ctx.entry.id,
    getProfile,
    visionEnabledByConfig: config.vision.enabled,
    visionAutoDetect: config.vision.autoDetect,
    maxImageBytes: config.vision.maxImageBytes,
    maxImagesPerCall: config.vision.maxImagesPerCall,
    baseUrlOverride: ctx.entry.url,
    // The vision call's whole-request budget. Unforwarded it fell back
    // to the provider's own hardcoded 120 s, which no knob reached,
    // while text completions against the same server followed
    // `localModels.requestTimeoutMs`, the entry's override first, as
    // the openai-compatible kind does.
    requestTimeoutMs:
      ctx.entry.requestTimeoutMs ?? config.localModels.requestTimeoutMs,
    ...(ctx.getModelId ? { getModelId: ctx.getModelId } : {}),
    // ATO-3451: the profile and model id handed in describe the main
    // server's model, not this server's.
    foreignServer: foreign,
    logger: ctx.logger,
  });
}
