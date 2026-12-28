/** Name suffixes that only resolve inside the operator's own network. */
const LOCAL_NAME_SUFFIXES = [".local", ".lan", ".internal", ".home.arpa", ".ts.net"];

/**
 * Whether an OpenAI-compatible base URL points at a server on this
 * machine or the local network (llama-server, vLLM, LM Studio and the
 * like): loopback, RFC 1918 and link-local IPv4, the RFC 6598 shared
 * range 100.64.0.0/10 (Tailscale hands its devices addresses there), IPv6
 * unique-local and link-local (Tailscale's fd7a:115c:a1e0::/48 is
 * unique-local), `.local` / `.lan` / `.internal` / `.home.arpa` names,
 * Tailscale MagicDNS names under `.ts.net`, and single-label hosts. Such
 * servers render the chat template themselves and take its arguments
 * (`chat_template_kwargs`); public endpoints may reject a field they do
 * not know, so they are never treated as local.
 */
export function isLocalServerUrl(url: string | undefined): boolean {
  if (!url) return false;
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host.length === 0) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0") return true;
  const v4 = host.split(".");
  if (v4.length === 4 && v4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    const [a, b] = v4.map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) return /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host);
  if (!host.includes(".")) return true;
  return LOCAL_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Admission follows the configured inference destination, regardless of slot protocol. */
export function isLocalWorkerProvider(entry: {
  kind?: string;
  baseUrl?: string;
  url?: string;
} | undefined): boolean {
  return entry !== undefined &&
    (entry.kind === "llama-server" || isLocalServerUrl(entry.baseUrl ?? entry.url));
}
