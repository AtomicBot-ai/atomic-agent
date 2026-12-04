/**
 * ATO-2517: a text body (pptx-text.ts) as positioned HTML for the pure-JS
 * slide picture: one block per paragraph, one span per run, every string
 * escaped. Sizes are in CSS pixels at the picture's scale (`s` pixels per
 * EMU; a point is 12,700 EMU). Units are always written out: the page is
 * shown in quirks mode, like Quick Look's (office-preview.js's ofSlidesDoc).
 */

import type { Para, TextBody } from "./pptx-text.js";

export const EMU_PER_PT = 12700;

export function htmlEsc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c] as string);
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/** A CSS font-family list for a deck's font name (already checked against pptx-color.ts's FONT_NAME). */
export function fontStack(face: string): string {
  return face ? `'${face}', Calibri, Arial, sans-serif` : "Calibri, Arial, sans-serif";
}

function paraHtml(p: Para, s: number, dflt: string): string {
  const size = p.size * EMU_PER_PT * s;
  const runs = p.runs.map((r) => {
    if (r.br) return "<br>";
    const deco = [r.underline ? "underline" : "", r.strike ? "line-through" : ""].filter(Boolean).join(" ");
    const st = `font-size:${px(r.size * EMU_PER_PT * s)};font-family:${fontStack(r.font)};color:${r.color ?? dflt}`
      + (r.bold ? ";font-weight:bold" : "") + (r.italic ? ";font-style:italic" : "") + (deco ? `;text-decoration:${deco}` : "");
    return `<span style="${st}">${htmlEsc(r.text)}</span>`;
  }).join("");
  const first = p.runs.find((r) => !r.br);
  const lead = first ? first.size * EMU_PER_PT * s : size;
  let style = `margin:0;text-align:${p.align};font-size:${px(lead)};line-height:1.2`;
  let bullet = "";
  if (p.bullet) {
    const hang = lead * 1.1;
    const left = Math.max(p.marL * s, hang + p.level * lead * 1.4);
    style += `;padding-left:${px(left)};text-indent:${px(-hang)}`;
    const color = first?.color ?? dflt;
    bullet = `<span style="display:inline-block;width:${px(hang)};text-indent:0;color:${color};font-family:${fontStack(first?.font ?? "")}">${htmlEsc(p.bullet)}</span>`;
  } else if (p.marL > 0) {
    style += `;padding-left:${px(p.marL * s)}`;
  }
  return `<div style="${style}">${bullet}${runs || "&nbsp;"}</div>`;
}

/** The text body filling a box `w` × `h` pixels: insets, vertical anchor, wrapping. `dflt`: the text colour when a run names none. */
export function textBodyHtml(tb: TextBody, s: number, dflt: string): string {
  const [l, t, r, b] = tb.insets.map((v) => v * s);
  const justify = tb.anchor === "middle" ? "center" : tb.anchor === "bottom" ? "flex-end" : "flex-start";
  const box = `position:absolute;left:0px;top:0px;right:0px;bottom:0px;padding:${px(t)} ${px(r)} ${px(b)} ${px(l)};`
    + `display:flex;flex-direction:column;justify-content:${justify};overflow:visible;`
    + `white-space:${tb.wrap ? "pre-wrap" : "pre"};word-wrap:break-word;box-sizing:border-box`;
  return `<div style="${box}">${tb.paras.map((p) => paraHtml(p, s, dflt)).join("")}</div>`;
}
