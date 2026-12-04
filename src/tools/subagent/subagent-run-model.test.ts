import { describe, expect, it } from "vitest";

import type { AgentLoopEvent, RunTurnResult } from "../../agent/agent-loop.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import {
  createFusionWorkerSession,
  type FusionWorkerMeta,
} from "../../session/fusion-worker-session.js";
import { createEmptySessionState } from "../../session/session-state.js";
import type { ToolContext } from "../tool-registry.js";
import { buildSubagentRunTool, type SubagentRunDeps } from "./index.js";
import type { ConnectedModel } from "./subagent-model.js";

/**
 * ATO-4179: a `subagent.run` task on another connected model. Each
 * check here fails with the feature reverted: the task's `model` /
 * `provider` were refused as unknown keys and every subagent ran on the
 * caller's own provider.
 */

const CONNECTED: ConnectedModel[] = [
  { providerId: "session-provider", model: "session-model", local: false },
  { providerId: "anthropic", model: "claude-opus-5.5", models: ["claude-haiku-5"], local: false },
  { providerId: "local-llama", model: "qwen-3.5-4b", local: true },
];

type Call = { providerId?: string; model?: string };

function harness(over: Partial<SubagentRunDeps> = {}) {
  const calls: Call[] = [];
  const events: AgentLoopEvent[] = [];
  const asked: unknown[] = [];
  const deps: SubagentRunDeps = {
    runTurn: async (_session, _message, options) => {
      calls.push({ providerId: options.providerId, model: options.model });
      options.eventHook?.({
        type: "llm_event",
        event: { type: "assistant_reply", text: "done" },
      });
      const result: RunTurnResult = {
        session: createEmptySessionState({ id: "s-x", workingDir: "/repo" }),
        reason: "reply",
        stepCount: 1,
      };
      return result;
    },
    createEphemeralSession: (meta: FusionWorkerMeta, dir?: string) =>
      createFusionWorkerSession({ workingDir: dir ?? "/repo", meta }),
    approvals: {
      setSessionPolicy: () => {},
      clearSessionPolicy: () => {},
      request: async (req: unknown) => {
        asked.push(req);
        return { approved: true };
      },
    } as unknown as SubagentRunDeps["approvals"],
    emitEvent: (_sessionId, event) => events.push(event),
    workingDir: "/repo",
    resolveRunMode: () =>
      ({
        effective: "cloud",
        workerMaxSteps: 6,
        workerTimeoutMs: 60_000,
        cloudWorkers: 4,
      }) as unknown as ResolvedRunMode,
    resolveSessionLeg: (pinned) => ({
      providerId: pinned ?? "session-provider",
      model: "session-model",
    }),
    workerSupportsSlotAffinity: () => false,
    listConnectedModels: () => CONNECTED,
    approvalRequired: true,
    outputCharCap: 8_000,
    ...over,
  };
  return { deps, calls, events, asked };
}

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    workingDir: "/repo",
    sessionId: "s-operator",
    stepIndex: 1,
    signal: new AbortController().signal,
    ...over,
  };
}

describe("subagent.run on another connected model (ATO-4179)", () => {
  it("pins the subagent's turn to the named provider and names its model", async () => {
    const { deps, calls, events } = harness();
    const result = await buildSubagentRunTool(deps).run(
      {
        tasks: [
          { id: "design", instructions: "Draft the layout.", model: "claude-opus-5.5" },
          { id: "map", instructions: "List the files." },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("ok");
    expect(calls.map((c) => c.providerId).sort()).toEqual(["anthropic", "session-provider"]);
    const rows = (result.details as { tasks: Array<{ id: string; model?: string; notes?: string[] }> }).tasks;
    const design = rows.find((r) => r.id === "design")!;
    expect(design.model).toBe("claude-opus-5.5");
    expect(design.notes).toContain("ran on claude-opus-5.5");
    expect(rows.find((r) => r.id === "map")!.model).toBe("session-model");
    // The progress lines the terminal and the desktop draw name the model.
    const started = events.filter(
      (e): e is Extract<AgentLoopEvent, { type: "fusion_worker" }> =>
        e.type === "fusion_worker" && e.taskId === "design",
    );
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((e) => e.model === "claude-opus-5.5")).toBe(true);
  });

  it("asks the named provider for the named model", async () => {
    const { deps, calls } = harness();
    await buildSubagentRunTool(deps).run(
      { tasks: [{ id: "t", instructions: "x", provider: "anthropic", model: "claude-haiku-5" }] },
      ctx(),
    );
    expect(calls).toEqual([{ providerId: "anthropic", model: "claude-haiku-5" }]);
  });

  it("refuses a model that is not connected before any subagent starts or the user is asked", async () => {
    const { deps, calls, asked } = harness();
    const result = await buildSubagentRunTool(deps).run(
      {
        tasks: [
          { id: "t", instructions: "x", model: "gemini-4-pro", files: ["src/a.ts"] },
        ],
      },
      ctx(),
    );
    expect(result.status).toBe("error");
    expect(result.details).toMatchObject({ reason: "unknown-model" });
    expect(result.summary).toContain("gemini-4-pro");
    expect(result.summary).toContain("Settings > Models");
    expect(calls).toHaveLength(0);
    expect(asked).toHaveLength(0);
  });

  it("refuses a provider-named model that provider is not configured with", async () => {
    const { deps, calls } = harness();
    const result = await buildSubagentRunTool(deps).run(
      { tasks: [{ id: "t", instructions: "x", provider: "anthropic", model: "claude-ultra-9" }] },
      ctx(),
    );
    expect(result.status).toBe("error");
    expect(result.details).toMatchObject({ reason: "unknown-model" });
    expect(result.summary).toContain("claude-ultra-9");
    expect(calls).toHaveLength(0);
  });

  it("in Local mode refuses a cloud model and runs nothing", async () => {
    const { deps, calls, asked } = harness({
      resolveRunMode: () =>
        ({
          effective: "local",
          workerMaxSteps: 6,
          workerTimeoutMs: 60_000,
          cloudWorkers: 4,
        }) as unknown as ResolvedRunMode,
      resolveSessionLeg: () => ({ providerId: "local-llama", model: "qwen-3.5-4b" }),
    });
    const result = await buildSubagentRunTool(deps).run(
      { tasks: [{ id: "t", instructions: "x", model: "claude-opus-5.5" }] },
      ctx(),
    );
    expect(result.status).toBe("error");
    expect(result.details).toMatchObject({ reason: "local-mode" });
    expect(result.summary).toContain(
      "Local mode keeps work on this computer; switch to Cloud or Fusion to use claude-opus-5.5",
    );
    expect(calls).toHaveLength(0);
    expect(asked).toHaveLength(0);
  });

  it("keeps the default: no model named runs every subagent on the caller's provider", async () => {
    const { deps, calls } = harness();
    await buildSubagentRunTool(deps).run(
      { tasks: [{ id: "a", instructions: "x" }, { id: "b", instructions: "y" }] },
      ctx(),
    );
    expect(calls.every((c) => c.providerId === "session-provider")).toBe(true);
  });
});
