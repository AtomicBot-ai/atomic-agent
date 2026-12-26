// ATO-2517: a deck's chart part read from its caches (main/pptx-chart-parse.ts)
// and drawn as SVG (main/pptx-chart-svg.ts, pptx-chart-pie.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CHART_XML } from "./pptx-fixture.mjs";

const require = createRequire(import.meta.url);
const { parseXml } = require("../out/main/pptx-xml.js");
const { parseTheme } = require("../out/main/pptx-color.js");
const { parseChart } = require("../out/main/pptx-chart-parse.js");
const { axisRange, chartSvg, niceStep } = require("../out/main/pptx-chart-svg.js");

const pal = parseTheme(null, undefined);
const ACCENTS = ["#4472c4", "#ed7d31", "#a5a5a5"];
const C = 'xmlns:c="c" xmlns:a="a"';
const chart = (group) => parseChart(parseXml(`<c:chartSpace ${C}><c:chart><c:plotArea>${group}</c:plotArea></c:chart></c:chartSpace>`), pal);
const ser = (name, vals, cats = ["A", "B", "C"]) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx>`
  + `<c:cat><c:strLit><c:ptCount val="${cats.length}"/>${cats.map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`).join("")}</c:strLit></c:cat>`
  + `<c:val><c:numLit><c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numLit></c:val></c:ser>`;

test("a column chart: categories, series names, values and colours from the caches", () => {
  const m = parseChart(parseXml(CHART_XML), pal);
  assert.equal(m.kind, "bar");
  assert.equal(m.horizontal, false);
  assert.equal(m.grouping, "clustered");
  assert.equal(m.title, "Sales & Costs");
  assert.equal(m.legend, true);
  assert.deepEqual(m.categories, ["North", "South", "<West>"]);
  assert.deepEqual(m.series.map((s) => s.name), ["2025", "2026"]);
  assert.deepEqual(m.series[0].values, [10, 25.5, 7]);
  assert.deepEqual(m.series[1].values, [12, null, 9], "a point the cache skips is a gap, not zero");
  assert.equal(m.series[0].color, "#112233");
  assert.equal(m.series[1].color, null);
});

test("the column chart as SVG: one bar per value, escaped labels, legend, theme accents for uncoloured series", () => {
  const m = parseChart(parseXml(CHART_XML), pal);
  const svg = chartSvg(m, 400, 300, ACCENTS);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 400 300" width="400" height="300"/);
  assert.equal((svg.match(/<rect [^>]*fill="#112233"/g) || []).length, 4, "three bars and the legend swatch");
  assert.equal((svg.match(/<rect [^>]*fill="#ed7d31"/g) || []).length, 3, "two bars (the gap draws none) and the swatch");
  assert.match(svg, />&lt;West&gt;</);
  assert.match(svg, />Sales &amp; Costs</);
  assert.match(svg, />2026<\/text>/);
  assert.doesNotMatch(svg, /<script|href/);
});

test("horizontal stacked bars, 100% bars, lines, areas, pies and doughnuts", () => {
  const stacked = chart(`<c:barChart><c:barDir val="bar"/><c:grouping val="stacked"/>${ser("x", [1, 2, 3])}${ser("y", [4, 5, 6])}</c:barChart>`);
  assert.equal(stacked.horizontal, true);
  assert.equal(stacked.grouping, "stacked");
  assert.match(chartSvg(stacked, 300, 200, ACCENTS), />10<\/text>/, "the axis reaches the stacked total");
  const pct = chart(`<c:barChart><c:barDir val="col"/><c:grouping val="percentStacked"/>${ser("x", [1, 3])}${ser("y", [3, 1])}</c:barChart>`);
  assert.match(chartSvg(pct, 300, 200, ACCENTS), />100%<\/text>/);
  const line = chart(`<c:lineChart><c:grouping val="standard"/>${ser("x", [1, 5, 2])}</c:lineChart>`);
  assert.equal(line.kind, "line");
  assert.match(chartSvg(line, 300, 200, ACCENTS), /<polyline points="[^"]+" fill="none" stroke="#4472c4"/);
  const area = chart(`<c:areaChart><c:grouping val="standard"/>${ser("x", [1, 5, 2])}</c:areaChart>`);
  assert.match(chartSvg(area, 300, 200, ACCENTS), /<polygon points="[^"]+" fill="#4472c4" fill-opacity="0\.85"\/>/);
  const pie = chart(`<c:pieChart>${ser("x", [1, 1, 2])}</c:pieChart>`);
  const pieSvg = chartSvg({ ...pie, legend: true }, 300, 200, ACCENTS);
  assert.equal((pieSvg.match(/<path /g) || []).length, 3);
  assert.match(pieSvg, />50%<\/text>/);
  assert.match(pieSvg, />C<\/text>/, "a pie's legend names its categories");
  const ring = chart(`<c:doughnutChart>${ser("x", [1, 3])}</c:doughnutChart>`);
  assert.equal(ring.doughnut, true);
  assert.match(chartSvg(ring, 300, 200, ACCENTS), / 0 [01] 0 /, "the inner arc is drawn back");
});

test("a kind this does not draw gives null; axis steps are 1, 2 or 5 times a power of ten", () => {
  assert.equal(chart(`<c:scatterChart>${ser("x", [1])}</c:scatterChart>`), null);
  assert.equal(chart(`<c:barChart></c:barChart>`), null, "no series");
  assert.equal(niceStep(25.5), 10);
  assert.equal(niceStep(7), 2);
  assert.equal(niceStep(0.3), 0.1);
  assert.deepEqual(axisRange(0, 25.5), { min: 0, max: 30, step: 10 });
  assert.deepEqual(axisRange(-3, 8), { min: -5, max: 10, step: 5 });
});
