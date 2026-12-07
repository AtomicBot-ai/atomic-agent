import { describe, expect, it, vi } from "vitest";

import type { AtomicAgentConfig } from "../../../config/index.js";
import { registerBuiltInProviderKinds } from "../registry/register-built-in-providers.js";
import { getProviderFactory } from "../registry/provider-types.js";
import {
  geminiRedirectFor,
  geminiRedirectHint,
  geminiRedirectNotice,
  geminiServedModel,
} from "./gemini-redirected-models.js";

/** ATO-4600: models Google answers with another model, per the AI Studio changelog. */
describe("Gemini redirected models (ATO-4600)", () => {
  const dec7 = new Date("2026-12-07T12:00:00Z");
  const dec15 = new Date("2026-12-15T00:00:00Z");

  it("names the model Google answers 2.5 Flash and 2.5 Pro with since 2026-12-01", () => {
    expect(geminiServedModel("gemini-2.5-flash", dec7)).toBe("gemini-3.5-flash-lite");
    expect(geminiServedModel("models/gemini-2.5-flash", dec7)).toBe("gemini-3.5-flash-lite");
    expect(geminiServedModel("Gemini-2.5-Pro", dec7)).toBe("gemini-3.8-flash");
  });

  it("leaves models Google does not redirect as they are", () => {
    for (const id of ["gemini-2.5-flash-lite", "gemini-3.5-flash-lite", "gemini-4-carbon", "gpt-5"]) {
      expect(geminiServedModel(id, dec7)).toBe(id);
      expect(geminiRedirectHint(id, dec7)).toBeNull();
    }
  });

  it("applies a redirect only from its date: Argon goes to Carbon on 2026-12-15", () => {
    expect(geminiRedirectFor("gemini-4-argon", dec7)).toBeNull();
    expect(geminiRedirectFor("gemini-4-argon", dec15)).toEqual({
      from: "gemini-4-argon",
      to: "gemini-4-carbon",
      since: "2026-12-15",
    });
    expect(geminiRedirectFor("gemini-2.5-flash", new Date("2026-11-30T23:59:00Z"))).toBeNull();
  });

  it("words the hint and the notice with both models and what to pick", () => {
    expect(geminiRedirectHint("gemini-2.5-flash", dec7)).toBe(
      "Google answers gemini-2.5-flash with gemini-3.5-flash-lite since 2026-12-01; pick gemini-3.5-flash-lite to name it",
    );
    expect(geminiRedirectNotice("gemini", "gemini-2.5-flash", dec7)).toBe(
      'Google answers gemini-2.5-flash with gemini-3.5-flash-lite since 2026-12-01; provider "gemini" still names gemini-2.5-flash. Pick gemini-3.5-flash-lite to name the model that answers.',
    );
    expect(geminiRedirectNotice("gemini", "gemini-3.5-flash-lite", dec7)).toBeNull();
  });
});

describe("the Gemini factory says when a saved model is redirected (ATO-4600)", () => {
  async function warnsFor(defaultChatModel: string): Promise<unknown[][]> {
    registerBuiltInProviderKinds();
    const factory = getProviderFactory("gemini");
    if (!factory) throw new Error("gemini is not registered");
    const warn = vi.fn();
    await factory({
      config: {} as AtomicAgentConfig,
      entry: { id: "gemini", kind: "gemini", apiKey: "k", defaultChatModel },
      logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as never,
    });
    return warn.mock.calls;
  }

  it("logs one warning naming the model that answers", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    try {
      const calls = await warnsFor("gemini-2.5-flash");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[0]).toBe("llm.gemini_redirect");
      expect(String((calls[0]?.[1] as { message: string }).message)).toContain("gemini-3.5-flash-lite");
      expect(await warnsFor("gemini-3.5-flash-lite")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
