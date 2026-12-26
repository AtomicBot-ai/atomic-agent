/**
 * ATO-2517: a chart part of a deck (`ppt/charts/chartN.xml`) read into what
 * pptx-chart-svg.ts draws: the chart's kind (bar or column, line, pie or
 * doughnut, area), its grouping, the category labels and every series' name,
 * values and colour, all from the caches the part keeps beside its
 * spreadsheet references (`c:strCache`, `c:numCache`). The embedded workbook
 * is never opened: the caches are what PowerPoint itself shows until the
 * data is edited.
 *
 * Only the first chart group of the plot area is read; a combination chart
 * shows its first kind. A kind this does not draw (scatter, radar, bubble,
 * stock, surface) gives null and the slide keeps a plain frame there.
 */

import { colorIn, fillOf, type Palette } from "./pptx-color.js";
import { find, kid, kids, num, type XEl } from "./pptx-xml.js";

export type ChartKind = "bar" | "line" | "pie" | "area";
export type ChartSeries = { name: string; values: (number | null)[]; color: string | null; pointColors: (string | null)[] };
export type ChartModel = {
  kind: ChartKind;
  horizontal: boolean;
  grouping: "clustered" | "stacked" | "percent";
  doughnut: boolean;
  title: string | null;
  legend: boolean;
  categories: string[];
  series: ChartSeries[];
};

export const CHART_MAX_SERIES = 50;
export const CHART_MAX_POINTS = 1000;

const KINDS: Record<string, ChartKind> = {
  barChart: "bar", bar3DChart: "bar", lineChart: "line", line3DChart: "line",
  pieChart: "pie", pie3DChart: "pie", doughnutChart: "pie", ofPieChart: "pie", areaChart: "area", area3DChart: "area",
};

/** The points of a cache (`c:strCache` / `c:numCache` / multi-level), by index, as text. */
function cachePoints(ref: XEl | undefined): string[] {
  if (!ref) return [];
  const cache = kid(ref, "strCache") ?? kid(ref, "numCache") ?? find(ref, "lvl") ?? ref;
  const count = Math.min(num(kid(cache, "ptCount"), "val", 0), CHART_MAX_POINTS);
  const out: string[] = [];
  for (const pt of kids(cache, "pt")) {
    const idx = num(pt, "idx", -1);
    if (idx < 0 || idx >= CHART_MAX_POINTS) continue;
    while (out.length < idx) out.push("");
    out[idx] = kid(pt, "v")?.text ?? "";
  }
  while (out.length < count) out.push("");
  return out;
}

/** A data reference (`c:cat`, `c:val`) read from whichever cache it carries; a literal (`c:strLit`, `c:numLit`) too. */
function refPoints(holder: XEl | undefined): string[] {
  if (!holder) return [];
  const ref = kid(holder, "strRef") ?? kid(holder, "numRef") ?? kid(holder, "multiLvlStrRef");
  if (ref) return cachePoints(ref);
  const lit = kid(holder, "strLit") ?? kid(holder, "numLit");
  return lit ? cachePoints(lit) : [];
}

function richText(tx: XEl | undefined): string {
  if (!tx) return "";
  const rich = kid(tx, "rich");
  if (rich) {
    return kids(rich, "p").map((p) => kids(p, "r").map((r) => kid(r, "t")?.text ?? "").join("")).join(" ").trim();
  }
  const ref = kid(tx, "strRef");
  if (ref) return cachePoints(ref).join(" ").trim();
  return (kid(tx, "v")?.text ?? "").trim();
}

function seriesColor(ser: XEl, pal: Palette, kind: ChartKind): string | null {
  const sp = kid(ser, "spPr");
  if (kind === "line") {
    const c = colorIn(kid(kid(sp, "ln"), "solidFill"), pal);
    if (c) return c.hex;
  }
  const f = fillOf(sp, pal);
  return f && f.kind === "color" ? f.rgb.hex : null;
}

/** The chart in a chart part, or null when it has no group this draws. */
export function parseChart(root: XEl | null, pal: Palette): ChartModel | null {
  if (!root) return null;
  const chart = kid(root, "chart");
  const plot = kid(chart, "plotArea");
  if (!plot) return null;
  const group = plot.kids.find((k) => KINDS[k.name] !== undefined);
  if (!group) return null;
  const kind = KINDS[group.name];
  const g = kid(group, "grouping")?.attrs.val;
  const grouping = g === "stacked" ? "stacked" : g === "percentStacked" ? "percent" : "clustered";
  let categories: string[] = [];
  const series: ChartSeries[] = [];
  for (const ser of kids(group, "ser").slice(0, CHART_MAX_SERIES)) {
    const cats = refPoints(kid(ser, "cat"));
    if (cats.length > categories.length) categories = cats;
    const values = refPoints(kid(ser, "val")).map((v) => {
      const x = v === "" ? NaN : Number(v);
      return Number.isFinite(x) ? x : null;
    });
    const pointColors: (string | null)[] = [];
    for (const dpt of kids(ser, "dPt")) {
      const idx = num(kid(dpt, "idx"), "val", -1);
      if (idx < 0 || idx >= CHART_MAX_POINTS) continue;
      const f = fillOf(kid(dpt, "spPr"), pal);
      while (pointColors.length < idx) pointColors.push(null);
      pointColors[idx] = f && f.kind === "color" ? f.rgb.hex : null;
    }
    series.push({ name: richText(kid(ser, "tx")) || `Series ${series.length + 1}`, values, color: seriesColor(ser, pal, kind), pointColors });
  }
  if (!series.length) return null;
  const longest = Math.max(...series.map((s) => s.values.length));
  while (categories.length < longest) categories.push(String(categories.length + 1));
  const deleted = kid(chart, "autoTitleDeleted")?.attrs.val;
  const titleEl = kid(chart, "title");
  let title: string | null = titleEl ? richText(kid(titleEl, "tx")) || null : null;
  // PowerPoint titles a one-series chart with the series name when it has a title element with no text.
  if (titleEl && !title && series.length === 1) title = series[0].name;
  if (deleted === "1" || deleted === "true") title = titleEl ? title : null;
  return {
    kind,
    horizontal: kid(group, "barDir")?.attrs.val === "bar",
    grouping: kind === "pie" ? "clustered" : grouping,
    doughnut: group.name === "doughnutChart",
    title,
    legend: kid(chart, "legend") !== undefined,
    categories,
    series,
  };
}
