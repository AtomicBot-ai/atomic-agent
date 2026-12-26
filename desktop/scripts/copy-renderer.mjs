import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, "..", "renderer");
const to = join(here, "..", "out", "renderer");
mkdirSync(to, { recursive: true });
cpSync(from, to, { recursive: true });
console.log(`renderer → ${to}`);
// Forgeworks repetition guard: plain CommonJS that tsc does not emit; main.js requires it beside itself.
const guardTo = join(here, "..", "out", "main");
mkdirSync(guardTo, { recursive: true });
cpSync(join(here, "..", "main", "guard.cjs"), join(guardTo, "guard.cjs"));
