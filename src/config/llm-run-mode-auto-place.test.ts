import { describe, expect, it } from "vitest";

import { ConfigValidationError } from "./config-validation-error.js";
import { parseLlmRunModeConfig, scrubRunModeProviderPins } from "./llm-run-mode-config.js";

// ATO-2814 / ATO-2813: `llm.runMode.fusion.autoPlace` (off by default) and
// the one explicit target a task that will not fit locally may go to.

const providers = [
  { id: "local-llama", kind: "llama-server" },
  { id: "openrouter", kind: "openrouter" },
];

const parse = (fusion: Record<string, unknown>) =>
  parseLlmRunModeConfig({ mode: "fusion", fusion }, providers, "llm.runMode");

describe("llm.runMode.fusion.autoPlace", () => {
  it("is absent (off) unless set, and reads true", () => {
    expect(parse({}).fusion?.autoPlace).toBeUndefined();
    expect(parse({ autoPlace: true }).fusion?.autoPlace).toBe(true);
    expect(parse({ autoPlace: false }).fusion?.autoPlace).toBe(false);
  });

  it("names the field for a value that is not true/false", () => {
    expect(() => parse({ autoPlace: "yes" })).toThrow(ConfigValidationError);
    expect(() => parse({ autoPlace: "yes" })).toThrow(/llm\.runMode\.fusion\.autoPlace/);
  });
});

describe("llm.runMode.fusion.autoPlaceProvider (ATO-2813)", () => {
  it("accepts a configured provider", () => {
    expect(parse({ autoPlace: true, autoPlaceProvider: "openrouter" }).fusion).toEqual({
      autoPlace: true,
      autoPlaceProvider: "openrouter",
    });
  });

  it("refuses an unknown provider id, naming the field", () => {
    expect(() => parse({ autoPlaceProvider: "nope" })).toThrow(/llm\.runMode\.fusion\.autoPlaceProvider/);
    expect(() => parse({ autoPlaceProvider: "" })).toThrow(ConfigValidationError);
  });

  it("is scrubbed with its provider, so the file still loads", () => {
    const block = {
      mode: "fusion" as const,
      fusion: { autoPlace: true, autoPlaceProvider: "openrouter", workerProvider: "local-llama" },
    };
    const scrubbed = scrubRunModeProviderPins(block, "openrouter");
    expect(scrubbed).toEqual({
      mode: "fusion",
      fusion: { autoPlace: true, workerProvider: "local-llama" },
    });
    const remaining = providers.filter((p) => p.id !== "openrouter");
    expect(() => parseLlmRunModeConfig(scrubbed, remaining, "llm.runMode")).not.toThrow();
    expect(scrubRunModeProviderPins(block, "groq")).toBe(block);
  });
});
