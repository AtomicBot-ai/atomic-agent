import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderRow } from "../providers/providers-panel-state.js";
import { fakeSession } from "../test-fixtures.js";
import { createInitialTuiState, type TuiState } from "../tui-state.js";
import { selectCloudRows } from "./llm-panel-row-builders.js";
import type { LlmPanelRow } from "./llm-panel-selectors.js";

/**
 * ATO-4600: since 2026-12-01 Google answers gemini-2.5-flash with
 * gemini-3.5-flash-lite. A Gemini row naming a redirected model says so
 * and names the model to pick; other rows read as before.
 */
function stateFor(chatModel: string, models: readonly string[]): TuiState {
  const provider: ProviderRow = {
    id: "gemini",
    kind: "gemini",
    isActiveText: true,
    isActiveEmbedding: false,
    hasApiKey: true,
    baseUrl: null,
    chatModel,
    chatModelOptions: [chatModel],
    embeddingModel: null,
    subscriptionCli: null,
  };
  const base = createInitialTuiState(fakeSession());
  return {
    ...base,
    providersPanel: {
      ...base.providersPanel,
      rows: [provider],
      inlineModels: { providerId: "gemini", status: "ready", models, error: null, generation: 1 },
    },
    llmPanel: { ...base.llmPanel, mode: "cloud", cloudModelFilter: "" },
  };
}

function effects(state: TuiState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of selectCloudRows(state)) {
    if (row.kind !== "cloudChatModel") continue;
    const chat = row as Extract<LlmPanelRow, { kind: "cloudChatModel" }>;
    out[chat.modelId] = chat.enterEffect;
  }
  return out;
}

describe("Gemini rows for models Google redirects (ATO-4600)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells a person on gemini-2.5-flash which model answers and to pick it", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const rows = effects(stateFor("gemini-2.5-flash", ["gemini-2.5-flash", "gemini-3.5-flash-lite"]));
    expect(rows["gemini-2.5-flash"]).toBe(
      "Current: gemini/gemini-2.5-flash · Google answers gemini-2.5-flash with gemini-3.5-flash-lite since 2026-12-01; pick gemini-3.5-flash-lite to name it",
    );
    expect(rows["gemini-3.5-flash-lite"]).toBe("Enter: use gemini/gemini-3.5-flash-lite");
  });
});
