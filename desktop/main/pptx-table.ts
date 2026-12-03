/**
 * ATO-2517: a slide's table (`a:tbl` in a graphic frame) as a simple HTML
 * grid for the pure-JS slide picture: column widths and row heights from the
 * deck, merged cells, each cell's own fill and text. A table that names a
 * table style draws the look of PowerPoint's default one (Medium Style 2,
 * the theme's first accent): a filled header row when `firstRow` is set,
 * banded rows when `bandRow` is, thin white rules. The style part itself is
 * not read; the panel's note says the picture is approximate.
 */

import { colorOf, cssColor, fillOf, type Palette } from "./pptx-color.js";
import { parseTextBody, type LevelStyle } from "./pptx-text.js";
import { textBodyHtml } from "./pptx-text-html.js";
import { flag, kid, kids, num, type XEl } from "./pptx-xml.js";

export const TABLE_MAX_CELLS = 2500;

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

function accent(pal: Palette, tint: number | null): string {
  const el: XEl = { name: "schemeClr", attrs: { val: "accent1" }, kids: [], text: "" };
  if (tint !== null) el.kids.push({ name: "tint", attrs: { val: String(tint) }, kids: [], text: "" });
  return colorOf(el, pal)?.hex ?? "#4472C4";
}

/** The table filling a box `w` × `h` pixels at `s` pixels per EMU. `other` is the master's other-text style. */
export function tableHtml(tbl: XEl, s: number, pal: Palette, other: LevelStyle[]): string {
  const tblPr = kid(tbl, "tblPr");
  const styled = kid(tblPr, "tableStyleId") !== undefined;
  const header = flag(tblPr, "firstRow"), banded = flag(tblPr, "bandRow");
  const cols = kids(kid(tbl, "tblGrid"), "gridCol").map((c) => Math.max(0, num(c, "w", 0)) * s);
  const rows = kids(tbl, "tr");
  const ink = "#" + (pal.scheme[pal.map.tx1] ?? "000000");
  let cells = 0;
  let body = "";
  rows.forEach((tr, ri) => {
    if (cells >= TABLE_MAX_CELLS) return;
    const isHead = styled && header && ri === 0;
    const band = styled && banded && !isHead && (ri - (header ? 1 : 0)) % 2 === 0;
    let row = `<tr style="height:${px(num(tr, "h", 0) * s)}">`;
    for (const tc of kids(tr, "tc")) {
      if (++cells > TABLE_MAX_CELLS) break;
      if (flag(tc, "hMerge") || flag(tc, "vMerge")) continue;
      const tcPr = kid(tc, "tcPr");
      const own = fillOf(tcPr, pal);
      const bg = own && own.kind === "color" ? cssColor(own.rgb) : own?.kind === "none" ? "" : isHead ? accent(pal, null) : band ? accent(pal, 20000) : styled ? accent(pal, 8000) : "";
      const textColor = isHead ? "#FFFFFF" : ink;
      const headStyle: LevelStyle[] = isHead ? Array.from({ length: 9 }, () => ({ bold: true, color: "#FFFFFF" })) : [];
      const tb = parseTextBody(kid(tc, "txBody"), pal, [headStyle, other], [kid(kid(tc, "txBody"), "bodyPr"), tcPr], pal.minorFont);
      const span = Math.max(1, num(tc, "gridSpan", 1)), rspan = Math.max(1, num(tc, "rowSpan", 1));
      const attrs = (span > 1 ? ` colspan="${span}"` : "") + (rspan > 1 ? ` rowspan="${rspan}"` : "");
      const style = `position:relative;padding:0px;vertical-align:top;border:${px(Math.max(1, 12700 * s))} solid ${styled ? "#FFFFFF" : ink}`
        + (bg ? `;background:${bg}` : "");
      row += `<td${attrs} style="${style}">${tb ? textBodyHtml(tb, s, textColor) : ""}</td>`;
    }
    body += row + "</tr>";
  });
  const colgroup = cols.length ? "<colgroup>" + cols.map((w) => `<col style="width:${px(w)}">`).join("") + "</colgroup>" : "";
  return `<table style="border-collapse:collapse;table-layout:fixed;width:100%;height:100%">${colgroup}<tbody>${body}</tbody></table>`;
}
