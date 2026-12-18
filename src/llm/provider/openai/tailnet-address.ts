/**
 * ATO-3439: whether a base URL points at a Tailscale peer, by the two
 * forms Tailscale hands out: an address in 100.64.0.0/10 or a MagicDNS
 * name under `.ts.net`. Both count as the operator's own network
 * (`isLocalServerUrl`), but unlike a LAN address the traffic runs inside
 * Tailscale's WireGuard tunnel, so a key sent over plain http:// is not
 * readable by other machines on the network.
 *
 * Tailscale's IPv6 range (fd7a:115c:a1e0::/48) is not matched here: it was
 * already a unique-local LAN address before ATO-3439 and keeps that rule.
 */
export function isTailnetUrl(url: string | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  if (host.endsWith(".ts.net")) return true;
  const v4 = host.split(".");
  if (v4.length !== 4 || !v4.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  const [a, b] = v4.map(Number) as [number, number];
  return a === 100 && b >= 64 && b <= 127;
}
