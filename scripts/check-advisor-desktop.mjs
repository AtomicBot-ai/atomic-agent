import { strict as check } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { desktopMarkdown, isArithmeticLine } from "./advisor-desktop.mjs";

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
  check.equal(render(row), row);
}
check.equal(render(rows.join("\r\n")),rows.join("\n"));
const guards = [
  "**Testo** e *corsivo*", "3 *pezzi* da 12", "La quota è *alta*",
  "N1 3*4*5 <script>alert(1)</script>", "[link](https://example.org)",
  "`4*8*3`", "\x60\x60\x60py\nx=1*2*3\n\x60\x60\x60", "- prova\n- elenco", "*3*4*5*", "Misto 5*6 con *corsivo*", "2*3 [x](https://a.com)", "**23**",
];
for (const row of guards) check.equal(render(row),old(row));
console.log(JSON.stringify({arithmetic:rows.length, multiline:true, guards:guards.length, wrongSeedRejected:true}));