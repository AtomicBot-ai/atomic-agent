/**
 * ATO-2517: a small element tree for one part of a .pptx deck (a slide, a
 * layout, the theme, a chart), for the pure-JS slide renderer
 * (pptx-deck.ts). Only what the renderer reads: element names, attributes and
 * text. Names and attributes are kept by their local name (`p:sp` is `sp`,
 * `r:embed` is `embed`), so a deck written with other namespace prefixes
 * reads the same. Namespace declarations are dropped.
 *
 * One linear pass, capped by node count (open and close tags both count): a
 * part with more tags than the cap, one that does not close, or one with a
 * close tag that does not match the open element gives null and the renderer
 * draws nothing for it. A document type declaration is skipped, never
 * expanded: only the five XML entities and character references are decoded
 * (decodeXml).
 */

import { decodeXml } from "./office-preview.js";

export type XEl = { name: string; attrs: Record<string, string>; kids: XEl[]; text: string };

export const XML_MAX_NODES = 200_000;

function localName(qname: string): string {
  const i = qname.indexOf(":");
  return i < 0 ? qname : qname.slice(i + 1);
}

const isSpace = (c: string) => /\s/.test(c);
const endsAttrName = (c: string) => c === "=" || c === "/" || isSpace(c);

/**
 * The attributes in a tag body, in one linear pass (a regular expression here
 * backtracked over a long name with no `=`): a name runs to whitespace, `=`
 * or `/`; then optional whitespace, `=`, optional whitespace and a value in
 * double or single quotes. Anything else is skipped, as the old pattern did.
 */
function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  const n = raw.length;
  const unclosed = { "\"": false, "'": false };   // no closing quote of this kind left: later tries fail at once
  let i = 0;
  while (i < n) {
    if (endsAttrName(raw[i])) { i++; continue; }
    const start = i;
    while (i < n && !endsAttrName(raw[i])) i++;
    const end = i;
    let j = end;
    while (j < n && isSpace(raw[j])) j++;
    if (raw[j] !== "=") continue;
    j++;
    while (j < n && isSpace(raw[j])) j++;
    const q = raw[j];
    if (q !== "\"" && q !== "'") continue;
    const close = unclosed[q] ? -1 : raw.indexOf(q, j + 1);
    if (close < 0) { unclosed[q] = true; continue; }
    const name = raw.slice(start, end);
    if (name !== "xmlns" && !name.startsWith("xmlns:")) out[localName(name)] = decodeXml(raw.slice(j + 1, close));
    i = close + 1;
  }
  return out;
}

/** The part's root element, or null when it is not well enough formed to read (or over the cap). */
export function parseXml(src: string, maxNodes = XML_MAX_NODES): XEl | null {
  const top: XEl = { name: "#doc", attrs: Object.create(null), kids: [], text: "" };
  const stack: XEl[] = [top];
  let nodes = 0;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i && stack.length > 1) stack[stack.length - 1].text += decodeXml(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      if (end < 0) return null;
      if (stack.length > 1) stack[stack.length - 1].text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    const gt = src.indexOf(">", lt + 1);
    if (gt < 0) return null;
    const c = src[lt + 1];
    if (c === "?" || c === "!") { i = gt + 1; continue; }   // declaration, processing instruction, doctype: skipped
    if (c === "/") {
      // A close tag counts against the cap too, and must close the open element: anything else is malformed.
      if (++nodes > maxNodes || stack.length <= 1) return null;
      if (stack[stack.length - 1].name !== localName(src.slice(lt + 2, gt).trim())) return null;
      stack.length--;
      i = gt + 1;
      continue;
    }
    if (++nodes > maxNodes) return null;
    const selfClose = src[gt - 1] === "/";
    const body = src.slice(lt + 1, selfClose ? gt - 1 : gt);
    const sp = body.search(/[\s]/);
    const qname = sp < 0 ? body : body.slice(0, sp);
    const el: XEl = { name: localName(qname), attrs: sp < 0 ? Object.create(null) : parseAttrs(body.slice(sp)), kids: [], text: "" };
    stack[stack.length - 1].kids.push(el);
    if (!selfClose) stack.push(el);
    i = gt + 1;
  }
  return top.kids[0] ?? null;
}

/** The first child named `name` (local name). */
export function kid(el: XEl | null | undefined, name: string): XEl | undefined {
  if (!el) return undefined;
  for (const k of el.kids) if (k.name === name) return k;
  return undefined;
}

/** Every child named `name`. */
export function kids(el: XEl | null | undefined, name: string): XEl[] {
  return el ? el.kids.filter((k) => k.name === name) : [];
}

/** The element at the end of a chain of child names, each the first of its name. */
export function path(el: XEl | null | undefined, ...names: string[]): XEl | undefined {
  let cur: XEl | undefined = el ?? undefined;
  for (const nm of names) cur = kid(cur, nm);
  return cur;
}

/** The first descendant named `name`, depth first. */
export function find(el: XEl | null | undefined, name: string): XEl | undefined {
  if (!el) return undefined;
  for (const k of el.kids) {
    if (k.name === name) return k;
    const deep = find(k, name);
    if (deep) return deep;
  }
  return undefined;
}

/** An attribute as a number, or `dflt` when it is missing or not a finite number. */
export function num(el: XEl | null | undefined, attr: string, dflt: number): number {
  const v = el ? el.attrs[attr] : undefined;
  if (v === undefined) return dflt;
  const x = Number(v);
  return Number.isFinite(x) ? x : dflt;
}

/** `1`, `true` or `on` (the forms OOXML booleans take); `dflt` when absent. */
export function flag(el: XEl | null | undefined, attr: string, dflt = false): boolean {
  const v = el ? el.attrs[attr] : undefined;
  if (v === undefined) return dflt;
  return v === "1" || v === "true" || v === "on";
}
