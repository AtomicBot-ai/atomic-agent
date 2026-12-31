import { strict as check } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { desktopMarkdown, isArithmeticLine, checkArithmetic } from "./advisor-desktop.mjs";

const root = process.argv[2];
const original = readFileSync(join(root, "md-render.js"));
const patched = desktopMarkdown(original);
check.throws(() => desktopMarkdown(Buffer.from("other")));
function renderer(source) {
  const context = {};
  runInNewContext(readFileSync(join(root, "vendor/marked.js"), "utf8"), context);
  runInNewContext(source, context);
  return (s) => context.mdRender(s).html;
}
const old = renderer(String(original));
const render = renderer(patched);
const rows = [
  "N1 pi*((54/2)*(54/2)-(22/2)*(22/2))*14",
  "N2 110*68*12-60*34*5-2*pi*(8/2)*(8/2)*12",
  "N3 96*48*10-2*pi*(8/2)*(8/2)*10+12*48*50-pi*(14/2)*(14/2)*12",
  "V=12*3*4",
  "La quota è 5*10*2 mm",
  "N4 8*8*12*pi = 768*pi mm3 — cilindro pieno (raggio 8 mm)",
  "Riscontro dei fori (Ø8: 2*16*pi*10 = 320*pi) e scarto 320*(pi-1).",
  "pi * (14/2) * (14/2) * 12",
];
check.match(old(rows.join("\n")), /<em>/);
for (const row of rows) {
  check.ok(isArithmeticLine(row));
  check.equal(render(row).split("\n<strong>")[0], row);
}
check.equal(render(rows.join("\r\n")).split("\n<strong>")[0],rows.join("\n"));
for (const [source, message] of [
  ["N3 96*48*10-2*(8/2)*(8/2)*10+12*48*50-(14/2)*(14/2)*12*pi = 72027,434 mm3", "Uguaglianza errata N3"],
  ["N3 74880-908*pi = 72027,434 mm3", "Uguaglianza verificata N3"],
  ["N3 74880-908*pi", "Ricalcolo N3"],
  ["V = 3*4*5 = 60 mm³", "Uguaglianza verificata V"],
  ["6/2+3 = 6", "Uguaglianza verificata"],
  ["V = π*3^2*10 ≈ 282.74 mm³", "Uguaglianza verificata"],
  ["-2^2 = -4", "Uguaglianza verificata"],
  ["V=2×3−4 = 2 = 9", "Uguaglianza errata"],
  ["V=0.1+0.2=0.3", "Uguaglianza verificata"],
]) {
  check.ok(checkArithmetic(source)?.startsWith(message),source);
  check.ok(render(source).includes("<strong>" + message),source);
}
for (const s of ["1/0=9","V = alert(4)","V=0^0","V=8**2","V=2^999","V=1 2*4","N1 2*","2*2=4<script>","5*5=25 kg/mm","V=1+"+"1+".repeat(200)+"2","V=1e2*4","V="+ "(".repeat(600)+"3*4"+")".repeat(600),"1=2","V=2*()"]) check.equal(checkArithmetic(s),undefined,s);
check.equal(render("⟦a⟧\n⟦b⟧"),old("⟦a⟧\n⟦b⟧"));
const guards = [
  "**Testo** e *corsivo*", "3 *pezzi* da 12", "La quota è *alta*",
  "N1 3*4*5 <script>alert(1)</script>", "[link](https://example.org)",
  "`4*8*3`", "\x60\x60\x60py\nx=1*2*3\n\x60\x60\x60", "- prova\n- elenco", "*3*4*5*", "Misto 5*6 con *corsivo*", "2*3 [x](https://a.com)", "**23**",
];
for (const row of guards) check.equal(render(row),old(row));
console.log(JSON.stringify({equations:9,rejected:14,arithmetic:rows.length, multiline:true, guards:guards.length, wrongSeedRejected:true}));