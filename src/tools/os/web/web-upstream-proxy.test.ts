import { createServer, request as httpRequest, type Server } from "node:http";
import { connect as netConnect, createServer as createNetServer, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { agentProxyFrom, type AgentProxy } from "../../../llm/agent-proxy.js";
import type { HostLookup } from "./web-fetch-ssrf-guard.js";
import { startPinnedProxy, type PinnedProxy } from "./web-pinned-proxy.js";
import { bypassesUpstream, dialThroughUpstream, proxyAuthorization } from "./web-upstream-proxy.js";

// ATO-3672: with the user's own proxy (ATO-87) the browser step's guard
// asks that proxy for a tunnel to the checked IP, never to the name, so
// the user's proxy cannot resolve a rebinding name to its own localhost.
// These fail if the guard dials directly again or hands the proxy a name.

const PUBLIC = "93.184.216.34";
const open: Array<{ close(): Promise<void> } | Server | ReturnType<typeof createNetServer>> = [];

afterEach(async () => {
  for (const item of open.splice(0)) {
    if ("listening" in item) await new Promise<void>((r) => item.close(() => r()));
    else await item.close();
  }
});

/** A local site that counts connections. */
async function site(body: string): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const server = createServer((_req, res) => res.end(body));
  server.on("connection", () => (connections += 1));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  open.push(server);
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

/**
 * A stand-in for the user's proxy: logs every CONNECT head, answers
 * `status`, and on 200 pipes the tunnel to `sitePort` (the checked public
 * address stands in for the real site on this machine).
 */
async function fakeUserProxy(sitePort: number, status = "200 Connection established") {
  const heads: string[] = [];
  const server = createNetServer((client: Socket) => {
    let head = "";
    const onData = (chunk: Buffer): void => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      client.off("data", onData);
      heads.push(head.slice(0, end));
      if (!status.startsWith("200")) {
        client.end(`HTTP/1.1 ${status}\r\n\r\n`);
        return;
      }
      const upstream = netConnect({ host: "127.0.0.1", port: sitePort }, () => {
        client.write(`HTTP/1.1 ${status}\r\n\r\n`);
        const rest = head.slice(end + 4);
        if (rest.length > 0) upstream.write(rest);
        client.pipe(upstream).pipe(client);
      });
      upstream.on("error", () => client.destroy());
    };
    client.on("data", onData);
    client.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  open.push(server);
  const port = (server.address() as AddressInfo).port;
  return { port, heads };
}

function userProxy(port: number, noProxy: string[] = [], auth = ""): AgentProxy {
  return agentProxyFrom({ url: `http://${auth}127.0.0.1:${port}`, noProxy })!;
}

function rebinding(first: string, then: string): HostLookup {
  let calls = 0;
  return async () => [{ address: calls++ === 0 ? first : then, family: 4 }];
}

function get(proxy: PinnedProxy, url: string): Promise<{ status: number; body: string }> {
  const { port } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port: Number(port), path: url, headers: { host: new URL(url).host } });
    req.on("response", (res) => {
      let body = "";
      res.on("data", (c: Buffer) => (body += c.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("guard proxy chained to the user's proxy (ATO-3672)", () => {
  it("asks the user's proxy for the checked IP, never the rebinding name", async () => {
    const page = await site("public page");
    const user = await fakeUserProxy(page.port);
    const guard = await startPinnedProxy({
      lookup: rebinding(PUBLIC, "127.0.0.1"),
      upstream: userProxy(user.port),
    });
    open.push(guard);
    const answer = await get(guard, `http://rebind.example:8080/`);
    expect(answer.body).toBe("public page");
    expect(user.heads).toHaveLength(1);
    expect(user.heads[0]!.split("\r\n")[0]).toBe(`CONNECT ${PUBLIC}:8080 HTTP/1.1`);
    expect(user.heads.join("\n")).not.toContain("rebind.example");
  });

  it("still refuses a private target before the user's proxy hears of it", async () => {
    const page = await site("x");
    const user = await fakeUserProxy(page.port);
    const guard = await startPinnedProxy({
      lookup: async () => [{ address: "10.0.0.5", family: 4 }],
      upstream: userProxy(user.port),
    });
    open.push(guard);
    expect((await get(guard, "http://router.example/")).status).toBe(403);
    expect(user.heads).toEqual([]);
  });

  it("dials a noProxy host directly, as the rest of the agent does", async () => {
    const page = await site("direct");
    const user = await fakeUserProxy(page.port);
    const dialed: string[] = [];
    const guard = await startPinnedProxy({
      lookup: async () => [{ address: PUBLIC, family: 4 }],
      upstream: userProxy(user.port, ["intranet.example"]),
      connect: (address) => {
        dialed.push(address);
        return netConnect({ host: "127.0.0.1", port: page.port });
      },
    });
    open.push(guard);
    expect((await get(guard, "http://docs.intranet.example/")).body).toBe("direct");
    expect(dialed).toEqual([PUBLIC]);
    expect(user.heads).toEqual([]);
  });

  it("fails closed when the user's proxy refuses the tunnel", async () => {
    const page = await site("x");
    const user = await fakeUserProxy(page.port, "403 Forbidden");
    const guard = await startPinnedProxy({
      lookup: async () => [{ address: PUBLIC, family: 4 }],
      upstream: userProxy(user.port),
    });
    open.push(guard);
    expect((await get(guard, "http://public.example/")).status).toBe(403);
    expect(page.connections()).toBe(0);
  });
});

describe("dialThroughUpstream", () => {
  it("sends Proxy-Authorization from the proxy URL and brackets IPv6", async () => {
    const page = await site("x");
    const user = await fakeUserProxy(page.port);
    const socket = await dialThroughUpstream(userProxy(user.port, [], "me:p%40ss@"), "2606:2800:220:1::1", 443);
    socket.destroy();
    const head = user.heads[0]!;
    expect(head.split("\r\n")[0]).toBe("CONNECT [2606:2800:220:1::1]:443 HTTP/1.1");
    expect(head).toContain(`Proxy-Authorization: Basic ${Buffer.from("me:p@ss").toString("base64")}`);
  });

  it("names the proxy without its password when it refuses", async () => {
    const page = await site("x");
    const user = await fakeUserProxy(page.port, "407 Proxy Authentication Required");
    await expect(dialThroughUpstream(userProxy(user.port, [], "me:secret@"), PUBLIC, 443)).rejects.toThrow(
      /refused CONNECT to 93\.184\.216\.34:443 \(HTTP\/1\.1 407/,
    );
    await expect(dialThroughUpstream(userProxy(user.port, [], "me:secret@"), PUBLIC, 443)).rejects.not.toThrow(
      /secret/,
    );
  });

  it("reads noProxy the way curl does", () => {
    expect(bypassesUpstream("intranet.example", ["intranet.example"])).toBe(true);
    expect(bypassesUpstream("a.intranet.example", [".intranet.example"])).toBe(true);
    expect(bypassesUpstream("notintranet.example", ["intranet.example"])).toBe(false);
    expect(bypassesUpstream("anything.example", ["*"])).toBe(true);
    expect(bypassesUpstream("[::1]", ["::1"])).toBe(true);
    expect(proxyAuthorization(new URL("http://127.0.0.1:3128"))).toBeNull();
  });
});
