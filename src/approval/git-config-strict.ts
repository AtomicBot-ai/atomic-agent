/**
 * A git config file read the way git itself reads it (ATO-2810), for the
 * push-destination check in git-remote-url.ts. The loose reader there
 * missed two shapes git accepts, and both moved a push out of sight:
 *  - a key on the header's own line: `[remote "origin"] pushurl = x`;
 *  - quotes anywhere in a value, which git drops and joins:
 *    `pushurl = "https://github.com"@evil.example/x` is
 *    `https://github.com@evil.example/x` to git, a push to evil.example.
 *
 * This follows git's own parser (config.c: get_value / parse_value):
 * `\` + newline continues a line, `#` / `;` outside quotes starts a
 * comment, whitespace outside quotes is dropped at the ends and kept in
 * the middle, quotes toggle and vanish, and only `\n \t \b \\ \"` are
 * escapes. Anything git itself would reject (an open quote at the end
 * of a line, an unknown escape, a malformed header or key) makes the
 * whole file `null`, which the caller reads as an unknown destination:
 * git would refuse to run, or do something this reader did not see.
 *
 * A NUL byte anywhere makes the file `null` too. git reads values as C
 * strings, so `pushurl = https://evil.example\0@github.com/x` is
 * `https://evil.example` to git while a JS string keeps the whole line and
 * a host check finds `github.com` after the last `@`. Rather than mimic
 * where git stops, the destination is unknown and the push is held.
 */

/** One `[key, value]` per setting, in file order (as `GitConfigEntries` in git-remote-url.ts). */
type GitConfigEntries = [string, string][];

class Reader {
  private pos = 0;
  constructor(private readonly text: string) {}

  /** The next character with `\r\n` folded to `\n`; `null` at the end. */
  next(): string | null {
    if (this.pos >= this.text.length) return null;
    const c = this.text[this.pos++]!;
    if (c === "\r" && this.text[this.pos] === "\n") {
      this.pos += 1;
      return "\n";
    }
    return c;
  }

  peek(): string | null {
    if (this.pos >= this.text.length) return null;
    const c = this.text[this.pos]!;
    return c === "\r" && this.text[this.pos + 1] === "\n" ? "\n" : c;
  }
}

const isSpace = (c: string | null): boolean => c === " " || c === "\t" || c === "\f" || c === "\v";
const isKeyChar = (c: string | null): boolean => c !== null && /[A-Za-z0-9-]/.test(c);
const isSectionChar = (c: string | null): boolean => c !== null && /[A-Za-z0-9.-]/.test(c);

/** Skip to the end of the line (a comment). */
function skipLine(r: Reader): void {
  for (let c = r.next(); c !== null && c !== "\n"; c = r.next());
}

/** `[section]` or `[section "sub"]`; the reader stands past `[`. `null`: malformed. */
function readHeader(r: Reader): string | null {
  let name = "";
  while (isSectionChar(r.peek())) name += r.next();
  if (name.length === 0) return null;
  const after = r.next();
  if (after === "]") return name.toLowerCase();
  if (!isSpace(after)) return null;
  while (isSpace(r.peek())) r.next();
  if (r.next() !== "\"") return null;
  let sub = "";
  for (;;) {
    const c = r.next();
    if (c === null || c === "\n") return null;
    if (c === "\"") break;
    if (c === "\\") {
      const escaped = r.next();
      if (escaped === null || escaped === "\n") return null;
      sub += escaped;
      continue;
    }
    sub += c;
  }
  if (r.next() !== "]") return null;
  return `${name.toLowerCase()}.${sub}`;
}

/** The value after `=`, to the end of its (possibly continued) line. `null`: git rejects it. */
function readValue(r: Reader): string | null {
  let value = "";
  let quote = false;
  let comment = false;
  let spaces = 0;
  for (;;) {
    const c = r.next();
    if (c === null || c === "\n") return quote ? null : value;
    if (comment) continue;
    if (isSpace(c) && !quote) {
      if (value.length > 0) spaces += 1;
      continue;
    }
    if (!quote && (c === "#" || c === ";")) {
      comment = true;
      continue;
    }
    value += " ".repeat(spaces);
    spaces = 0;
    if (c === "\\") {
      const e = r.next();
      if (e === "\n") continue;
      if (e === "t") value += "\t";
      else if (e === "b") value += "\b";
      else if (e === "n") value += "\n";
      else if (e === "\\" || e === "\"") value += e;
      else return null;
      continue;
    }
    if (c === "\"") {
      quote = !quote;
      continue;
    }
    value += c;
  }
}

/** One `key [= value]` line; the reader stands on the key's first character. */
function readEntry(r: Reader, section: string, entries: GitConfigEntries): boolean {
  let key = "";
  while (isKeyChar(r.peek())) key += r.next();
  if (key.length === 0 || !/^[A-Za-z]/.test(key) || section === "") return false;
  while (isSpace(r.peek())) r.next();
  const c = r.peek();
  let value: string | null;
  if (c === "=") {
    r.next();
    value = readValue(r);
  } else if (c === null || c === "\n") {
    r.next();
    value = "true";
  } else if (c === "#" || c === ";") {
    skipLine(r);
    value = "true";
  } else {
    return false;
  }
  if (value === null) return false;
  entries.push([`${section}.${key.toLowerCase()}`, value]);
  return true;
}

/** Every setting in file order, or `null` where git would read the file differently or not at all. */
export function parseGitConfigStrict(text: string): GitConfigEntries | null {
  if (text.includes("\0")) return null;
  const r = new Reader(text.startsWith("﻿") ? text.slice(1) : text);
  const entries: GitConfigEntries = [];
  let section = "";
  for (;;) {
    const c = r.peek();
    if (c === null) return entries;
    if (c === "\n" || isSpace(c)) {
      r.next();
      continue;
    }
    if (c === "#" || c === ";") {
      skipLine(r);
      continue;
    }
    if (c === "[") {
      r.next();
      const header = readHeader(r);
      if (header === null) return null;
      section = header;
      // git reads on after `]`: a key may share the header's line.
      continue;
    }
    if (!readEntry(r, section, entries)) return null;
  }
}
