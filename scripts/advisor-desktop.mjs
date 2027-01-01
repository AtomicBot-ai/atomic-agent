// Build-time adapter for the pinned portable desktop. Do not patch user profiles.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const seed = "38a5cd713565694acd40ce724b269af0b7650e822fa936877c4a3cab6b1d597a";

// Keep the scope narrow. Plain numeric paragraphs with products can otherwise
// become Markdown emphasis across factors, sometimes across different lines.
export function isArithmeticLine(raw) {
  // Protect numeric products in plain sentences too. Leave Markdown links,
  // code spans, rich math, HTML and deliberate emphasis to the regular lexer.
  if (raw.length > 8192 || !raw.includes("*") || !/\d/.test(raw)) return false;
  if (/[#_<>\[\]$\x60\\~!]|(?:https?:\/\/|www\.)/i.test(raw)) return false;
  for (const match of raw.matchAll(/\*/g)) {
    const i = match.index;
    const left = raw.slice(Math.max(0, i - 16), i);
    const right = raw.slice(i + 1, i + 17);
    if (!/(?:\d|\)|\bpi|π)[ \t]*$/i.test(left)) return false;
    if (!/^[ \t]*(?:\d|\(|pi\b|π)/i.test(right)) return false;
  }
  return true;
}

// Deliberately small arithmetic grammar for complete, labelled calculations.
// No eval, variable lookup, unit conversion or HTML from the source expression.
export function checkArithmetic(raw) {
  if (raw.length > 1024) return;
  const match = /^\s*(?:([A-Z]\d{1,3}|V|Volume|Area)\s*(?:[:=]\s*|\s+))?([0-9.,πPIpi+\-−*/×÷·^() \t=≈]+?)(?:\s*(mm[²³23]?|g|kg))?\s*$/i.exec(raw);
  if (!match) return;
  const [, label, body, unit] = match;
  const parts = body.split(/[=≈]/).map(s => s.trim());
  if (parts.length > 6 || (!label && parts.length < 2) ||
      !parts.some(p => /[+*\-−/×÷·^]/.test(p.slice(1)))) return;
  function value(source) {
    const s = source.replaceAll(",", ".").replaceAll("−", "-").replace(/[·×]/g, "*").replaceAll("÷", "/");
    const tokens = s.match(/pi|π|\d+(?:\.\d+)?|[()+*/^-]/gi) || [];
    if (!tokens.length || tokens.length > 128 || tokens.join("") !== s.replace(/[ \t]/g, "")) throw Error();
    let i = 0;
    function safe(x) {
      if (!Number.isFinite(x) || Math.abs(x) > 1e12 || (x !== 0 && Math.abs(x) < 1e-12)) throw Error();
      return x;
    }
    function factor() {
      const t = tokens[i++];
      if (t === "-") return -factor();
      if (t === "+") return factor();
      let v;
      if (t === "(") {
        v = sum();
        if (tokens[i++] !== ")") throw Error();
      } else if (/^(pi|π)$/i.test(t)) v = Math.PI;
      else v = safe(Number(t));
      if (tokens[i] === "^") {
        i++;
        const exponent = factor();
        if (!Number.isInteger(exponent) || Math.abs(exponent) > 12 || (!v && !exponent)) throw Error();
        v = safe(v ** exponent);
      }
      return v;
    }
    function product() {
      let v = factor();
      while (tokens[i] === "*" || tokens[i] === "/") {
        const op = tokens[i++];
        const rhs = factor();
        v = safe(op === "*" ? v * rhs : v / rhs);
      }
      return v;
    }
    function sum() {
      let v = product();
      while (tokens[i] === "+" || tokens[i] === "-") {
        const op = tokens[i++];
        const rhs = product();
        v = safe(op === "+" ? v + rhs : v - rhs);
      }
      return v;
    }
    const result = sum();
    if (i !== tokens.length) throw Error();
    return result;
  }
  try {
    const values = parts.map(value);
    const ref = values[0];
    const mismatch = values.some((v,i) => {
      const rounded = /^[+-]?\d+[.,](\d+)$/.exec(parts[i]);
      const tolerance = rounded ? 0.5 * (10 ** -rounded[1].length) : 0;
      return Math.abs(v-ref) > tolerance + 16 * Number.EPSILON * Math.max(1,Math.abs(ref),Math.abs(v));
    });
    const text = mismatch ? "Uguaglianza errata" : values.length > 1 ? "Uguaglianza verificata" : "Ricalcolo";
    return text + (label ? " " + label : "") + " · " + Number(ref.toPrecision(12)).toString().replace(".", ",") + (unit ? " "+unit : "");
  } catch {
    return;
  }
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
    src.slice(0, offset) + isArithmeticLine.toString() + "\n" + checkArithmetic.toString() + "\n" + src.slice(offset, pos) +
    "  if (lines.length && lines.length <= 64 && raw.length <= 16384) {\n" +
    "    const notes = lines.map(checkArithmetic);\n" +
    "    if (notes.some(Boolean) && lines.every((l,i) => notes[i] || isArithmeticLine(l))) {\n" +
    "      return mdrEsc(raw) + notes.filter(Boolean).map(s => '\\n<strong>' + mdrEsc(s) + '</strong>').join('');\n" +
    "    }\n" +
    "  }\n" +
    "  if (lines.length && lines.every(isArithmeticLine)) return mdrEsc(raw);\n" +
    src.slice(pos)
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(desktopMarkdown(readFileSync(0)));
}
