// ATO-3919: a provider set up in the wizard while a turn runs is saved, the
// wizard closes as a success with a neutral line, and the switch runs once
// the turn ends, with a toast when it lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Q = require('../renderer/provider-switch-queue.js');
const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the line and the step rule', () => {
  assert.equal(Q.provQueuedLine('AI/ML API'), 'AI/ML API switches on when the current task finishes.');
  const pick = {id: 'aimlapi', model: 'gpt-x', seq: 4};
  assert.equal(Q.provQueueStep(null, null, false, 4), 'none');
  assert.equal(Q.provQueueStep(pick, {here: true}, false, 4), 'wait', 'a turn holds it');
  assert.equal(Q.provQueueStep(pick, null, true, 4), 'wait', 'a switch on its way holds it');
  assert.equal(Q.provQueueStep(pick, null, false, 5), 'drop', 'a newer switch was chosen meanwhile');
  assert.equal(Q.provQueueStep(pick, null, false, 4), 'run');
});

test('parked while a turn runs, run through swxRun when it ends, toast on landing', async () => {
  const toasts = [], runs = [];
  let turn = {here: true, title: ''};
  Object.assign(globalThis, {
    SWX: {seq: 7, pending: 0},
    restartStopsTurn: () => turn,
    toast: (t, s, kind) => toasts.push({t, s, kind}),
    render: () => {}, bswReport: () => {},
    SWXBR: {selectCloudModel: (id, model) => ({ok: true, providerId: id, model}), activateProvider: (id) => ({ok: true, providerId: id})},
    swxRun: async (label, want, run) => { runs.push(want); return run(); },
  });
  Q.PROV_QUEUE.pick = null;
  Q.provQueueSwitch({id: 'aimlapi', model: 'gpt-x', name: 'AI/ML API'});
  assert.deepEqual(toasts.shift(), {t: 'Saved', s: 'AI/ML API switches on when the current task finishes.', kind: undefined}, 'neutral, not red');
  await Q.provQueueFlush();
  assert.equal(runs.length, 0, 'nothing switches under the turn');
  turn = null;
  await Q.provQueueFlush();
  assert.deepEqual(runs, [{providerId: 'aimlapi', model: 'gpt-x'}]);
  assert.equal(toasts.shift().t, 'Switched to AI/ML API');
  assert.equal(Q.PROV_QUEUE.pick, null);

  Q.provQueueSwitch({id: 'aimlapi', model: '', name: 'AI/ML API'});
  toasts.length = 0;
  globalThis.SWX.seq++;   // the person picked another model meanwhile: swxExecute bumps both counters
  globalThis.SWX.routeSeq = (globalThis.SWX.routeSeq || 0) + 1;
  await Q.provQueueFlush();
  assert.equal(runs.length, 1, 'a newer choice wins');
  assert.equal(Q.PROV_QUEUE.pick, null);
  assert.equal(toasts.length, 1, 'the dropped switch is said, not silent');
  assert.equal(toasts[0].t, 'Not switched to AI/ML API');
});

test('review G5-2170-1: a coding-mode change mid-turn keeps the parked provider', async () => {
  const toasts = [], runs = [];
  let turn = {here: true, title: ''};
  Object.assign(globalThis, {
    SWX: {seq: 3, routeSeq: 2, pending: 0},
    restartStopsTurn: () => turn,
    toast: (t, s, kind) => toasts.push({t, s, kind}),
    render: () => {}, bswReport: () => {},
    SWXBR: {selectCloudModel: (id, model) => ({ok: true, providerId: id, model}), activateProvider: (id) => ({ok: true, providerId: id})},
    swxRun: async (label, want, run) => { runs.push(want); return run(); },
  });
  Q.PROV_QUEUE.pick = null;
  Q.provQueueSwitch({id: 'aimlapi', model: 'gpt-x', name: 'AI/ML API'});
  toasts.length = 0;
  globalThis.SWX.seq++;   // setCodingMode -> swxRun(..., {mode, route:false}): seq moves, routeSeq does not
  turn = null;
  await Q.provQueueFlush();
  assert.deepEqual(runs, [{providerId: 'aimlapi', model: 'gpt-x'}], 'the parked provider still switches on');
  assert.equal(toasts.shift().t, 'Switched to AI/ML API');
});

test('renderer: the wizard parks instead of refusing, render asks for the flush, index.html loads it first', () => {
  const r = src('../renderer/renderer.js');
  const act = r.slice(r.indexOf('async function wizActivate('), r.indexOf("bswReport(sel, model ? 'Selected chat model '"));
  assert.match(act, /if \(restartStopsTurn\(\)\) \{ wizParkActivate\(k, id, model\); return; \}/);
  assert.match(act, /if \(held && held\.elsewhere\) \{ WIZ\.phase = 'configure'; WIZ\.error = 'saved and verified, but not activated while a turn is running'; render\(\); \}\n\s+else parked = wizParkActivate\(k, id, model\);\n\s+\}\);\n\s+if \(parked\) return;/,
    'review G5-2170-2: parks only for a turn this window ends, a scheduled task that outlived the hold keeps the old message');
  const exec = r.slice(r.indexOf('async function swxExecute('), r.indexOf('async function swxExecute(') + 2000);
  assert.match(exec, /const seq = \+\+SWX\.seq;\n\s+if \(!\(want && want\.route === false\)\) SWX\.routeSeq = \(SWX\.routeSeq \|\| 0\) \+ 1;/, 'review G5-2170-1: only a route switch moves routeSeq');
  const park = r.slice(r.indexOf('function wizParkActivate('), r.indexOf('async function wizActivate('));
  assert.match(park, /if \(OB\.open \|\| typeof provQueueSwitch !== 'function'\)/, 'setup keeps its own rule');
  assert.match(park, /provQueueSwitch\(\{id, model, name: wizService\(k\)\}\)/);
  assert.ok(r.includes("if (typeof provQueueFlushSoon === 'function') provQueueFlushSoon();"), 'every paint can let it go');
  const html = src('../renderer/index.html');
  const at = html.indexOf('<script src="provider-switch-queue.js">');
  assert.ok(at > 0 && at < html.indexOf('<script src="renderer.js">'));
  assert.doesNotMatch(src('../renderer/provider-switch-queue.js'), /—/);
});
