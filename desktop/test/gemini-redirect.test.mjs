// ATO-4600: since 2026-12-01 Google answers gemini-2.5-flash with
// gemini-3.5-flash-lite (and 2.5 Pro with 3.8 Flash; Argon with Carbon from
// 2026-12-15). Settings › Models says so on the saved model's row, and the
// table matches the agent's (gemini-redirected-models.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const G = require('../renderer/gemini-redirect.js');

const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const dec7 = new Date('2026-12-07T12:00:00Z');

test('a redirected model names the model that answers and what to pick', () => {
  assert.equal(G.geminiRedirectHint('gemini-2.5-flash', dec7),
    'Google answers gemini-2.5-flash with gemini-3.5-flash-lite since 2026-12-01; pick gemini-3.5-flash-lite to name it');
  assert.match(G.geminiRedirectHint('models/Gemini-2.5-Pro', dec7), /with gemini-3\.8-flash since 2026-12-01/);
});

test('models Google does not redirect, and redirects not yet in effect, say nothing', () => {
  for (const id of ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-4-carbon', '', null]) {
    assert.equal(G.geminiRedirectHint(id, dec7), null);
  }
  assert.equal(G.geminiRedirectHint('gemini-4-argon', dec7), null);
  assert.match(G.geminiRedirectHint('gemini-4-argon', new Date('2026-12-15T00:00:00Z')), /gemini-4-carbon/);
  assert.equal(G.geminiRedirectHint('gemini-2.5-flash', new Date('2026-11-30T23:00:00Z')), null);
});

// The agent's copy reaches this branch when main is merged in (core first, ATO-4600 main PR).
const CORE = new URL('../../src/llm/provider/gemini/gemini-redirected-models.ts', import.meta.url);
test('the table is the agent\'s table', { skip: existsSync(CORE) ? false : 'agent table not merged into this branch yet' }, () => {
  const core = readFileSync(CORE, 'utf8');
  for (const [from, r] of Object.entries(G.GEMINI_REDIRECTS)) {
    assert.ok(core.includes(`"${from}": { to: "${r.to}", since: "${r.since}" }`), from);
  }
});

test('the Gemini row in Settings › Models carries the hint, and the script loads before renderer.js', () => {
  const r = src('../renderer/renderer.js');
  const row = r.slice(r.indexOf('function llmChatRow('), r.indexOf('function llmEmbRow('));
  assert.match(row, /p\.kind === 'gemini' && geminiRedirectHint\(modelId\) \? ' · ' \+ geminiRedirectHint\(modelId\) : ''/);
  assert.match(src('../renderer/index.html'), /<script src="gemini-redirect\.js"><\/script>[\s\S]*<script src="renderer\.js"><\/script>/);
});
