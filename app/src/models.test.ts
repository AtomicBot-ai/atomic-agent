import { describe, expect, it } from "vitest";
import { parseModelsList, providerEntry, secretNameFor } from "./models";

describe("local models", () => {
  it("reads the agent's models list table", () => {
    const text = "ID                   | FAMILY   | SIZE   | CONTEXT | DL  | ACTIVE\n" +
      "qwen-3.5-4b          | qwen     | 2.7 GB | 32K     | yes | *\n" +
      "gemma-4-12b          | gemma    | 7.1 GB | 128K    | no  |  (needs engine b7000)\n";
    expect(parseModelsList(text)).toEqual([
      { id: "qwen-3.5-4b", family: "qwen", size: "2.7 GB", context: "32K", downloaded: true, active: true },
      { id: "gemma-4-12b", family: "gemma", size: "7.1 GB", context: "128K", downloaded: false, active: false, note: "needs engine b7000" },
    ]);
  });
});

describe("providers", () => {
  it("builds an entry with its key saved under a secret name", () => {
    expect(secretNameFor("my-cloud")).toBe("FW_MY_CLOUD_API_KEY");
    expect(providerEntry({ id: "router", kind: "openrouter", baseUrl: "", model: "anthropic/claude-sonnet-5.5", key: "sk" }, []))
      .toEqual({ id: "router", kind: "openrouter", defaultChatModel: "anthropic/claude-sonnet-5.5", apiKeyEnvVar: "FW_ROUTER_API_KEY" });
    expect(providerEntry({ id: "lan", kind: "openai-compatible", baseUrl: "http://10.0.0.2:8080/v1", model: "qwen", key: "" }, []))
      .toEqual({ id: "lan", kind: "openai-compatible", baseUrl: "http://10.0.0.2:8080/v1", defaultChatModel: "qwen" });
    expect(providerEntry({ id: "lan", kind: "openai-compatible", baseUrl: "", model: "q", key: "" }, [])).toMatch(/address/);
    expect(providerEntry({ id: "Bad Id", kind: "openrouter", baseUrl: "", model: "q", key: "" }, [])).toMatch(/short id/);
    expect(providerEntry({ id: "fake", kind: "openrouter", baseUrl: "", model: "q", key: "" }, ["fake"])).toMatch(/already exists/);
  });
});
