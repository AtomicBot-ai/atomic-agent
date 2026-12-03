import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../out/main/close-while-working.js');

const off = { keepRunning: false };
const on = { keepRunning: true };
const flush = () => new Promise((r) => setImmediate(r));

/* ATO-1699: closing the last window while work runs waits for it instead of cutting it off. */
test('closing the last window: stays, or quits once the work is done', () => {
  const a = (platform, prefs, keepRunningTray) => C.lastWindowAction({ platform, prefs, keepRunningTray });
  assert.equal(a('darwin', off, false), 'stay');
  assert.equal(a('win32', on, true), 'stay');
  assert.equal(a('win32', off, false), 'quit-when-done');
  assert.equal(a('linux', off, false), 'quit-when-done');
  // Keep Running on but its icon never appeared: not a place to stay, as before
  assert.equal(a('linux', on, false), 'quit-when-done');
});

test('the tooltip names chats and background tasks', () => {
  assert.match(C.finishingTooltip(1, 0), /finishing 1 chat,/);
  assert.match(C.finishingTooltip(2, 0), /finishing 2 chats,/);
  assert.match(C.finishingTooltip(0, 1), /finishing 1 task,/);
  assert.match(C.finishingTooltip(0, 3), /finishing 3 tasks,/);
  assert.match(C.finishingTooltip(1, 2), /finishing 1 chat and 2 tasks,/);
});

function harness({ working = 1, background = 0, windowOpen = false, tray = true } = {}) {
  const h = { working, background, windowOpen, quits: 0, tips: [], destroyed: 0, tick: null, stopped: 0 };
  const icon = { setToolTip: (t) => h.tips.push(t), destroy: () => { h.destroyed++; } };
  h.c = new C.CloseWhileWorking({
    makeTray: async () => (tray ? icon : null),
    working: () => h.working,
    background: async () => h.background,
    windowOpen: () => h.windowOpen,
    quit: () => { h.quits++; },
    every: (fn, ms) => { assert.equal(ms, C.CLOSE_WAIT_POLL_MS); h.tick = fn; return () => { h.stopped++; }; },
  });
  return h;
}

test('waits in the tray while chats work, then quits after the last one ends', async () => {
  const h = harness({ working: 2 });
  assert.equal(await h.c.begin(), true);
  assert.equal(h.c.active(), true);
  assert.match(h.tips.at(-1), /finishing 2 chats/);
  h.working = 1; h.c.turnsChanged(); await flush();
  assert.match(h.tips.at(-1), /finishing 1 chat,/);
  assert.equal(h.quits, 0);
  h.working = 0; h.c.turnsChanged(); await flush();
  assert.equal(h.quits, 1);
  assert.equal(h.c.active(), false);
  assert.equal(h.destroyed, 1);
  assert.equal(h.stopped, 1, 'the poll stops');
  h.c.turnsChanged(); await flush();
  assert.equal(h.quits, 1, 'quits once');
});

test('background turns alone hold the close; the poll quits once the agent says they are done', async () => {
  const h = harness({ working: 0, background: 2 });
  assert.equal(await h.c.begin(), true);
  assert.match(h.tips.at(-1), /finishing 2 tasks/);
  h.tick(); await flush();
  assert.equal(h.quits, 0);
  h.background = 1; h.tick(); await flush();
  assert.match(h.tips.at(-1), /finishing 1 task,/);
  h.background = 0; h.tick(); await flush();
  assert.equal(h.quits, 1);
  assert.equal(h.c.active(), false);
});

test('nothing running at all: begin says so and the caller quits at once', async () => {
  const h = harness({ working: 0, background: 0 });
  assert.equal(await h.c.begin(), false);
  assert.equal(h.c.active(), false);
  assert.equal(h.tick, null, 'no poll');
});

test('an agent that cannot answer counts as nothing in the background', async () => {
  const h = harness({ working: 0 });
  h.c = new C.CloseWhileWorking({
    makeTray: async () => ({ setToolTip() {}, destroy() {} }), working: () => 0,
    background: async () => { throw new Error('down'); }, windowOpen: () => false, quit() {}, every: () => () => {},
  });
  assert.equal(await h.c.begin(), false);
});

test('the window opened again drops the pending quit', async () => {
  const h = harness({ working: 1 });
  await h.c.begin();
  h.c.cancel();
  h.working = 0; h.c.turnsChanged(); h.tick(); await flush();
  assert.equal(h.quits, 0);
  assert.equal(h.c.active(), false);
});

test('a window open when the work ends cancels the quit', async () => {
  const h = harness({ working: 0, background: 1 });
  await h.c.begin();
  h.windowOpen = true; h.background = 0; h.tick(); await flush();
  assert.equal(h.quits, 0);
});

test('no tray icon on this system: begin says so and the caller quits as before', async () => {
  const h = harness({ working: 1, tray: false });
  assert.equal(await h.c.begin(), false);
  assert.equal(h.c.active(), false);
});

test('main wires the close, the background count, the turn end, the reopen and the quit question', () => {
  const src = readFileSync(new URL('../main/main.ts', import.meta.url), 'utf8');
  assert.match(src, /const action = lastWindowAction\(/);
  assert.match(src, /closeWhileWorking\.begin\(\)\.then\(\(shown\) => \{ if \(!shown\) app\.quit\(\); \}\)/);
  assert.match(src, /background: async \(\) => \{[\s\S]{0,400}backgroundQuitWork\([\s\S]{0,200}return work\.tasks \+ work\.background;/);
  assert.match(src, /liveTurns\.delete\(rec\.turnId\);[\s\S]{0,200}closeWhileWorking\.turnsChanged\(\)/);
  assert.match(src, /function openWindowAgain\(\): void \{\s*closeWhileWorking\.cancel\(\)/);
  assert.match(src, /\|\| closeWhileWorking\.active\(\);/);
  assert.doesNotMatch(src, /if \(quitsOnLastWindow\(process\.platform/);
});
