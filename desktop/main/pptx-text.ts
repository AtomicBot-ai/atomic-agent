/**
 * ATO-2517: a shape's text body (`p:txBody` / `a:txBody`) read for the
 * pure-JS slide renderer: paragraphs with alignment, level and bullet; runs
 * with size, bold, italic, underline, colour and font. What a run does not
 * say comes from its paragraph, then from the level styles handed in (the
 * shape's own `a:lstStyle`, then the master's text styles for that kind of
 * placeholder), then from defaults: 18 pt, the theme's body font.
 *
 * Gradient or picture text, effects, columns and vertical text other than
 * "draw sideways" are not drawn; the panel's note says the picture is
 * approximate.
 */

import { colorIn, type Palette } from "./pptx-color.js";
import { kid, kids, num, type XEl } from "./pptx-xml.js";

export type Align = "left" | "center" | "right" | "justify";
export type Run = { text: string; size: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; color: string | null; font: string; br: boolean };
export type Para = { runs: Run[]; align: Align; bullet: string | null; level: number; marL: number; size: number };
export type TextBody = { paras: Para[]; anchor: "top" | "middle" | "bottom"; insets: [number, number, number, number]; wrap: boolean };

/** What one level of a list style says; undefined means "ask the next source". `bullet: null` is an explicit none. */
export type LevelStyle = {
  size?: number; bold?: boolean; italic?: boolean; color?: string; font?: string;
  align?: Align; bullet?: string | null; autoNum?: string; marL?: number;
};

export const DEFAULT_TEXT_PT = 18;
export const TEXT_MAX_PARAS = 400;
const ALIGN: Record<string, Align> = { l: "left", ctr: "center", r: "right", just: "justify", dist: "justify" };

function fontName(face: string | undefined, pal: Palette): string | undefined {
  if (!face) return undefined;
  if (face.startsWith("+mj")) return pal.majorFont || undefined;
  if (face.startsWith("+mn")) return pal.minorFont || undefined;
  return /^[^"'<>;{}\\]{1,64}$/.test(face) ? face : undefined;
}

/** A run or default run properties element (`a:rPr`, `a:defRPr`, `a:endParaRPr`) as a level style. */
function runStyle(rPr: XEl | undefined, pal: Palette): LevelStyle {
  const out: LevelStyle = {};
  if (!rPr) return out;
  if (rPr.attrs.sz !== undefined) { const s = num(rPr, "sz", 0) / 100; if (s >= 1 && s <= 400) out.size = s; }
  if (rPr.attrs.b !== undefined) out.bold = rPr.attrs.b === "1" || rPr.attrs.b === "true";
  if (rPr.attrs.i !== undefined) out.italic = rPr.attrs.i === "1" || rPr.attrs.i === "true";
  const c = colorIn(kid(rPr, "solidFill"), pal);
  if (c) out.color = c.hex;
  const f = fontName(kid(rPr, "latin")?.attrs.typeface, pal);
  if (f) out.font = f;
  return out;
}

/** A paragraph properties element (`a:pPr`, `a:lvlNpPr`) as a level style, its default run properties folded in. */
export function paraStyle(pPr: XEl | undefined, pal: Palette): LevelStyle {
  if (!pPr) return {};
  const out: LevelStyle = runStyle(kid(pPr, "defRPr"), pal);
  if (pPr.attrs.algn && ALIGN[pPr.attrs.algn]) out.align = ALIGN[pPr.attrs.algn];
  if (pPr.attrs.marL !== undefined) out.marL = Math.max(0, num(pPr, "marL", 0));
  if (kid(pPr, "buNone")) out.bullet = null;
  const ch = kid(pPr, "buChar")?.attrs.char;
  if (ch) out.bullet = [...ch][0] ?? "•";
  const auto = kid(pPr, "buAutoNum");
  if (auto) { out.bullet = "#"; out.autoNum = auto.attrs.type ?? "arabicPeriod"; }
  return out;
}

/** The nine levels of a list style (`a:lstStyle`, `p:titleStyle`, ...). */
export function levelStyles(list: XEl | undefined, pal: Palette): LevelStyle[] {
  return Array.from({ length: 9 }, (_, i) => paraStyle(kid(list, `lvl${i + 1}pPr`), pal));
}

/** Each field of the first style that sets it. */
function merge(styles: LevelStyle[]): LevelStyle {
  const out: LevelStyle = {};
  for (const s of styles) {
    for (const k of Object.keys(s) as (keyof LevelStyle)[]) {
      if (out[k] === undefined && s[k] !== undefined) (out as Record<string, unknown>)[k] = s[k];
    }
  }
  return out;
}

function autoLabel(type: string, n: number): string {
  const letters = (k: number) => { let s = ""; for (let x = k; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(97 + ((x - 1) % 26)) + s; return s; };
  const roman = (k: number) => {
    const t: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let s = "", x = k;
    for (const [v, r] of t) while (x >= v) { s += r; x -= v; }
    return s;
  };
  const body = type.startsWith("alphaLc") ? letters(n) : type.startsWith("alphaUc") ? letters(n).toUpperCase()
    : type.startsWith("romanLc") ? roman(n) : type.startsWith("romanUc") ? roman(n).toUpperCase() : String(n);
  if (type.endsWith("ParenBoth")) return `(${body})`;
  if (type.endsWith("ParenR")) return `${body})`;
  return `${body}.`;
}

/**
 * The text body, or null when it has no text at all. `levels` are the
 * inherited list styles, closest first; `bodyPrs` the inherited body
 * properties (the shape's own first). `fallbackFont` is the theme font for
 * this kind of shape.
 */
export function parseTextBody(txBody: XEl | undefined, pal: Palette, levels: LevelStyle[][], bodyPrs: (XEl | undefined)[], fallbackFont: string): TextBody | null {
  if (!txBody) return null;
  const own = levelStyles(kid(txBody, "lstStyle"), pal);
  const chain = [own, ...levels];
  const bp = (attr: string) => { for (const b of bodyPrs) if (b && b.attrs[attr] !== undefined) return b.attrs[attr]; return undefined; };
  const bodyPr = bodyPrs[0];
  const fit = kid(bodyPr, "normAutofit");
  const scale = fit ? Math.max(0.25, Math.min(1, num(fit, "fontScale", 100000) / 100000)) : 1;
  const counters = new Array(9).fill(0);
  const paras: Para[] = [];
  let any = false;
  for (const p of kids(txBody, "p").slice(0, TEXT_MAX_PARAS)) {
    const pPr = kid(p, "pPr");
    const level = Math.max(0, Math.min(8, num(pPr, "lvl", 0)));
    const ps = merge([paraStyle(pPr, pal), ...chain.map((c) => c[level] ?? {})]);
    const runs: Run[] = [];
    for (const r of p.kids) {
      if (r.name !== "r" && r.name !== "fld" && r.name !== "br") continue;
      const rs = merge([runStyle(kid(r, "rPr"), pal), ps]);
      const rPr = kid(r, "rPr");
      const text = r.name === "br" ? "" : kid(r, "t")?.text ?? "";
      if (text.trim()) any = true;
      runs.push({
        text, br: r.name === "br",
        size: (rs.size ?? DEFAULT_TEXT_PT) * scale,
        bold: rs.bold ?? false, italic: rs.italic ?? false,
        underline: !!rPr?.attrs.u && rPr.attrs.u !== "none", strike: !!rPr?.attrs.strike && rPr.attrs.strike !== "noStrike",
        color: rs.color ?? null, font: rs.font ?? fallbackFont,
      });
    }
    const end = merge([runStyle(kid(p, "endParaRPr"), pal), ps]);
    const hasText = runs.some((r) => r.text.trim());
    let bullet = hasText ? ps.bullet ?? null : null;
    if (bullet === "#") { counters[level] += 1; for (let k = level + 1; k < 9; k++) counters[k] = 0; bullet = autoLabel(ps.autoNum ?? "", counters[level]); }
    paras.push({ runs, align: ps.align ?? "left", bullet, level, marL: ps.marL ?? 0, size: (end.size ?? ps.size ?? DEFAULT_TEXT_PT) * scale });
  }
  if (!any) return null;
  const a = bp("anchor");
  const ins = (k: string, d: number) => { const v = bp(k); const x = v === undefined ? d : Number(v); return Number.isFinite(x) && x >= 0 ? x : d; };
  return {
    paras,
    anchor: a === "ctr" ? "middle" : a === "b" ? "bottom" : "top",
    insets: [ins("lIns", 91440), ins("tIns", 45720), ins("rIns", 91440), ins("bIns", 45720)],
    wrap: bp("wrap") !== "none",
  };
}
