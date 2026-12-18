import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { LlmProviderConfigEntry } from "../registry/provider-types.js";
import { chatgptModelFor, retiredChatgptModelNotice } from "./chatgpt-retired-models.js";
import { createSubscriptionOAuthProvider } from "./create-subscription-oauth-provider.js";

describe("ChatGPT models Codex retired (ATO-4188)", () => {
  it("sends Sol and Terra 5.6 to the successors Codex moves threads to", () => {
    expect(chatgptModelFor("gpt-5.6-sol")).toEqual({ model: "gpt-6.2-sol", retired: "gpt-5.6-sol" });
    expect(chatgptModelFor("gpt-5.6-terra")).toEqual({ model: "gpt-6.1-terra", retired: "gpt-5.6-terra" });
    expect(chatgptModelFor("GPT-5.6-Sol").model).toBe("gpt-6.2-sol");
  });

  it("leaves every other model as saved, Luna included", () => {
    expect(chatgptModelFor("gpt-6.2-sol")).toEqual({ model: "gpt-6.2-sol" });
    expect(chatgptModelFor("gpt-5.6-luna")).toEqual({ model: "gpt-5.6-luna" });
    expect(retiredChatgptModelNotice("chatgpt", { model: "gpt-6.2-sol" })).toBeNull();
  });

  it("builds the provider on the successor and says so once", () => {
    const onWarning = vi.fn();
    const entry = {
      id: "chatgpt",
      kind: "subscription-oauth",
      subscriptionOauth: { service: "chatgpt" },
      defaultChatModel: "gpt-5.6-sol",
    } as unknown as LlmProviderConfigEntry;
    const provider = createSubscriptionOAuthProvider({
      entry,
      stateDir: mkdtempSync(join(tmpdir(), "chatgpt-retired-")),
      onWarning,
    });
    expect(provider.chatModelId).toBe("gpt-6.2-sol");
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning.mock.calls[0]![0]).toContain("gpt-5.6-sol");
    expect(onWarning.mock.calls[0]![0]).toContain("gpt-6.2-sol");
  });

  it("builds a current model as saved, with no notice", () => {
    const onWarning = vi.fn();
    const entry = {
      id: "chatgpt",
      kind: "subscription-oauth",
      subscriptionOauth: { service: "chatgpt" },
      defaultChatModel: "gpt-6.2-sol",
    } as unknown as LlmProviderConfigEntry;
    const provider = createSubscriptionOAuthProvider({
      entry,
      stateDir: mkdtempSync(join(tmpdir(), "chatgpt-retired-")),
      onWarning,
    });
    expect(provider.chatModelId).toBe("gpt-6.2-sol");
    expect(onWarning).not.toHaveBeenCalled();
  });
});
