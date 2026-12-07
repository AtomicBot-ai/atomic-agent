/**
 * ATO-2517: a deck's colours for the pure-JS slide renderer: the theme's
 * colour scheme, the master's colour map, and a DrawingML colour element
 * (`a:srgbClr`, `a:schemeClr`, ...) with its modifiers resolved to `#rrggbb`.
 * These are the document's own colours, written inline into the slide
 * picture; none of them is app chrome.
 *
 * The fallback scheme is Office's default theme, used when a deck carries no
 * theme part (or one that cannot be read).
 */

import { kid, num, type XEl } from "./pptx-xml.js";

/**
 * A font name safe to put into a style attribute as is: letters and digits
 * of any script (Yu Gothic, 微软雅黑, Шрифт), spaces, dot, underscore and hyphen. Anything else (`&`, `#`, quotes, `;`)
 * is not used and the run falls back to the default fonts.
 */
export const FONT_NAME = /^[\p{L}\p{M}\p{N} ._-]{1,64}$/u;

export type Rgb = { hex: string; alpha: number };
export type Palette = { scheme: Record<string, string>; map: Record<string, string>; majorFont: string; minorFont: string };

export const OFFICE_SCHEME: Readonly<Record<string, string>> = {
  dk1: "000000", lt1: "FFFFFF", dk2: "44546A", lt2: "E7E6E6",
  accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47",
  hlink: "0563C1", folHlink: "954F72",
};
export const DEFAULT_CLR_MAP: Readonly<Record<string, string>> = {
  bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2",
  accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6",
  hlink: "hlink", folHlink: "folHlink",
};
const PRESET: Readonly<Record<string, string>> = {
  black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00",
  gray: "808080", grey: "808080", darkGray: "A9A9A9", lightGray: "D3D3D3", orange: "FFA500", purple: "800080",
};

const HEX6 = /^[0-9a-fA-F]{6}$/;

/** The theme part's colour scheme and fonts (Office's defaults for what it lacks). */
export function parseTheme(theme: XEl | null, clrMap: XEl | undefined): Palette {
  const scheme: Record<string, string> = { ...OFFICE_SCHEME };
  const elements = theme ? kid(theme, "themeElements") : undefined;
  const clr = kid(elements, "clrScheme");
  for (const slot of clr ? clr.kids : []) {
    const c = slot.kids[0];
    const v = c ? (c.name === "sysClr" ? c.attrs.lastClr : c.attrs.val) : undefined;
    if (v && HEX6.test(v)) scheme[slot.name] = v.toUpperCase();
  }
  const fonts = kid(elements, "fontScheme");
  const face = (which: string) => {
    const t = kid(kid(fonts, which), "latin")?.attrs.typeface;
    return t && FONT_NAME.test(t) ? t : "";
  };
  const map: Record<string, string> = { ...DEFAULT_CLR_MAP };
  for (const k of Object.keys(DEFAULT_CLR_MAP)) {
    const v = clrMap?.attrs[k];
    if (v && Object.prototype.hasOwnProperty.call(OFFICE_SCHEME, v)) map[k] = v;
  }
  return { scheme, map, majorFont: face("majorFont"), minorFont: face("minorFont") };
}

function toRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}
function hex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** The base colour of one colour element, as six hex digits, before modifiers. */
function baseHex(c: XEl, pal: Palette, phClr: string | null): string | null {
  const v = c.attrs.val;
  if (c.name === "srgbClr") return v && HEX6.test(v) ? v : null;
  if (c.name === "sysClr") return c.attrs.lastClr && HEX6.test(c.attrs.lastClr) ? c.attrs.lastClr : (v === "window" ? "FFFFFF" : "000000");
  if (c.name === "prstClr") return v ? PRESET[v] ?? null : null;
  if (c.name === "scrgbClr") {
    const pct = (a: string) => hex2((num(c, a, 0) / 100000) * 255);
    return pct("r") + pct("g") + pct("b");
  }
  if (c.name === "schemeClr" && v) {
    if (v === "phClr") return phClr;
    const slot = pal.map[v] ?? v;
    return pal.scheme[slot] ?? null;
  }
  return null;
}

/** A colour element (`a:srgbClr` etc.) with lumMod/lumOff/tint/shade/alpha applied. `phClr` stands in for a style's placeholder colour. */
export function colorOf(c: XEl | undefined, pal: Palette, phClr: string | null = null): Rgb | null {
  if (!c) return null;
  const base = baseHex(c, pal, phClr);
  if (!base) return null;
  let [r, g, b] = toRgb(base);
  let alpha = 1;
  for (const m of c.kids) {
    const f = num(m, "val", 100000) / 100000;
    if (m.name === "alpha") alpha = Math.max(0, Math.min(1, f));
    else if (m.name === "tint") { r = 255 - (255 - r) * f; g = 255 - (255 - g) * f; b = 255 - (255 - b) * f; }
    else if (m.name === "shade") { r *= f; g *= f; b *= f; }
    else if (m.name === "lumMod" || m.name === "lumOff") {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nl = Math.max(0, Math.min(1, m.name === "lumMod" ? l * f : l + f));
      [r, g, b] = hslToRgb(h, s, nl);
    }
  }
  return { hex: "#" + hex2(r) + hex2(g) + hex2(b), alpha };
}

const COLOR_NAMES = new Set(["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr"]);
/** The colour element directly inside `el` (a solidFill, a gradient stop, a style reference). */
export function colorIn(el: XEl | undefined, pal: Palette, phClr: string | null = null): Rgb | null {
  if (!el) return null;
  for (const k of el.kids) if (COLOR_NAMES.has(k.name)) return colorOf(k, pal, phClr);
  return null;
}

/** A fill as the renderer draws it: none, a colour, or a picture by relationship id. */
export type Fill = { kind: "none" } | { kind: "color"; rgb: Rgb } | { kind: "image"; rid: string };

/** The fill a properties element (spPr, bgPr, tcPr) states; null when it states none (the style or the parent decides). */
export function fillOf(props: XEl | undefined, pal: Palette): Fill | null {
  if (!props) return null;
  for (const k of props.kids) {
    if (k.name === "noFill") return { kind: "none" };
    if (k.name === "solidFill") { const rgb = colorIn(k, pal); return rgb ? { kind: "color", rgb } : null; }
    if (k.name === "gradFill") {
      // A gradient is drawn as its first stop's colour: approximate, stated by the panel's note.
      const stop = kid(kid(k, "gsLst"), "gs");
      const rgb = colorIn(stop, pal);
      return rgb ? { kind: "color", rgb } : null;
    }
    if (k.name === "blipFill") {
      const rid = kid(k, "blip")?.attrs.embed;
      return rid ? { kind: "image", rid } : null;
    }
  }
  return null;
}

/** A CSS colour for an Rgb: `#rrggbb`, or `rgba(...)` when it is see-through. */
export function cssColor(c: Rgb): string {
  if (c.alpha >= 1) return c.hex;
  const [r, g, b] = toRgb(c.hex.slice(1));
  return `rgba(${r},${g},${b},${Math.round(c.alpha * 1000) / 1000})`;
}
