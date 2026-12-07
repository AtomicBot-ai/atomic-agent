/**
 * MCP server registry + lifecycle manager.
 *
 * Owns one `McpClient` per configured server. Responsibilities:
 *   - Construct clients at bootstrap from `config.mcp.servers[]`.
 *   - Start each enabled client; record outcomes; emit status
 *     transitions through the optional `onStatus` callback.
 *   - Register the discovered tools into the shared `ToolRegistry`
 *     (under their qualified names) and install the dynamic
 *     resource-class resolver so MCP names route to the right
 *     batching lane.
 *   - Stop and tear everything down on `shutdown()`.
 *
 * The manager is **always** constructed (mirrors the Telegram
 * channel pattern) — even when `config.mcp.servers[]` is empty —
 * so the bootstrap wiring stays uniform. An empty config produces a
 * zero-cost no-op manager.
 *
 * A server whose transport drops is reconnected on a bounded backoff
 * (`mcp-reconnect.ts`, ATO-4082): state `reconnecting`, its tools stay
 * registered, and a call made meanwhile fails with a message saying so.
 * Those one-shot timers exist only while a server is reconnecting.
 *
 * No periodic timers, no background polling. Servers that need a
 * fresh catalog after a `notifications/tools/list_changed`
 * notification are handled by the SDK's `listChanged` config
 * (currently disabled — first phase ships catalog snapshots only).
 */

import { setDynamicResourceClassResolver } from "../agent/tool-resource-class.js";
import type { DangerousToolOptions } from "../approval/dangerous-tool.js";
import type { StructuredLogger } from "../tracing/structured-logger.js";
import type { ToolRegistry } from "../tools/tool-registry.js";

import { McpClient, type McpClientDeps } from "./mcp-client.js";
import {
  createMcpElicitationHandler,
  type McpElicitationPort,
} from "./mcp-elicitation-handler.js";
import {
  McpAuthRequiredError,
  McpConnectError,
  scrubErrorMessage,
} from "./mcp-errors.js";
import { createMcpResourceClassResolver } from "./mcp-resource-class.js";
import { McpServerReconnector } from "./mcp-server-reconnector.js";
import {
  createMcpToolDefinition,
  isLocalMcpTransport,
  trustsReadOnlyHintFor,
} from "./mcp-tool-adapter.js";
import type {
  McpServerCatalog,
  McpServerConfig,
  McpServerStatus,
  McpToolMeta,
  McpTrustLevel,
} from "./mcp-types.js";

/**
 * Status sink. Mirrors `runtime.onChannelStatus` so the host can
 * surface MCP lifecycle transitions in the same way it handles the
 * Telegram channel.
 */
export type McpStatusSink = (status: McpServerStatus) => void;

export interface McpManagerDeps extends McpClientDeps {
  /** Shared registry — tools are added to / removed from in place. */
  toolRegistry: ToolRegistry;
  /** Optional status sink. Failures inside the sink are swallowed. */
  onStatus?: McpStatusSink;
  /** Structured logger for lifecycle events. */
  logger?: StructuredLogger;
  /**
   * Approval-gate wiring — the same shared object the native
   * dangerous tools (`os.shell.run`, `os.fs.write`, …) receive.
   * Tools from a server whose resolved trust is `approval_gated`
   * call `requireApproval` before every `tools/call` (discovery-time
   * `annotations.readOnlyHint === true` exempts, for stdio servers and
   * `trustedReadOnlyTools` only — ATO-1178). Optional only as a
   * test seam — production bootstrap always passes it.
   */
  dangerous?: DangerousToolOptions;
  /**
   * How a server's `elicitation/create` reaches a person (ATO-704). When
   * set, every client gets its own handler naming its server and
   * advertises `elicitation`; when absent, no client does.
   */
  elicitationPort?: McpElicitationPort;
  /**
   * The admin MCP allowlist (`src/policy/`, ATO-587), asked before every
   * connect. `allowed: false` keeps the server down with `message` as its
   * error; an allowed server with a `message` (warn-only mode) connects
   * and logs it. Absent means every server may connect.
   */
  serverPolicy?: (config: McpServerConfig) => { allowed: boolean; message?: string };
  /**
   * A reconnect (ATO-4082) or session renewal (ATO-4056) changed which
   * tools a server registers, or a server that gave up reconnecting
   * dropped its tools. The runtime rebuilds the prompt catalog and
   * grammar (`refreshMcp`). Failures inside it are swallowed.
   */
  onCatalogChanged?: (server: string) => void;
  /** Test seam: the wait before reconnect attempt `n`. */
  reconnectDelayMs?: (attempt: number) => number;
  /** Test seam: how long a reconnected server must stay up before its count resets. */
  reconnectStableUpMs?: number;
}

/**
 * Per-server bookkeeping. Tracks the current connect state and the
 * tools registered into `ToolRegistry` so we can unregister cleanly
 * on stop / reload.
 */
interface ManagedServer {
  config: McpServerConfig;
  client: McpClient;
  registeredToolNames: string[];
  state: McpServerStatus["state"];
  lastError?: string;
  /** Why the connection was lost, while reconnecting (ATO-4082). */
  lostReason?: string;
}

export class McpManager {
  private readonly servers = new Map<string, ManagedServer>();
  private readonly deps: McpManagerDeps;
  private resolverInstalled = false;
  private readonly reconnects: McpServerReconnector;

  constructor(configs: readonly McpServerConfig[], deps: McpManagerDeps) {
    this.deps = deps;
    this.reconnects = new McpServerReconnector(
      {
        find: (name) => this.servers.get(name),
        transition: (s, next) => this.transition(s as ManagedServer, next),
        emitStatus: (s) => this.emitStatus(s as ManagedServer),
        resyncTools: (s) => this.resyncTools(s as ManagedServer),
        dropTools: (s) => this.dropTools(s as ManagedServer),
        ...(deps.serverPolicy ? { serverPolicy: deps.serverPolicy } : {}),
        ...(deps.logger ? { logger: deps.logger } : {}),
      },
      deps.reconnectDelayMs,
      deps.reconnectStableUpMs,
    );
    for (const cfg of configs) {
      this.addServer(cfg);
    }
  }

  /** List of configured server names (preserves insertion order). */
  listServerNames(): string[] {
    return Array.from(this.servers.keys());
  }

  /** Snapshot of every server's current status. */
  listStatuses(): McpServerStatus[] {
    const out: McpServerStatus[] = [];
    for (const s of this.servers.values()) {
      const catalog = s.client.getCatalog();
      out.push({
        name: s.config.name,
        state: s.state,
        ts: Date.now(),
        ...(s.lastError ? { lastError: s.lastError } : {}),
        ...(s.state === "needs_auth" ? { authRequired: true } : {}),
        toolCount: catalog.tools.length,
        resourceCount: catalog.resources.length,
        promptCount: catalog.prompts.length,
      });
    }
    return out;
  }

  /** The live config of one server (config, Composio or plugin). */
  getServerConfig(server: string): McpServerConfig | undefined {
    return this.servers.get(server)?.config;
  }

  /** Look up a client by server name. Returns `undefined` when absent. */
  getClient(server: string): McpClient | undefined {
    return this.servers.get(server)?.client;
  }

  /** Look up a catalog snapshot by server name. */
  getCatalog(server: string): McpServerCatalog | undefined {
    return this.servers.get(server)?.client.getCatalog();
  }

  /** Aggregate snapshot — every connected server's catalog. */
  listCatalogs(): McpServerCatalog[] {
    const out: McpServerCatalog[] = [];
    for (const s of this.servers.values()) {
      if (isServing(s.state)) out.push(s.client.getCatalog());
    }
    return out;
  }

  /** Aggregate list of every connected server's `McpToolMeta`. */
  listAllToolMeta(): McpToolMeta[] {
    const out: McpToolMeta[] = [];
    for (const s of this.servers.values()) {
      if (isServing(s.state)) {
        out.push(...s.client.getCatalog().tools);
      }
    }
    return out;
  }

  /**
   * Connect every enabled server. Failures are isolated per-server
   * — one bad config does not abort the rest. Always installs the
   * dynamic resource-class resolver (even when no server connects)
   * so a stale model-emitted MCP name falls into `approval_gated`
   * instead of `unknown`.
   */
  async start(): Promise<void> {
    this.ensureResolver();
    await Promise.all(
      Array.from(this.servers.values()).map((s) => this.startOne(s)),
    );
  }

  /**
   * Stop every connected client. Best-effort — individual close
   * errors are swallowed. Always tears down every registered tool
   * and clears the dynamic resolver.
   */
  async shutdown(): Promise<void> {
    this.reconnects.cancelAll();
    const closes: Promise<void>[] = [];
    for (const s of this.servers.values()) {
      this.unregisterToolsFor(s);
      s.state = "down";
      closes.push(s.client.close().catch(() => {}));
    }
    await Promise.all(closes);
    if (this.resolverInstalled) {
      setDynamicResourceClassResolver(null);
      this.resolverInstalled = false;
    }
  }

  /**
   * Live-add a server from a config previously written into
   * `<stateDir>/config.json` (variant γ in docs/client.md).
   * The bootstrap-time path uses the constructor; this path is the
   * TUI-driven equivalent that comes after `persistMcpServer`. Idempotent
   * on the server name — a second call with the same name short-circuits
   * to `{ added: false }` and does NOT re-trigger a connect.
   *
   * Returns the freshly-discovered tool metas (empty when the server
   * connected disabled or failed mid-handshake). The caller is
   * expected to plumb this through `runtime.refreshMcp()` so the
   * stable-prefix tools catalog and GBNF grammar pick up the new
   * names on the next inference. KV-cache invalidation is intentional
   * — semantically equivalent to a restart.
   */
  async addServerLive(config: McpServerConfig): Promise<{
    added: boolean;
    tools: McpToolMeta[];
  }> {
    if (this.servers.has(config.name)) {
      this.deps.logger?.warn("mcp.live_add_already_present", {
        server: config.name,
      });
      return { added: false, tools: [] };
    }
    this.addServer(config);
    const s = this.servers.get(config.name);
    if (!s) return { added: false, tools: [] };
    await this.startOne(s);
    return { added: true, tools: [...s.client.getCatalog().tools] };
  }

  /**
   * Live-remove a server (variant γ). Disconnects, unregisters its
   * tools from `ToolRegistry`, and drops the entry from the manager's
   * Map. After this call, `runtime.refreshMcp()` should be invoked so
   * the stable-prefix catalog and grammar drop the qualified names
   * too. Idempotent on absence — removing a non-existent name
   * short-circuits to `{ removed: false }`. `reason` is the error a
   * tool call still waiting on the server ends with.
   */
  async removeServerLive(name: string, reason?: string): Promise<{
    removed: boolean;
    tools: string[];
  }> {
    const s = this.servers.get(name);
    if (!s) {
      this.deps.logger?.warn("mcp.live_remove_missing", { server: name });
      return { removed: false, tools: [] };
    }
    const tools = [...s.registeredToolNames];
    await this.stopOne(s, reason);
    this.servers.delete(name);
    // Rebuild the resource-class resolver so the now-gone server name
    // no longer satisfies the lookup; future model emissions of its
    // qualified names fall back to "unknown" and the validator
    // rejects them at the batch boundary.
    this.ensureResolver();
    this.deps.logger?.info("mcp.live_remove_ok", {
      server: name,
      tools: tools.length,
    });
    return { removed: true, tools };
  }

  /**
   * Stop + start a single server (TUI `/mcp` restart, HTTP
   * `POST /api/mcp/servers/{name}/restart`). Returns `false` when the
   * manager does not know the name.
   */
  async restartServer(server: string): Promise<boolean> {
    const s = this.servers.get(server);
    if (!s) return false;
    await this.stopOne(s);
    if (s.config.enabled) {
      await this.startOne(s);
    }
    return true;
  }

  /**
   * Flip a server's `enabled` flag at runtime. The config object
   * itself is owned by the runtime; this manager only mutates its
   * own copy and reconciles the connection state. Returns `false`
   * when the manager does not know the name.
   */
  async setServerEnabled(server: string, enabled: boolean): Promise<boolean> {
    const s = this.servers.get(server);
    if (!s) return false;
    s.config = { ...s.config, enabled };
    if (enabled) {
      if (s.state !== "up") await this.startOne(s);
    } else {
      await this.stopOne(s);
    }
    return true;
  }

  private addServer(config: McpServerConfig): void {
    if (this.servers.has(config.name)) {
      this.deps.logger?.warn("mcp.duplicate_server_dropped", {
        server: config.name,
      });
      return;
    }
    const client = new McpClient(config, this.clientDeps(config));
    this.servers.set(config.name, {
      config,
      client,
      registeredToolNames: [],
      state: config.enabled ? "starting" : "disabled",
    });
  }

  /**
   * Shared deps plus this server's own hooks: its elicitation handler
   * (when a port is wired) and the connection-loss wiring (ATO-4082).
   */
  private clientDeps(config: McpServerConfig): McpClientDeps {
    const port = this.deps.elicitationPort;
    const name = config.name;
    return {
      ...this.deps,
      onConnectionLost: (reason) => this.reconnects.lost(name, reason),
      onSessionRenewed: () => this.handleSessionRenewed(name),
      describeUnavailable: () => this.reconnects.describeUnavailable(name),
      ...(port
        ? {
            elicitationHandler: createMcpElicitationHandler({
              port,
              server: name,
              ...(this.deps.logger ? { logger: this.deps.logger } : {}),
            }),
          }
        : {}),
    };
  }

  /** A forgotten HTTP session was replaced; its tool list may have changed. */
  private handleSessionRenewed(name: string): void {
    const s = this.servers.get(name);
    if (!s || !isServing(s.state)) return;
    this.deps.logger?.info("mcp.session_renewed", { server: name });
    this.resyncTools(s);
  }

  /** Re-register from the fresh catalog; tell the runtime when the names changed. */
  private resyncTools(s: ManagedServer): void {
    const before = [...s.registeredToolNames].sort().join("\n");
    this.registerToolsFor(s);
    const after = [...s.registeredToolNames].sort().join("\n");
    if (before !== after) this.notifyCatalogChanged(s.config.name);
  }

  /** Unregister a server that stopped serving, clear its catalog, and say so. */
  private dropTools(s: ManagedServer): void {
    const had = s.registeredToolNames.length > 0;
    this.unregisterToolsFor(s);
    void s.client.close().catch(() => {});
    if (had) this.notifyCatalogChanged(s.config.name);
  }

  private notifyCatalogChanged(name: string): void {
    try {
      this.deps.onCatalogChanged?.(name);
    } catch {
      // sink errors must never derail lifecycle
    }
  }

  private async startOne(s: ManagedServer): Promise<void> {
    await this.reconnects.cancel(s.config.name);
    if (!s.config.enabled) {
      this.transition(s, "disabled");
      return;
    }
    const policy = this.deps.serverPolicy?.(s.config);
    if (policy?.message !== undefined) {
      this.deps.logger?.warn("mcp.server_not_on_allowlist", {
        server: s.config.name,
        blocked: !policy.allowed,
      });
    }
    if (policy?.allowed === false) {
      s.lastError = policy.message ?? "blocked by your organization's policy";
      this.transition(s, "down");
      return;
    }
    this.transition(s, "starting");
    try {
      await s.client.connect();
      this.registerToolsFor(s);
      // A countdown left by an attempt this start cancelled is not news.
      s.lastError = undefined;
      this.transition(s, "up");
      this.deps.logger?.info("mcp.server_up", {
        server: s.config.name,
        tools: s.registeredToolNames.length,
      });
    } catch (err) {
      const msg =
        err instanceof McpConnectError ? err.message : scrubErrorMessage(err);
      s.lastError = msg;
      if (err instanceof McpAuthRequiredError) {
        // Not a failure: the server waits for a browser sign-in.
        this.transition(s, "needs_auth");
        this.deps.logger?.info("mcp.server_needs_auth", {
          server: s.config.name,
        });
        return;
      }
      this.transition(s, "down");
      this.deps.logger?.warn("mcp.server_down", {
        server: s.config.name,
        reason: msg,
      });
    }
  }

  private async stopOne(s: ManagedServer, reason?: string): Promise<void> {
    await this.reconnects.cancel(s.config.name);
    this.unregisterToolsFor(s);
    try {
      await s.client.close(reason);
    } catch {
      // best-effort
    }
    s.lastError = undefined;
    this.transition(s, s.config.enabled ? "down" : "disabled");
  }

  private registerToolsFor(s: ManagedServer): void {
    // Idempotent: a reconnect re-registers over the tools it kept.
    this.unregisterToolsFor(s);
    const catalog = s.client.getCatalog();
    // Same resolution as `ensureResolver` — missing trust fails closed
    // to `approval_gated`, so an unannotated server is gated by default.
    const trust = s.config.trust ?? "approval_gated";
    for (const meta of catalog.tools) {
      const def = createMcpToolDefinition(meta, s.client, {
        trust,
        dangerous: this.deps.dangerous,
        trustReadOnlyHint: trustsReadOnlyHintFor(s.config, meta.rawName),
        localTransport: isLocalMcpTransport(s.config.transport),
        ...(s.config.approval !== undefined ? { approval: s.config.approval } : {}),
      });
      // ToolRegistry.register is last-writer-wins. Two servers
      // cannot collide because the qualified name carries the
      // server name; two distinct servers with the same raw tool
      // name yield distinct qualified names.
      this.deps.toolRegistry.register(def);
      s.registeredToolNames.push(def.name);
    }
    this.ensureResolver();
  }

  private unregisterToolsFor(s: ManagedServer): void {
    if (s.registeredToolNames.length === 0) return;
    for (const name of s.registeredToolNames) {
      this.deps.toolRegistry.unregister(name);
    }
    s.registeredToolNames = [];
  }

  /**
   * Re-install the dynamic resolver. Idempotent — the underlying
   * setter holds at most one resolver at a time, and rebuilding the
   * map is cheap (Map size = server count).
   */
  private ensureResolver(): void {
    const trustMap = new Map<string, McpTrustLevel>();
    for (const s of this.servers.values()) {
      trustMap.set(s.config.name, s.config.trust ?? "approval_gated");
    }
    setDynamicResourceClassResolver(createMcpResourceClassResolver(trustMap));
    this.resolverInstalled = true;
  }

  private transition(s: ManagedServer, next: McpServerStatus["state"]): void {
    if (s.state === next) return;
    s.state = next;
    this.emitStatus(s);
  }

  /** Tell the status sink about `s` as it is now (also each new reconnect attempt). */
  private emitStatus(s: ManagedServer): void {
    const next = s.state;
    const catalog = s.client.getCatalog();
    const status: McpServerStatus = {
      name: s.config.name,
      state: next,
      ts: Date.now(),
      ...(s.lastError ? { lastError: s.lastError } : {}),
      ...(next === "needs_auth" ? { authRequired: true } : {}),
      toolCount: catalog.tools.length,
      resourceCount: catalog.resources.length,
      promptCount: catalog.prompts.length,
    };
    if (this.deps.onStatus) {
      try {
        this.deps.onStatus(status);
      } catch {
        // sink errors must never derail lifecycle
      }
    }
  }
}

/** A server whose tools are offered: connected, or reconnecting with its tools kept. */
function isServing(state: McpServerStatus["state"]): boolean {
  return state === "up" || state === "reconnecting";
}

/** Re-export so qualified-name helpers are reachable from one place. */
export { splitMcpToolName, qualifyMcpToolName } from "./mcp-resource-class.js";
