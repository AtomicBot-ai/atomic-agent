import { describe, expect, it, vi } from "vitest";

vi.mock("../../config/index.js", () => ({ getConfig: () => ({}) }));
vi.mock("../../prompt/fusion-machine-facts.js", () => ({
  resolveFusionMachineFacts: () => ({ workerLeg: null, workerSlots: null }),
}));
const priced = vi.hoisted(() => ({ known: true }));
vi.mock("../run-mode/auto-place-pricing.js", () => ({
  autoPlaceTargetPriced: () => priced.known,
}));
vi.mock("../composer-switch/index.js", () => ({
  activateComposerSwitchRow: vi.fn(),
  backendSwitchRow: vi.fn(),
}));

import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import type { TuiAction } from "../tui-action.js";
import type { TuiAppCallbacks } from "../tui-app.js";
import type { TuiState } from "../tui-state.js";
import { runRunModeVerb } from "./run-mode-verb.js";

const fusion: ResolvedRunMode = {
  stored: "fusion",
  effective: "fusion",
  orchestratorProviderId: "openrouter",
  orchestratorModel: "sonnet",
  workerProviderId: "local-llama",
  workerModel: "qwen",
  workers: 2,
  workersPinned: true,
  workerMaxSteps: 40,
  workerTimeoutMs: 600_000,
  primaryProviderId: "openrouter",
  degraded: null,
};

function status(rm: ResolvedRunMode): string {
  const out: TuiAction[] = [];
  const state = { providersPanel: { runMode: rm } } as unknown as TuiState;
  runRunModeVerb("status", state, (a) => out.push(a), {} as TuiAppCallbacks);
  const msg = out[0] as { type: string; text: string };
  expect(msg.type).toBe("system_message");
  return msg.text;
}

describe("/runmode status: auto place line (ATO-2817, ATO-1591)", () => {
  it("adds 'Auto place: off' under the Fusion line", () => {
    expect(status(fusion).split("\n")[1]).toBe("Auto place: off");
  });

  it("says on, the target and the cap when it is on", () => {
    const text = status({ ...fusion, turnBudgetUsd: 1, autoPlace: { target: { providerId: "or-cloud", model: "claude" } } });
    expect(text).toContain("Auto place: on.");
    expect(text).toContain("goes to or-cloud (claude), within the $1 turn spend cap");
  });

  it("says tasks stay local when the target's model has no known price", () => {
    priced.known = false;
    try {
      const text = status({ ...fusion, turnBudgetUsd: 1, autoPlace: { target: { providerId: "or-cloud", model: "claude" } } });
      expect(text).toContain("Auto place: on, but tasks stay local: claude on or-cloud has no known price");
    } finally {
      priced.known = true;
    }
  });

  it("adds no line outside Fusion", () => {
    expect(status({ ...fusion, effective: "local", stored: null, primaryProviderId: "local-llama" })).not.toContain("Auto place");
  });
});
