import { describe, expect, it, vi } from "vitest";

import { MODELS_DEV_SNAPSHOT } from "../models-dev/models-dev-snapshot.js";
import { MODEL_TIERS } from "../presets/model-tiers.js";
import { GEMINI_DEFAULT_CHAT_MODEL, GeminiProvider } from "./gemini-provider.js";

/**
 * ATO-2965: since 2026-12-01 Google answers `gemini-2.5-flash` with
 * `gemini-3.5-flash-lite`, so the default names the model that answers.
 */
describe("Gemini default chat model (ATO-2965)", () => {
  it("is not a model Google has retired", () => {
    expect(GEMINI_DEFAULT_CHAT_MODEL).not.toMatch(/^gemini-2\.5-/);
    expect(GEMINI_DEFAULT_CHAT_MODEL).toBe("gemini-3.5-flash-lite");
  });

  it("is a model the bundled catalog prices and the Cheap Gemini tier names", () => {
    expect(MODELS_DEV_SNAPSHOT.google?.[GEMINI_DEFAULT_CHAT_MODEL]).toBeDefined();
    expect(MODEL_TIERS.gemini?.cheap).toBe(GEMINI_DEFAULT_CHAT_MODEL);
  });

  it("is what an entry with no model sends", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new GeminiProvider({ id: "gemini", apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch });
    await provider.complete({ prompt: "hi" });
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as {
      model: string;
    };
    expect(body.model).toBe("gemini-3.5-flash-lite");
  });
});
