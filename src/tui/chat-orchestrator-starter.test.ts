import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../config/index.js";
import { STARTER_LOCAL_MODEL_ID } from "../local-llm/index.js";
import type { AgentRuntime } from "../runtime/bootstrap.js";
import { createEmptySessionState } from "../session/session-state.js";
import { ChatOrchestrator } from "./chat-orchestrator.js";
import type { LocalTurnGateFacts } from "./local-turn-gate.js";
import { makeTuiEventBus } from "./make-event-bus.js";
import type { TuiAction } from "./tui-action.js";

/** A fresh install: the local route with no model picked, so the pre-turn gate blocks. */
const noModelFacts = (): LocalTurnGateFacts => ({
  activeProviderIsLocal: true,
  managedMode: true,
  modelId: null,
  modelDownloaded: false,
  fallbackChainLength: 1,
});

function stubRuntime(runTurn: ReturnType<typeof vi.fn>): AgentRuntime {
  return {
    createSession: () => createEmptySessionState({ id: "s1", workingDir: "/tmp" }),
    capabilities: { workingDir: "/tmp" },
    getSessionWorkspace: () => null,
    skillRegistry: { listAll: () => [] },
    skillCatalogDropped: 0,
    steer: () => false,
    runTurn,
    turnController: { isBusy: () => false },
    sessionStore: { listSummaryPage: () => [], countUnreadable: () => 0, listRecent: () => [], load: () => null },
    approvals: { clearSessionGrants: () => undefined },
    config: { update: { checkOnStartup: false, repo: "x/y" }, tracing: { trace: { dir: "/tmp", enabled: false } } },
    profileStore: { list: () => [] },
    skillCatalog: [],
  } as unknown as AgentRuntime;
}

describe("ChatOrchestrator while the starter model downloads (ATO-4564)", () => {
  let stateDir: string;
  let saved: string | undefined;

  beforeEach(() => {
    // Hermetic config: no cloud key from the developer's own state dir.
    saved = process.env.ATOMIC_AGENT_STATE_DIR;
    stateDir = mkdtempSync(join(tmpdir(), "starter-chat-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.ATOMIC_AGENT_STATE_DIR;
    else process.env.ATOMIC_AGENT_STATE_DIR = saved;
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function setup() {
    const bus = makeTuiEventBus();
    const actions: TuiAction[] = [];
    bus.subscribe((a) => actions.push(a));
    const runTurn = vi.fn();
    const orchestrator = new ChatOrchestrator(stubRuntime(runTurn), bus, {
      maxSteps: 5,
      llamaUrl: "http://127.0.0.1:8080",
      readGateFacts: noModelFacts,
    });
    vi.spyOn(orchestrator.localModels, "pullModel").mockResolvedValue(undefined);
    vi.spyOn(orchestrator.localModels, "pullBackend").mockResolvedValue(undefined);
    return { bus, orchestrator, actions, runTurn };
  }

  it("queues the first message instead of handing it back to the editor", async () => {
    const { orchestrator, actions, runTurn } = setup();
    orchestrator.starter.begin(STARTER_LOCAL_MODEL_ID);
    orchestrator.sendMessage("hello");
    orchestrator.sendMessage("and this");
    await new Promise((r) => setImmediate(r));
    const queued = actions.filter((a): a is Extract<TuiAction, { type: "queue_changed" }> => a.type === "queue_changed");
    expect(queued.at(-1)?.queued).toEqual(["hello", "and this"]);
    expect(actions.some((a) => a.type === "input_changed" && a.value === "hello")).toBe(false);
    expect(actions.some((a) => a.type === "turn_gate_blocked")).toBe(false);
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("keeps typing order once the weights landed and the server is starting", async () => {
    const { bus, orchestrator, actions, runTurn } = setup();
    orchestrator.starter.begin(STARTER_LOCAL_MODEL_ID);
    orchestrator.sendMessage("A");
    orchestrator.sendMessage("B");
    bus.emit({ type: "local_models_pull_finished", kind: "chat" });
    orchestrator.sendMessage("C");
    await new Promise((r) => setImmediate(r));
    const queued = actions.filter((a): a is Extract<TuiAction, { type: "queue_changed" }> => a.type === "queue_changed");
    expect(queued.at(-1)?.queued).toEqual(["A", "B", "C"]);
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("without a starter download the gate still hands the message back", async () => {
    const { orchestrator, actions } = setup();
    orchestrator.sendMessage("hello");
    await new Promise((r) => setImmediate(r));
    expect(actions.some((a) => a.type === "input_changed" && a.value === "hello")).toBe(true);
  });
});
