// Adding an MCP server by pasting its JSON, as the agent's own add box reads
// it (src/config/mcp-server-commands.ts `parseAddServerJson`): one server, in
// the `{ "mcpServers": { name: {...} } }` envelope or as one object with a
// name, in the shortcut shape (`command` / `url` / `serverUrl`) or with an
// explicit `transport`. The agent validates the result when it is saved.
import type { McpServerConfig } from "./api";

function normalizeShortcutShape(obj: Record<string, unknown>): Record<string, unknown> {
  if (obj.transport !== undefined) return obj;
  if (typeof obj.command === "string") {
    const { command, args, cwd, ...rest } = obj;
    const transport: Record<string, unknown> = { kind: "stdio", command };
    if (args !== undefined) transport.args = args;
    if (cwd !== undefined) transport.cwd = cwd;
    return { ...rest, transport };
  }
  const rawUrl = typeof obj.url === "string" ? obj.url : typeof obj.serverUrl === "string" ? obj.serverUrl : null;
  if (rawUrl !== null) {
    const { url: _url, serverUrl: _serverUrl, headers, type, ...rest } = obj;
    void _url; void _serverUrl;
    const kind = type === "sse" ? "sse" : "streamable_http";
    const transport: Record<string, unknown> = { kind, url: rawUrl };
    if (headers !== undefined) transport.headers = headers;
    return { ...rest, transport };
  }
  return obj;
}

/** One server from pasted JSON, or an error message for the person. */
export function parsePastedServer(raw: string): McpServerConfig | string {
  let obj: unknown;
  try { obj = JSON.parse(raw); } catch { return "That is not valid JSON."; }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "Paste one JSON object.";
  const o = obj as Record<string, unknown>;
  let server: Record<string, unknown>;
  if (o.mcpServers !== undefined) {
    const env = o.mcpServers;
    if (!env || typeof env !== "object" || Array.isArray(env)) return "`mcpServers` must be an object keyed by server name.";
    const entries = Object.entries(env as Record<string, unknown>);
    if (entries.length !== 1) return entries.length ? `Paste one server at a time (this has ${entries.length}).` : "`mcpServers` is empty.";
    const [name, value] = entries[0];
    if (!value || typeof value !== "object" || Array.isArray(value)) return `The entry for ${name} must be an object.`;
    const inner = value as Record<string, unknown>;
    if (typeof inner.name === "string" && inner.name !== name) return `Name mismatch: ${name} and ${inner.name}.`;
    server = normalizeShortcutShape({ name, ...inner });
  } else {
    server = normalizeShortcutShape(o);
  }
  if (typeof server.name !== "string" || !server.name.trim()) return "The server needs a name (use the mcpServers form, or add \"name\").";
  if (!/^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/.test(server.name)) return "Server names use 2 to 32 lowercase letters, digits and dashes (like local-bridge).";
  if (!server.transport) return "Give a command (a program to run) or a url.";
  return server as McpServerConfig;
}

/** A short line for where a server runs. */
export function describeTransport(s: McpServerConfig): string {
  const t = s.transport;
  if (t.kind === "stdio") return [t.command, ...(t.args ?? [])].join(" ");
  return `${t.url}${t.kind === "sse" ? " (SSE)" : ""}`;
}

/** The Local Bridge's MCP address. */
export const BRIDGE_URL = /^https?:\/\/(127\.0\.0\.1|localhost):8001\/mcp\/?$/;
export const isBridge = (s: McpServerConfig) => s.transport.kind !== "stdio" && BRIDGE_URL.test(s.transport.url);

/** The "Add custom MCP server" form. */
export interface ServerForm {
  name: string;
  kind: "url" | "command";
  url: string;
  sse: boolean;
  command: string;
  headers: Array<[string, string]>;
  env: Array<[string, string]>;
}

/** Split a command line into words: spaces separate, "double" or 'single' quotes keep spaces. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let cur = "", quote: string | null = null, has = false;
  for (const ch of line.trim()) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ""; has = false; continue; }
    cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

/** The form as the JSON a README would give (then checked by parsePastedServer, like a paste). */
export function formToPaste(f: ServerForm): string {
  const pairs = (rows: Array<[string, string]>) => Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]));
  let entry: Record<string, unknown>;
  if (f.kind === "url") {
    entry = { url: f.url.trim(), ...(f.sse ? { type: "sse" } : {}) };
    const h = pairs(f.headers);
    if (Object.keys(h).length) entry.headers = h;
  } else {
    const [command, ...args] = splitCommand(f.command);
    entry = { command: command ?? "", ...(args.length ? { args } : {}) };
    const e = pairs(f.env);
    if (Object.keys(e).length) entry.env = e;
  }
  return JSON.stringify({ mcpServers: { [f.name.trim()]: entry } }, null, 2);
}
