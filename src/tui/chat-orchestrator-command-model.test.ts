import { describe, expect, it } from "vitest";

import type { AgentRuntime } from "../runtime/bootstrap.js";
import { rememberCommandTurnModel } from "../session/command-turn-models.js";
import { createEmptySessionState } from "../session/session-state.js";
import { ChatOrchestrator } from "./chat-orchestrator.js";
import type { LocalTurnGateFacts } from "./local-turn-gate.js";
import { makeTuiEventBus } from "./make-event-bus.js";

// ATO-2285: a message an own command rendered with `model:` runs its
// turn on that model; any other message runs on the current one.

const cloudGateFacts = (): LocalTurnGateFacts => ({
  activeProviderIsLocal: false,
  managedMode: false,
  modelId: null,
  modelDownloaded: true,
  fallbackChainLength: 1,
});

function session(id = "s1") {
  return createEmptySessionState({ id, workingDir: "/tmp" });
}

function stubRuntime(seen: Array<Record<string, unknown>>): AgentRuntime {
  return {
    createSession: () => session(),
    capabilities: { workingDir: "/tmp" },
    getSessionWorkspace: () => null,
    skillRegistry: { listAll: () => [] },
    skillCatalogDropped: 0,
    steer: () => false,
    runTurn: (s: { id: string }, _text: string, options: Record<string, unknown>) => {
      seen.push(options);
      return Promise.resolve({ session: session(s.id), reason: "reply", stepCount: 1 });
    },
    turnController: { isBusy: () => false },
    sessionStore: {
      listSummaryPage: () => [],
      countUnreadable: () => 0,
      listRecent: () => [],
      load: () => null,
    },
    approvals: { clearSessionGrants: () => undefined },
    config: {
      update: { checkOnStartup: false, repo: "x/y" },
      tracing: { trace: { dir: "/tmp", enabled: false } },
    },
    profileStore: { list: () => [] },
    skillCatalog: [],
  } as unknown as AgentRuntime;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

describe("ChatOrchestrator and a command's model (ATO-2285)", () => {
  it("runs the command's message on the model it named", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const orchestrator = new ChatOrchestrator(stubRuntime(seen), makeTuiEventBus(), {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });
    rememberCommandTurnModel("Fact-check this: the moon is cheese", { providerId: "openrouter", model: "x/fast" });
    orchestrator.sendMessage("Fact-check this: the moon is cheese");
    await settle();
    expect(seen[0]).toMatchObject({ providerId: "openrouter", model: "x/fast" });
  });

  it("leaves a typed message on the current model", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const orchestrator = new ChatOrchestrator(stubRuntime(seen), makeTuiEventBus(), {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });
    orchestrator.sendMessage("hello there");
    await settle();
    expect(seen[0]).not.toHaveProperty("providerId");
    expect(seen[0]).not.toHaveProperty("model");
  });

  // Review G3-2181-2: the pin belongs to the command's own submission.
  it("does not pin the same text typed by hand after the command's turn", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const orchestrator = new ChatOrchestrator(stubRuntime(seen), makeTuiEventBus(), {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: cloudGateFacts,
    });
    rememberCommandTurnModel("hi", { providerId: "openrouter", model: "x/fast" });
    orchestrator.sendMessage("hi");
    await settle();
    await settle();
    orchestrator.sendMessage("hi");
    for (let i = 0; i < 5; i += 1) await settle();
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ providerId: "openrouter", model: "x/fast" });
    expect(seen[1]).not.toHaveProperty("providerId");
    expect(seen[1]).not.toHaveProperty("model");
  });
});
