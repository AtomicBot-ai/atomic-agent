import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../config/config-cache.js";
import { parseAddServerJson, persistMcpServer } from "../../config/mcp-server-commands.js";
import { makeTuiEventBus } from "../make-event-bus.js";
import type { TuiAction } from "../tui-action.js";
import { McpOrchestrator, type McpOrchestratorRuntime } from "./mcp-orchestrator.js";

type Manager = McpOrchestratorRuntime["mcpManager"];

/** ATO-4571: `mcp_server_added` / `mcp_server_action`, never the server's name or command. */
describe("MCP orchestrator analytics", () => {
  let stateDir: string;
  const orchestrators: McpOrchestrator[] = [];
  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "mcp-orchestrator-analytics-"));
    vi.stubEnv("ATOMIC_AGENT_STATE_DIR", stateDir);
    resetConfigCache();
  });
  afterEach(() => {
    for (const orchestrator of orchestrators.splice(0)) orchestrator.shutdown();
    vi.unstubAllEnvs();
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function mount() {
    const manager = {
      listStatuses: vi.fn<Manager["listStatuses"]>(() => []),
      getCatalog: vi.fn<Manager["getCatalog"]>(() => undefined),
      addServerLive: vi.fn<Manager["addServerLive"]>(async () => ({ added: true, tools: [] })),
      removeServerLive: vi.fn<Manager["removeServerLive"]>(async () => ({ removed: true, tools: [] })),
      restartServer: vi.fn<Manager["restartServer"]>(async () => true),
      setServerEnabled: vi.fn<Manager["setServerEnabled"]>(async () => true),
    } satisfies Manager;
    const reportProductEvent = vi.fn();
    const runtime = { mcpManager: manager, refreshMcp: async () => {}, reportProductEvent } satisfies McpOrchestratorRuntime;
    const actions: TuiAction[] = [];
    const bus = makeTuiEventBus();
    bus.subscribe((action) => actions.push(action));
    const orchestrator = new McpOrchestrator(runtime, bus, { refreshIntervalMs: 100 });
    orchestrators.push(orchestrator);
    return { orchestrator, reportProductEvent };
  }

  const server = () => parseAddServerJson(JSON.stringify({ name: "docs", command: "unused-test-process" }));

  it("sends mcp_server_added ok for a saved server and error for a refused one", async () => {
    const f = mount();
    f.orchestrator.addServerFromJson(JSON.stringify(server()));
    await vi.waitFor(() => expect(f.reportProductEvent).toHaveBeenCalledWith({ name: "mcp_server_added", result: "ok" }));
    f.orchestrator.addServerFromJson(JSON.stringify(server()));
    await vi.waitFor(() => expect(f.reportProductEvent).toHaveBeenCalledWith({ name: "mcp_server_added", result: "error" }));
  });

  it("sends mcp_server_action for restart, toggle and remove", async () => {
    persistMcpServer(server());
    const f = mount();
    f.orchestrator.restartServer("docs");
    await vi.waitFor(() => expect(f.reportProductEvent).toHaveBeenCalledWith({ name: "mcp_server_action", action: "restart" }));
    f.orchestrator.toggleServerEnabled("docs");
    await vi.waitFor(() => expect(f.reportProductEvent).toHaveBeenCalledWith({ name: "mcp_server_action", action: "toggle" }));
    f.orchestrator.removeServer("docs");
    await vi.waitFor(() => expect(f.reportProductEvent).toHaveBeenCalledWith({ name: "mcp_server_action", action: "remove" }));
  });
});
