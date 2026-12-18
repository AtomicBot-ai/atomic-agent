// Wave 11 run 1: index.html loads its renderer files as plain scripts, so
// they share one global scope. A top-level const, let or class whose name
// another script also declares throws "Identifier ... has already been
// declared" and that whole script never runs (project-tree.js PT vs
// renderer.js PT took the window down; settings-meetings.js MS vs
// model-sampling.js MS dropped the Sampling row). The vm tests load files
// one at a time and cannot see it, so this reads every script tag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = new URL("../renderer/", import.meta.url);
const html = readFileSync(new URL("index.html", dir), "utf8").replace(/<!--[\s\S]*?-->/g, "");
const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^https?:/.test(s));

test("index.html loads renderer scripts (the check below has something to read)", () => {
  assert.ok(scripts.includes("renderer.js"));
  assert.ok(scripts.length > 50);
});

test("no two renderer scripts declare the same top-level name with const, let or class", () => {
  const seen = new Map();
  const clashes = [];
  for (const file of scripts) {
    const src = readFileSync(new URL(file, dir), "utf8");
    for (const m of src.matchAll(/^(?:async\s+)?(const|let|class|function\*?|var)\s+([A-Za-z_$][\w$]*)/gm)) {
      const name = m[2];
      const lexical = m[1] === "const" || m[1] === "let" || m[1] === "class";
      const before = seen.get(name);
      if (before && before.file !== file && (lexical || before.lexical)) clashes.push(`${name}: ${before.file} and ${file}`);
      if (!before || lexical) seen.set(name, { file, lexical });
    }
  }
  assert.deepEqual(clashes, []);
});
