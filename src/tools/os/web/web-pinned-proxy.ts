import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import type { Duplex } from "node:stream";

import type { AgentProxy } from "../../../llm/agent-proxy.js";
import { assertHostAllowed, SsrfBlockedError, type HostLookup } from "./web-fetch-ssrf-guard.js";
import { bypassesUpstream, dialThroughUpstream } from "./web-upstream-proxy.js";

/**
 * A guard proxy for the agent's browser step (ATO-2795, ATO-3670). The
 * curl path pins every fetch to the addresses the SSRF guard checked
 * (`--resolve`); a browser resolves names itself, so a page from the
 * search results could have its name answer a public address to the
 * check and 127.0.0.1 to the browser a moment later (DNS rebinding), and
 * reach the owner's local services (a dev server, the router).
 *
 * This proxy closes that gap: it listens on 127.0.0.1 on a random port
 * for one page read. Every plain HTTP request and every `CONNECT`
 * (HTTPS, WebSocket) is checked with `assertHostAllowed`, the same
 * function the curl path uses, and the socket is opened to one of the
 * checked addresses, never to the name, walking the list when one does
 * not answer. A private or local target gets 403 and no socket. No range
 * logic of its own: only `web-fetch-ssrf-guard.ts`.
 *
 * With the user's own proxy (ATO-87, ATO-3672) the checked address is
 * reached through that proxy with `CONNECT <ip>:<port>`, never with the
 * name (`web-upstream-proxy.ts`), so the user's proxy cannot resolve the
 * name again on its side. A host on the proxy's `noProxy` list is dialled
 * directly, as everywhere else.
 */

/** Opens a TCP connection to an already-checked address. Injectable for tests. */
export type PinnedConnect = (address: string, port: number) => Socket;

export interface PinnedProxyOptions {
  lookup?: HostLookup;
  connect?: PinnedConnect;
  /** The user's own proxy (ATO-87): checked addresses are tunnelled through it. */
  upstream?: AgentProxy | null;
  /** Test seam: a tunnel through `upstream` to a checked address. */
  dialUpstream?: (upstream: AgentProxy, address: string, port: number) => Promise<Socket>;
  /** Why a connection was refused (never the request body). */
  onRefused?: (host: string, reason: string) => void;
}

export interface PinnedProxy {
  /** `http://127.0.0.1:<port>`, for a browser context's `proxy.server`. */
  readonly url: string;
  /** Stop listening and drop every open socket. */
  close(): Promise<void>;
}

const defaultConnect: PinnedConnect = (address, port) => netConnect({ host: address, port });

/** `host:port` of a `CONNECT` target, IPv6 literals in brackets. */
export function parseAuthority(authority: string): { host: string; port: number } | null {
  const match = /^(\[[^\]]+\]|[^:[\]]+):(\d{1,5})$/.exec(authority.trim());
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host: match[1]!, port };
}

/** The first of `addresses` that accepts a connection, in order. */
function connectFirst(addresses: readonly string[], port: number, connect: PinnedConnect): Promise<Socket> {
  return new Promise((resolve, reject) => {
    let index = 0;
    const next = (last?: Error): void => {
      const address = addresses[index++];
      if (address === undefined) {
        reject(last ?? new Error("no address to connect to"));
        return;
      }
      const socket = connect(address, port);
      const onError = (err: Error): void => {
        socket.destroy();
        next(err);
      };
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve(socket);
      });
    };
    next();
  });
}

/** Check `host` and connect to a checked address, or throw. */
async function dialChecked(host: string, port: number, options: PinnedProxyOptions): Promise<Socket> {
  const url = new URL(`http://${host}:${port}/`);
  const addresses = await assertHostAllowed(url, options.lookup ? { lookup: options.lookup } : {});
  const upstream = options.upstream ?? null;
  if (upstream !== null && !bypassesUpstream(host, upstream.noProxy)) {
    return tunnelFirst(addresses, port, upstream, options.dialUpstream ?? dialThroughUpstream);
  }
  return connectFirst(addresses, port, options.connect ?? defaultConnect);
}

/** The first of `addresses` the user's proxy opens a tunnel to, in order. */
async function tunnelFirst(
  addresses: readonly string[],
  port: number,
  upstream: AgentProxy,
  dial: (upstream: AgentProxy, address: string, port: number) => Promise<Socket>,
): Promise<Socket> {
  let last: Error = new Error("no address to connect to");
  for (const address of addresses) {
    try {
      return await dial(upstream, address, port);
    } catch (err) {
      last = err as Error;
    }
  }
  throw last;
}

function refuse(options: PinnedProxyOptions, host: string, err: unknown): string {
  const reason = err instanceof SsrfBlockedError ? err.message : `cannot connect: ${(err as Error).message}`;
  options.onRefused?.(host, reason);
  return reason;
}

/** Hop-by-hop headers a proxy must not forward (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  "connection",
  "proxy-connection",
  "proxy-authorization",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

async function forwardHttp(
  req: IncomingMessage,
  res: ServerResponse,
  options: PinnedProxyOptions,
  track: (socket: Socket) => void,
): Promise<void> {
  let target: URL;
  try {
    target = new URL(req.url ?? "");
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (target.protocol !== "http:") {
    res.writeHead(400).end();
    return;
  }
  const port = target.port ? Number(target.port) : 80;
  let socket: Socket;
  try {
    socket = await dialChecked(target.hostname, port, options);
  } catch (err) {
    res.writeHead(403, { "content-type": "text/plain" }).end(refuse(options, target.hostname, err));
    return;
  }
  track(socket);
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value;
  }
  const upstream = httpRequest({
    createConnection: () => socket,
    method: req.method,
    path: `${target.pathname}${target.search}`,
    headers,
    setHost: false,
  });
  upstream.on("response", (answer) => {
    const out: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(answer.headers)) {
      if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
    }
    res.writeHead(answer.statusCode ?? 502, out);
    answer.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}

/**
 * Start the proxy. One per page read: the caller closes it in `finally`,
 * which also drops any socket a page script left open.
 */
export async function startPinnedProxy(options: PinnedProxyOptions = {}): Promise<PinnedProxy> {
  const sockets = new Set<Socket>();
  const track = (socket: Socket): void => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server = createServer((req, res) => {
    void forwardHttp(req, res, options, track);
  });
  server.on("connection", track);
  server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    // Node's server drops its own error listener from the socket before
    // emitting `connect`; a browser that resets the connection while the
    // dial is pending would otherwise raise an uncaught error and take
    // the agent down with it.
    let upstreamSocket: Socket | null = null;
    client.on("error", () => {
      upstreamSocket?.destroy();
      client.destroy();
    });
    const target = parseAuthority(req.url ?? "");
    if (!target) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const host = target.host.replace(/^\[|\]$/g, "");
    dialChecked(target.host, target.port, options).then(
      (upstream) => {
        track(upstream);
        if (client.destroyed) {
          upstream.destroy();
          return;
        }
        upstreamSocket = upstream;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
        upstream.on("error", () => client.destroy());
      },
      (err: unknown) => {
        refuse(options, host, err);
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.close(() => resolve());
      }),
  };
}
