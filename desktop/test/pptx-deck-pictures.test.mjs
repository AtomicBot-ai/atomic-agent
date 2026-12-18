// ATO-2517, review round 1 (PR #2203): pictures in the app's own slide
// picture have a read budget of their own, so large ones cannot starve the
// slides' XML; their inlined CSS counts against the page's byte cap; one left
// out for its size is drawn as a marked box, and the panel says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { deckParts, PNG, storedZip } from "./pptx-fixture.mjs";

const require = createRequire(import.meta.url);
const { pureJsSlides } = require("../out/main/slide-render-js.js");
const { renderDeckPage } = require("../out/main/pptx-deck.js");
const { openZip } = require("../out/main/office-preview.js");
const { fpOfficeHtml } = require("../renderer/office-preview.js");

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MIB = 1024 * 1024;

/** A PNG by its first bytes, `size` bytes long. */
function bigPng(size) {
  const b = Buffer.alloc(size);
  PNG.copy(b);
  return b;
}

const pic = (id, rid) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="P${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/></p:blipFill>`
  + `<p:spPr><a:xfrm><a:off x="${id * 1000000}" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr></p:pic>`;
const textSlide = (text, filler = "") => `<p:sld ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
  + `<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3657600" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  + `</p:spTree></p:cSld>${filler}</p:sld>`;
const layoutRel = `<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`;

/** The fixture deck with two slides: three pictures of the given sizes on the first, `second` as the second slide's XML. */
function twoSlides(sizes, second) {
  const base = deckParts();
  return deckParts({
    "ppt/presentation.xml": base["ppt/presentation.xml"].replace("</p:sldIdLst>", '<p:sldId id="257" r:id="rId3"/></p:sldIdLst>'),
    "ppt/_rels/presentation.xml.rels": base["ppt/_rels/presentation.xml.rels"].replace("</Relationships>", `<Relationship Id="rId3" Type="${REL}/slide" Target="slides/slide2.xml"/></Relationships>`),
    "ppt/slides/slide1.xml": `<p:sld ${NS}><p:cSld><p:spTree>${sizes.map((_, k) => pic(k + 2, `rIdP${k}`)).join("")}</p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships>${layoutRel}${sizes.map((_, k) => `<Relationship Id="rIdP${k}" Type="${REL}/image" Target="../media/big${k}.png"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(sizes.map((n, k) => [`ppt/media/big${k}.png`, bigPng(n)])),
    "ppt/slides/slide2.xml": second,
    "ppt/slides/_rels/slide2.xml.rels": `<Relationships>${layoutRel}</Relationships>`,
  });
}

test("three ~8 MB pictures on slide 1 do not cost slide 2 its text; each is drawn as a marked box", () => {
  // Together the pictures fill what used to be the one shared read budget, and slide 2's part is bigger than what was left.
  const parts = twoSlides([8 * MIB, 8 * MIB, 8 * MIB - 400 * 1024], textSlide("Second", `<!-- ${"x".repeat(600_000)} -->`));
  const r = pureJsSlides(storedZip(parts));
  assert.equal(r.kind, "html");
  assert.match(r.html, /Second/);
  assert.match(r.html, /Image too large to show/, "a picture over the page's byte cap is a marked box, not nothing");
  assert.doesNotMatch(r.html, /data:image/);
  assert.equal(r.picturesDropped, 3);
  assert.deepEqual([r.shown, r.total], [2, 2]);
  assert.ok(r.html.length <= 8 * MIB);
});

test("a picture over its own cap is a marked box and counted; one within the caps is still inlined", () => {
  const capped = renderDeckPage(openZip(storedZip(deckParts())), { slides: 5, htmlBytes: 1e7, imageBytes: 10, imagesTotalBytes: 1e6 });
  assert.match(capped.html, /Image too large to show/);
  assert.equal(capped.picturesDropped, 1);
  const fine = renderDeckPage(openZip(storedZip(deckParts())), { slides: 5, htmlBytes: 1e7, imageBytes: 1e6, imagesTotalBytes: 1e6 });
  assert.match(fine.html, /data:image\/png;base64,/);
  assert.doesNotMatch(fine.html, /Image too large/);
  assert.equal(fine.picturesDropped, 0);
  const tight = renderDeckPage(openZip(storedZip(deckParts())), { slides: 5, htmlBytes: 20_000, imageBytes: 1e6, imagesTotalBytes: 1e6 });
  if (tight) assert.ok(tight.html.length <= 20_000 + 200, "the pictures' CSS counts against the page cap");
});

test("a slide whose part cannot be read is left out and counted, not drawn as an empty master", () => {
  const parts = twoSlides([PNG.length], "<p:sld><p:cSld></p:wrong></p:sld>");
  const r = pureJsSlides(storedZip(parts));
  assert.deepEqual([r.shown, r.total], [1, 2]);
});

test("the panel says how many pictures were too large, even when every slide is shown", () => {
  const office = { type: "pptx", slides: [{ n: 1, title: "Hi", paras: [] }], renderable: true };
  const render = { ok: true, kind: "html", html: "<html></html>", width: 976, approximate: true, shown: 2, total: 2, picturesDropped: 3 };
  const html = fpOfficeHtml({ ok: true, kind: "office", name: "d.pptx", office: { ...office, render } });
  assert.match(html, /Showing 2 of 2 slides, with 3 pictures too large to show\./);
  const one = fpOfficeHtml({ ok: true, kind: "office", name: "d.pptx", office: { ...office, render: { ...render, picturesDropped: 1 } } });
  assert.match(one, /with 1 picture too large to show\./);
});
