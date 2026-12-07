/**
 * The WHATWG URL "IPv4 parser" (ATO-2812), the rule curl and browsers use
 * to turn a numeric host into an address. A host is one to four parts
 * split on dots (one trailing empty part is allowed); each part is hex
 * after `0x`, octal after a leading `0`, else decimal, with any number of
 * leading zeros and no length cap. Every part but the last must be at
 * most 255; the last fills the bytes that remain; the whole is below 2^32.
 *
 * Unlike the spec this answers null for any host that is not an IPv4
 * address, including a domain name: callers only ask about candidate
 * tokens that already look numeric.
 */

const HEX_PART = /^0x([0-9a-f]*)$/i;
const OCTAL_PART = /^0([0-7]+)$/;
const DECIMAL_PART = /^\d+$/;

/** One dotted part as a number, or null when it is not a number in any base. */
function parsePart(part: string): bigint | null {
  const hex = HEX_PART.exec(part);
  if (hex !== null) return hex[1] === "" ? 0n : BigInt(`0x${hex[1]}`);
  const octal = OCTAL_PART.exec(part);
  if (octal !== null) return BigInt(`0o${octal[1]}`);
  if (part.startsWith("0") && part.length > 1) return null;
  return DECIMAL_PART.test(part) ? BigInt(part) : null;
}

/** `host` as a dotted IPv4 address (`127.0.0.1`), or null when it is not one. */
export function parseIpv4Host(host: string): string | null {
  const parts = host.split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  if (parts.length === 0 || parts.length > 4) return null;
  const numbers: bigint[] = [];
  for (const part of parts) {
    if (part === "") return null;
    const value = parsePart(part);
    if (value === null) return null;
    numbers.push(value);
  }
  const last = numbers.pop()!;
  if (numbers.some((n) => n > 255n)) return null;
  if (last >= 256n ** BigInt(5 - parts.length)) return null;
  let address = last;
  numbers.forEach((n, i) => {
    address += n * 256n ** BigInt(3 - i);
  });
  const bytes = [24n, 16n, 8n, 0n].map((shift) => String((address >> shift) & 255n));
  return bytes.join(".");
}
