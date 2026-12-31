// Build-time adapter for the pinned portable desktop. Do not patch user profiles.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const seed = "38a5cd713565694acd40ce724b269af0b7650e822fa936877c4a3cab6b1d597a";

// Keep the scope narrow. Plain numeric paragraphs with products can otherwise
// become Markdown emphasis across factors, sometimes across different lines.
export function isArithmeticLine(raw) {
  const expr = raw.trim().replace(/^(?![pP][iI]\b)[A-Za-z][\w.-]{0,31}(?:\s*[:=]\s*|\s+)/, "");
  return (
    expr.length <= 8192 &&
    /[0-9]/.test(expr) &&
    /(?:\d|\)|pi|π)\s*\*\s*(?:\d|\(|pi|π)/i.test(expr) &&
    /^(?:pi|[π0-9.,()+*/^ \t-])+$/i.test(expr) &&
    !/(?:^\*|\*$|\*\*)/.test(expr)
  );
}

export function desktopMarkdown(bytes) {
  if (createHash("sha256").update(bytes).digest("hex") !== seed) {
    throw new Error("Unsupported desktop Markdown asset");
  }
  const src = bytes.toString("utf8");
  const marker = "function mdrParagraph(t, ctx, depth) {";
  const offset = src.indexOf(marker);
  const pos = src.indexOf("  const toks =", offset);
  if (offset < 0 || pos < 0 || pos - offset > 300) throw new Error("Unexpected paragraph renderer");
  return (
    src.slice(0, offset) + isArithmeticLine.toString() + "\n" + src.slice(offset, pos) +
    "  if (lines.length && lines.every(isArithmeticLine)) return mdrEsc(raw);\n" +
    src.slice(pos)
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(desktopMarkdown(readFileSync(0)));
}
