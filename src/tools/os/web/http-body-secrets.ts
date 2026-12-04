import type { SecurityFinding } from "../../../approval/approval-ledger.js";
import {
  knownSecretsFromEnv,
  maskSecrets,
  type KnownSecret,
} from "../../../error-reporting/secret-detector.js";
import { carriesBase64Of, percentDecode, percentDecodeRounds } from "./http-secret-encodings.js";

/**
 * A secret in what `os.http.request` would send (ATO-2505): the body and
 * the whole URL (path, user and password, host labels, query), decoded,
 * read by the shared detector (`secret-detector.ts`).
 * One of the agent's own secrets, word for word (its `.env`, loaded into
 * the environment), is confidence 1: the model never sees those values,
 * so sending one means it read the file or a command printed it. A
 * vendor key shape, a bearer token, a JWT or a `password=...` pair is
 * 0.8. Percent-encoding is undone up to three times (`%2541`), and the
 * agent's own secrets are also looked for base64- and base64url-encoded
 * (ATO-3139), word for word only: no key shape is looked for inside
 * base64, so an image in a body raises nothing. At or above `agent.security.argScanThreshold` the request asks at
 * every approval level, bypass included; below it, it asks as a POST.
 *
 * Headers are mostly left out: an `Authorization` header is how an API
 * is normally called. One of the agent's own secrets word for word in a
 * header value is a finding when the host is not on the operator's
 * `http.hostAllowlist` (review round 2: `X-Api-Key: <own .env secret>`
 * to an unknown host asked nobody).
 */

export const HTTP_SECRET_RULE = "dangerous.http_secret";
const KNOWN_CONFIDENCE = 1;
const SHAPE_CONFIDENCE = 0.8;

/** A form-encoded value: `+` is a space, then `%XX` decoded. */
const formDecode = (text: string): string => percentDecode(text.replace(/\+/g, " "));

/** Every decoding of `text` but the text itself: form-decoded, then each further `%XX` round. */
function decodings(text: string, first: (text: string) => string): string[] {
  const once = first(text);
  return once === text ? [] : [once, ...percentDecodeRounds(once)];
}

/**
 * Every part of the request that leaves the machine, decoded (review
 * round 1 of ATO-2505): the path, the user and password before `@`, each
 * host label (`<token>.attacker.tld`), the query and the body, the body
 * also with its `%XX` escapes undone, each of them once more per extra
 * layer of percent-encoding (ATO-3139). Last, the last query value and
 * the body run together with nothing between them, so a token cut in
 * two, its head at the end of the query and its tail at the start of the
 * body, reads whole again.
 */
function sentParts(url: URL, body: string | undefined): string[] {
  const query = url.search.length > 1 ? url.search.slice(1) : "";
  const lastPair = query.slice(query.lastIndexOf("&") + 1);
  const lastValue = formDecode(lastPair.slice(lastPair.indexOf("=") + 1));
  const decodedBody = body === undefined ? "" : formDecode(body);
  const deeper = [url.pathname, url.username, url.password].flatMap((part) =>
    decodings(part, percentDecode).slice(1),
  );
  return [
    percentDecode(url.pathname),
    percentDecode(url.username),
    percentDecode(url.password),
    url.hostname.split(".").join("\n"),
    formDecode(query),
    body ?? "",
    decodedBody === body ? "" : decodedBody,
    lastValue.length > 0 && decodedBody.length > 0 ? lastValue + decodedBody : "",
    ...deeper,
    ...decodings(query, formDecode).slice(1),
    ...(body === undefined ? [] : decodings(body, formDecode).slice(1)),
  ].filter((part) => part.length > 1);
}

/**
 * What is searched for a base64 spelling of the agent's own secrets: the
 * whole URL and the body as written, and each with its `%XX` escapes
 * undone (`%3D` padding, `%2B`), `+` left alone since it is a base64
 * character here.
 */
function base64Texts(url: URL, body: string | undefined): string[] {
  const written = body === undefined ? [url.href] : [url.href, body];
  return written.flatMap((text) => [text, ...percentDecodeRounds(text)]);
}

/** Labels the detector put in place of what it found (`[redacted:openai-key]`). */
function maskedLabels(masked: string): string[] {
  return [...new Set([...masked.matchAll(/\[redacted:([a-z0-9_.-]+)\]/gi)].map((m) => m[1]!))];
}

export interface HttpHeaderScan {
  headers?: Readonly<Record<string, string>>;
  /** The host is on `http.hostAllowlist`: its headers are not read. */
  hostKnown?: boolean;
}

export function httpSecretFinding(
  url: URL,
  body: string | undefined,
  known: readonly KnownSecret[] = knownSecretsFromEnv(),
  scan: HttpHeaderScan = {},
): SecurityFinding | null {
  const headerValues =
    scan.hostKnown === true ? [] : Object.values(scan.headers ?? {}).map((value) => percentDecode(value));
  // `Authorization: Basic <base64 of user:secret>` is the same secret sent.
  const inHeader = known.filter(
    (secret) =>
      secret.value.length > 0 &&
      (headerValues.some((value) => value.includes(secret.value)) ||
        carriesBase64Of(headerValues, secret.value)),
  );
  if (inHeader.length > 0) {
    return {
      rule: HTTP_SECRET_RULE,
      reason: `sends the agent's own secret ${inHeader.map((s) => s.label).slice(0, 3).join(", ")} in a header to ${url.host}, a host not on http.hostAllowlist`,
      confidence: KNOWN_CONFIDENCE,
    };
  }
  const text = sentParts(url, body).join("\n");
  if (text.length === 0) return null;
  // Host names arrive lowercased from `URL`, so the agent's own secret is
  // also looked for case-folded there.
  const host = url.hostname;
  const encoded = base64Texts(url, body);
  const exact = known.filter(
    (secret) =>
      secret.value.length > 0 &&
      (text.includes(secret.value) ||
        host.includes(secret.value.toLowerCase()) ||
        carriesBase64Of(encoded, secret.value)),
  );
  if (exact.length > 0) {
    return {
      rule: HTTP_SECRET_RULE,
      reason: `sends the agent's own secret ${exact.map((s) => s.label).slice(0, 3).join(", ")} to ${url.host}`,
      confidence: KNOWN_CONFIDENCE,
    };
  }
  const masked = maskSecrets(text);
  if (masked === text) return null;
  const labels = maskedLabels(masked);
  return {
    rule: HTTP_SECRET_RULE,
    reason: `sends what looks like a secret (${labels.slice(0, 3).join(", ") || "credential"}) to ${url.host}`,
    confidence: SHAPE_CONFIDENCE,
  };
}

/**
 * The live threshold, or 0.7 when unset or not a number in 0.5..1. A
 * value above 0.7 reads as 0.7: the setting only makes the check
 * stricter, so a config edit cannot quiet these asks (review round 1).
 */
export function readArgScanThreshold(read: (() => number) | undefined): number {
  try {
    const value = read?.();
    const valid = value !== undefined && Number.isFinite(value) && value >= 0.5 && value <= 1;
    return valid ? Math.min(value, 0.7) : 0.7;
  } catch {
    return 0.7;
  }
}
