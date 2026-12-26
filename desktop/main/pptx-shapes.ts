/**
 * ATO-2517: a slide's (or layout's, or master's) shape tree (`p:spTree`) read
 * into the elements the pure-JS renderer draws, in z order, with positions in
 * slide EMU: shapes and connectors (geometry, fill, outline, text), pictures,
 * tables and charts (by relationship id; pptx-deck.ts resolves those).
 *
 * A group's children are mapped through its child extents into slide space.
 * A placeholder with no position of its own takes its layout's, then its
 * master's (`placeholder`), and its text inherits that placeholder's list
 * style and the master's title, body or other text style.
 */

import { colorIn, fillOf, type Fill, type Palette } from "./pptx-color.js";
import { levelStyles, parseTextBody, type LevelStyle, type TextBody } from "./pptx-text.js";
import { find, kid, num, path, type XEl } from "./pptx-xml.js";

export type Box = { x: number; y: number; w: number; h: number };
export type Outline = { color: string; alpha: number; width: number } | null;
export type Ph = { type: string; idx: string };
type Base = { box: Box; rot: number; flipH: boolean; flipV: boolean };
export type ShapeEl = Base & { kind: "shape"; geom: string; adj: number | null; fill: Fill | null; line: Outline; text: TextBody | null; ph: Ph | null };
export type PicEl = Base & { kind: "pic"; rid: string };
export type TableEl = Base & { kind: "table"; tbl: XEl };
export type ChartEl = Base & { kind: "chart"; rid: string };
export type SlideEl = ShapeEl | PicEl | TableEl | ChartEl;

/** What a placeholder inherits from its layout and master. */
export type PhInfo = { box: Box | null; bodyPr: XEl | undefined; levels: LevelStyle[] };
export type ShapeCtx = {
  pal: Palette;
  /** The layout's then the master's placeholder of this kind, closest first. */
  placeholder: (ph: Ph) => PhInfo[];
  /** The master's text styles: title, body, other. */
  txStyles: { title: LevelStyle[]; body: LevelStyle[]; other: LevelStyle[] };
};

export const SHAPES_MAX = 2000;
const TITLE = new Set(["title", "ctrTitle"]);
const BODY = new Set(["body", "subTitle", "obj"]);

type Map2 = (b: Box) => Box;
const identity: Map2 = (b) => b;

export function xfrmBox(xfrm: XEl | undefined): Box | null {
  const off = kid(xfrm, "off"), ext = kid(xfrm, "ext");
  if (!off || !ext) return null;
  return { x: num(off, "x", 0), y: num(off, "y", 0), w: Math.max(0, num(ext, "cx", 0)), h: Math.max(0, num(ext, "cy", 0)) };
}

export function phOf(nvPr: XEl | undefined): Ph | null {
  const ph = kid(nvPr, "ph");
  if (!ph) return null;
  return { type: ph.attrs.type ?? (ph.attrs.idx ? "obj" : "body"), idx: ph.attrs.idx ?? "" };
}

function phKind(ph: Ph | null): "title" | "body" | "other" {
  if (!ph) return "other";
  return TITLE.has(ph.type) ? "title" : BODY.has(ph.type) ? "body" : "other";
}

function outlineOf(spPr: XEl | undefined, style: XEl | undefined, pal: Palette): Outline {
  const ln = kid(spPr, "ln");
  const w = ln && ln.attrs.w !== undefined ? num(ln, "w", 12700) : 12700;
  if (kid(ln, "noFill")) return null;
  const c = colorIn(kid(ln, "solidFill"), pal) ?? colorIn(kid(kid(ln, "gradFill"), "gsLst")?.kids[0], pal);
  if (c) return { color: c.hex, alpha: c.alpha, width: w };
  const ref = kid(style, "lnRef");
  if (ref && num(ref, "idx", 0) > 0) {
    const rc = colorIn(ref, pal);
    if (rc) return { color: rc.hex, alpha: rc.alpha, width: w };
  }
  return null;
}

function styleFill(style: XEl | undefined, pal: Palette): Fill | null {
  const ref = kid(style, "fillRef");
  if (!ref || num(ref, "idx", 0) <= 0) return null;
  const c = colorIn(ref, pal);
  return c ? { kind: "color", rgb: c } : null;
}

function base(xfrm: XEl | undefined, box: Box, map: Map2): Base {
  return { box: map(box), rot: num(xfrm, "rot", 0) / 60000, flipH: xfrm?.attrs.flipH === "1", flipV: xfrm?.attrs.flipV === "1" };
}

function shapeEl(sp: XEl, ctx: ShapeCtx, map: Map2, isMaster: boolean): ShapeEl | null {
  const nv = kid(sp, "nvSpPr") ?? kid(sp, "nvCxnSpPr");
  const ph = phOf(kid(nv, "nvPr"));
  // A layout's or master's placeholders are prompts ("Click to add title"), never drawn.
  if (ph && isMaster) return null;
  const spPr = kid(sp, "spPr");
  const xfrm = kid(spPr, "xfrm");
  const inherited = ph ? ctx.placeholder(ph) : [];
  const box = xfrmBox(xfrm) ?? inherited.find((i) => i.box)?.box ?? null;
  if (!box) return null;
  const style = kid(sp, "style");
  const geomEl = kid(spPr, "prstGeom");
  const custom = kid(spPr, "custGeom") !== undefined;
  const geom = geomEl?.attrs.prst ?? (custom ? "rect" : sp.name === "cxnSp" ? "line" : "rect");
  const gd = find(kid(geomEl, "avLst"), "gd");
  const adjM = gd ? /^val\s+(-?\d+)$/.exec(gd.attrs.fmla ?? "") : null;
  const kind = phKind(ph);
  const master = ctx.txStyles[kind];
  const fontColor = colorIn(kid(style, "fontRef"), ctx.pal);
  const levels: LevelStyle[][] = [...inherited.map((i) => i.levels), ph ? master : ctx.txStyles.other];
  if (fontColor) levels.unshift(Array.from({ length: 9 }, () => ({ color: fontColor.hex })));
  const font = kind === "title" ? ctx.pal.majorFont : ctx.pal.minorFont;
  const text = parseTextBody(kid(sp, "txBody"), ctx.pal, levels, [kid(kid(sp, "txBody"), "bodyPr"), ...inherited.map((i) => i.bodyPr)], font);
  return {
    kind: "shape", ...base(xfrm, box, map), geom, adj: adjM ? Number(adjM[1]) : null,
    fill: fillOf(spPr, ctx.pal) ?? styleFill(style, ctx.pal), line: outlineOf(spPr, style, ctx.pal), text, ph,
  };
}

function frameEl(gf: XEl, map: Map2): SlideEl | null {
  const xfrm = kid(gf, "xfrm");
  const box = xfrmBox(xfrm);
  if (!box) return null;
  const data = path(gf, "graphic", "graphicData");
  const tbl = kid(data, "tbl");
  if (tbl) return { kind: "table", ...base(xfrm, box, map), tbl };
  const chart = kid(data, "chart");
  const rid = chart?.attrs.id;
  return rid ? { kind: "chart", ...base(xfrm, box, map), rid } : null;
}

function picEl(pic: XEl, map: Map2, ctx: ShapeCtx): PicEl | null {
  const spPr = kid(pic, "spPr");
  const xfrm = kid(spPr, "xfrm");
  const ph = phOf(path(pic, "nvPicPr", "nvPr"));
  const box = xfrmBox(xfrm) ?? (ph ? ctx.placeholder(ph).find((i) => i.box)?.box ?? null : null);
  const rid = path(pic, "blipFill", "blip")?.attrs.embed;
  return box && rid ? { kind: "pic", ...base(xfrm, box, map), rid } : null;
}

/** A group's map from its child space into its parent's, composed with `outer`. */
function groupMap(grpSpPr: XEl | undefined, outer: Map2): Map2 {
  const xfrm = kid(grpSpPr, "xfrm");
  const box = xfrmBox(xfrm);
  const chOff = kid(xfrm, "chOff"), chExt = kid(xfrm, "chExt");
  if (!box || !chOff || !chExt) return outer;
  const cx = num(chOff, "x", 0), cy = num(chOff, "y", 0);
  const sx = num(chExt, "cx", 0) > 0 ? box.w / num(chExt, "cx", 1) : 1;
  const sy = num(chExt, "cy", 0) > 0 ? box.h / num(chExt, "cy", 1) : 1;
  return (b) => outer({ x: box.x + (b.x - cx) * sx, y: box.y + (b.y - cy) * sy, w: b.w * sx, h: b.h * sy });
}

function hidden(el: XEl): boolean {
  for (const k of el.kids) {
    if (!k.name.startsWith("nv")) continue;
    const c = kid(k, "cNvPr");
    if (c && (c.attrs.hidden === "1" || c.attrs.hidden === "true")) return true;
  }
  return false;
}

/** The drawable elements of a shape tree, in z order. `isMaster`: a layout's or master's tree (its placeholders are skipped). */
export function parseShapes(spTree: XEl | undefined, ctx: ShapeCtx, isMaster = false): SlideEl[] {
  const out: SlideEl[] = [];
  const walk = (tree: XEl, map: Map2, depth: number) => {
    for (const el of tree.kids) {
      if (out.length >= SHAPES_MAX) return;
      if (hidden(el)) continue;
      let got: SlideEl | null = null;
      if (el.name === "sp" || el.name === "cxnSp") got = shapeEl(el, ctx, map, isMaster);
      else if (el.name === "pic") got = picEl(el, map, ctx);
      else if (el.name === "graphicFrame") got = frameEl(el, map);
      else if (el.name === "grpSp" && depth < 16) walk(el, groupMap(kid(el, "grpSpPr"), map), depth + 1);
      else if (el.name === "AlternateContent") {
        const pick = kid(el, "Fallback") ?? kid(el, "Choice");
        if (pick && depth < 16) walk(pick, map, depth + 1);
      }
      if (got) out.push(got);
    }
  };
  if (spTree) walk(spTree, identity, 0);
  return out;
}

/** A layout's or master's placeholders, for the slides that inherit from them: by idx and by type. */
export function placeholderIndex(spTree: XEl | undefined, pal: Palette): { byIdx: Map<string, PhInfo>; byType: Map<string, PhInfo> } {
  const byIdx = new Map<string, PhInfo>(), byType = new Map<string, PhInfo>();
  for (const el of spTree ? spTree.kids : []) {
    if (el.name !== "sp" && el.name !== "pic") continue;
    const ph = phOf(kid(kid(el, el.name === "sp" ? "nvSpPr" : "nvPicPr"), "nvPr"));
    if (!ph) continue;
    const tx = kid(el, "txBody");
    const info: PhInfo = { box: xfrmBox(path(el, "spPr", "xfrm")), bodyPr: kid(tx, "bodyPr"), levels: levelStyles(kid(tx, "lstStyle"), pal) };
    if (ph.idx && !byIdx.has(ph.idx)) byIdx.set(ph.idx, info);
    if (!byType.has(ph.type)) byType.set(ph.type, info);
  }
  return { byIdx, byType };
}
