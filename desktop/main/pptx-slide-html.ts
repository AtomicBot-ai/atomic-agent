/**
 * ATO-2517: one slide's elements (pptx-shapes.ts) drawn as absolutely
 * positioned HTML for the pure-JS slide picture: each shape a box holding an
 * SVG of its outline (rect, rounded rect, ellipse, triangles, diamond,
 * lines; any other preset is drawn as its bounding rect), its text on top;
 * pictures as boxes painted with a `data:` image; tables as grids
 * (pptx-table.ts); charts as SVG (pptx-chart-svg.ts).
 *
 * Pictures are referenced by a CSS class the deck page defines once
 * (pptx-deck.ts), so a logo on the master is not inlined on every slide.
 * All colours here are the deck's own; nothing loads from outside the page.
 */

import { cssColor, type Fill, type Palette } from "./pptx-color.js";
import type { Box, ShapeEl, SlideEl } from "./pptx-shapes.js";
import { tableHtml } from "./pptx-table.js";
import type { LevelStyle } from "./pptx-text.js";
import { textBodyHtml } from "./pptx-text-html.js";

export type SlideAssets = {
  /** The CSS class painting the picture with this relationship id in this part, or null. */
  image: (rid: string) => string | null;
  /** The chart with this relationship id drawn `w` × `h` pixels, or null. */
  chart: (rid: string, w: number, h: number) => string | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const px = (n: number) => `${r2(n)}px`;
const LINES = /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/;

function placeStyle(b: Box, s: number, rot: number, flipH: boolean, flipV: boolean): string {
  const t: string[] = [];
  if (rot) t.push(`rotate(${r2(rot)}deg)`);
  if (flipH || flipV) t.push(`scale(${flipH ? -1 : 1},${flipV ? -1 : 1})`);
  return `position:absolute;left:${px(b.x * s)};top:${px(b.y * s)};width:${px(b.w * s)};height:${px(b.h * s)}`
    + (t.length ? `;transform:${t.join(" ")}` : "");
}

/** The SVG body of a preset geometry in a `w` × `h` box, with the given paint attributes. */
export function geometrySvg(geom: string, adj: number | null, w: number, h: number, paint: string): string {
  const pts = (list: [number, number][]) => `<polygon points="${list.map(([x, y]) => `${r2(x)},${r2(y)}`).join(" ")}" ${paint}/>`;
  if (LINES.test(geom)) return `<line x1="0" y1="0" x2="${r2(w)}" y2="${r2(h)}" ${paint}/>`;
  if (geom === "ellipse") return `<ellipse cx="${r2(w / 2)}" cy="${r2(h / 2)}" rx="${r2(w / 2)}" ry="${r2(h / 2)}" ${paint}/>`;
  if (geom === "roundRect") {
    const rx = Math.min(w, h) * Math.max(0, Math.min(50000, adj ?? 16667)) / 100000;
    return `<rect x="0" y="0" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}" ${paint}/>`;
  }
  if (geom === "triangle") return pts([[w * Math.max(0, Math.min(100000, adj ?? 50000)) / 100000, 0], [w, h], [0, h]]);
  if (geom === "rtTriangle") return pts([[0, 0], [w, h], [0, h]]);
  if (geom === "diamond") return pts([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
  return `<rect x="0" y="0" width="${r2(w)}" height="${r2(h)}" ${paint}/>`;
}

function fillPaint(fill: Fill | null): string {
  if (!fill || fill.kind !== "color") return `fill="none"`;
  return `fill="${fill.rgb.hex}"` + (fill.rgb.alpha < 1 ? ` fill-opacity="${r2(fill.rgb.alpha)}"` : "");
}

function shapeHtml(el: ShapeEl, s: number, assets: SlideAssets, ink: string): string {
  const w = el.box.w * s, h = el.box.h * s;
  let inner = "";
  const isLine = LINES.test(el.geom);
  const image = el.fill?.kind === "image" ? assets.image(el.fill.rid) : null;
  if (image) {
    const round = el.geom === "ellipse" ? ";border-radius:50%" : el.geom === "roundRect" ? `;border-radius:${px(Math.min(w, h) * 0.1667)}` : "";
    inner += `<div class="${image}" style="position:absolute;left:0px;top:0px;width:100%;height:100%;background-size:100% 100%${round}"></div>`;
  }
  const strokes = el.line && el.line.width > 0 ? `stroke="${el.line.color}" stroke-width="${r2(Math.max(0.5, el.line.width * s))}"`
    + (el.line.alpha < 1 ? ` stroke-opacity="${r2(el.line.alpha)}"` : "") : `stroke="none"`;
  const paint = (isLine || image ? `fill="none"` : fillPaint(el.fill)) + " " + strokes;
  if ((el.fill && el.fill.kind === "color" && !isLine) || (el.line && el.line.width > 0)) {
    inner += `<svg xmlns="http://www.w3.org/2000/svg" width="${r2(w)}" height="${r2(h)}" viewBox="0 0 ${r2(w)} ${r2(h)}" `
      + `preserveAspectRatio="none" style="position:absolute;left:0px;top:0px;overflow:visible">${geometrySvg(el.geom, el.adj, Math.max(w, 0.01), Math.max(h, 0.01), paint)}</svg>`;
  }
  // Text is not mirrored with its shape: PowerPoint keeps it readable.
  if (el.text) {
    const unflip = el.flipH || el.flipV ? `;transform:scale(${el.flipH ? -1 : 1},${el.flipV ? -1 : 1})` : "";
    inner += `<div style="position:absolute;left:0px;top:0px;width:100%;height:100%${unflip}">${textBodyHtml(el.text, s, ink)}</div>`;
  }
  return inner ? `<div style="${placeStyle(el.box, s, el.rot, el.flipH, el.flipV)}">${inner}</div>` : "";
}

/** The elements of one part (a master's, a layout's or the slide's), at `s` pixels per EMU. */
export function elementsHtml(els: SlideEl[], s: number, pal: Palette, other: LevelStyle[], assets: SlideAssets): string {
  const ink = "#" + (pal.scheme[pal.map.tx1] ?? "000000");
  let out = "";
  for (const el of els) {
    const place = placeStyle(el.box, s, el.rot, el.flipH, el.flipV);
    if (el.kind === "shape") out += shapeHtml(el, s, assets, ink);
    else if (el.kind === "pic") {
      const cls = assets.image(el.rid);
      if (cls) out += `<div class="${cls}" style="${place};background-size:100% 100%"></div>`;
    } else if (el.kind === "table") out += `<div style="${place}">${tableHtml(el.tbl, s, pal, other)}</div>`;
    else {
      const svg = assets.chart(el.rid, el.box.w * s, el.box.h * s);
      if (svg) out += `<div style="${place}">${svg}</div>`;
    }
  }
  return out;
}

/** A background fill as a CSS declaration list for the slide box. */
export function backgroundCss(fill: Fill | null, imageClass: (rid: string) => string | null): { style: string; cls: string } {
  if (fill && fill.kind === "color") return { style: `background:${cssColor(fill.rgb)}`, cls: "" };
  if (fill && fill.kind === "image") {
    const cls = imageClass(fill.rid);
    if (cls) return { style: "background-size:100% 100%", cls };
  }
  return { style: "background:#FFFFFF", cls: "" };
}
