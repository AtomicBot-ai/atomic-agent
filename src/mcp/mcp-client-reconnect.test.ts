import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { McpClient } from "./mcp-client.js";
import { McpConnectError, McpRequestError } from "./mcp-errors.js";
import type { McpServerConfig } from "./mcp-types.js";

// A real stdio child: answers the handshake and the tool list, echoes
// `echo`, and exits on `die`, the way a crashing server drops its pipe.
const DYING_SERVER = `
const rl = require("readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "dying", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "die", inputSchema: { type: "object" } }, { name: "echo", inputSchema: { type: "object" } }] } });
  else if (m.method === "tools/call" && m.params.name === "die") process.exit(0);
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ok" }] } });
  else send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no" } });
});
`;

function dyingServer(): McpServerConfig {
  return {
    name: "dying",
    enabled: true,
    transport: { kind: "stdio", command: process.execPath, args: ["-e", DYING_SERVER] },
  } as McpServerConfig;
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("McpClient connection loss (ATO-4082)", () => {
  it("reports a dropped transport, keeps the catalog and says why a call fails", async () => {
    const lost: string[] = [];
    const client = new McpClient(dyingServer(), {
      onConnectionLost: (reason) => lost.push(reason),
      describeUnavailable: () => "reconnecting (attempt 1 of 6)",
    });
    await client.connect();
    const signal = new AbortController().signal;

    const err = await client.callTool("die", {}, signal).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(McpRequestError);
    expect((err as Error).message).toContain("connection to the server was lost; it is reconnecting");
    await until(() => lost.length > 0);
    expect(lost).toEqual(["the server closed the connection"]);
    expect(client.isConnected).toBe(false);
    // Kept, so the manager can leave the tools registered meanwhile.
    expect(client.getCatalog().tools.map((t) => t.rawName)).toEqual(["die", "echo"]);

    await expect(client.callTool("echo", {}, signal)).rejects.toThrow(McpConnectError);
    await expect(client.callTool("echo", {}, signal)).rejects.toThrow("reconnecting (attempt 1 of 6)");

    await client.connect();
    expect(client.isConnected).toBe(true);
    await expect(client.callTool("echo", {}, signal)).resolves.toBeTruthy();
    await client.close();
    expect(lost).toHaveLength(1);
  }, 20_000);

  it("our own close is not a lost connection", async () => {
    const lost: string[] = [];
    const client = new McpClient(dyingServer(), { onConnectionLost: (r) => lost.push(r) });
    await client.connect();
    await client.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(lost).toEqual([]);
    expect(client.getCatalog().tools).toEqual([]);
  }, 20_000);
});

// A minimal Streamable HTTP server: JSON answers, one session id per
// `initialize`, and `expire()` makes it forget every session (404), as a
// restarted remote server does.
function sessionServer() {
  const live = new Set<string>();
  let refuseAll = false;
  const counts = { initialize: 0, call: 0, expiredAnswers: 0 };
  let next = 0;
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let body = "";
      req.on("data", (c: Buffer) => { body += c.toString(); });
      req.on("end", () => resolve(body));
    });
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const msg = JSON.parse(await readBody(req)) as { id?: number; method: string; params?: { protocolVersion?: string } };
      const session = req.headers["mcp-session-id"];
      if (msg.method === "initialize") {
        counts.initialize += 1;
        const id = `s${++next}`;
        live.add(id);
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": id });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "remote", version: "1" } } }));
        return;
      }
      if (refuseAll || typeof session !== "string" || !live.has(session)) {
        counts.expiredAnswers += 1;
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32001, message: "Session not found" } }));
        return;
      }
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      let result: unknown = {};
      if (msg.method === "tools/list") result = { tools: [{ name: "echo", inputSchema: { type: "object" } }] };
      if (msg.method === "tools/call") {
        counts.call += 1;
        result = { content: [{ type: "text", text: "ok" }] };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    })();
  });
  return {
    counts,
    expire: () => live.clear(),
    /** Forget every session, including any opened from now on. */
    refuseAll: () => { refuseAll = true; },
    listen: () => new Promise<string>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`));
    }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("McpClient expired HTTP session (ATO-4056)", () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  it("opens a new session and sends the call once more", async () => {
    const srv = sessionServer();
    const url = await srv.listen();
    stop = srv.close;
    let renewed = 0;
    const client = new McpClient(
      { name: "remote", enabled: true, transport: { kind: "streamable_http", url } } as McpServerConfig,
      { onSessionRenewed: () => { renewed += 1; } },
    );
    await client.connect();
    expect(srv.counts.initialize).toBe(1);

    srv.expire();
    const res = await client.callTool("echo", {}, new AbortController().signal);

    expect(res).toMatchObject({ content: [{ type: "text", text: "ok" }] });
    expect(srv.counts.initialize).toBe(2);
    expect(srv.counts.expiredAnswers).toBe(1);
    expect(srv.counts.call).toBe(1);
    expect(renewed).toBe(1);
    expect(client.isConnected).toBe(true);
    await client.close();
  }, 20_000);

  it("renews once: a server that keeps refusing is a lost connection", async () => {
    const srv = sessionServer();
    const url = await srv.listen();
    stop = srv.close;
    const lost: string[] = [];
    const client = new McpClient(
      { name: "remote", enabled: true, transport: { kind: "streamable_http", url } } as McpServerConfig,
      { onConnectionLost: (reason) => lost.push(reason) },
    );
    await client.connect();
    srv.refuseAll();
    await expect(
      client.readResource("x://y", new AbortController().signal),
    ).rejects.toThrow(McpRequestError);
    expect(srv.counts.initialize).toBe(2);
    expect(lost).toHaveLength(1);
    expect(client.isConnected).toBe(false);
    await client.close();
  }, 20_000);
});
