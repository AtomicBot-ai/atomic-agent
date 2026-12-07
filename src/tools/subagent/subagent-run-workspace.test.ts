import { describe, expect, it, vi } from "vitest";

import type { RunTurnResult } from "../../agent/agent-loop.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { createRuntimeSessionFactories } from "../../runtime/composition/runtime-session-services.js";
import type { SessionState } from "../../session/session-state.js";
import type { ToolContext } from "../tool-registry.js";
import { buildSubagentRunTool, type SubagentRunDeps } from "./index.js";

/**
 * ATO-2783: `subagent.run` decides whether a subagent gets its own
 * workspace view with the rule `fusion.delegate` uses
 * (`workerInheritsWorkspace`, ATO-1601), not "cloud only". A local
 * subagent in a folder the session switched to must scan that folder's
 * skills; the startup folder's skill registry is the wrong one there.
 */

const ONE_TASK = {
  tasks: [{ id: "find", instructions: "List the skills you can see." }],
};

function mode(): ResolvedRunMode {
  return {
    effective: "local",
    workerMaxSteps: 6,
    workerTimeoutMs: 60_000,
    cloudWorkers: 4,
  } as unknown as ResolvedRunMode;
}

function setup(seen: SessionState[]): {
  deps: SubagentRunDeps;
  create: ReturnType<typeof vi.fn>;
} {
  // The real factory: the runtime started in /boot.
  const factories = createRuntimeSessionFactories("/boot", { save: () => {} }, () => null);
  const create = vi.fn(factories.createEphemeralSession);
  const deps: SubagentRunDeps = {
    runTurn: async (session) => {
      seen.push(session);
      const result: RunTurnResult = { session, reason: "reply", stepCount: 1 };
      return result;
    },
    createEphemeralSession: create,
    approvals: { setSessionPolicy: () => {}, clearSessionPolicy: () => {} },
    emitEvent: () => {},
    // The startup folder, as runtime-tool-catalog passes it.
    workingDir: "/boot",
    resolveRunMode: () => mode(),
    resolveSessionLeg: (pinned) => ({ providerId: pinned ?? "session-provider", model: "m" }),
    workerSupportsSlotAffinity: () => false,
    approvalRequired: false,
    outputCharCap: 8_000,
  };
  return { deps, create };
}

function ctx(over: Partial<ToolContext>): ToolContext {
  return {
    workingDir: "/boot",
    sessionId: "s-operator",
    stepIndex: 1,
    signal: new AbortController().signal,
    ...over,
  };
}

describe("subagent.run workspace view (ATO-2783)", () => {
  it("a cloud parent's subagent inherits the workspace", async () => {
    const seen: SessionState[] = [];
    const { deps, create } = setup(seen);
    const result = await buildSubagentRunTool(deps).run(
      ONE_TASK,
      ctx({ workingDir: "/selected", modelMode: "cloud" }),
    );
    expect(result.status).toBe("ok");
    expect(create.mock.calls[0]?.[1]).toBe("/selected");
    expect(create.mock.calls[0]?.[2]).toBe(true);
  });

  it("a local subagent in the startup folder does not inherit a workspace", async () => {
    const seen: SessionState[] = [];
    const { deps, create } = setup(seen);
    const result = await buildSubagentRunTool(deps).run(
      ONE_TASK,
      ctx({ workingDir: "/boot", modelMode: "local" }),
    );
    expect(result.status).toBe("ok");
    expect(create.mock.calls[0]?.[2]).toBe(false);
    expect(seen[0]?.workingDir).toBe("/boot");
    expect(seen[0]?.inheritedWorkspace).toBeUndefined();
  });

  it("a local subagent in a folder the session switched to gets that folder's workspace", async () => {
    const seen: SessionState[] = [];
    const { deps, create } = setup(seen);
    const result = await buildSubagentRunTool(deps).run(
      ONE_TASK,
      ctx({ workingDir: "/selected", modelMode: "local" }),
    );
    expect(result.status).toBe("ok");
    expect(create.mock.calls[0]?.[1]).toBe("/selected");
    expect(create.mock.calls[0]?.[2]).toBe(true);
    expect(seen[0]?.workingDir).toBe("/selected");
    expect(seen[0]?.inheritedWorkspace).toBe(true);
  });
});
