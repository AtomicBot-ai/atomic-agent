/**
 * ATO-2517: a .pptx deck drawn by the app itself, in pure JS, when no
 * program on the machine can (Linux or Windows without LibreOffice or
 * PowerPoint), and on a Mac for a deck with charts, which Quick Look leaves
 * out (slide-render.ts decides). The precedent is PPTXjs and the slide
 * previews web mail shows for an attachment: the slides rebuilt from the
 * deck's XML as positioned HTML and SVG.
 *
 * Per slide: the size from `ppt/presentation.xml`, the background (slide,
 * then layout, then master), the master's and layout's own shapes unless the
 * slide hides them, then the slide's shapes, pictures, tables and charts
 * (pptx-shapes.ts, pptx-slide-html.ts). The page is one HTML document shown
 * in the preview's sandboxed frame (no script, no network: its CSP allows
 * only inline styles and `data:` images); pictures are inlined once each as
 * `data:` URLs, PNG, JPEG, GIF or WebP by their bytes, within the same caps
 * as Quick Look's. It is approximate, and the panel says so.
 */

import { sniffImageMime } from "./image-data-url.js";
import { colorIn, fillOf, parseTheme, type Fill, type Palette } from "./pptx-color.js";
import { parseChart } from "./pptx-chart-parse.js";
import { chartSvg } from "./pptx-chart-svg.js";
import { DeckParts, type DeckZip } from "./pptx-parts.js";
import { parseShapes, placeholderIndex, type Ph, type PhInfo, type ShapeCtx } from "./pptx-shapes.js";
import { backgroundCss, elementsHtml, type SlideAssets } from "./pptx-slide-html.js";
import { levelStyles } from "./pptx-text.js";
import { kid, kids, num, path, type XEl } from "./pptx-xml.js";

/** The CSS width each slide is drawn at; the panel zooms the page to fit (file-preview.js's fpSlidesZoom). */
export const DECK_SLIDE_WIDTH = 960;
const PAGE_PAD = 8;
export const DECK_DEFAULT_SIZE = { cx: 12192000, cy: 6858000 };   // 16:9, PowerPoint's default
export type DeckLimits = { slides: number; htmlBytes: number; imageBytes: number; imagesTotalBytes: number };
export type DeckPage = { html: string; width: number; shown: number; total: number };

/** The pictures of the page, one CSS class each, inlined once and within the caps. */
class Pictures {
  private byPart = new Map<string, string | null>();
  private css: string[] = [];
  private spent = 0;
  constructor(private parts: DeckParts, private limits: DeckLimits) {}

  classFor(name: string | null): string | null {
    if (!name) return null;
    if (this.byPart.has(name)) return this.byPart.get(name) ?? null;
    let cls: string | null = null;
    const bytes = this.parts.zip.bytes(name);
    const mime = bytes ? sniffImageMime(bytes.subarray(0, 16)) : null;   // never SVG, EMF or anything that is not a picture by its bytes
    if (bytes && mime && bytes.length <= this.limits.imageBytes && this.spent + bytes.length <= this.limits.imagesTotalBytes) {
      this.spent += bytes.length;
      cls = `p${this.css.length}`;
      this.css.push(`.${cls}{background-image:url(data:${mime};base64,${bytes.toString("base64")});background-repeat:no-repeat}`);
    }
    this.byPart.set(name, cls);
    return cls;
  }

  style(): string { return this.css.join(""); }
}

function background(parts: DeckParts, chain: [string, XEl | null][], pal: Palette, pics: Pictures): { style: string; cls: string } {
  for (const [name, root] of chain) {
    const bg = path(root, "cSld", "bg");
    if (!bg) continue;
    const bgPr = kid(bg, "bgPr");
    let fill: Fill | null = bgPr ? fillOf(bgPr, pal) : null;
    if (!fill) { const c = colorIn(kid(bg, "bgRef"), pal); if (c) fill = { kind: "color", rgb: c }; }
    if (fill) return backgroundCss(fill, (rid) => pics.classFor(parts.target(name, rid)));
  }
  return backgroundCss(null, () => null);
}

function withOverride(pal: Palette, slide: XEl | null): Palette {
  const o = path(slide, "clrMapOvr", "overrideClrMapping");
  if (!o) return pal;
  const map = { ...pal.map };
  for (const k of Object.keys(map)) if (o.attrs[k] && pal.scheme[o.attrs[k]]) map[k] = o.attrs[k];
  return { ...pal, map };
}

const showsMaster = (root: XEl | null) => !root || root.attrs.showMasterSp !== "0";

/** One slide as a positioned box `w` × `h` pixels. */
function slideBox(parts: DeckParts, name: string, w: number, h: number, s: number, pics: Pictures): string {
  const slide = parts.part(name);
  const layoutName = parts.byType(name, "slideLayout");
  const masterName = parts.byType(layoutName, "slideMaster");
  const layout = parts.part(layoutName), master = parts.part(masterName);
  const theme = parts.part(parts.byType(masterName, "theme"));
  const pal = withOverride(parseTheme(theme, kid(master, "clrMap")), slide);
  const tx = kid(master, "txStyles");
  const txStyles = { title: levelStyles(kid(tx, "titleStyle"), pal), body: levelStyles(kid(tx, "bodyStyle"), pal), other: levelStyles(kid(tx, "otherStyle"), pal) };
  const lIdx = placeholderIndex(path(layout, "cSld", "spTree"), pal), mIdx = placeholderIndex(path(master, "cSld", "spTree"), pal);
  const placeholder = (ph: Ph): PhInfo[] => {
    const type = ph.type === "obj" || ph.type === "subTitle" ? "body" : ph.type === "ctrTitle" ? "title" : ph.type;
    const fromLayout = (ph.idx && lIdx.byIdx.get(ph.idx)) || lIdx.byType.get(ph.type) || lIdx.byType.get(type);
    const fromMaster = mIdx.byType.get(type) ?? mIdx.byType.get(ph.type);
    return [fromLayout, fromMaster].filter((x): x is PhInfo => !!x);
  };
  const ctx: ShapeCtx = { pal, placeholder, txStyles };
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((a) => "#" + (pal.scheme[a] ?? "595959"));
  const assetsFor = (part: string): SlideAssets => ({
    image: (rid) => pics.classFor(parts.target(part, rid)),
    chart: (rid, cw, ch) => {
      const model = parseChart(parts.part(parts.target(part, rid)), pal);
      return model ? chartSvg(model, cw, ch, accents) : null;
    },
  });
  let inner = "";
  if (showsMaster(slide) && showsMaster(layout)) {
    if (masterName) inner += elementsHtml(parseShapes(path(master, "cSld", "spTree"), ctx, true), s, pal, txStyles.other, assetsFor(masterName));
  }
  if (showsMaster(slide) && layoutName) inner += elementsHtml(parseShapes(path(layout, "cSld", "spTree"), ctx, true), s, pal, txStyles.other, assetsFor(layoutName));
  inner += elementsHtml(parseShapes(path(slide, "cSld", "spTree"), ctx), s, pal, txStyles.other, assetsFor(name));
  const bg = background(parts, [[name, slide], [layoutName ?? "", layout], [masterName ?? "", master]], pal, pics);
  return `<div class="s${bg.cls ? " " + bg.cls : ""}" style="width:${w}px;height:${h}px;${bg.style}">${inner}</div>`;
}

/**
 * The deck in `zip` as one HTML page of its slides, or null when it has no
 * presentation part or no slide this can find. Stops adding slides past the
 * slide cap or the page's byte cap (`shown` < `total` says so).
 */
export function renderDeckPage(zip: DeckZip, limits: DeckLimits): DeckPage | null {
  const parts = new DeckParts(zip);
  const pres = parts.part("ppt/presentation.xml");
  if (!pres) return null;
  const sz = kid(pres, "sldSz");
  const cx = num(sz, "cx", DECK_DEFAULT_SIZE.cx), cy = num(sz, "cy", DECK_DEFAULT_SIZE.cy);
  if (!(cx > 0 && cy > 0)) return null;
  const s = DECK_SLIDE_WIDTH / cx;
  const h = Math.round(cy * s);
  const slides = kids(kid(pres, "sldIdLst"), "sldId")
    .map((el) => parts.target("ppt/presentation.xml", el.attrs.id))
    .filter((n): n is string => !!n && zip.entries.has(n));
  if (!slides.length) return null;
  const pics = new Pictures(parts, limits);
  let body = "";
  let shown = 0;
  for (const name of slides.slice(0, limits.slides)) {
    let box: string;
    try { box = slideBox(parts, name, DECK_SLIDE_WIDTH, h, s, pics); } catch { box = `<div class="s" style="width:${DECK_SLIDE_WIDTH}px;height:${h}px;background:#FFFFFF"></div>`; }
    if (body.length + box.length > limits.htmlBytes) break;
    body += box;
    shown++;
  }
  if (!shown) return null;
  const css = `body{margin:0px;padding:${PAGE_PAD}px}.s{position:relative;overflow:hidden;margin:0px 0px 12px 0px;box-sizing:border-box}` + pics.style();
  return { html: `<html><head><style>${css}</style></head><body>${body}</body></html>`, width: DECK_SLIDE_WIDTH + PAGE_PAD * 2, shown, total: slides.length };
}
