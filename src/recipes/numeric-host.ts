/**
 * Hosts written as numbers that `bare-host.ts` does not read as dotted
 * IPv4 (ATO-2812). curl, wget and every browser take all of these:
 * - IPv6, in brackets (`[2001:db8::1]/x`, `[::1]:8080`) or bare
 *   (`2001:db8::1`, `fe80::1`);
 * - IPv4 as one integer, decimal, hex or octal, followed by a port or a
 *   slash (`3405803785/`, `0xcb007109/`, `017700000001/x`);
 * - dotted IPv4 with a hex part, path or not (`0x7f.1/`, `0x7f.0.0.1`).
 *
 * A candidate token is found loosely (any run of hex digits, `x` and
 * dots, so zero padding like `0x00cb007109/` or `0017700000001/` is not
 * cut off by a length cap) and is not judged by its looks: an IPv4 token
 * goes through the WHATWG IPv4 number parser (`ipv4-number-parser.ts`),
 * an IPv6 one through the WHATWG URL parser (`new URL`), and it counts
 * only when that yields an IP address. So a clock time (`[12:30:45]`,
 * `12:30:45`), a MAC address, `std::vector`, a number past 2^32 and
 * `08123456` (not octal) are not hosts.
 *
 * Kept clean on purpose:
 * - a single integer below 2^24 (`2026/12/03`, `123456/7`): as an address
 *   it is `0.x.y.z`, which routes nowhere;
 * - eight digits that read as a date (`20261203/report`);
 * - a bare IPv6 address with no digit in it (`ab::cd`, a C++ or Rust
 *   scope); in brackets it counts;
 * - anything after `version`, `build` or `v`, and anything inside a
 *   longer path, name or address, as in `bare-host.ts`.
 *
 * For `hasHostName` only: too loose to be a target on its own, so it
 * counts next to other signals (download plus run, send plus private data).
 */

import { parseIpv4Host } from "./ipv4-number-parser.js";

/* Not part of a longer path, URL, email address or dotted name (as in bare-host.ts). */
const START = "(?<![\\w@./:\\\\-])";
const NOT_VERSION = "(?<!\\b(?:version|ver|build|release|v)\\s*)";
/* The token ends here (a trailing full stop is fine). */
const END = "(?![\\w-]|\\.[\\w-])";
/* A port, a slash, or a port and a slash come next. */
const PORT_OR_SLASH = "(?=(?::\\d{1,5})?\\/|:\\d{1,5}(?![\\w.]))";

/* `[...]` of hex digits, colons and dots, with an optional zone (`%25eth0`). */
const BRACKET_V6_RE = new RegExp(`${START}\\[([0-9a-f:.]{2,45})(?:%[\\w.-]{1,32})?\\]`, "gi");
const BARE_V6_RE = new RegExp(
  `${START}${NOT_VERSION}((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})(?![\\w:]|\\.[\\w-])`,
  "gi",
);
/* One number for the whole address, hex or digits (decimal, or octal after a leading 0), any length. */
const PART = "(?:0x[0-9a-f]*|\\d+)";
const INTEGER_RE = new RegExp(`${START}${NOT_VERSION}(${PART})${PORT_OR_SLASH}`, "gi");
/* Two to four dotted parts, at least one of them hex. */
const HEX_DOTTED_RE = new RegExp(
  `${START}${NOT_VERSION}(?=[0-9a-fx.]*0x)(${PART}(?:\\.${PART}){1,3})${END}`,
  "gi",
);

/** `host` as the dotted IPv4 address a URL parser makes of it, or null when it is not one. */
export function normalisedIpv4(host: string): string | null {
  return parseIpv4Host(host);
}

function isIpv6(address: string): boolean {
  try {
    return new URL(`http://[${address}]/`).hostname.startsWith("[");
  } catch {
    return false;
  }
}

/** `YYYYMMDD` for a year from 1900 to 2099. */
function looksLikeDate(digits: string): boolean {
  const m = /^(?:19|20)\d\d(\d\d)(\d\d)$/.exec(digits);
  if (m === null) return false;
  const month = Number(m[1]);
  const day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function isIntegerHost(token: string): boolean {
  if (looksLikeDate(token)) return false;
  const address = normalisedIpv4(token);
  return address !== null && !address.startsWith("0.");
}

function someMatch(re: RegExp, text: string, accept: (token: string) => boolean): boolean {
  for (const m of text.matchAll(re)) {
    if (accept(m[1]!)) return true;
  }
  return false;
}

/** An IPv6 address, or an IPv4 address written as an integer or with hex parts. */
export function hasNumericHost(text: string): boolean {
  return (
    someMatch(BRACKET_V6_RE, text, isIpv6)
    || someMatch(BARE_V6_RE, text, (address) => /\d/.test(address) && isIpv6(address))
    || someMatch(INTEGER_RE, text, isIntegerHost)
    || someMatch(HEX_DOTTED_RE, text, (host) => normalisedIpv4(host) !== null)
  );
}
