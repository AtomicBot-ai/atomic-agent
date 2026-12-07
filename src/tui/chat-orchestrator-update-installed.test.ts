import { describe, expect, it, vi } from "vitest";

const runAppUpdate = vi.fn();
vi.mock("../update/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../update/index.js")>()),
  runAppUpdate: (...args: unknown[]) => runAppUpdate(...args),
}));

import { createEmptySessionState } from "../session/session-state.js";
import type { AgentRuntime } from "../runtime/bootstrap.js";
import { ChatOrchestrator } from "./chat-orchestrator.js";
import { makeTuiEventBus } from "./make-event-bus.js";
import type { TuiAction } from "./tui-action.js";

function setup() {
  const reportUpdateInstalled = vi.fn();
  const runtime = {
    createSession: () => createEmptySessionState({ id: "s1", workingDir: "/tmp" }),
    capabilities: { workingDir: "/tmp" },
    getSessionWorkspace: () => null,
    skillRegistry: { listAll: () => [] },
    skillCatalogDropped: 0,
    steer: () => false,
    turnController: { isBusy: () => false },
    sessionStore: { listSummaryPage: () => [], countUnreadable: () => 0, listRecent: () => [], load: () => null },
    approvals: { clearSessionGrants: () => undefined },
    config: { update: { checkOnStartup: false, repo: "x/y" }, tracing: { trace: { dir: "/tmp", enabled: false } } },
    profileStore: { list: () => [] },
    skillCatalog: [],
    reportUpdateInstalled,
  } as unknown as AgentRuntime;
  const bus = makeTuiEventBus();
  const actions: TuiAction[] = [];
  bus.subscribe((a) => actions.push(a));
  const orchestrator = new ChatOrchestrator(runtime, bus, {
    maxSteps: 5,
    llamaUrl: "http://127.0.0.1:8080",
    readGateFacts: () => ({
      activeProviderIsLocal: false,
      managedMode: false,
      modelId: null,
      modelDownloaded: true,
      fallbackChainLength: 1,
    }),
  });
  const finished = () =>
    vi.waitFor(() => {
      if (!actions.some((a) => a.type === "update_finished")) throw new Error("not yet");
    });
  return { orchestrator, reportUpdateInstalled, finished };
}

describe("in-app update analytics", () => {
  it("counts a successful update as update_installed", async () => {
    runAppUpdate.mockResolvedValueOnce({ ok: true, installDir: "/tmp/i" });
    const { orchestrator, reportUpdateInstalled, finished } = setup();
    orchestrator.runUpdate();
    await finished();
    expect(reportUpdateInstalled).toHaveBeenCalledTimes(1);
    expect(reportUpdateInstalled).toHaveBeenCalledWith({ version: null, via: "tui" });
  });

  it("does not count an update that failed", async () => {
    runAppUpdate.mockRejectedValueOnce(new Error("install script exited with code 7"));
    const { orchestrator, reportUpdateInstalled, finished } = setup();
    orchestrator.runUpdate();
    await finished();
    expect(reportUpdateInstalled).not.toHaveBeenCalled();
  });
});
