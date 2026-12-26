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

function harness({ working = 1, background = 0, windowOpen = false, tray = true, alive = true, waiting = 0 } = {}) {
  const h = { working, background, windowOpen, alive, waiting, asks: 0, quits: 0, tips: [], destroyed: 0, tick: null, stopped: 0 };
  const icon = { setToolTip: (t) => h.tips.push(t), destroy: () => { h.destroyed++; } };
  h.c = new C.CloseWhileWorking({
    makeTray: async () => (tray ? icon : null),
    working: () => h.working,
    background: async () => { if (h.background instanceof Error) throw h.background; return h.background; },
    agentAlive: () => h.alive,
    waitingForYou: () => h.waiting,
    askForAnswer: () => { h.asks++; },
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

test('no answer from an agent that is not running at all: nothing to wait for', async () => {
  const h = harness({ working: 0, background: new Error('down'), alive: false });
  assert.equal(await h.c.begin(), false);
  const n = harness({ working: 0, background: null, alive: false });
  assert.equal(await n.c.begin(), false);
});

test('review round 1: one slow answer is unknown, not idle; the wait keeps the last count and goes on', async () => {
  const h = harness({ working: 0, background: 1 });
  assert.equal(await h.c.begin(), true);
  h.background = null; h.tick(); await flush();
  assert.equal(h.quits, 0, 'one unanswered ask does not quit');
  assert.match(h.tips.at(-1), /finishing 1 task,/, 'the last known count stays on the icon');
  h.background = new Error('timeout'); h.tick(); await flush();
  assert.equal(h.quits, 0, 'a failed ask is unknown too');
  h.background = 1; h.tick(); await flush();
  h.background = 0; h.tick(); await flush();
  assert.equal(h.quits, 1, 'a real zero quits');
});

test('review round 1: unanswered from the start, while the agent is up, still waits', async () => {
  const h = harness({ working: 0, background: null });
  assert.equal(await h.c.begin(), true);
  assert.match(h.tips.at(-1), /finishing its background work/);
  h.tick(); await flush();
  assert.equal(h.quits, 0);
});

test('review round 1: unknowns give up after a few asks once the agent process is gone', async () => {
  const h = harness({ working: 0, background: 2 });
  await h.c.begin();
  h.background = null; h.alive = false;
  for (let i = 1; i < C.CLOSE_WAIT_GONE_POLLS; i++) { h.tick(); await flush(); }
  assert.equal(h.quits, 0);
  h.tick(); await flush();
  assert.equal(h.quits, 1);
});

test('review round 1: an agent that is up but never answers is given up on after the silent cap', async () => {
  const h = harness({ working: 0, background: 1 });
  await h.c.begin();
  h.background = null;
  for (let i = 1; i < C.CLOSE_WAIT_SILENT_POLLS; i++) { h.tick(); await flush(); }
  assert.equal(h.quits, 0);
  h.tick(); await flush();
  assert.equal(h.quits, 1);
  assert.ok(C.CLOSE_WAIT_SILENT_POLLS * C.CLOSE_WAIT_POLL_MS >= 5 * 60_000, 'minutes, not seconds');
});

test('review round 1: unknown background work never quits while a chat still runs', async () => {
  const h = harness({ working: 1, background: null, alive: false });
  await h.c.begin();
  for (let i = 0; i < C.CLOSE_WAIT_GONE_POLLS + 2; i++) { h.tick(); await flush(); }
  assert.equal(h.quits, 0);
});

test('review round 1: a chat parked on an approval asks the person once and says so on the icon', async () => {
  const h = harness({ working: 1, waiting: 1 });
  await h.c.begin();
  assert.equal(h.asks, 1);
  assert.equal(h.tips.at(-1), 'Atomic Agent: a chat is waiting for your answer');
  h.tick(); await flush(); h.c.turnsChanged(); await flush();
  assert.equal(h.asks, 1, 'once per stretch, not every poll');
  assert.equal(h.quits, 0);
  h.waiting = 0; h.tick(); await flush();
  assert.match(h.tips.at(-1), /finishing 1 chat,/);
  h.waiting = 2; h.tick(); await flush();
  assert.equal(h.asks, 2, 'a new stretch asks again');
  assert.equal(h.tips.at(-1), 'Atomic Agent: 2 chats are waiting for your answer');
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
  assert.match(src, /closeWhileWorking\.begin\(\)\.then\(\(shown\) => \{ if \(!shown\) lastWindowQuit\.quit\(\(\) => app\.quit\(\)\); \}\)/);
  assert.match(src, /background: async \(\) => \{[\s\S]{0,800}backgroundQuitWork\([\s\S]{0,200}return work\.tasks \+ work\.background;/);
  assert.match(src, /if \(sample\.tasks === null && sample\.busyTurns === null && !sample\.origins\) return null;/, 'no answer is unknown, not 0');
  assert.match(src, /waitingForYou: \(\) => chatTurnsNow\?\.waitingOnAnswer\(\)/);
  assert.match(src, /askForAnswer: \(\) => \{[\s\S]{0,400}openWindowAgain\(\)/);
  assert.match(src, /chatTurns\.approval\(event\); closeWhileWorking\.turnsChanged\(\);/);
  assert.match(src, /liveTurns\.delete\(rec\.turnId\);[\s\S]{0,200}closeWhileWorking\.turnsChanged\(\)/);
  assert.match(src, /function openWindowAgain\(\): void \{\s*closeWhileWorking\.cancel\(\)/);
  assert.match(src, /\|\| closeWhileWorking\.active\(\);/);
  assert.doesNotMatch(src, /if \(quitsOnLastWindow\(process\.platform/);
});
