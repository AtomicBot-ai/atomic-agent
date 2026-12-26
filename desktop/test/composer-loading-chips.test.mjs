// ATO-4599: before the agent's config lands (LIVE_CONFIG null) the composer's
// route slot drew the selector's seeds, "Cloud · No provider · claude-opus-5",
// then switched to the real state. Until the config loads the slot is now a
// neutral loading row: no provider or model names, nothing to click.
// The renderer as text in a vm, the way llama-default-url.test.mjs reads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
function block(head) {
  const at = source.indexOf("\n" + head);
  if (at < 0) throw new Error("not found: " + head);
  return source.slice(at + 1, source.indexOf("\n}\n", at) + 2);
}
function constLine(name) {
  const m = source.match(new RegExp("^const " + name + " = [^\\n]*;", "m"));
  if (!m) throw new Error("not found: const " + name);
  return m[0];
}

// What the route chips print from the selector's seeds, before any config.
const SEEDED = '<button class="cchip modechip" data-sel-open="backend" data-id="cloud"><span class="cval">Cloud</span></button>'
  + '<button class="cchip providerchip" data-sel-open="provider" data-id=""><span class="cval">No provider</span></button>'
  + '<button class="cchip modelchip" data-sel-open="model" data-id="claude-opus-5"><span class="cval">claude-opus-5</span></button>';

function slot(config, backend = "cloud") {
  const c = vm.createContext({
    LIVE_CONFIG: config, OB: { open: false }, SWX: { want: null }, EXT: { url: null, model: null },
    selBackend: () => backend,
    routeChipsHtml: () => SEEDED,
    setupSlotHtml: () => '<button class="cchip setupchip" data-act="settings:llm:local">Set up a model</button>',
  });
  vm.runInContext([
    constLine("DEFAULT_LLAMA_URL"),
    constLine("LEGACY_LLAMA_URL"),
    block("function llamaUrlUntouched("),
    block("function composerNeedsSetup("),
    block("function routeSlotHtml("),
    block("function routeLoadingHtml("),
    "this.api = { routeSlotHtml };",
  ].join("\n"), c);
  return c.api.routeSlotHtml(backend);
}

test("the composer draws its route slot through routeSlotHtml", () => {
  assert.match(source, /\+ routeSlotHtml\(backend\)/);
  assert.doesNotMatch(source, /composerNeedsSetup\(\) \? setupSlotHtml\(\) : routeChipsHtml\(backend\)\)/);
});

test("before the config loads the slot names no provider or model and offers nothing to click", () => {
  const html = slot(null);
  assert.doesNotMatch(html, /No provider|claude-opus-5|Cloud/);
  assert.doesNotMatch(html, /<button|data-sel-open|data-act|data-id/);
  assert.match(html, /class="cchip loadchip/);
  assert.match(html, /aria-busy="true"/);
  // The same three slots as the ready row (where · provider · model), so the row does not jump.
  assert.equal(html.match(/class="cchip loadchip/g).length, 3);
});

test("once the config is in, the slot is what it was", () => {
  const cloud = { localModels: { mode: "external", url: "http://127.0.0.1:9931" }, llm: { provider: "openrouter" } };
  assert.equal(slot(cloud, "cloud"), SEEDED);
  // A fresh install on the agent's untouched default still gets "Set up a model".
  assert.match(slot(cloud, "custom"), /Set up a model/);
});
