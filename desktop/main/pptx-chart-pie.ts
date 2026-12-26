/**
 * ATO-2517: a pie or doughnut chart's slices (pptx-chart-svg.ts draws the
 * title and legend around them). The first series is the pie, as in
 * PowerPoint; a point with a colour of its own keeps it, the rest take the
 * theme's accents in order. Each slice big enough carries its percentage.
 */

import type { ChartModel } from "./pptx-chart-parse.js";

const r1 = (n: number) => Math.round(n * 10) / 10;

function point(cx: number, cy: number, r: number, a: number): string {
  return `${r1(cx + r * Math.sin(a))},${r1(cy - r * Math.cos(a))}`;
}

/** The slices of `m`'s first series around (cx, cy), radius `r`. */
export function pieSvg(m: ChartModel, cx: number, cy: number, r: number, accents: string[], fs: number): string {
  const s = m.series[0];
  const vals = s.values.map((v) => (v !== null && v > 0 ? v : 0));
  const total = vals.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return "";
  const hole = m.doughnut ? r * 0.5 : 0;
  let out = "";
  let a = 0;
  vals.forEach((v, i) => {
    if (!v) return;
    const fill = s.pointColors[i] ?? accents[i % accents.length] ?? "#595959";
    const da = (v / total) * Math.PI * 2;
    if (da >= Math.PI * 2 - 1e-6) {
      out += `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" fill="${fill}"/>`;
    } else {
      const large = da > Math.PI ? 1 : 0;
      const outer = `M${point(cx, cy, r, a)} A${r1(r)},${r1(r)} 0 ${large} 1 ${point(cx, cy, r, a + da)}`;
      const inner = hole
        ? ` L${point(cx, cy, hole, a + da)} A${r1(hole)},${r1(hole)} 0 ${large} 0 ${point(cx, cy, hole, a)} Z`
        : ` L${r1(cx)},${r1(cy)} Z`;
      out += `<path d="${outer}${inner}" fill="${fill}" stroke="#FFFFFF" stroke-width="1"/>`;
    }
    if (da > 0.3) {
      const mid = a + da / 2, lr = hole ? (r + hole) / 2 : r * 0.62;
      const [tx, ty] = point(cx, cy, lr, mid).split(",");
      out += `<text x="${tx}" y="${r1(Number(ty) + fs * 0.35)}" font-size="${r1(fs)}" fill="#FFFFFF" text-anchor="middle">${Math.round((v / total) * 100)}%</text>`;
    }
    a += da;
  });
  return out;
}
