import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../out/main/close-while-working.js');

const off = { keepRunning: false };
const on = { keepRunning: true };

/* ATO-1699: closing the last window while chats work waits for them instead of cutting them off. */
test('closing the last window: what the app does', () => {
  const a = (platform, prefs, keepRunningTray, working) => C.lastWindowAction({ platform, prefs, keepRunningTray, working });
  assert.equal(a('darwin', off, false, 2), 'stay');
  assert.equal(a('win32', on, true, 0), 'stay');
  assert.equal(a('win32', on, true, 3), 'stay');
  assert.equal(a('win32', off, false, 0), 'quit');
  assert.equal(a('linux', off, false, 0), 'quit');
  // the fix: Keep Running off, a chat still working
  assert.equal(a('win32', off, false, 1), 'finish-then-quit');
  assert.equal(a('linux', off, false, 2), 'finish-then-quit');
  // Keep Running on but its icon never appeared: as before with nothing working, waits with chats working
  assert.equal(a('linux', on, false, 0), 'quit');
  assert.equal(a('linux', on, false, 1), 'finish-then-quit');
});

function harness({ working = 1, windowOpen = false, tray = true } = {}) {
  const h = { working, windowOpen, quits: 0, tips: [], destroyed: 0, made: 0 };
  const icon = { setToolTip: (t) => h.tips.push(t), destroy: () => { h.destroyed++; } };
  h.c = new C.CloseWhileWorking({
    makeTray: async () => { h.made++; return tray ? icon : null; },
    working: () => h.working,
    windowOpen: () => h.windowOpen,
    quit: () => { h.quits++; },
  });
  return h;
}

test('waits in the tray while chats work, then quits after the last one ends', async () => {
  const h = harness({ working: 2 });
  assert.equal(await h.c.begin(), true);
  assert.equal(h.c.active(), true);
  assert.equal(h.quits, 0);
  assert.match(h.tips.at(-1), /finishing 2 chats/);
  h.working = 1; h.c.turnsChanged();
  assert.match(h.tips.at(-1), /finishing 1 chat,/);
  assert.equal(h.quits, 0);
  h.working = 0; h.c.turnsChanged();
  assert.equal(h.quits, 1);
  assert.equal(h.c.active(), false);
  assert.equal(h.destroyed, 1);
  h.c.turnsChanged();
  assert.equal(h.quits, 1, 'quits once');
});

test('the window opened again drops the pending quit', async () => {
  const h = harness({ working: 1 });
  await h.c.begin();
  h.c.cancel();
  h.working = 0; h.c.turnsChanged();
  assert.equal(h.quits, 0);
  assert.equal(h.c.active(), false);
});

test('a window open when the last turn ends cancels the quit', async () => {
  const h = harness({ working: 1 });
  await h.c.begin();
  h.windowOpen = true; h.working = 0; h.c.turnsChanged();
  assert.equal(h.quits, 0);
});

test('no tray icon on this system: begin says so and the caller quits as before', async () => {
  const h = harness({ working: 1, tray: false });
  assert.equal(await h.c.begin(), false);
  assert.equal(h.c.active(), false);
});

test('turnsChanged before any close does nothing', () => {
  const h = harness({ working: 0 });
  h.c.turnsChanged();
  assert.equal(h.quits, 0);
});

test('main wires the close, the turn end, the reopen and the quit question', () => {
  const src = readFileSync(new URL('../main/main.ts', import.meta.url), 'utf8');
  assert.match(src, /const action = lastWindowAction\(/);
  assert.match(src, /closeWhileWorking\.begin\(\)\.then\(\(shown\) => \{ if \(!shown\) app\.quit\(\); \}\)/);
  assert.match(src, /liveTurns\.delete\(rec\.turnId\);[\s\S]{0,200}closeWhileWorking\.turnsChanged\(\)/);
  assert.match(src, /function openWindowAgain\(\): void \{\s*closeWhileWorking\.cancel\(\)/);
  assert.match(src, /\|\| closeWhileWorking\.active\(\);/);
  assert.doesNotMatch(src, /if \(quitsOnLastWindow\(process\.platform/);
});
