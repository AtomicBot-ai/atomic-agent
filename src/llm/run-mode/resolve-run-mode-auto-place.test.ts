import { describe, expect, it } from "vitest";

import type { UserLlmRunModeConfig } from "../../config/llm-run-mode-config.js";
import type { ResolvedLlmConfig } from "../provider/registry/provider-types.js";
import { resolveRunMode } from "./resolve-run-mode.js";

// ATO-2813, decision C: the auto-place target is only ever the provider
// the operator named in `autoPlaceProvider`. No fallback to the escalation
// model, a role's model or the orchestrator.

function llm(runMode: UserLlmRunModeConfig): ResolvedLlmConfig {
  return {
    activeTextProvider: "openrouter",
    activeEmbeddingProvider: "local-llama",
    providers: [
      { id: "local-llama", kind: "llama-server", url: "http://127.0.0.1:19091" },
      { id: "openrouter", kind: "openrouter", defaultChatModel: "anthropic/claude-sonnet-4.5" },
      { id: "groq", kind: "openai-compatible", defaultChatModel: "llama-3.3" },
    ],
    toolTransport: "auto",
    runMode,
  };
}

describe("fusion auto-place target (ATO-2813)", () => {
  it("is absent while autoPlace is off, even with a target named", () => {
    const rm = resolveRunMode(llm({ mode: "fusion", fusion: { autoPlaceProvider: "groq" } }));
    expect(rm.autoPlace).toBeUndefined();
  });

  it("is the named provider when one is set", () => {
    const rm = resolveRunMode(llm({ mode: "fusion", fusion: { autoPlace: true, autoPlaceProvider: "groq" } }));
    expect(rm.autoPlace).toEqual({ target: { providerId: "groq", model: "llama-3.3" } });
  });

  it("never guesses: no target named means null, not the orchestrator, escalation or a role", () => {
    const rm = resolveRunMode(
      llm({
        mode: "fusion",
        fusion: {
          autoPlace: true,
          escalationProvider: "groq",
          roles: { build: "groq" },
        },
      }),
    );
    expect(rm.autoPlace).toEqual({ target: null });
  });

  it("is null when the named target is the worker leg itself", () => {
    const rm = resolveRunMode(
      llm({ mode: "fusion", fusion: { autoPlace: true, autoPlaceProvider: "local-llama" } }),
    );
    expect(rm.autoPlace).toEqual({ target: null });
  });
});
