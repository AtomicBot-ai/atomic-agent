/**
 * ATO-2517: a deck's chart (pptx-chart-parse.ts) drawn as one SVG, sized to
 * the frame it sits in on the slide. Bars and columns (clustered, stacked,
 * 100%), lines with markers, areas; pies and doughnuts are in
 * pptx-chart-pie.ts. Title above, legend below, value axis with gridlines
 * the way PowerPoint's default chart style draws them. Text and grid greys
 * are that default style's own (document colours, not app chrome); a series
 * with no colour of its own takes the theme's accents in order.
 *
 * Every string from the deck is escaped; the SVG has no script, no link and
 * no external reference.
 */

import type { ChartModel, ChartSeries } from "./pptx-chart-parse.js";
import { pieSvg } from "./pptx-chart-pie.js";

export const CHART_TEXT = "#595959";
export const CHART_GRID = "#D9D9D9";

export function svgEsc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c] as string);
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A step of 1, 2 or 5 times a power of ten that splits `span` into about five parts. */
export function niceStep(span: number): number {
  if (!(span > 0)) return 1;
  const raw = span / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
}

/** The value axis' range and ticks for these values (zero always on it). */
export function axisRange(lo: number, hi: number): { min: number; max: number; step: number } {
  const min0 = Math.min(0, lo), max0 = Math.max(0, hi);
  const step = niceStep(max0 - min0 || 1);
  return { min: Math.floor(min0 / step) * step, max: Math.ceil(max0 / step) * step || step, step };
}

function fmt(v: number, percent: boolean): string {
  if (percent) return Math.round(v * 100) + "%";
  const a = Math.abs(v);
  if (a >= 1e9) return r1(v / 1e9) + "B";
  if (a >= 1e6) return r1(v / 1e6) + "M";
  if (a >= 1e4) return r1(v / 1e3) + "K";
  return String(Math.round(v * 100) / 100);
}

export function seriesColors(series: ChartSeries[], accents: string[]): string[] {
  return series.map((s, i) => s.color ?? accents[i % accents.length] ?? CHART_TEXT);
}

/** One bar/line/area value per (series, category), after stacking or 100% scaling: [start, end]. */
function spans(m: ChartModel): [number, number][][] {
  const n = m.categories.length;
  if (m.grouping === "clustered") {
    return m.series.map((s) => Array.from({ length: n }, (_, i) => [0, s.values[i] ?? 0] as [number, number]));
  }
  const totals = Array.from({ length: n }, (_, i) => m.series.reduce((t, s) => t + Math.abs(s.values[i] ?? 0), 0));
  const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
  return m.series.map((s) => Array.from({ length: n }, (_, i) => {
    let v = s.values[i] ?? 0;
    if (m.grouping === "percent") v = totals[i] ? v / totals[i] : 0;
    const base = v >= 0 ? pos[i] : neg[i];
    if (v >= 0) pos[i] += v; else neg[i] += v;
    return [base, base + v] as [number, number];
  }));
}

function legendSvg(names: string[], colors: string[], x: number, y: number, w: number, fs: number): string {
  const sw = fs * 0.8;
  const widths = names.map((nm) => sw + 4 + Math.min(nm.length, 24) * fs * 0.55 + 10);
  const total = widths.reduce((a, b) => a + b, 0);
  let cx = x + Math.max(0, (w - total) / 2);
  let out = "";
  names.forEach((nm, i) => {
    const label = nm.length > 24 ? nm.slice(0, 23) + "…" : nm;
    out += `<rect x="${r1(cx)}" y="${r1(y - sw + 1)}" width="${r1(sw)}" height="${r1(sw)}" fill="${colors[i]}"/>`
      + `<text x="${r1(cx + sw + 4)}" y="${r1(y)}" font-size="${r1(fs)}" fill="${CHART_TEXT}">${svgEsc(label)}</text>`;
    cx += widths[i];
  });
  return out;
}

/** The chart as an SVG element `w` × `h` CSS pixels. */
export function chartSvg(m: ChartModel, w: number, h: number, accents: string[]): string {
  const fs = Math.max(7, Math.min(14, h * 0.045));
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r1(w)} ${r1(h)}" width="${r1(w)}" height="${r1(h)}" font-family="Calibri, Arial, sans-serif">`;
  let top = fs * 0.6, bottom = h - fs * 0.6;
  let out = "";
  if (m.title) {
    out += `<text x="${r1(w / 2)}" y="${r1(top + fs * 1.3)}" font-size="${r1(fs * 1.3)}" fill="${CHART_TEXT}" text-anchor="middle">${svgEsc(m.title.slice(0, 120))}</text>`;
    top += fs * 2;
  }
  const pie = m.kind === "pie";
  const legendNames = pie ? m.categories : m.series.map((s) => s.name);
  if (m.legend && legendNames.length) {
    const colors = pie ? m.categories.map((_, i) => m.series[0].pointColors[i] ?? accents[i % accents.length] ?? CHART_TEXT) : seriesColors(m.series, accents);
    out += legendSvg(legendNames.slice(0, 12), colors, 0, bottom, w, fs);
    bottom -= fs * 1.6;
  }
  if (pie) return open + out + pieSvg(m, w / 2, (top + bottom) / 2, Math.max(4, Math.min(w, bottom - top) / 2 - 4), accents, fs) + "</svg>";
  return open + out + axesSvg(m, 0, top, w, bottom, accents, fs) + "</svg>";
}

function axesSvg(m: ChartModel, x0: number, y0: number, x1: number, y1: number, accents: string[], fs: number): string {
  const sp = spans(m);
  const all = sp.flat().flat();
  const percent = m.grouping === "percent";
  const { min, max, step } = percent ? { min: Math.min(0, ...all) < 0 ? -1 : 0, max: 1, step: 0.25 } : axisRange(Math.min(...all), Math.max(...all));
  const n = Math.max(1, m.categories.length);
  const colors = seriesColors(m.series, accents);
  const horiz = m.kind === "bar" && m.horizontal;
  const labelW = horiz ? Math.min((x1 - x0) * 0.3, fs * 0.55 * Math.max(...m.categories.map((c) => Math.min(c.length, 16)), 2) + 6)
    : fs * 0.55 * Math.max(...[min, max].map((v) => fmt(v, percent).length)) + 8;
  const px0 = x0 + labelW, px1 = x1 - fs * 0.8, py0 = y0 + fs * 0.5, py1 = y1 - fs * 1.6;
  if (px1 - px0 < 10 || py1 - py0 < 10) return "";
  // Value -> pixel along the value axis; category band -> pixel along the other.
  const vpos = (v: number) => horiz ? px0 + ((v - min) / (max - min)) * (px1 - px0) : py1 - ((v - min) / (max - min)) * (py1 - py0);
  const band = (horiz ? py1 - py0 : px1 - px0) / n;
  const cpos = (i: number) => (horiz ? py0 : px0) + band * i;
  let out = "";
  for (let v = min, k = 0; v <= max + step / 2 && k < 40; v += step, k++) {
    const p = r1(vpos(v));
    out += horiz
      ? `<line x1="${p}" y1="${r1(py0)}" x2="${p}" y2="${r1(py1)}" stroke="${CHART_GRID}" stroke-width="0.75"/><text x="${p}" y="${r1(py1 + fs * 1.2)}" font-size="${r1(fs)}" fill="${CHART_TEXT}" text-anchor="middle">${fmt(v, percent)}</text>`
      : `<line x1="${r1(px0)}" y1="${p}" x2="${r1(px1)}" y2="${p}" stroke="${CHART_GRID}" stroke-width="0.75"/><text x="${r1(px0 - 4)}" y="${r1(Number(p) + fs * 0.35)}" font-size="${r1(fs)}" fill="${CHART_TEXT}" text-anchor="end">${fmt(v, percent)}</text>`;
  }
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor((horiz ? py1 - py0 : px1 - px0) / (fs * (horiz ? 1.4 : 4))))));
  m.categories.forEach((c, i) => {
    if (i % every) return;
    const label = svgEsc(c.length > 16 ? c.slice(0, 15) + "…" : c);
    const mid = cpos(i) + band / 2;
    out += horiz
      ? `<text x="${r1(px0 - 4)}" y="${r1(mid + fs * 0.35)}" font-size="${r1(fs)}" fill="${CHART_TEXT}" text-anchor="end">${label}</text>`
      : `<text x="${r1(mid)}" y="${r1(py1 + fs * 1.2)}" font-size="${r1(fs)}" fill="${CHART_TEXT}" text-anchor="middle">${label}</text>`;
  });
  if (m.kind === "bar") {
    const clustered = m.grouping === "clustered";
    const slots = clustered ? m.series.length : 1;
    const inner = band * 0.7, bw = inner / slots;
    sp.forEach((row, s) => row.forEach(([a, b], i) => {
      if (m.series[s].values[i] === null) return;
      const off = cpos(i) + band * 0.15 + (clustered ? bw * s : 0);
      const p0 = vpos(a), p1 = vpos(b);
      const fill = m.series[s].pointColors[i] ?? colors[s];
      out += horiz
        ? `<rect x="${r1(Math.min(p0, p1))}" y="${r1(off)}" width="${r1(Math.abs(p1 - p0))}" height="${r1(bw)}" fill="${fill}"/>`
        : `<rect x="${r1(off)}" y="${r1(Math.min(p0, p1))}" width="${r1(bw)}" height="${r1(Math.abs(p1 - p0))}" fill="${fill}"/>`;
    }));
  } else {
    // Lines and areas: one point per category, in the band's middle. Areas first so lines stay on top.
    const pts = sp.map((row) => row.map(([a, b], i) => ({ x: cpos(i) + band / 2, y0: vpos(a), y1: vpos(b) })));
    pts.forEach((row, s) => {
      if (!row.length) return;
      const line = row.map((p) => `${r1(p.x)},${r1(p.y1)}`).join(" ");
      if (m.kind === "area") {
        const base = row.slice().reverse().map((p) => `${r1(p.x)},${r1(p.y0)}`).join(" ");
        out += `<polygon points="${line} ${base}" fill="${colors[s]}" fill-opacity="0.85"/>`;
      } else {
        out += `<polyline points="${line}" fill="none" stroke="${colors[s]}" stroke-width="${r1(Math.max(1.5, fs * 0.2))}" stroke-linejoin="round"/>`;
        for (const p of row) out += `<circle cx="${r1(p.x)}" cy="${r1(p.y1)}" r="${r1(Math.max(1.5, fs * 0.25))}" fill="${colors[s]}"/>`;
      }
    });
  }
  const axisAt = r1(vpos(Math.max(min, Math.min(0, max))));
  out += horiz
    ? `<line x1="${axisAt}" y1="${r1(py0)}" x2="${axisAt}" y2="${r1(py1)}" stroke="${CHART_TEXT}" stroke-width="0.75"/>`
    : `<line x1="${r1(px0)}" y1="${axisAt}" x2="${r1(px1)}" y2="${axisAt}" stroke="${CHART_TEXT}" stroke-width="0.75"/>`;
  return out;
}
