import { describe, expect, it } from "vitest";
import type { AtomicAgentConfig } from "../../../config/index.js";
import { getConfig } from "../../../config/index.js";
import { ProviderRegistry, registerProviderKind } from "./provider-registry.js";

/**
 * ATO-3920: a running turn holds its primary's instance, so a switch, a
 * rebuild for another model or a removal mid-turn closes the old instance
 * only once that turn lets go.
 */
const KIND = "test-turn-hold-kind";

function fixture() {
  const closed: string[] = [];
  let builds = 0;
  registerProviderKind(KIND, ({ entry }) => {
    const tag = `${entry.id}#${(builds += 1)}`;
    return {
      id: entry.id,
      name: tag,
      close: async () => { closed.push(tag); },
    } as never;
  });
  const config = {
    ...getConfig(),
    llm: {
      activeTextProvider: "cloud-a",
      activeEmbeddingProvider: "local-llama-embed",
      toolTransport: "auto" as const,
      providers: [
        { id: "cloud-a", kind: KIND, baseUrl: "https://a.example.invalid", defaultChatModel: "model-a", apiKey: "k" },
        { id: "cloud-b", kind: KIND, baseUrl: "https://b.example.invalid", defaultChatModel: "model-b", apiKey: "k" },
      ],
    },
  } as AtomicAgentConfig;
  const ctx = {
    config,
    llamaClient: {} as never,
    getProfile: () => ({}) as never,
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as never,
  };
  return { closed, config, ctx };
}

describe("ProviderRegistry.holdForTurn (ATO-3920)", () => {
  it("does not close the previous active provider while a turn holds it", async () => {
    const { closed, config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    const held = registry.getProvider("cloud-a")!;
    const release = registry.holdForTurn("cloud-a");

    await registry.setActive("cloud-b");
    expect(registry.activeTextProviderId).toBe("cloud-b");
    expect(closed).not.toContain(held.name);

    release();
    await Promise.resolve();
    expect(closed).toContain(held.name);
  });

  it("closes at once when nothing holds the provider, as before", async () => {
    const { closed, config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    const prev = registry.getProvider("cloud-a")!;
    await registry.setActive("cloud-b");
    expect(closed).toEqual([prev.name]);
  });

  it("keeps a rebuilt provider's old instance open until the turn ends", async () => {
    const { closed, config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    const old = registry.getProvider("cloud-a")!;
    const release = registry.holdForTurn("cloud-a");

    await registry.replaceProviderFromConfig("cloud-a", config, ctx);
    expect(registry.getProvider("cloud-a")).not.toBe(old);
    expect(closed).not.toContain(old.name);

    release();
    release(); // a second release is a no-op
    await Promise.resolve();
    expect(closed.filter((n) => n === old.name)).toHaveLength(1);
  });

  it("closes only after the last of two holders lets go", async () => {
    const { closed, config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    const held = registry.getProvider("cloud-a")!;
    const first = registry.holdForTurn("cloud-a");
    const second = registry.holdForTurn("cloud-a");
    await registry.setActive("cloud-b");

    first();
    await Promise.resolve();
    expect(closed).not.toContain(held.name);
    second();
    await Promise.resolve();
    expect(closed).toContain(held.name);
  });

  it("drops the deferred close when the provider is made active again", async () => {
    const { closed, config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    const held = registry.getProvider("cloud-a")!;
    const release = registry.holdForTurn("cloud-a");
    await registry.setActive("cloud-b");
    await registry.setActive("cloud-a");

    release();
    await Promise.resolve();
    expect(closed).not.toContain(held.name);
  });

  it("is a no-op for an unknown provider", async () => {
    const { config, ctx } = fixture();
    const registry = await ProviderRegistry.fromConfig(config, ctx);
    expect(() => registry.holdForTurn("nope")()).not.toThrow();
  });
});
