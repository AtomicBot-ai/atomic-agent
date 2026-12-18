import { describe, expect, it } from "vitest";

import { identifyLocalServer } from "./local-server-identity.js";

const llm = (providers: Array<{ id: string; kind: string; baseUrl?: string }>, active = providers[0]!.id) =>
  ({ activeTextProvider: active, providers }) as unknown as Parameters<typeof identifyLocalServer>[1];

describe("identifyLocalServer (ATO-4038)", () => {
  it("knows Ollama and LM Studio on this machine by preset id or default port", () => {
    expect(identifyLocalServer(undefined, llm([{ id: "ollama", kind: "openai-compatible", baseUrl: "http://localhost:11434" }])))
      .toEqual({ app: "ollama", url: "http://localhost:11434" });
    expect(identifyLocalServer("mine", llm([{ id: "mine", kind: "openai-compatible", baseUrl: "http://127.0.0.1:11434/v1" }])))
      .toEqual({ app: "ollama", url: "http://127.0.0.1:11434/v1" });
    expect(identifyLocalServer("lmstudio", llm([{ id: "lmstudio", kind: "openai-compatible", baseUrl: "http://localhost:1234" }])))
      .toEqual({ app: "lmstudio", url: "http://localhost:1234" });
  });

  it("is null for our own llama-server, a server on another computer, a cloud link and an unknown id", () => {
    const config = llm([
      { id: "local-llama", kind: "llama-server", baseUrl: "http://127.0.0.1:11434" },
      { id: "box", kind: "openai-compatible", baseUrl: "http://192.168.1.20:11434" },
      { id: "openrouter", kind: "openrouter", baseUrl: "https://openrouter.ai/api" },
    ]);
    for (const id of ["local-llama", "box", "openrouter", "missing"]) expect(identifyLocalServer(id, config)).toBeNull();
  });
});
