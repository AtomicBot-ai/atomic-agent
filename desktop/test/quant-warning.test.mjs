// ATO-4601: `models start` warns before loading a model whose quant type the
// engine runs wrong (Q2_0 before llama.cpp b11556 loads and answers with
// nonsense) or does not know. The window says it in its own words.
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { quantWarningIn } = require('../out/main/quant-warning.js');
const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// The agent's lines, as src/local-llm/catalog/quant-engine-gate.ts prints them.
const NEEDS = 'warning: Ternary Bonsai 27B is quantized as Q2_0, which needs an engine based on llama.cpp b11556 or newer; '
  + 'the installed engine is Atomic Core 0.24.14 · b10298-2.1.0. On an older engine it loads without an error and answers with nonsense. '
  + 'Update Atomic Agent (atomic-agent update), or pick another quantization of this model.\n';
const UNKNOWN = 'warning: Bonsai PQ2 uses a quantization type (file type 141) the installed engine (b10298-2.1.0) does not know, '
  + 'so it will likely fail to load. Update Atomic Agent (atomic-agent update), or pick another quantization of this model.\n';

test('a quant the engine runs wrong is named, with the way out the window offers', () => {
  const text = quantWarningIn('backend:        up to date\n' + NEEDS);
  assert.equal(text, 'Ternary Bonsai 27B is quantized as Q2_0, which this version of the local engine runs wrong: its replies may be nonsense. Update Atomic Agent, or pick another quantization.');
  assert.doesNotMatch(text, /atomic-agent update/);
});

test('a quant the engine does not know is named too', () => {
  assert.equal(quantWarningIn(UNKNOWN), 'Bonsai PQ2 uses a quantization this version of the local engine does not know, so it will likely fail to load. Update Atomic Agent, or pick another quantization.');
});

test('any other output says nothing', () => {
  assert.equal(quantWarningIn('note: backend update deferred, another session is using the current binary\n'), null);
  assert.equal(quantWarningIn(''), null);
  assert.equal(quantWarningIn(undefined), null);
  // The words only count at the start of a line the agent wrote as a warning.
  assert.equal(quantWarningIn('chat: started pid 1, healthy; is quantized as Q2_0, which needs an engine based on llama.cpp b11556 or newer'), null);
});

test('a very long model name is cut, the sentence stays one line', () => {
  const text = quantWarningIn(NEEDS.replace('Ternary Bonsai 27B', 'x'.repeat(200)));
  assert.ok(text.startsWith('x'.repeat(79) + '…'));
  assert.doesNotMatch(text, /\n/);
});

test('the start, main, the bridge and the window are wired', () => {
  assert.match(src('../main/agent-cli.ts'), /tellQuantWarning\(res\.stderr\)/);
  const main = src('../main/main.ts');
  assert.match(main, /onQuantWarning\(\(text\) =>/);
  assert.match(main, /send\("engine:quantWarning", engineQuantWarning\)/);
  assert.match(main, /ipcMain\.handle\("engine:quantWarning", \(\) => engineQuantWarning\)/);
  const preload = src('../preload/preload.ts');
  assert.ok(preload.includes('on("engine:quantWarning", cb)'));
  assert.ok(preload.includes('ipcRenderer.invoke("engine:quantWarning")'));
  const renderer = src('../renderer/renderer.js');
  assert.ok(renderer.includes('BR.onEngineQuantWarning(quantwApply)'));
  assert.match(renderer, /function quantwApply\(n\) \{[\s\S]{0,300}appSay\(n\.text, 'caution'\)/);
});
