/**
 * Single-server MCP client.
 *
 * Locked invariant (docs/client.md): this is the ONLY file
 * in the runtime that imports `@modelcontextprotocol/sdk`.
 * Everything else operates on the neutral shapes from
 * `mcp-types.ts`. Future replacement of the SDK touches this file
 * and (potentially) `mcp-sampling-handler.ts` only. The OAuth provider
 * (`mcp-oauth-provider.ts`) takes one type from the SDK; the `auth()`
 * call it needs is `runMcpOAuth` below.
 */

import {
  auth,
  discoverOAuthProtectedResourceMetadata,
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CreateMessageRequestSchema,
  ElicitRequestSchema,
  type ClientCapabilities,
  type CreateMessageRequest,
  type CreateMessageResult,
} from "@modelcontextprotocol/sdk/types.js";

import { tmpdir } from "node:os";

import { resourceClassFor } from "../agent/tool-resource-class.js";
import {
  McpAuthRequiredError,
  McpConnectError,
  McpRequestError,
  scrubErrorMessage,
} from "./mcp-errors.js";
import { createMcpOAuthStore } from "./mcp-oauth-store.js";
import { McpOAuthProvider, usesMcpOAuth } from "./mcp-oauth-provider.js";
import {
  attachStderrTail,
  formatStderrTail,
  type StderrTail,
} from "./mcp-stderr-tail.js";
import type { McpElicitationHandler } from "./mcp-elicitation-handler.js";
import { qualifyMcpToolName, splitMcpToolName } from "./mcp-resource-class.js";
import { mcpServerKeepReadable } from "./mcp-sandbox-paths.js";
import { buildMcpStdioEnv } from "./mcp-stdio-env.js";
import { resolveMcpServerEnv } from "./mcp-env-secrets.js";
import { resolveMcpServerHeaders } from "./mcp-header-secrets.js";
import type { ToolSecretSource } from "../config/tool-secrets.js";
import { maskSecrets } from "../error-reporting/secret-detector.js";
import {
  buildOsSandboxPolicy,
  formatSandboxUnavailable,
  MCP_SECRET_HOME_PATHS,
  readOsSandboxSettings,
  wrapWithOsSandbox,
  type OsSandboxSettings,
} from "../sandbox/os-sandbox.js";
import {
  ensureSandboxCacheRoot,
  withSandboxCacheEnv,
} from "../sandbox/sandbox-cache-env.js";
import { offlineRefusal } from "../llm/offline-network.js";
import {
  MCP_TOOL_NAME_RE,
  type McpPromptMeta,
  type McpResourceMeta,
  type McpServerCatalog,
  type McpServerConfig,
  type McpToolMeta,
} from "./mcp-types.js";
import { isMcpToolEnabled } from "./mcp-tool-filter.js";
import { isMcpSessionExpired } from "./mcp-session-expiry.js";
import { isModelVisibleTool, mcpAppsClientExtension, parseToolUiMeta } from "./mcp-apps.js";

/**
 * Callback signature for sampling requests forwarded from the server.
 * Implementations live in `mcp-sampling-handler.ts` and route to the
 * agent's `LlmProvider` with `slotId=-1`. Returning the
 * `CreateMessageResult` shape directly keeps this file free of any
 * provider-side imports.
 */
export type McpSamplingHandler = (
  request: CreateMessageRequest["params"],
  signal: AbortSignal,
) => Promise<CreateMessageResult>;

export interface McpClientDeps {
  /**
   * Sampling handler. Optional — when omitted, the client does not
   * advertise the `sampling` capability and any incoming
   * `sampling/createMessage` request fails at the protocol layer.
   */
  samplingHandler?: McpSamplingHandler;
  /**
   * Elicitation handler (`mcp-elicitation-handler.ts`). Optional: only
   * when a way to ask a person is wired does the client advertise
   * `elicitation` (form mode only); without it a server sees no such
   * capability and must not send `elicitation/create`.
   */
  elicitationHandler?: McpElicitationHandler;
  /**
   * Test seam: build the transport instead of deriving it from
   * `config.transport`. Production never sets it.
   */
  transportFactory?: (config: McpServerConfig) => Transport;
  /**
   * Wall-clock for connect deadlines / debounce timers. Override in
   * tests; production uses `() => Date.now()`.
   */
  now?: () => number;
  /**
   * State dir holding OAuth sign-ins (`<stateDir>/mcp-oauth/`). When set,
   * every remote server without a credential header gets an OAuth
   * provider; a server that never answers 401 is unaffected by it.
   * Omitted (tests, hosts without a state dir): no provider, as before.
   */
  oauthStateDir?: string;
  /**
   * MCP Apps (ATO-1135): set only by a host that renders a server's
   * `ui://` page (`details.mcpApp`). The client then advertises the
   * `io.modelcontextprotocol/ui` extension in `initialize`, which servers
   * check before offering UI tools, and the tool adapter reads a tool's
   * page after its call. Absent: not advertised and no page is read, so
   * a host that renders nothing pays no extra `resources/read`.
   */
  appsUi?: boolean;
  /**
   * Safe Mode's switch (ATO-620), read at each connect. Omitted ⇒ read
   * from `ATOMIC_AGENT_SANDBOX`. The state dir hidden from a sandboxed
   * server is `oauthStateDir` (it is `config.paths.stateDir`).
   */
  sandbox?: () => OsSandboxSettings;
  /**
   * Tool secrets a stdio server's `env` may name as `{{secret:NAME}}`,
   * filled in at spawn (ATO-2530, `mcp-env-secrets.ts`). Omitted: none.
   */
  toolSecrets?: ToolSecretSource;
  /** Which servers may use them: the person's own, not a plugin's. Omitted: every server. */
  mayUseToolSecrets?: (config: McpServerConfig) => boolean;
  /**
   * ATO-4082: the transport closed without `close()` (a stdio server
   * exited, a remote connection went away). The catalog is kept so the
   * server's tools stay registered; the manager starts reconnecting.
   */
  onConnectionLost?: (reason: string) => void;
  /**
   * ATO-4056: a new session replaced one the server forgot, and the
   * catalog was read again. The manager re-registers the tools.
   */
  onSessionRenewed?: () => void;
  /** What a call made while disconnected is told (the manager's reconnect status). */
  describeUnavailable?: () => string | undefined;
}

/** Defaults — agent identity advertised to servers in `initialize`. */
const CLIENT_NAME = "atomic-agent";
const CLIENT_VERSION = "0.1.0";
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
/** Grace for a dying child's stderr to arrive after the transport closes. */
const STDERR_SETTLE_MS = 250;
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000;
/**
 * Timeout handed to the SDK for our own requests. Our `RequestDeadline`
 * is the real one (it can be held during an elicitation); the SDK's
 * fixed 60 s default would otherwise fail a call whose server is still
 * waiting on the person. This is the largest delay `setTimeout` takes.
 */
const SDK_REQUEST_TIMEOUT_MS = 2_147_483_647;

/**
 * Thin wrapper around `@modelcontextprotocol/sdk`'s `Client`. One
 * instance per configured `McpServerConfig`. Lifecycle:
 *
 *   1. `connect()` — builds the transport, calls `client.connect`,
 *      installs the optional sampling handler, refreshes the
 *      catalog. Throws `McpConnectError` on failure.
 *   2. `listTools()` / `listResources()` / `listPrompts()` — return
 *      the catalog refreshed by the last `refreshCatalog` call.
 *   3. `callTool()` / `readResource()` / `getPrompt()` — RPC entry
 *      points. Throw `McpRequestError` on `isError: true` or
 *      transport failure.
 *   4. `close()` — closes the transport and clears the catalog.
 *
 * The instance is reusable across reconnects: `close()` then
 * `connect()` is supported. Concurrent `connect()` calls reject the
 * second with a `McpConnectError`.
 */
export class McpClient {
  private readonly config: McpServerConfig;
  private readonly deps: McpClientDeps;
  private client: Client | null = null;
  private connecting = false;
  /** OAuth provider of the transport last built, if any. */
  private authProvider: McpOAuthProvider | null = null;
  /** Remote, keyless server: a 401 may mean "sign in" (checked against its OAuth metadata). */
  private oauthCandidate: string | null = null;
  /** Why the last `close()` happened, told to a call it cut short. */
  private closeReason: string | null = null;
  /** Transport of the live connection; read to tell an expired HTTP session. */
  private transport: Transport | null = null;
  /** A session renewal in flight, shared by every call that hit the 404. */
  private renewing: Promise<void> | null = null;
  /** `elicitation/create` requests from this server still waiting on a person. */
  private pendingElicitations = 0;
  /** Deadlines of this client's in-flight requests; held while an elicitation is pending. */
  private readonly deadlines = new Set<RequestDeadline>();
  private catalog: McpServerCatalog = {
    server: "",
    tools: [],
    resources: [],
    prompts: [],
  };

  constructor(config: McpServerConfig, deps: McpClientDeps = {}) {
    this.config = config;
    this.deps = deps;
    this.catalog = { ...this.catalog, server: config.name };
  }

  get name(): string {
    return this.config.name;
  }

  get forgeworksLocal(): boolean {
    const t = this.config.transport;
    return t.kind === "streamable_http" && t.url === "http://127.0.0.1:8001/mcp";
  }

  get isConnected(): boolean {
    return this.client !== null;
  }

  /** Whether the host renders MCP Apps pages (`McpClientDeps.appsUi`). */
  get appsUi(): boolean {
    return this.deps.appsUi === true;
  }

  /**
   * Open the transport, run the MCP initialize handshake, install
   * the sampling handler (when provided), and refresh the catalog.
   * Throws `McpConnectError` with a scrubbed message on every
   * failure path so callers do not see SDK-internal stack traces.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.client) return;
    this.closeReason = null;
    if (this.connecting) {
      throw new McpConnectError(
        this.config.name,
        "connect() already in flight",
      );
    }
    this.connecting = true;
    let stderrTail: StderrTail = { read: () => "", settle: async () => {} };
    try {
      // Secrets in a stdio server's env are fetched here, at spawn; a
      // server that cannot have them is never started.
      const mayUseSecrets = this.deps.mayUseToolSecrets?.(this.config) ?? true;
      const serverEnv = await resolveMcpServerEnv(
        this.config,
        this.deps.toolSecrets,
        mayUseSecrets,
      );
      // Likewise a remote server's headers, at connect (`mcp-header-secrets.ts`).
      const serverHeaders = await resolveMcpServerHeaders(this.config, this.deps.toolSecrets, mayUseSecrets);
      const transport =
        this.deps.transportFactory?.(this.config) ?? this.buildTransport(serverEnv, serverHeaders);
      // Attached before `client.connect()` starts the child: the SDK hands
      // out a PassThrough up front precisely so early output is not lost.
      stderrTail = attachStderrTail(
        transport instanceof StdioClientTransport ? transport.stderr : null,
      );
      const client = new Client(
        { name: CLIENT_NAME, version: CLIENT_VERSION },
        { capabilities: clientCapabilities(this.deps) },
      );
      // ATO-4082: a close we did not ask for is a lost connection.
      client.onclose = () => this.handleTransportClosed(client);

      if (this.deps.samplingHandler) {
        this.installSamplingHandler(client);
      }
      if (this.deps.elicitationHandler) {
        this.installElicitationHandler(client);
      }

      await withTimeout(
        client.connect(transport),
        DEFAULT_CONNECT_TIMEOUT_MS,
        signal,
        () =>
          new McpConnectError(
            this.config.name,
            `connect timeout after ${DEFAULT_CONNECT_TIMEOUT_MS}ms`,
          ),
      ).catch(async (err) => {
        // Best-effort cleanup; the transport may be half-constructed.
        // Swallow secondary errors so the original cause propagates.
        client.close().catch(() => {});
        throw await this.connectError(err, stderrTail);
      });

      this.client = client;
      this.transport = transport;
      await this.refreshCatalog();
    } catch (err) {
      throw err instanceof McpConnectError
        ? err
        : await this.connectError(err, stderrTail);
    } finally {
      this.connecting = false;
    }
  }

  /**
   * Wrap a connect failure, appending whatever the server printed on
   * stderr. `Connection closed` alone never says *why* a stdio server
   * refused to start; its last stderr lines usually do.
   */
  private async connectError(
    err: unknown,
    stderrTail: StderrTail,
  ): Promise<McpConnectError> {
    if (this.authProvider && isUnauthorized(err)) {
      return new McpAuthRequiredError(this.config.name);
    }
    // Review fix: with no saved sign-in the transport has no provider, so a
    // keyless server's 401 is only "sign in" when the server advertises
    // OAuth; any other 401 keeps its own error, as before.
    if (!this.authProvider && this.oauthCandidate && isUnauthorized(err)
        && (await advertisesMcpOAuth(this.oauthCandidate))) {
      return new McpAuthRequiredError(this.config.name);
    }
    const base =
      err instanceof McpConnectError ? err.message : scrubErrorMessage(err);
    await stderrTail.settle(STDERR_SETTLE_MS);
    const tail = formatStderrTail(stderrTail.read());
    // A server can print its own env: a tool secret filled into it is
    // masked by exact value before the message reaches a log or a badge.
    return new McpConnectError(
      this.config.name,
      maskSecrets(tail ? `${base} · server stderr: ${tail}` : base),
    );
  }

  /**
   * The SDK closed the connection on its own: the stdio child exited or
   * a remote transport went away. Our own `close()` and a session
   * renewal clear `this.client` first, so they never land here. The
   * catalog stays so the server's tools stay registered while the
   * manager reconnects (ATO-4082); a call cut short by the drop is told
   * so instead of the SDK's bare "Connection closed".
   */
  private handleTransportClosed(client: Client): void {
    if (this.client !== client) return;
    this.client = null;
    this.transport = null;
    this.closeReason = this.deps.onConnectionLost
      ? "the connection to the server was lost; it is reconnecting, try the call again in a moment"
      : "the connection to the server was lost";
    this.deps.onConnectionLost?.("the server closed the connection");
  }

  /**
   * Send `send` on the live client; when a Streamable HTTP server says
   * it no longer knows our session (404, ATO-4056), open a new session
   * and send once more. The server never ran the first request.
   */
  private async withSession<T>(send: (client: Client) => Promise<T>): Promise<T> {
    const client = this.requireClient();
    const transport = this.transport;
    const hadSession =
      transport instanceof StreamableHTTPClientTransport && transport.sessionId !== undefined;
    try {
      return await send(client);
    } catch (err) {
      if (!isMcpSessionExpired(err, hadSession)) throw err;
      await this.renewSession(client);
      return send(this.requireClient());
    }
  }

  /**
   * Replace a session the server forgot. Concurrent calls that all got
   * the 404 share one renewal. A failed renewal is a lost connection:
   * the manager takes over with its reconnect backoff.
   */
  private async renewSession(stale: Client): Promise<void> {
    if (this.renewing) return this.renewing;
    if (this.client !== stale) return;
    this.renewing = (async () => {
      this.client = null;
      this.transport = null;
      stale.close().catch(() => {});
      try {
        await this.connect();
      } catch (err) {
        this.deps.onConnectionLost?.(
          err instanceof McpConnectError ? err.message : scrubErrorMessage(err),
        );
        throw err;
      }
      this.deps.onSessionRenewed?.();
    })().finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  /**
   * Discover the server's tools / resources / prompts. Capability
   * misses (e.g. server does not implement resources) are recorded
   * as empty arrays — they never throw.
   */
  async refreshCatalog(): Promise<McpServerCatalog> {
    const client = this.requireClient();
    const caps = client.getServerCapabilities() ?? {};

    const toolsRes = caps.tools ? await safeResult(client.listTools({})) : null;
    const resourcesRes = caps.resources
      ? await safeResult(client.listResources({}))
      : null;
    const promptsRes = caps.prompts
      ? await safeResult(client.listPrompts({}))
      : null;
    const tools = toolsRes?.tools ?? [];
    const resources = resourcesRes?.resources ?? [];
    const prompts = promptsRes?.prompts ?? [];

    const validTools: McpToolMeta[] = [];
    for (const t of tools as Array<{
      name: string;
      description?: string;
      inputSchema?: unknown;
      annotations?: Record<string, unknown>;
      _meta?: unknown;
    }>) {
      if (!MCP_TOOL_NAME_RE.test(t.name)) continue;
      // MCP Apps (ATO-1135): a tool whose `_meta.ui.visibility` leaves out
      // "model" is for the server's own page only; the spec says a host
      // MUST NOT offer it to the agent.
      const ui = parseToolUiMeta(t._meta);
      if (!isModelVisibleTool(ui)) continue;
      // Turned off by the operator (`enabledTools` / `disabledTools`).
      if (!isMcpToolEnabled(this.config, t.name)) continue;
      const qualifiedName = qualifyMcpToolName(this.config.name, t.name);
      // Sanity: the qualified name must round-trip through
      // splitMcpToolName cleanly. If not, drop — this is the same
      // fail-closed posture as `MCP_TOOL_NAME_RE`.
      if (!splitMcpToolName(qualifiedName)) continue;
      validTools.push({
        rawName: t.name,
        qualifiedName,
        server: this.config.name,
        description: typeof t.description === "string" ? t.description : "",
        inputSchema:
          t.inputSchema && typeof t.inputSchema === "object"
            ? (t.inputSchema as Record<string, unknown>)
            : null,
        annotations: t.annotations,
        ...(ui?.resourceUri !== undefined ? { ui } : {}),
        // Filled by the resolver at lookup time; we still stamp the
        // current best guess here so external consumers (TUI, logs)
        // can render the class without re-running the resolver.
        resourceClass: resourceClassFor(qualifiedName),
      });
    }

    const validResources: McpResourceMeta[] = (
      resources as Array<{
        uri: string;
        name?: string;
        description?: string;
        mimeType?: string;
      }>
    ).map((r) => ({
      server: this.config.name,
      uri: r.uri,
      ...(r.name ? { name: r.name } : {}),
      ...(r.description ? { description: r.description } : {}),
      ...(r.mimeType ? { mimeType: r.mimeType } : {}),
    }));

    const validPrompts: McpPromptMeta[] = (
      prompts as Array<{
        name: string;
        description?: string;
        arguments?: Array<{
          name: string;
          description?: string;
          required?: boolean;
        }>;
      }>
    ).map((p) => ({
      server: this.config.name,
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      ...(p.arguments ? { arguments: p.arguments } : {}),
    }));

    this.catalog = {
      server: this.config.name,
      tools: validTools,
      resources: validResources,
      prompts: validPrompts,
    };
    return this.catalog;
  }

  /** Current discovered catalog. Returns the empty shape when not connected. */
  getCatalog(): McpServerCatalog {
    return this.catalog;
  }

  /**
   * Invoke a tool by its **raw** name. Returns the SDK response as
   * an opaque record — the adapter is responsible for projecting it
   * into a `CompressedToolResult`. Throws `McpRequestError` on
   * `isError: true` or RPC failure.
   */
  async callTool(
    rawName: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs = DEFAULT_TOOL_CALL_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    let client = this.requireClient();
    try {
      const res = await this.withSession((live) => {
        client = live;
        return this.request(
          (options) =>
            live.callTool({ name: rawName, arguments: args }, undefined, options),
          timeoutMs,
          signal,
          () =>
            new McpRequestError(
              this.config.name,
              `tools/call:${rawName}`,
              `tool call timeout after ${timeoutMs}ms`,
            ),
        );
      });
      const isError = (res as { isError?: boolean }).isError === true;
      if (isError) {
        throw new McpRequestError(
          this.config.name,
          `tools/call:${rawName}`,
          extractFirstTextContent(res) ?? "tool returned isError=true",
        );
      }
      return res as Record<string, unknown>;
    } catch (err) {
      // `close(reason)` cut this call short (a plugin's code was
      // stopped): say why instead of the SDK's bare "Connection closed".
      if (this.client !== client && this.closeReason) {
        throw new McpRequestError(
          this.config.name,
          `tools/call:${rawName}`,
          this.closeReason,
        );
      }
      if (err instanceof McpRequestError) throw err;
      throw new McpRequestError(
        this.config.name,
        `tools/call:${rawName}`,
        scrubErrorMessage(err),
      );
    }
  }

  async readResource(
    uri: string,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    try {
      const res = await this.withSession((client) => this.request(
        (options) => client.readResource({ uri }, options),
        DEFAULT_TOOL_CALL_TIMEOUT_MS,
        signal,
        () =>
          new McpRequestError(
            this.config.name,
            `resources/read:${uri}`,
            "read timeout",
          ),
      ));
      return res as Record<string, unknown>;
    } catch (err) {
      throw new McpRequestError(
        this.config.name,
        `resources/read:${uri}`,
        scrubErrorMessage(err),
      );
    }
  }

  async getPrompt(
    name: string,
    args: Record<string, string> | undefined,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    try {
      const res = await this.withSession((client) => this.request(
        (options) =>
          client.getPrompt({ name, ...(args ? { arguments: args } : {}) }, options),
        DEFAULT_TOOL_CALL_TIMEOUT_MS,
        signal,
        () =>
          new McpRequestError(
            this.config.name,
            `prompts/get:${name}`,
            "get timeout",
          ),
      ));
      return res as Record<string, unknown>;
    } catch (err) {
      throw new McpRequestError(
        this.config.name,
        `prompts/get:${name}`,
        scrubErrorMessage(err),
      );
    }
  }

  /**
   * Tear down the transport. Idempotent — safe to call when the
   * client was never connected or already closed. Swallows
   * close-time errors (best-effort). `reason` becomes the error of a
   * tool call still waiting on this server.
   */
  async close(reason?: string): Promise<void> {
    const client = this.client;
    // Cleared even when the connection is already gone: a server whose
    // transport dropped keeps its catalog until the manager stops it.
    this.catalog = {
      server: this.config.name,
      tools: [],
      resources: [],
      prompts: [],
    };
    if (!client) return;
    this.client = null;
    this.transport = null;
    this.closeReason = reason ?? null;
    try {
      await client.close();
    } catch {
      // best-effort
    }
  }

  private requireClient(): Client {
    if (!this.client) {
      throw new McpConnectError(
        this.config.name,
        this.deps.describeUnavailable?.() ?? "client is not connected",
      );
    }
    return this.client;
  }

  /**
   * The stdio spawn, wrapped in Safe Mode's OS sandbox when it is on and
   * the server did not opt out (ATO-620). The server may write only in
   * its `cwd`, temp and tool caches, and cannot read credential folders
   * or the agent's state; the folder its command lives in stays
   * readable. Network stays on: most servers exist to call an API.
   * No sandbox on this machine ⇒ the server is not started.
   */
  private sandboxedSpawn(
    command: string,
    args: string[],
    cwd: string | undefined,
  ): { command: string; args: string[]; sandboxed: boolean; allowDocker: boolean } {
    const settings = (this.deps.sandbox ?? (() => readOsSandboxSettings()))();
    if (settings.mode === "off" || this.config.sandbox === false) {
      return { command, args, sandboxed: false, allowDocker: true };
    }
    const allowDocker =
      typeof this.config.sandbox === "object" && this.config.sandbox.allowDocker === true;
    // The server's own code must stay readable when it is installed under
    // a denied folder (a plugin under `<stateDir>/plugins/installed/`):
    // the command's folder, an absolute file argument by its exact path,
    // a plugin's own install folder. Never a credential folder or the
    // rest of the state dir (`mcpServerKeepReadable`).
    const policy = buildOsSandboxPolicy({
      // `cwd` comes from the operator's server config, not the model.
      workspaceRoots: [cwd ?? tmpdir()],
      ...(this.deps.oauthStateDir === undefined
        ? {}
        : { stateDir: this.deps.oauthStateDir }),
      keepReadable: mcpServerKeepReadable({
        command,
        args,
        ...(this.deps.oauthStateDir === undefined
          ? {}
          : { stateDir: this.deps.oauthStateDir }),
      }),
      network: true,
      // Network stays on, so the ssh-agent socket is hidden by path too,
      // not only left out of the environment.
      hideSshAgent: true,
      ...(process.env.SSH_AUTH_SOCK === undefined
        ? {}
        : { sshAuthSock: process.env.SSH_AUTH_SOCK }),
      // npm's tokens and the shell rc files (where keys get exported) are
      // hidden from a server too (owner decision 18.11).
      extraDenyRead: MCP_SECRET_HOME_PATHS,
      // The Docker daemon socket ends the sandbox (a container can mount
      // the disk): hidden unless this server says `{ allowDocker: true }`.
      hideDocker: !allowDocker,
      ...(process.env.DOCKER_HOST === undefined
        ? {}
        : { dockerHost: process.env.DOCKER_HOST }),
    });
    const wrapped = wrapWithOsSandbox(command, args, policy);
    if (!wrapped.ok) {
      throw new McpConnectError(
        this.config.name,
        formatSandboxUnavailable(wrapped.reason).replace(
          "The command was not run.",
          "The server was not started; to run only this one outside the sandbox, set its `sandbox` to false.",
        ),
      );
    }
    return { command: wrapped.command, args: wrapped.args, sandboxed: true, allowDocker };
  }

  private buildTransport(
    serverEnv: Readonly<Record<string, string>> | undefined = this.config.env,
    serverHeaders?: Readonly<Record<string, string>>,
  ): StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport {
    const t = this.config.transport;
    if (t.kind === "stdio") {
      this.authProvider = null;
      this.oauthCandidate = null;
      // Only service variables (PATH, HOME, SystemRoot, ...) from the
      // agent's environment, plus the server's own configured `env`.
      // Provider keys loaded from `<stateDir>/.env` stay with the agent.
      // See `buildMcpStdioEnv` and docs/client.md.
      let env = buildMcpStdioEnv(serverEnv);
      // On Windows a bare shim name like `npx` / `npm` is `npx.cmd`, which a
      // no-shell `spawn` cannot resolve (ENOENT). Route bare commands through
      // `cmd.exe /c` so PATHEXT resolution kicks in; absolute paths and
      // commands with an explicit extension are spawned directly.
      const resolved = resolveStdioCommand(t.command, t.args ?? []);
      const spawn = this.sandboxedSpawn(resolved.command, resolved.args, t.cwd);
      // A sandboxed server keeps its network, so the ssh-agent socket would
      // let it sign with every loaded key without reading `~/.ssh`. Not
      // forwarded inside the sandbox; a server that needs it opts out.
      // Without `allowDocker` the Docker variables go too: a `tcp://`
      // `DOCKER_HOST` would reach the daemon over the open network.
      if (spawn.sandboxed) {
        for (const name of Object.keys(env)) {
          const upper = name.toUpperCase();
          if (upper === "SSH_AUTH_SOCK") delete env[name];
          else if (!spawn.allowDocker && upper.startsWith("DOCKER_")) delete env[name];
        }
        // `npx -y some-server` keeps working, but its packages land in a
        // private cache under temp: the shared `~/.npm/_npx` (and the
        // other home caches) stay read-only, so nothing planted there
        // runs later outside the sandbox (ATO-1651).
        const cacheRoot = ensureSandboxCacheRoot();
        if (cacheRoot !== null) env = withSandboxCacheEnv(env, cacheRoot);
      }
      return new StdioClientTransport({
        command: spawn.command,
        args: spawn.args,
        env,
        ...(t.cwd ? { cwd: t.cwd } : {}),
        stderr: "pipe",
      });
    }
    // ATO-1084: a remote server is refused before any connection while
    // offline; one on this machine still connects. A stdio server is a
    // separate program; with Safe Mode on it runs in the OS sandbox
    // (`sandboxedSpawn`), which keeps its network on.
    const offline = offlineRefusal(t.url, `MCP server "${this.config.name}"`);
    if (offline) throw new McpConnectError(this.config.name, offline.message);
    // Browser sign-in (OAuth) only for remote servers without a key in
    // their headers: a configured `Authorization` header keeps working
    // exactly as before. The provider never opens a browser itself.
    // Review fix: the provider is attached only once a sign-in is saved
    // (it then refreshes tokens). Without one, connecting never registers a
    // client or probes `/register` on servers that do not use OAuth.
    const oauthDir = this.deps.oauthStateDir;
    const oauthStore = oauthDir && usesMcpOAuth(t) ? createMcpOAuthStore(oauthDir) : null;
    this.oauthCandidate = oauthStore ? t.url : null;
    this.authProvider =
      oauthStore && oauthStore.hasTokens(this.config.name, t.url)
        ? new McpOAuthProvider({
            store: oauthStore,
            server: this.config.name,
            url: t.url,
            mode: "connect",
          })
        : null;
    const authProvider = this.authProvider ?? undefined;
    const headers = serverHeaders ?? t.headers;
    if (t.kind === "streamable_http") {
      return new StreamableHTTPClientTransport(new URL(t.url), {
        requestInit: headers ? { headers: { ...headers } } : undefined,
        ...(authProvider ? { authProvider } : {}),
      });
    }
    return new SSEClientTransport(new URL(t.url), {
      requestInit: headers ? { headers: { ...headers } } : undefined,
      ...(authProvider ? { authProvider } : {}),
    });
  }

  private installSamplingHandler(client: Client): void {
    const handler = this.deps.samplingHandler!;
    client.setRequestHandler(CreateMessageRequestSchema, async (req, extra) => {
      const signal = extra.signal ?? new AbortController().signal;
      return handler(req.params, signal);
    });
  }

  private installElicitationHandler(client: Client): void {
    const handler = this.deps.elicitationHandler!;
    client.setRequestHandler(ElicitRequestSchema, async (req, extra) => {
      // The SDK aborts `extra.signal` when the server cancels this
      // request or the connection closes, so even an open-ended wait
      // on a person ends with the server.
      const signal = extra.signal ?? new AbortController().signal;
      this.holdDeadlines();
      try {
        return await handler(req.params, signal);
      } finally {
        this.releaseDeadlines();
      }
    });
  }

  /**
   * While the server waits on the person, the call that is waiting on
   * the server must not time out. Elicitations are not tied to a
   * specific call here, so every in-flight request of this client is
   * held; the person answering is progress for all of them.
   */
  private holdDeadlines(): void {
    this.pendingElicitations += 1;
    if (this.pendingElicitations > 1) return;
    for (const d of this.deadlines) d.pause();
  }

  /** Last pending elicitation settled: every held request gets a fresh full window. */
  private releaseDeadlines(): void {
    this.pendingElicitations -= 1;
    if (this.pendingElicitations > 0) return;
    for (const d of this.deadlines) d.start();
  }

  /**
   * Send one SDK request under our own deadline and the caller's
   * signal. The deadline is held while an elicitation from this server
   * is pending (see `holdDeadlines`). On our timeout or the caller's
   * abort the SDK request is aborted too, so it tells the server
   * (`notifications/cancelled`) and drops its response handler.
   */
  private request<T>(
    send: (options: { signal: AbortSignal; timeout: number }) => Promise<T>,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    onTimeout: () => Error,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const sdkAbort = new AbortController();
      let settled = false;
      const finalize = (cb: () => void) => {
        if (settled) return;
        settled = true;
        deadline.clear();
        this.deadlines.delete(deadline);
        if (signal) signal.removeEventListener("abort", onAbort);
        cb();
      };
      const deadline = new RequestDeadline(timeoutMs, () => {
        const err = onTimeout();
        finalize(() => reject(err));
        sdkAbort.abort(err);
      });
      const onAbort = () => {
        finalize(() => reject(new Error("aborted")));
        sdkAbort.abort();
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.deadlines.add(deadline);
      if (this.pendingElicitations === 0) deadline.start();
      let sent: Promise<T>;
      try {
        sent = send({ signal: sdkAbort.signal, timeout: SDK_REQUEST_TIMEOUT_MS });
      } catch (err) {
        finalize(() => reject(err));
        return;
      }
      sent.then(
        (v) => finalize(() => resolve(v)),
        (err) => finalize(() => reject(err)),
      );
    });
  }
}

/**
 * A request deadline that can be held. `start()` (re)starts a full
 * window, `pause()` stops the clock, `clear()` ends it for good.
 */
class RequestDeadline {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private done = false;

  constructor(
    private readonly ms: number,
    private readonly onExpire: () => void,
  ) {}

  start(): void {
    if (this.done) return;
    this.pause();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.done = true;
      this.onExpire();
    }, this.ms);
  }

  pause(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  clear(): void {
    this.done = true;
    this.pause();
  }
}

/**
 * Capabilities advertised in `initialize`. Each one only when its
 * handler is wired: `elicitation: {}` means form mode only.
 */
export function clientCapabilities(
  deps: Pick<McpClientDeps, "samplingHandler" | "elicitationHandler" | "appsUi">,
): ClientCapabilities {
  return {
    ...(deps.samplingHandler ? { sampling: {} } : {}),
    ...(deps.elicitationHandler ? { elicitation: {} } : {}),
    ...(deps.appsUi === true ? { extensions: mcpAppsClientExtension() } : {}),
  };
}

/**
 * Resolve a stdio transport command for the current platform. On Windows a
 * bare command name (`npx`, `npm`, `uvx`) is a `.cmd` shim that a no-shell
 * `spawn` cannot find; route it through `cmd.exe /c` so PATHEXT resolution
 * applies. Absolute paths and commands with an explicit extension (`.exe`,
 * `.cmd`) are passed through unchanged. POSIX is always a no-op.
 */
export function resolveStdioCommand(
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  if (process.platform !== "win32") {
    return { command, args: [...args] };
  }
  const hasExtension = /\.[a-z0-9]+$/i.test(command);
  const hasSeparator = command.includes("\\") || command.includes("/");
  if (hasExtension || hasSeparator) {
    return { command, args: [...args] };
  }
  const comSpec =
    typeof process.env.ComSpec === "string" && process.env.ComSpec.length > 0
      ? process.env.ComSpec
      : "cmd.exe";
  return { command: comSpec, args: ["/d", "/s", "/c", command, ...args] };
}

/**
 * True when a connect failed because the server wants credentials: the
 * SDK's `UnauthorizedError` (no token, sign-in needed) or an HTTP 401
 * that survived the provider (a token the server no longer accepts).
 */
/** Whether `url` publishes OAuth protected-resource metadata (RFC 9728). Never throws. */
export async function advertisesMcpOAuth(url: string): Promise<boolean> {
  try {
    const meta = await withTimeout(
      discoverOAuthProtectedResourceMetadata(url),
      5_000,
      undefined,
      () => new Error("timeout"),
    );
    return Array.isArray(meta?.authorization_servers) && meta.authorization_servers.length > 0;
  } catch {
    return false;
  }
}

export function isUnauthorized(err: unknown): boolean {
  if (err instanceof UnauthorizedError) return true;
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === 401
  );
}

/**
 * Run the SDK's OAuth step for a remote MCP server: discovery, dynamic
 * client registration and the authorization URL (`"REDIRECT"`), or the
 * code exchange / token refresh (`"AUTHORIZED"`). The sign-in flow in
 * `mcp-oauth-flow.ts` calls this so SDK calls stay in this file.
 */
export async function runMcpOAuth(
  provider: OAuthClientProvider,
  options: { serverUrl: string; authorizationCode?: string },
): Promise<"AUTHORIZED" | "REDIRECT"> {
  return auth(provider, {
    serverUrl: options.serverUrl,
    ...(options.authorizationCode !== undefined
      ? { authorizationCode: options.authorizationCode }
      : {}),
  });
}

/** Race a promise against a manual timeout + optional abort signal. */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onTimeout: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finalize = (cb: () => void) => {
      if (settled) return;
      settled = true;
      cb();
    };
    const timer = setTimeout(() => {
      finalize(() => reject(onTimeout()));
    }, timeoutMs);
    const onAbort = () => {
      finalize(() => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    promise.then(
      (v) =>
        finalize(() => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve(v);
        }),
      (err) =>
        finalize(() => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(err);
        }),
    );
  });
}

/**
 * Helper that turns a failed list-* call into `null`. We intentionally
 * swallow listing failures so a misbehaving capability does not
 * poison the other two — the manager surfaces the failure through
 * the status stream instead.
 */
async function safeResult<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

/** Pull the first text content block out of a `tools/call` response. */
function extractFirstTextContent(res: unknown): string | null {
  if (!res || typeof res !== "object") return null;
  const content = (res as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      return (block as { text: string }).text;
    }
  }
  return null;
}
