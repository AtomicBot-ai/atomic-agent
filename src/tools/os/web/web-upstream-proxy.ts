import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

import type { AgentProxy } from "../../../llm/agent-proxy.js";

/**
 * The user's own proxy (ATO-87) behind the browser step's guard proxy
 * (ATO-3672). With a proxy configured, that proxy is where names get
 * resolved, so a name that rebinds to 127.0.0.1 after the SSRF check
 * would be followed by the user's proxy to its own localhost or network.
 *
 * The guard therefore never hands the user's proxy a name: it checks the
 * name itself (`assertHostAllowed`) and asks the user's proxy for a
 * tunnel to the checked IP address, `CONNECT 93.184.216.34:443`. This is
 * the curl path's answer moved to the browser: `pinThroughProxy` in
 * `run-curl.ts` turns `--resolve` into `--connect-to` for the same
 * reason. The page's own TLS still runs end to end inside the tunnel,
 * with the real name in SNI, so the site sees the same request as before.
 *
 * Plain HTTP goes through the same tunnel (curl's `--proxytunnel`): a
 * proxy that only allows `CONNECT` to port 443 refuses it, and the read
 * fails closed rather than handing the proxy a name.
 */

/** Opens the TCP (or TLS) connection to the user's proxy. Injectable for tests. */
export type UpstreamSocketFactory = (proxy: URL) => Socket;

const defaultSocketFactory: UpstreamSocketFactory = (proxy) => {
  const port = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
  const host = proxy.hostname.replace(/^\[|\]$/g, "");
  return proxy.protocol === "https:"
    ? tlsConnect({ host, port, servername: isIP(host) === 0 ? host : undefined })
    : netConnect({ host, port });
};

/** Waiting for the proxy's answer to `CONNECT`, at most. */
const CONNECT_TIMEOUT_MS = 15_000;

/** The most header bytes accepted from the proxy before giving up. */
const MAX_HEADER_BYTES = 16 * 1024;

/**
 * True when `host` goes direct under the user's `noProxy` list, the way
 * curl and undici read it: `*` matches everything, `example.com` and
 * `.example.com` match the name and its subdomains.
 */
export function bypassesUpstream(host: string, noProxy: readonly string[]): boolean {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  for (const raw of noProxy) {
    const entry = raw.trim().toLowerCase().replace(/^\*?\./, "");
    if (entry === "*") return true;
    if (entry.length === 0) continue;
    if (name === entry || name.endsWith(`.${entry}`)) return true;
  }
  return false;
}

/** `user:password` from the proxy URL as a `Proxy-Authorization` value, or null. */
export function proxyAuthorization(proxy: URL): string | null {
  if (!proxy.username && !proxy.password) return null;
  const pair = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(pair).toString("base64")}`;
}

/** `address:port` for a `CONNECT` line, IPv6 in brackets. */
function connectTarget(address: string, port: number): string {
  return isIP(address) === 6 ? `[${address}]:${port}` : `${address}:${port}`;
}

/**
 * A socket tunnelled through the user's proxy to the checked `address`.
 * Rejects when the proxy answers anything but 2xx, closes, or is silent.
 * The proxy's answer is never echoed in full: only its status line.
 */
export function dialThroughUpstream(
  upstream: AgentProxy,
  address: string,
  port: number,
  factory: UpstreamSocketFactory = defaultSocketFactory,
): Promise<Socket> {
  const proxy = new URL(upstream.url);
  const target = connectTarget(address, port);
  return new Promise((resolve, reject) => {
    const socket = factory(proxy);
    let head = Buffer.alloc(0);
    let settled = false;
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`your proxy ${upstream.server}: ${message}`));
    };
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > MAX_HEADER_BYTES) fail("answer to CONNECT is too long");
        return;
      }
      const statusLine = head.subarray(0, head.indexOf("\r\n")).toString("latin1");
      if (!/^HTTP\/1\.[01] 2\d\d\b/.test(statusLine)) {
        fail(`refused CONNECT to ${target} (${statusLine.slice(0, 80)})`);
        return;
      }
      settled = true;
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      socket.setTimeout(0);
      const rest = head.subarray(end + 4);
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    };
    const onError = (err: Error): void => fail(err.message);
    const onClose = (): void => fail("closed before answering CONNECT");
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail("did not answer CONNECT in time"));
    const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`];
    const auth = proxyAuthorization(proxy);
    if (auth) lines.push(`Proxy-Authorization: ${auth}`);
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  });
}
