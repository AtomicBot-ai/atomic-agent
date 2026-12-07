import { describe, expect, it } from "vitest";

import { createProvidersWizardState } from "./providers-wizard-state.js";
import { networkComputerKeyEnvVar, wizardKeyEnvVar } from "./wizard-key-env-var.js";

/** G3-2172-1: the key gate and the save agree on the variable a typed key lives under. */
describe("wizardKeyEnvVar", () => {
  const lan = {
    ...createProvidersWizardState("add"),
    kind: "openai-compatible" as const,
    phase: "api_key" as const,
    baseUrlLine: "http://192.168.1.20:8080",
    chatModelLine: "qwen3.6-27b",
  };

  it("names the another-computer variable, not the shared compat one", () => {
    const name = wizardKeyEnvVar(lan, []);
    expect(name).toMatch(/^ATOMIC_AGENT_KEY_/);
    expect(name).not.toBe("OPENAI_COMPAT_API_KEY");
  });

  it("keeps the variable an existing entry for that computer already names", () => {
    const configured = { ...lan, mode: "configure" as const, providerId: "custom-box" };
    expect(wizardKeyEnvVar(configured, [])).toBe(networkComputerKeyEnvVar("custom-box"));
    expect(
      wizardKeyEnvVar(configured, [
        { id: "custom-box", kind: "openai-compatible", baseUrl: "http://192.168.1.20:8080", apiKeyEnvVar: "MY_BOX_KEY" },
      ]),
    ).toBe("MY_BOX_KEY");
  });

  it("falls back to the kind's or the preset's own variable elsewhere", () => {
    expect(wizardKeyEnvVar({ ...createProvidersWizardState("add", { kind: "openrouter" }) }, [])).toBe("OPENROUTER_API_KEY");
    expect(
      wizardKeyEnvVar({ ...lan, presetId: "groq", baseUrlLine: "https://api.groq.com/openai" }, []),
    ).toBe("GROQ_API_KEY");
    expect(wizardKeyEnvVar({ ...lan, baseUrlLine: "https://api.example.com" }, [])).toBe("OPENAI_COMPAT_API_KEY");
  });
});
