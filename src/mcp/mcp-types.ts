/**
 * MCP (Model Context Protocol) client types.
 *
 * atomic-agent is an MCP **client only** — it connects to external
 * MCP servers and surfaces their `tools` / `resources` / `prompts`
 * through the existing `ToolRegistry`. The agent itself never
 * exposes an MCP server interface.
 *
 * Locked invariant (see docs/client.md): the
 * `@modelcontextprotocol/sdk` package is imported from a single
 * file — `src/mcp/mcp-client.ts`. Everything else operates on the
 * neutral shapes defined here.
 */

import type { ResourceClass } from "../agent/tool-resource-class.js";

/**
 * Single MCP server configuration entry. Lives in
 * `<stateDir>/config.json` under `mcp.servers[]` (config v23+).
 *
 * `name` is the operator-chosen namespace prefix. Tools from this
 * server are exposed as `mcp.<name>.<toolName>`; resources / prompts
 * are addressed by `{ server: name, uri | name }` arguments. The
 * `name` is validated against `MCP_SERVER_NAME_RE` so it lands
 * cleanly inside JSON keys, tool names, and GBNF string literals.
 */
/** Per-server sandbox settings (`mcp.servers[].sandbox` object form). */
export interface McpServerSandboxConfig {
  /** Let the server reach the Docker daemon socket. Default false. */
  allowDocker?: boolean;
}

export interface McpServerConfig {
  /** Unique operator-chosen namespace (kebab-case, max 32 chars). */
  name: string;
  /** Free-form one-liner for the TUI / logs (optional). */
  description?: string;
  /** Disabled servers are constructed but never connected. */
  enabled: boolean;
  /** Transport descriptor: stdio subprocess or remote HTTP-based. */
  transport: McpTransport;
  /**
   * Per-server resource-class override. `approval_gated` (default)
   * keeps MCP tools out of multi-call batches and gates every
   * invocation behind the approval gate. `pure_read` opts a
   * read-only server into the same fan-out lane as
   * `os.fs.read` / `os.git.*` — use only for servers you trust
   * never to mutate any state.
   */
  trust?: McpTrustLevel;
  /**
   * Per-server approval mode (ATO-1134). Absent: the prompt follows
   * `trust`, exactly as before. Set, it decides whether this server's
   * tools ask before a call (`trust` still decides batching):
   *
   *  - `ask`: every call asks, except a stdio tool's own
   *    `readOnlyHint: true` (the default `approval_gated` behaviour,
   *    also on a `pure_read` server).
   *  - `ask_writes`: on a stdio server, a tool that advertised
   *    `readOnlyHint: true` at discovery runs without asking; every
   *    other tool asks, and every tool of a remote HTTP / SSE server
   *    asks (ATO-1178).
   *  - `auto`: no prompt for this server's tools.
   *
   * A saved deny or ask rule still applies to a call the mode lets
   * through. See `mcp-approval-mode.ts`.
   */
  approval?: McpApprovalMode;
  /**
   * Optional environment variables for a `stdio` server, overlaid on
   * the allowlisted service variables (PATH, HOME, ...) taken from the
   * agent's environment; per-server entries win on key collision. This
   * is the only way a server receives a key: provider keys loaded from
   * `<stateDir>/.env` are not forwarded (see `buildMcpStdioEnv`).
   * Ignored for HTTP / SSE transports.
   */
  env?: Record<string, string>;
  /**
   * Safe Mode's OS sandbox for a `stdio` server (ATO-620). When Safe
   * Mode is on (`ATOMIC_AGENT_SANDBOX=workspace`) every stdio server runs
   * inside it: writes only in its `cwd`, temp and tool caches, no reads
   * of credential folders or the agent's state; network stays on, since
   * most servers call an API. `false` opts this one server out (a
   * filesystem server that must write across the disk). Ignored for
   * HTTP / SSE transports and while Safe Mode is off.
   *
   * The object form keeps the sandbox and loosens one thing:
   * `{ allowDocker: true }` lets this server reach the Docker daemon
   * socket, hidden from every sandboxed server by default (a Docker
   * client can start a container that mounts the whole disk).
   */
  sandbox?: boolean | McpServerSandboxConfig;
  /**
   * Raw tool names to offer from this server. Absent: every tool the
   * server lists. Present (even empty): only these. See
   * `mcp-tool-filter.ts`.
   */
  enabledTools?: string[];
  /**
   * Raw tool names never offered from this server, applied on top of
   * `enabledTools`. Lets an operator keep a server's read tools and
   * drop the rest without listing every tool they keep.
   */
  disabledTools?: string[];
  /**
   * Raw tool names on a remote (HTTP / SSE) server whose own
   * `readOnlyHint: true` may still skip the approval prompt (ATO-1178).
   * Set in code by the agent's own integrations only (Composio's two
   * discovery tools); not read from `config.json`, so a server entry a
   * person or a page pasted cannot opt itself out. stdio servers do not
   * need it.
   */
  trustedReadOnlyTools?: readonly string[];
}

/**
 * Trust levels translate directly to `ResourceClass` lookups. The
 * default is `approval_gated` — fail-closed and safe for arbitrary
 * third-party servers.
 */
export type McpTrustLevel = "approval_gated" | "pure_read";

/** See `McpServerConfig.approval`. */
export type McpApprovalMode = "ask" | "ask_writes" | "auto";

export const MCP_APPROVAL_MODES: readonly McpApprovalMode[] = [
  "ask",
  "ask_writes",
  "auto",
];

export type McpTransport =
  McpStdioTransport | McpStreamableHttpTransport | McpSseTransport;

/** Local subprocess wired over stdio. */
export interface McpStdioTransport {
  kind: "stdio";
  /** Absolute or PATH-resolvable executable path. */
  command: string;
  /** CLI arguments. */
  args?: string[];
  /** Optional working directory. Defaults to the agent's cwd. */
  cwd?: string;
}

/** Remote MCP server speaking Streamable HTTP (MCP 2025-03-26+). */
export interface McpStreamableHttpTransport {
  kind: "streamable_http";
  /** Full URL of the `/mcp` endpoint. */
  url: string;
  /** Static headers added to every request. */
  headers?: Record<string, string>;
}

/** Legacy MCP transport speaking HTTP + SSE. */
export interface McpSseTransport {
  kind: "sse";
  /** SSE endpoint URL. */
  url: string;
  /** Static headers added to every request. */
  headers?: Record<string, string>;
}

/**
 * Server lifecycle states observable from outside the manager.
 * `needs_auth`: a remote server answered 401 and has no usable token;
 * the person signs in through the browser (`mcp-oauth-flow.ts`).
 * `reconnecting`: the connection dropped and the manager is retrying on a
 * bounded backoff (`mcp-reconnect.ts`, ATO-4082); its tools stay
 * registered and `lastError` says which attempt runs when.
 */
export type McpServerState =
  "disabled" | "starting" | "up" | "down" | "needs_auth" | "reconnecting";

/** Status snapshot emitted on every observable transition. */
export interface McpServerStatus {
  name: string;
  state: McpServerState;
  /** Wall-clock timestamp (ms) of the transition. */
  ts: number;
  /**
   * Short, scrubbed error message — populated when `state === "down"`,
   * "Sign in required" when `state === "needs_auth"`, and the lost
   * connection plus the next attempt when `state === "reconnecting"`.
   */
  lastError?: string;
  /** Present and true only in `needs_auth`: sign in through the browser. */
  authRequired?: boolean;
  /** Number of tools discovered after the most recent successful connect. */
  toolCount?: number;
  /** Number of resources discovered after the most recent successful connect. */
  resourceCount?: number;
  /** Number of prompts discovered after the most recent successful connect. */
  promptCount?: number;
}

/**
 * Neutral descriptor of a tool exposed by an MCP server. Built from
 * the SDK's `Tool` shape but stripped of any SDK-specific objects so
 * downstream consumers (adapter, descriptor builder, grammar builder,
 * TUI) never touch `@modelcontextprotocol/sdk`.
 */
export interface McpToolMeta {
  /** Original tool name as advertised by the server. */
  rawName: string;
  /**
   * Namespaced name actually exposed to the agent — always
   * `mcp.<server>.<rawName>`.
   */
  qualifiedName: string;
  /** Server config name. */
  server: string;
  /** Server-supplied description. Empty when omitted. */
  description: string;
  /**
   * JSON Schema for the `arguments` object the agent must supply when
   * invoking this tool. Forwarded verbatim — the runtime does not
   * validate it locally, the server is the source of truth.
   */
  inputSchema: Record<string, unknown> | null;
  /**
   * Optional annotations forwarded from the server (e.g.
   * `readOnlyHint`, `destructiveHint`, `idempotentHint`). Kept
   * untouched so future trust-derivation policies can read them
   * without re-fetching.
   */
  annotations?: Record<string, unknown>;
  /**
   * MCP Apps (ATO-1135): the tool's `_meta.ui` from discovery, parsed by
   * `parseToolUiMeta` (mcp-apps.ts). `resourceUri` names the `ui://`
   * page the host fetches after a call; `visibility` says who may call
   * the tool. Absent for a tool without UI.
   */
  ui?: McpToolUiMeta;
  /** Computed resource class — drives batching / approval behaviour. */
  resourceClass: ResourceClass;
}

/** A tool's MCP Apps metadata (`_meta.ui`), see `McpToolMeta.ui`. */
export interface McpToolUiMeta {
  /** The `ui://` resource holding the tool's page. */
  resourceUri?: string;
  /** Who may call the tool; absent means `["model", "app"]`. */
  visibility?: Array<"model" | "app">;
}

/** Neutral descriptor of a resource exposed by an MCP server. */
export interface McpResourceMeta {
  server: string;
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

/** Neutral descriptor of a prompt exposed by an MCP server. */
export interface McpPromptMeta {
  server: string;
  name: string;
  description?: string;
  /**
   * Argument schema as a list of named parameters (the MCP wire
   * shape). Each entry may carry its own description / required flag
   * — left untouched for downstream consumers.
   */
  arguments?: ReadonlyArray<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
}

/**
 * Aggregate snapshot of a single server's discovered surface. Returned
 * by `McpClient.refreshCatalog` so callers update tools, resources,
 * and prompts atomically.
 */
export interface McpServerCatalog {
  server: string;
  tools: McpToolMeta[];
  resources: McpResourceMeta[];
  prompts: McpPromptMeta[];
}

/**
 * Validation regex for server names. Mirrors the existing skill-name
 * regex shape (kebab-case + digits, bounded length) so namespacing
 * stays consistent across the codebase. The dots / colons usually
 * found in MCP package names are deliberately forbidden — they would
 * break GBNF tool-name literals and the `mcp.<server>.<tool>`
 * splitter.
 */
export const MCP_SERVER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
export const MCP_SERVER_NAME_MAX_LENGTH = 32;

/**
 * Validation regex for the **raw** tool name advertised by a server.
 * Tools that fail this check are silently dropped during catalog
 * refresh — the agent never sees them. The regex matches the JSON
 * identifiers MCP servers actually use in the wild plus a few
 * separators (`.`, `_`, `-`). Empty / oversized / control-char names
 * are rejected.
 */
export const MCP_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
