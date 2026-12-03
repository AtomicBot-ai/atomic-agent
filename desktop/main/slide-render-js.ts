/**
 * ATO-2517: the pure-JS slide picture (pptx-deck.ts) as slide-render.ts's
 * answer: the deck's bytes in, an "html" SlideRender out, marked
 * `approximate` so the panel says it was drawn by the app and not by an
 * office program, with `shown`/`total` when the deck was cut at a cap. Its
 * own reader of the archive, so its read budget is not the one deckFacts
 * already spent. Never throws: a deck it cannot read gives null.
 */

import { OFFICE_LIMITS, openZip } from "./office-preview.js";
import { renderDeckPage } from "./pptx-deck.js";
import { SLIDES_HTML_MAX_BYTES, SLIDES_IMAGE_MAX_BYTES, SLIDES_IMAGES_TOTAL_MAX_BYTES, type SlideRender } from "./slide-render-plan.js";

export function pureJsSlides(bytes: Buffer | null): SlideRender | null {
  if (!bytes) return null;
  try {
    const zip = openZip(bytes);
    if (!zip) return null;
    const page = renderDeckPage(zip, {
      slides: OFFICE_LIMITS.slides,
      htmlBytes: SLIDES_HTML_MAX_BYTES,
      imageBytes: SLIDES_IMAGE_MAX_BYTES,
      imagesTotalBytes: SLIDES_IMAGES_TOTAL_MAX_BYTES,
    });
    if (!page) return null;
    const cut = page.shown < page.total ? { shown: page.shown, total: page.total } : {};
    return { kind: "html", html: page.html, width: page.width, approximate: true, ...cut };
  } catch {
    return null;
  }
}
