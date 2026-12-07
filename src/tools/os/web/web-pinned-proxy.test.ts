import { createServer, request as httpRequest, type Server } from "node:http";
import { connect as netConnect, Socket as SocketCtor, type AddressInfo, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { HostLookup } from "./web-fetch-ssrf-guard.js";
import { parseAuthority, startPinnedProxy, type PinnedProxy } from "./web-pinned-proxy.js";

// ATO-2795 / ATO-3670: the browser step's guard proxy. A name that
// answers a public address to the check and 127.0.0.1 a moment later
// (DNS rebinding) must not reach a server on this machine.

const PUBLIC = "93.184.216.34";
const open: Array<{ close(): Promise<void> } | Server> = [];

afterEach(async () => {
  for (const item of open.splice(0)) {
    if ("listening" in item) await new Promise<void>((r) => item.close(() => r()));
    else await item.close();
  }
});

/** A local server that counts every connection it sees. */
async function countingServer(body: string): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const server = createServer((_req, res) => res.end(body));
  server.on("connection", () => {
    connections += 1;
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  open.push(server);
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

/** Answers `first` to the first lookup and `then` to every later one. */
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

function connectThrough(proxy: PinnedProxy, authority: string): Promise<string> {
  const { port } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: "127.0.0.1", port: Number(port) });
    let head = "";
    socket.on("data", (c: Buffer) => {
      head += c.toString();
      if (head.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(head.split("\r\n")[0]!);
      }
    });
    socket.on("error", reject);
    socket.on("end", () => resolve(head.split("\r\n")[0] ?? ""));
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

describe("startPinnedProxy (ATO-2795)", () => {
  it("dials the address it checked, so a rebinding name never reaches 127.0.0.1", async () => {
    const victim = await countingServer("local secret");
    const site = await countingServer("public page");
    const dialed: string[] = [];
    const proxy = await startPinnedProxy({
      lookup: rebinding(PUBLIC, "127.0.0.1"),
      // The checked public address stands in for the real site on this machine.
      connect: (address, port): Socket => {
        dialed.push(`${address}:${port}`);
        return netConnect({ host: "127.0.0.1", port: address === PUBLIC ? site.port : port });
      },
    });
    open.push(proxy);
    const answer = await get(proxy, `http://rebind.example:${victim.port}/`);
    expect(answer.body).toBe("public page");
    expect(dialed).toEqual([`${PUBLIC}:${victim.port}`]);
    expect(victim.connections()).toBe(0);
  });

  it("refuses CONNECT to loopback literals and to a name with a private address", async () => {
    const victim = await countingServer("local secret");
    const refused: string[] = [];
    const proxy = await startPinnedProxy({
      lookup: async () => [{ address: "10.0.0.5", family: 4 }],
      onRefused: (host) => refused.push(host),
    });
    open.push(proxy);
    expect(await connectThrough(proxy, `127.0.0.1:${victim.port}`)).toBe("HTTP/1.1 403 Forbidden");
    expect(await connectThrough(proxy, `[::ffff:127.0.0.1]:${victim.port}`)).toBe("HTTP/1.1 403 Forbidden");
    expect(await connectThrough(proxy, "router.example:443")).toBe("HTTP/1.1 403 Forbidden");
    expect(victim.connections()).toBe(0);
    expect(refused).toHaveLength(3);
  });

  it("refuses a plain HTTP request to a private address with 403", async () => {
    const victim = await countingServer("local secret");
    const proxy = await startPinnedProxy();
    open.push(proxy);
    const answer = await get(proxy, `http://127.0.0.1:${victim.port}/`);
    expect(answer.status).toBe(403);
    expect(answer.body).not.toContain("local secret");
    expect(victim.connections()).toBe(0);
  });

  it("passes a public name through, body unchanged, and tunnels CONNECT", async () => {
    const site = await countingServer("hello, world");
    const proxy = await startPinnedProxy({
      lookup: async () => [{ address: PUBLIC, family: 4 }],
      connect: () => netConnect({ host: "127.0.0.1", port: site.port }),
    });
    open.push(proxy);
    expect(await get(proxy, "http://public.example/page?q=1")).toEqual({ status: 200, body: "hello, world" });
    expect(await connectThrough(proxy, "public.example:443")).toBe("HTTP/1.1 200 Connection Established");
  });

  it("walks to the next checked address when one does not answer", async () => {
    const site = await countingServer("second");
    const proxy = await startPinnedProxy({
      lookup: async () => [
        { address: "93.184.216.1", family: 4 },
        { address: PUBLIC, family: 4 },
      ],
      // The first address refuses (nothing listens on port 1).
      connect: (address) => netConnect({ host: "127.0.0.1", port: address === PUBLIC ? site.port : 1 }),
    });
    open.push(proxy);
    expect((await get(proxy, "http://multi.example/")).body).toBe("second");
  });

  it("closes with no socket left open", async () => {
    const site = await countingServer("x");
    const proxy = await startPinnedProxy({
      lookup: async () => [{ address: PUBLIC, family: 4 }],
      connect: () => netConnect({ host: "127.0.0.1", port: site.port }),
    });
    const { port } = new URL(proxy.url);
    const held = netConnect({ host: "127.0.0.1", port: Number(port) });
    // Closing the proxy may reset this socket (ECONNRESET); that is the
    // point of the test, not an uncaught error.
    held.on("error", () => undefined);
    await new Promise<void>((r) => held.once("connect", () => r()));
    const closed = new Promise<void>((r) => held.once("close", () => r()));
    await proxy.close();
    await closed;
    await expect(
      new Promise((resolve, reject) => {
        const again = netConnect({ host: "127.0.0.1", port: Number(port) });
        again.once("connect", () => resolve("connected"));
        again.once("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("survives a browser that resets the connection while the dial is pending", async () => {
    let dialing!: () => void;
    const dialStarted = new Promise<void>((r) => (dialing = r));
    const proxy = await startPinnedProxy({
      lookup: async () => [{ address: PUBLIC, family: 4 }],
      // A socket that never connects: the dial stays pending.
      connect: (): Socket => {
        dialing();
        return new SocketCtor();
      },
    });
    open.push(proxy);
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaught.push(err);
    };
    process.on("uncaughtException", onUncaught);
    try {
      const { port } = new URL(proxy.url);
      const client = netConnect({ host: "127.0.0.1", port: Number(port) });
      client.on("error", () => undefined);
      await new Promise<void>((r) => client.once("connect", () => r()));
      client.write(`CONNECT site.example:443 HTTP/1.1\r\nHost: site.example:443\r\n\r\n`);
      await dialStarted;
      client.resetAndDestroy();
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      process.off("uncaughtException", onUncaught);
    }
    expect(uncaught).toEqual([]);
  });

  it("parses CONNECT authorities", () => {
    expect(parseAuthority("example.com:443")).toEqual({ host: "example.com", port: 443 });
    expect(parseAuthority("[::1]:8080")).toEqual({ host: "[::1]", port: 8080 });
    expect(parseAuthority("example.com")).toBeNull();
    expect(parseAuthority("example.com:99999")).toBeNull();
  });
});
