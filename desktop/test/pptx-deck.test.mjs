// ATO-2517: the app draws a deck's slides itself (main/pptx-deck.ts) when no
// program on the machine can, and on a Mac for a deck with charts (Quick Look
// leaves charts out); the panel marks that picture approximate.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { deckParts, deckZip, storedZip } from "./pptx-fixture.mjs";

const require = createRequire(import.meta.url);
const { QLMANAGE } = require("../out/main/slide-render-plan.js");
const { renderSlides, slideOutcome } = require("../out/main/slide-render.js");
const { renderDeckPage } = require("../out/main/pptx-deck.js");
const { openZip } = require("../out/main/office-preview.js");
const { fpOfficeHtml } = require("../renderer/office-preview.js");

const home = mkdtempSync(join(tmpdir(), "pd-home-"));
const tmp = mkdtempSync(join(tmpdir(), "pd-tmp-"));
after(() => { for (const d of [home, tmp]) rmSync(d, { recursive: true, force: true }); });
let n = 0;
function deck(bytes = deckZip()) {
  const p = join(home, `pure${++n}.pptx`);
  writeFileSync(p, bytes);
  return p;
}
const nothing = { env: { PATH: "" }, home, tmp, exists: () => false, run: async () => ({ ok: false }) };

test("Linux without LibreOffice: the slides drawn by the app, marked approximate", async () => {
  const r = await renderSlides(deck(), "linux", nothing);
  assert.equal(r.kind, "html");
  assert.equal(r.approximate, true);
  assert.equal(r.width, 976, "960 px slides and the page's padding");
  assert.equal(r.shown, undefined, "not cut");
  const h = r.html;
  // Size and background: 9144000 x 6858000 EMU drawn 960 px wide; the master's background.
  assert.match(h, /class="s" style="width:960px;height:720px;background:#fafaf0"/);
  // The title placeholder takes the master's position, size and colour; its text is escaped.
  assert.match(h, /left:48px;top:28\.83px;width:864px;height:120px/);
  assert.match(h, /font-size:58\.67px;font-family:'Georgia', Calibri, Arial, sans-serif;color:#1f1f1f">Quarterly &lt;review&gt;</);
  assert.doesNotMatch(h, /Click to edit Master title style/, "a master's placeholder prompt is never drawn");
  // A rounded rect in the theme's second accent with its outline.
  assert.match(h, /<rect x="0" y="0" width="192" height="96" rx="16" fill="#00aa00" stroke="#334455" stroke-width="2\.67"\/>/);
  // Run formatting, alignment and bullets.
  assert.match(h, /text-align:right[^"]*"><span style="[^"]*">–<\/span><span style="font-size:32px;font-family:'Verdana'[^"]*color:#ff0000;font-weight:bold;font-style:italic">Bold point<\/span>/);
  assert.match(h, />1\.<\/span><span[^>]*>First</);
  assert.match(h, />2\.<\/span><span[^>]*>Second</);
  // The picture inlined once from the deck; the linked one is not fetched or drawn.
  assert.equal(h.split("data:image/png;base64,").length - 1, 1);
  assert.match(h, /<div class="p0" style="position:absolute;left:672px;top:192px;width:96px;height:96px;background-size:100% 100%">/);
  assert.doesNotMatch(h, /example\.invalid/);
  // The table: header row in the first accent, the merged cell spanning both columns.
  assert.match(h, /background:#aa0000"><div[^>]*><div[^>]*><span style="[^"]*color:#FFFFFF;font-weight:bold">Region</);
  assert.match(h, /<td colspan="2"[^>]*>.*Merged cell/);
  // The chart, where its frame sits.
  assert.match(h, /left:528px;top:336px;width:384px;height:288px"><svg /);
  assert.match(h, />Sales &amp; Costs</);
  assert.match(h, /fill="#112233"/);
  assert.doesNotMatch(h, /<script|<iframe|https?:\/\/(?!www\.w3\.org)/i, "no script, no frame, no URL but the SVG namespace");
});

test("a Mac deck with charts and no LibreOffice: the app's picture, Quick Look is not asked", async () => {
  const calls = [];
  const deps = { ...nothing, exists: (p) => p === QLMANAGE, run: async (c, a) => { calls.push(a); return { ok: false }; } };
  const r = await renderSlides(deck(), "darwin", deps);
  assert.equal(r.approximate, true);
  assert.match(r.html, /<svg /);
  assert.equal(calls.length, 0);
});

test("a Mac deck without charts still goes to Quick Look first", async () => {
  const parts = deckParts();
  delete parts["ppt/charts/chart1.xml"];
  const file = deck(storedZip(parts));
  const deps = {
    ...nothing, exists: (p) => p === QLMANAGE,
    run: async (_c, args) => {
      const dir = join(args[args.indexOf("-o") + 1], file.split("/").pop() + ".qlpreview");
      mkdirSync(dir);
      writeFileSync(join(dir, "Preview.html"), "<html><body>ql</body></html>");
      return { ok: true };
    },
  };
  const r = await renderSlides(file, "darwin", deps);
  assert.equal(r.html, "<html><body>ql</body></html>");
  assert.equal(r.approximate, undefined);
});

test("a deck that links outside its file gets the app's picture rather than text cards", async () => {
  const run = async () => assert.fail("no program may open a deck that links outside its file");
  const r = await slideOutcome(deck(), "win32", { ...nothing, exists: () => true, run });
  assert.equal(typeof r, "object");
  assert.equal(r.approximate, true);
});

test("a deck the app cannot read keeps its text cards", async () => {
  const parts = deckParts();
  delete parts["ppt/presentation.xml"];
  assert.equal(await renderSlides(deck(storedZip(parts)), "linux", nothing), null);
});

test("past the slide cap the page says how many it shows", () => {
  const parts = deckParts({
    "ppt/presentation.xml": deckParts()["ppt/presentation.xml"].replace("</p:sldIdLst>", '<p:sldId id="257" r:id="rId2"/></p:sldIdLst>'),
  });
  const page = renderDeckPage(openZip(storedZip(parts)), { slides: 1, htmlBytes: 1e7, imageBytes: 1e6, imagesTotalBytes: 1e6 });
  assert.equal(page.shown, 1);
  assert.equal(page.total, 2);
  const noPics = renderDeckPage(openZip(storedZip(deckParts())), { slides: 5, htmlBytes: 1e7, imageBytes: 10, imagesTotalBytes: 10 });
  assert.doesNotMatch(noPics.html, /data:image/, "a picture over its cap is left out");
});

test("the panel marks the app's picture approximate, with the cut when there is one", () => {
  const office = { type: "pptx", slides: [{ n: 1, title: "Hi", paras: [] }], renderable: true };
  const render = { ok: true, kind: "html", html: "<html></html>", width: 976, approximate: true };
  const html = fpOfficeHtml({ ok: true, kind: "office", name: "d.pptx", office: { ...office, render } });
  assert.match(html, /^<div class="fp-note">Approximate rendering: Atomic Agent drew these slides itself/);
  assert.match(html, /data-fp-slides="1"/);
  assert.doesNotMatch(html, /Showing|Charts are not drawn/);
  const cut = fpOfficeHtml({ ok: true, kind: "office", name: "d.pptx", office: { ...office, render: { ...render, shown: 3, total: 5 } } });
  assert.match(cut, /Showing 3 of 5 slides\./);
  assert.match(fpOfficeHtml({ ok: true, kind: "office", name: "d.pptx", office: { ...office, render } }, "source"), /class="fp-slide"/, "Show text still gives the cards");
});
