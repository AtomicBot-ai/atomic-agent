// ATO-2517: the pieces under the pure-JS slide renderer: the small XML tree
// (main/pptx-xml.ts), DrawingML colours (pptx-color.ts), part names
// (pptx-parts.ts), text bodies (pptx-text.ts) and shape geometry (pptx-slide-html.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { parseXml, kid, kids, find } = require("../out/main/pptx-xml.js");
const { colorOf, cssColor, fillOf, parseTheme } = require("../out/main/pptx-color.js");
const { resolveTarget, relsName } = require("../out/main/pptx-parts.js");
const { parseTextBody } = require("../out/main/pptx-text.js");
const { textBodyHtml } = require("../out/main/pptx-text-html.js");
const { geometrySvg } = require("../out/main/pptx-slide-html.js");

const pal = parseTheme(null, undefined);
const el = (xml) => parseXml(xml);

test("the XML tree: local names, attributes, entities, CDATA; namespace declarations dropped", () => {
  const root = el('<?xml version="1.0"?><!-- c --><p:sld xmlns:p="x" a:b="1 &amp; 2"><p:x/><a:t>A &lt;b&gt; &#233;<![CDATA[<raw>]]></a:t></p:sld>');
  assert.equal(root.name, "sld");
  assert.equal(root.attrs.b, "1 & 2");
  assert.equal(root.attrs.p, undefined);
  assert.equal(kid(root, "t").text, "A <b> é<raw>");
  assert.equal(kids(root, "x").length, 1);
  assert.equal(find(root, "t").name, "t");
  assert.equal(el("<a><b"), null, "a tag that never ends");
  assert.equal(parseXml("<a><b/><b/><b/></a>", 2), null, "over the node cap");
  assert.equal(el('<!DOCTYPE x [<!ENTITY e "boom">]><a v="&e;"/>').attrs.v, "&e;", "a defined entity is never expanded");
});

test("colours: the scheme through the colour map, and lumMod / lumOff / tint / shade / alpha", () => {
  assert.deepEqual(colorOf(el('<a:schemeClr val="tx1"/>'), pal), { hex: "#000000", alpha: 1 });
  assert.equal(colorOf(el('<a:schemeClr val="accent1"/>'), pal).hex, "#4472c4");
  assert.equal(colorOf(el('<a:schemeClr val="bg1"><a:lumMod val="50000"/></a:schemeClr>'), pal).hex, "#808080");
  assert.equal(colorOf(el('<a:srgbClr val="000000"><a:lumMod val="50000"/><a:lumOff val="50000"/></a:srgbClr>'), pal).hex, "#808080");
  assert.equal(colorOf(el('<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>'), pal).hex, "#808080");
  assert.equal(colorOf(el('<a:srgbClr val="FFFFFF"><a:shade val="50000"/></a:srgbClr>'), pal).hex, "#808080");
  const seeThrough = colorOf(el('<a:srgbClr val="FF0000"><a:alpha val="25000"/></a:srgbClr>'), pal);
  assert.equal(cssColor(seeThrough), "rgba(255,0,0,0.25)");
  assert.equal(colorOf(el('<a:srgbClr val="nothex"/>'), pal), null);
  const dark = parseTheme(null, el('<p:clrMap bg1="dk1" tx1="lt1"/>'));
  assert.equal(colorOf(el('<a:schemeClr val="tx1"/>'), dark).hex, "#ffffff", "the master's map decides what tx1 is");
  assert.deepEqual(fillOf(el("<p:spPr><a:noFill/></p:spPr>"), pal), { kind: "none" });
  assert.deepEqual(fillOf(el('<p:spPr><a:blipFill><a:blip r:embed="rId7"/></a:blipFill></p:spPr>'), pal), { kind: "image", rid: "rId7" });
  assert.equal(fillOf(el("<p:spPr/>"), pal), null);
});

test("part names: relative targets resolve inside the package; outside or absolute ones do not", () => {
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "../media/image1.png"), "ppt/media/image1.png");
  assert.equal(resolveTarget("ppt/presentation.xml", "slides/slide2.xml"), "ppt/slides/slide2.xml");
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "/ppt/charts/chart1.xml"), "ppt/charts/chart1.xml");
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "http://example.invalid/x.png"), null);
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "file:///etc/passwd"), null);
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "../../../x.png"), null);
  assert.equal(resolveTarget("ppt/slides/slide1.xml", "\\\\host\\share\\x.png"), null);
  assert.equal(relsName("ppt/slides/slide1.xml"), "ppt/slides/_rels/slide1.xml.rels");
});

test("a text body: run over paragraph over inherited style, autofit scale, empty bodies give null", () => {
  const tx = el('<p:txBody><a:bodyPr anchor="b"><a:normAutofit fontScale="50000"/></a:bodyPr><a:lstStyle><a:lvl1pPr><a:defRPr sz="2000"/></a:lvl1pPr></a:lstStyle>'
    + '<a:p><a:r><a:rPr sz="4000" u="sng"/><a:t>Big</a:t></a:r><a:r><a:t>Own</a:t></a:r></a:p>'
    + '<a:p><a:pPr lvl="1"/><a:r><a:t>Inherited</a:t></a:r></a:p></p:txBody>');
  const tb = parseTextBody(tx, pal, [[{}, { size: 30, bullet: "•", color: "#123456" }]], [kid(tx, "bodyPr")], "Body");
  assert.equal(tb.anchor, "bottom");
  assert.deepEqual(tb.paras[0].runs.map((r) => [r.text, r.size, r.underline]), [["Big", 20, true], ["Own", 10, false]]);
  assert.equal(tb.paras[0].bullet, null);
  assert.deepEqual([tb.paras[1].runs[0].size, tb.paras[1].runs[0].color, tb.paras[1].bullet, tb.paras[1].runs[0].font], [15, "#123456", "•", "Body"]);
  assert.equal(parseTextBody(el("<p:txBody><a:bodyPr/><a:p><a:endParaRPr/></a:p></p:txBody>"), pal, [], [], ""), null);
});

test("shape outlines: rect, rounded rect, ellipse, triangle, diamond, lines; an unknown preset is its box", () => {
  const p = 'fill="#000000"';
  assert.equal(geometrySvg("rect", null, 10, 5, p), '<rect x="0" y="0" width="10" height="5" fill="#000000"/>');
  assert.match(geometrySvg("roundRect", 50000, 10, 4, p), /rx="2"/);
  assert.match(geometrySvg("ellipse", null, 10, 4, p), /^<ellipse cx="5" cy="2" rx="5" ry="2"/);
  assert.match(geometrySvg("triangle", null, 10, 4, p), /points="5,0 10,4 0,4"/);
  assert.match(geometrySvg("diamond", null, 10, 4, p), /points="5,0 10,2 5,4 0,2"/);
  assert.match(geometrySvg("straightConnector1", null, 10, 4, p), /^<line x1="0" y1="0" x2="10" y2="4"/);
  assert.match(geometrySvg("cloud", null, 10, 4, p), /^<rect /);
});

// Review round 1 (PR #2203): the parser stays linear on hostile input and fails closed on a bad close tag.
const elapsed = (fn) => { const t0 = process.hrtime.bigint(); const out = fn(); return { out, ms: Number(process.hrtime.bigint() - t0) / 1e6 }; };

test("attributes: a long name with no '=' is read in linear time, and normal attributes still parse", () => {
  for (const len of [200_000, 1_000_000]) {
    const { out, ms } = elapsed(() => parseXml("<a x" + "b".repeat(len) + ">"));
    assert.equal(out.name, "a");
    assert.deepEqual(Object.keys(out.attrs), []);
    assert.ok(ms < 200, `a ${len}-character attribute name took ${ms} ms`);
  }
  const { ms } = elapsed(() => parseXml("<a " + 'k="'.repeat(100_000) + ">"));
  assert.ok(ms < 200, `unclosed quotes took ${ms} ms`);
  const root = el(`<p:x a="1" b = '2' c:d="x'y" e='q"r' xmlns:c="ns" xmlns="d" f="&amp;"/>`);
  assert.deepEqual({ ...root.attrs }, { a: "1", b: "2", d: "x'y", e: 'q"r', f: "&" });
  assert.deepEqual({ ...el('<a p="1"q="2" broken="x/>').attrs }, { p: "1", q: "2" }, "an unclosed value is skipped, the rest kept");
});

test("close tags count against the node cap, and an unmatched close fails closed", () => {
  const deep = "<a>".repeat(190_000);
  const many = elapsed(() => parseXml(deep + "</a>".repeat(190_000)));
  assert.equal(many.out, null, "380,000 tags is over the cap");
  assert.ok(many.ms < 1000, `took ${many.ms} ms`);
  const wrong = elapsed(() => parseXml(deep + "</z>".repeat(190_000)));
  assert.equal(wrong.out, null);
  assert.ok(wrong.ms < 1000, `an unmatched close took ${wrong.ms} ms`);
  const deepWrong = elapsed(() => parseXml("<a>".repeat(50_000) + "</z>"));
  assert.equal(deepWrong.out, null, "a wrong close under a deep stack is refused at once");
  assert.ok(deepWrong.ms < 500, `took ${deepWrong.ms} ms`);
  assert.equal(el("<a><b></a>"), null, "a close that skips an open element");
  assert.equal(el("<a></b></a>"), null, "a stray close tag");
  assert.equal(parseXml("<a><b/></a>", 3).name, "a", "two opens and one close: three tags");
  assert.equal(parseXml("<a><b/></a>", 2), null);
  const ok = el("<p:a><p:b><c:d>t</c:d></p:b><p:b/></p:a>");
  assert.equal(kids(ok, "b").length, 2);
  assert.equal(find(ok, "d").text, "t");
});

test("a font name with characters a style attribute could read is not used", () => {
  const evil = "X&#39&#59background:red";
  const tx = el(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:latin typeface="${evil.replace(/&/g, "&amp;")}"/></a:rPr><a:t>Hi</a:t></a:r></a:p></p:txBody>`);
  const tb = parseTextBody(tx, pal, [], [kid(tx, "bodyPr")], "");
  assert.equal(tb.paras[0].runs[0].font, "");
  const html = textBodyHtml(tb, 1, "#000000");
  assert.doesNotMatch(html, /background:red|&#39|&#59/);
  const theme = parseTheme(el(`<a:theme><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="${evil.replace(/&/g, "&amp;")}"/></a:majorFont><a:minorFont><a:latin typeface="Open Sans 2.0_x-y"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`), undefined);
  assert.equal(theme.majorFont, "");
  assert.equal(theme.minorFont, "Open Sans 2.0_x-y");
});

test("a font name in another script is kept", () => {
  for (const face of ["微软雅黑", "Yu Gothic", "Шрифт Плюс"]) {
    const tx = el(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:latin typeface="${face}"/></a:rPr><a:t>Hi</a:t></a:r></a:p></p:txBody>`);
    const tb = parseTextBody(tx, pal, [], [kid(tx, "bodyPr")], "");
    assert.equal(tb.paras[0].runs[0].font, face);
  }
});
