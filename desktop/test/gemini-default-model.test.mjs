// ATO-2965: since 2026-12-01 Google answers gemini-2.5-flash with
// gemini-3.5-flash-lite, so the Gemini row's default names the model that
// answers, the same one the agent's GEMINI_DEFAULT_CHAT_MODEL names.
//
// renderer.js is read as text; KIND_ROWS runs in a vm. No deps, no build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../renderer/renderer.js', import.meta.url), 'utf8');
const start = source.indexOf('const KIND_ROWS = [');
assert.ok(start >= 0, 'KIND_ROWS is a top-level const in renderer.js');
const block = source.slice(start, source.indexOf('];', start) + 2);

test('the Gemini row defaults to gemini-3.5-flash-lite, not a retired 2.5 model', () => {
  const ctx = createContext({});
  runInContext(block + '\nthis.rows = KIND_ROWS;', ctx);
  const gemini = ctx.rows.find((row) => row.id === 'gemini');
  assert.ok(gemini, 'a Gemini row exists');
  assert.equal(gemini.defaultModel, 'gemini-3.5-flash-lite');
  assert.doesNotMatch(gemini.defaultModel, /^gemini-2\.5-/);
});
