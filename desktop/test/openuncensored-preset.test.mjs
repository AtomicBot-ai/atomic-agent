// ATO-4576: OpenUncensored is a row in Add provider, matching the agent's
// preset (src/llm/provider/presets/provider-presets.ts): its root, its own key
// variable, Bearer auth and the two attribution headers the service asks for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../renderer/renderer.js", import.meta.url), "utf8");
/** Evaluates the literal that follows `start` (which ends with its opening bracket) up to `end`. */
function literal(start, end) {
  const at = source.indexOf(start);
  if (at < 0) throw new Error("missing " + start);
  const from = at + start.length - 1;
  return vm.runInNewContext("(" + source.slice(from, source.indexOf(end, from) + end.length) + ")");
}

test("OpenUncensored is a preset with the agent's endpoint, key variable and headers", () => {
  const preset = literal("\nconst PRESETS = [", "\n]").find((p) => p.id === "openuncensored");
  assert.ok(preset, "no openuncensored preset");
  assert.equal(preset.label, "OpenUncensored");
  assert.equal(preset.kind, "openai-compatible");
  assert.equal(preset.baseUrl, "https://api.openuncensored.com");
  assert.equal(preset.env, "OPENUNCENSORED_API_KEY");
  assert.equal(preset.apiKeyHeader, undefined);
  assert.equal(preset.local, undefined);
  assert.deepEqual({ ...preset.headers }, { "X-Title": "Atomic Agent", "HTTP-Referer": "https://atomicagent.io" });
});

test("OpenUncensored has a key page and setup words", () => {
  const pages = literal("\nconst OB_KEY_PAGES = {", "}");
  assert.equal(pages.openuncensored, "https://openuncensored.com/credits");
  const words = literal("\nconst WIZ_KIND_WORDS = {", "\n}");
  assert.equal(words.openuncensored[0], "OpenUncensored");
});
