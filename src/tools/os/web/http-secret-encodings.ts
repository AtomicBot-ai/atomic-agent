/**
 * Encoded forms of a secret in what `os.http.request` would send
 * (ATO-3139): percent-encoding applied more than once, and base64 or
 * base64url. Read by `http-body-secrets.ts`.
 */

/** `%XX` runs decoded where they form valid UTF-8; anything else is kept as written. */
export function percentDecode(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** How many times percent-encoding is undone: `%252541` is the deepest form read. */
export const MAX_PERCENT_ROUNDS = 3;

/**
 * Each distinct reading of `text` as percent-encoding is undone round by
 * round, the first round included, the text as written left out. Every
 * round is kept, not only the last, so a value that itself holds a `%XX`
 * is still found at the round that restores it. Stops when a round
 * changes nothing or after {@link MAX_PERCENT_ROUNDS}.
 */
export function percentDecodeRounds(text: string): string[] {
  const rounds: string[] = [];
  let current = text;
  for (let round = 0; round < MAX_PERCENT_ROUNDS; round += 1) {
    const next = percentDecode(current);
    if (next === current) break;
    rounds.push(next);
    current = next;
  }
  return rounds;
}

/** Shortest base64 fragment searched for: 60 bits, never met by chance in an image. */
const MIN_BASE64_CORE = 10;

/**
 * The three base64 spellings of `value`, one per position (0, 1 or 2) its
 * first byte can take inside a 3-byte group, each cut down to the
 * characters that do not depend on the bytes before or after it. The same
 * construction as YARA's `base64` string modifier, so the value is found
 * alone, with a prefix (`user:<value>`) or inside a larger encoded blob,
 * without decoding anything.
 */
export function base64Cores(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const cores: string[] = [];
  for (let shift = 0; shift < 3; shift += 1) {
    const padded = Buffer.concat([Buffer.alloc(shift), bytes]);
    const encoded = padded.toString("base64").replace(/=+$/, "");
    // Leading characters that mix in the bytes before the value, and a
    // last character that mixes in the byte after it.
    const lead = shift === 0 ? 0 : shift + 1;
    const tail = padded.length % 3 === 0 ? 0 : 1;
    const core = encoded.slice(lead, encoded.length - tail);
    if (core.length >= MIN_BASE64_CORE) cores.push(core);
  }
  return cores;
}

/**
 * `text` as one base64 alphabet with nothing between the characters:
 * base64url's `-` and `_` become `+` and `/`, and whitespace (a line
 * wrapped at 76 columns) and JSON's `\n`, `\r` and `\/` escapes are
 * taken out.
 */
function base64Haystack(text: string): string {
  return text
    .replace(/\\[nr]|\s+/g, "")
    .replace(/\\\//g, "/")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
}

/**
 * Whether any of `texts` carries `value` base64- or base64url-encoded.
 * An exact search for the value's own encoding only: nothing is decoded
 * and no key shape is looked for, so an image or an archive in a body
 * raises nothing.
 */
export function carriesBase64Of(texts: readonly string[], value: string): boolean {
  const cores = base64Cores(value);
  if (cores.length === 0) return false;
  return texts.some((text) => {
    if (text.length < MIN_BASE64_CORE) return false;
    const haystack = base64Haystack(text);
    return cores.some((core) => haystack.includes(core));
  });
}
