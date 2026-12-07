import { describe, expect, it, vi } from "vitest";

import type { RunTurnResult } from "../../agent/agent-loop.js";
import { FanoutScopeRegistry } from "../../approval/fanout-scope.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { FUSION_WORKER_ID_PREFIX } from "../../session/fusion-worker-session.js";
import { createEmptySessionState } from "../../session/session-state.js";
import { StructuredLogger } from "../../tracing/structured-logger.js";
import type { ToolContext } from "../tool-registry.js";
import { buildFusionDelegateTool, type FusionDelegateDeps } from "./fusion-delegate.js";
import type { WorkerTaskResult } from "./worker-result.js";

// ATO-2816 / ATO-1591: the local-or-cloud rule inside a real fan-out.
// Local leg measured at 5 tok/s, 60 s worker limit, two workers at once:
// 400 tokens take 2m40s shared (over), 50 tokens 20 s (fits).

const logger = new StructuredLogger({ level: "error", sinks: [] });

function fusionMode(over: Partial<ResolvedRunMode> = {}): ResolvedRunMode {
  return {
    stored: "fusion",
    effective: "fusion",
    orchestratorProviderId: "openrouter",
    orchestratorModel: "big",
    workerProviderId: "local-llama",
    workerModel: "small",
    workers: 3,
    workersPinned: true,
    workerMaxSteps: 7,
    workerTimeoutMs: 60_000,
    primaryProviderId: "openrouter",
    degraded: null,
    ...over,
  };
}

const ON: Partial<ResolvedRunMode> = {
  autoPlace: { target: { providerId: "or-cloud", model: "claude-sonnet" } },
  turnBudgetUsd: 1,
};

const TASKS = [
  { id: "big", title: "Big", instructions: "Write the 1,500-line file", outputTokens: 400 },
  { id: "short", title: "Short", instructions: "Write a short plan", outputTokens: 50 },
];

function ctx(): ToolContext {
  return { workingDir: "/repo", sessionId: "s-parent", stepIndex: 0, signal: new AbortController().signal };
}

function turnResult(): RunTurnResult {
  return { session: createEmptySessionState({ id: "s-w", workingDir: "/repo" }), reason: "reply", stepCount: 1 };
}

function deps(mode: ResolvedRunMode, over: Partial<FusionDelegateDeps> = {}): {
  deps: FusionDelegateDeps;
  pins: Map<string, string | undefined>;
  warmed: string[];
} {
  let minted = 0;
  const pins = new Map<string, string | undefined>();
  const warmed: string[] = [];
  return {
    pins,
    warmed,
    deps: {
      runTurn: async (session, _msg, options) => {
        const meta = session.metadata?.fusionWorker as { taskId: string };
        pins.set(meta.taskId, options.providerId);
        return turnResult();
      },
      createEphemeralSession: (meta) => {
        minted += 1;
        return createEmptySessionState({
          id: `${FUSION_WORKER_ID_PREFIX}${minted}`,
          workingDir: "/repo",
          metadata: { fusionWorker: { ...meta } },
        });
      },
      approvals: { setSessionPolicy: () => {}, clearSessionPolicy: () => {}, fanoutScopes: new FanoutScopeRegistry() },
      approvalRequired: false,
      emitEvent: () => {},
      workingDir: "/repo",
      slotManager: { poolSize: () => 4 },
      resolveRunMode: () => mode,
      workerSupportsSlotAffinity: (id) => id === "local-llama",
      warmWorkerBackend: async (id) => {
        warmed.push(id);
      },
      outputCharCap: 8000,
      logger,
      localTokensPerSecond: () => 5,
      resolveWorkerPricing: (providerId) => (providerId === "or-cloud" ? { input: 3, output: 15 } : undefined),
      ...over,
    },
  };
}

const rowsOf = (details: Record<string, unknown>) => details.tasks as WorkerTaskResult[];

describe("fusion.delegate with auto-place (ATO-2816)", () => {
  it("flag off: every task runs where it ran before, with no placement lines", async () => {
    const { deps: d, pins, warmed } = deps(fusionMode({ turnBudgetUsd: 1 }));
    const result = await buildFusionDelegateTool(d).run({ tasks: TASKS }, ctx());
    expect(Object.fromEntries(pins)).toEqual({ big: "local-llama", short: "local-llama" });
    expect(warmed).not.toContain("or-cloud");
    expect(result.details).not.toHaveProperty("autoPlace");
    for (const row of rowsOf(result.details)) {
      expect((row.notes ?? []).some((n) => /^(local|cloud): /.test(n))).toBe(false);
    }
  });

  it("flag on: the big task runs on the configured cloud model, the short one stays local, each row says why", async () => {
    const { deps: d, pins, warmed } = deps(fusionMode(ON));
    const result = await buildFusionDelegateTool(d).run({ tasks: TASKS }, ctx());
    expect(result.status).toBe("ok");
    expect(Object.fromEntries(pins)).toEqual({ big: "or-cloud", short: "local-llama" });
    expect(warmed).toContain("or-cloud");
    expect(result.details.autoPlace).toEqual({ cloud: ["big"], ask: [], keptWithWarning: [] });
    const [big, short] = rowsOf(result.details);
    expect(big).toMatchObject({ id: "big", model: "claude-sonnet" });
    expect(big!.notes).toEqual(
      expect.arrayContaining([expect.stringMatching(/^cloud: ~2m40s at 5 tok\/s locally, over its 1m00s limit; sent to claude-sonnet \(≈\$/)]),
    );
    expect(short!.notes).toEqual(
      expect.arrayContaining([expect.stringMatching(/^local: fits locally \(~20s of 1m00s at 5 tok\/s\)/)]),
    );
  });

  it("flag on with no spend cap: nothing moves, the row says the cap is missing", async () => {
    const { deps: d, pins } = deps(fusionMode({ autoPlace: ON.autoPlace }));
    const result = await buildFusionDelegateTool(d).run({ tasks: TASKS }, ctx());
    expect(pins.get("big")).toBe("local-llama");
    expect(result.details.autoPlace).toEqual({ cloud: [], ask: [], keptWithWarning: ["big"] });
    expect(rowsOf(result.details)[0]!.notes).toEqual(
      expect.arrayContaining([expect.stringMatching(/stays local: no turn spend cap is set/)]),
    );
  });

  it("no cloud model set, a person on the turn: the task runs locally and the orchestrator is told to ask", async () => {
    const canAskOperator = vi.fn(() => true);
    const { deps: d, pins } = deps(fusionMode({ ...ON, autoPlace: { target: null } }), { canAskOperator });
    const result = await buildFusionDelegateTool(d).run({ tasks: TASKS }, ctx());
    expect(canAskOperator).toHaveBeenCalledWith("s-parent");
    expect(pins.get("big")).toBe("local-llama");
    expect(result.details.autoPlace).toEqual({ cloud: [], ask: ["big"], keptWithWarning: [] });
    expect(result.summary).toContain("Ask the user which cloud model should take them");
  });

  it("no cloud model set and nobody to ask: stays local with a warning, no question", async () => {
    const { deps: d } = deps(fusionMode({ ...ON, autoPlace: { target: null } }));
    const result = await buildFusionDelegateTool(d).run({ tasks: TASKS }, ctx());
    expect(result.details.autoPlace).toEqual({ cloud: [], ask: [], keptWithWarning: ["big"] });
    expect(result.summary).not.toContain("Ask the user which cloud model");
  });
});
