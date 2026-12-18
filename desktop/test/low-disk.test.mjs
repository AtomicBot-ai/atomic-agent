import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const M = require('../out/main/low-disk.js');
const R = require('../renderer/low-disk.js');

// ATO-2819 / ATO-2820 (ATO-2119): the low disk banner.

const GB = 1024 ** 3;
const at = (gb, path = '/data') => ({ freeBytes: Math.round(gb * GB), totalBytes: 512 * GB, path });

test('levels: 5 GB none, 1.4 GB low, 0.1 GB critical', () => {
  assert.equal(M.lowDiskLevel(5 * GB), null);
  assert.equal(M.lowDiskLevel(1.4 * GB), 'low');
  assert.equal(M.lowDiskLevel(0.1 * GB), 'critical');
  assert.equal(M.lowDiskLevel(NaN), null);
});

test('the worse of the data and models disks decides', () => {
  assert.deepEqual(M.worstReading([at(40, '/data'), null, at(1.2, '/Volumes/Models')]), at(1.2, '/Volumes/Models'));
  assert.equal(M.worstReading([null, null]), null);
});

function harness(readings) {
  const sent = [];
  let tick = null;
  let cleared = false;
  const watch = M.createLowDiskWatch({
    dirs: () => ['/data', '/models'],
    measure: async (dir) => { const r = readings[dir]; if (r instanceof Error) throw r; return r ?? null; },
    send: (report) => sent.push(report),
    setInterval: (fn, ms) => { tick = { fn, ms }; return 42; },
    clearInterval: (h) => { cleared = h === 42; },
  });
  return { watch, sent, tick: () => tick, cleared: () => cleared };
}

test('sends when the level changes, including back to room', async () => {
  const readings = { '/data': at(5), '/models': at(1.4, '/models') };
  const h = harness(readings);
  h.watch.start();
  await h.watch.check();
  assert.equal(h.tick().ms, 10 * 60 * 1000);
  assert.deepEqual(h.sent, [{ freeBytes: Math.round(1.4 * GB), level: 'low', path: '/models' }]);
  await h.watch.check();
  assert.equal(h.sent.length, 1, 'same level: nothing sent');
  readings['/models'] = at(0.1, '/models');
  await h.watch.check();
  assert.equal(h.sent.at(-1).level, 'critical');
  readings['/models'] = at(30, '/models');
  await h.watch.check();
  assert.equal(h.sent.at(-1).level, null);
  assert.equal(h.watch.current(), null);
  h.watch.stop();
  assert.equal(h.cleared(), true);
});

test('within one level, a shown amount that moves sends again: 1.4 GB then 0.5 GB sends twice', async () => {
  const readings = { '/data': at(40), '/models': at(1.4, '/models') };
  const h = harness(readings);
  await h.watch.check();
  readings['/models'] = at(0.5, '/models');
  await h.watch.check();
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].level, 'low');
  assert.equal(h.sent[1].freeBytes, Math.round(0.5 * GB));
  assert.equal(R.lowDiskText(h.sent[1]), 'Your disk is almost full · 0.5 GB left');
  readings['/models'] = { ...at(0.5, '/models'), freeBytes: Math.round(0.5 * GB) + 1024 };
  await h.watch.check();
  assert.equal(h.sent.length, 2, 'same tenth of a GB: nothing sent');
});

test('the critical wording is what the window shows at the critical threshold, and only there', async () => {
  const MB = 1024 ** 2;
  const readings = { '/data': { freeBytes: 250 * MB, totalBytes: 512 * GB, path: '/data' }, '/models': null };
  const h = harness(readings);
  await h.watch.check();
  assert.equal(h.sent.at(-1).level, 'low');
  assert.match(R.lowDiskText(h.sent.at(-1)), /almost full/);
  readings['/data'] = { freeBytes: M.CRITICAL_DISK_BYTES - 1, totalBytes: 512 * GB, path: '/data' };
  await h.watch.check();
  assert.equal(h.sent.at(-1).level, 'critical');
  assert.match(R.lowDiskText(h.sent.at(-1)), /may not be saved/);
});

test('plenty of room from the start sends nothing; an unreadable disk sends nothing', async () => {
  const roomy = harness({ '/data': at(5), '/models': at(80) });
  await roomy.watch.check();
  assert.deepEqual(roomy.sent, []);
  const unreadable = harness({ '/data': new Error('EIO'), '/models': null });
  await unreadable.watch.check();
  assert.deepEqual(unreadable.sent, []);
});

test('main wires the watch: both folders, the fake-free-disk reading, disk:low, stopped on quit', () => {
  const main = readFileSync(new URL('../main/main.ts', import.meta.url), 'utf8');
  assert.match(main, /createLowDiskWatch\(\{[\s\S]*?dirs: \(\) => \[DESKTOP_STATE_DIR, modelsDirOf\(managedDataDirNow\(\)\)\][\s\S]*?measure: measureDisk[\s\S]*?send\("disk:low", report\)/);
  assert.match(main, /async function measureDisk[\s\S]*?FAKE_FREE_DISK_GB !== null/);
  assert.match(main, /app\.once\("will-quit", \(\) => lowDisk\.stop\(\)\)/);
  const preload = readFileSync(new URL('../preload/preload.ts', import.meta.url), 'utf8');
  assert.match(preload, /onDiskLow: [^\n]*on\("disk:low", cb\)/);
  assert.match(preload, /diskLow: \(\) => ipcRenderer\.invoke\("app:diskLow"\)/);
});

test('banner text: low says how much is left, critical says chats and memory are at risk', () => {
  assert.equal(R.lowDiskText({ level: 'low', freeBytes: Math.round(1.4 * GB) }), 'Your disk is almost full · 1.4 GB left');
  assert.equal(R.lowDiskText({ level: 'critical', freeBytes: 0.1 * GB }), "Your disk is full. Chats and memory may not be saved until you free some space.");
  const html = R.lowDiskHTML({ level: 'low', freeBytes: GB }, (n) => '<svg data-i="' + n + '"></svg>');
  assert.match(html, /lowdisk--low/);
  assert.match(html, /data-act="settings:models">Free up space</);
  assert.match(html, /data-lowdisk-dismiss/);
});

test('dismissed until it gets worse; room again forgets the dismissal', () => {
  let s = R.lowDiskNext(null, { level: 'low', freeBytes: GB });
  assert.equal(s.shown.level, 'low');
  s = R.lowDiskDismiss(s);
  assert.equal(s.shown, null);
  s = R.lowDiskNext(s, { level: 'low', freeBytes: 0.9 * GB });
  assert.equal(s.shown, null, 'same level stays hidden');
  s = R.lowDiskNext(s, { level: 'critical', freeBytes: 0.1 * GB });
  assert.equal(s.shown.level, 'critical', 'worse shows again');
  s = R.lowDiskNext(R.lowDiskDismiss(s), { level: null, freeBytes: 30 * GB });
  assert.equal(s.shown, null);
  assert.equal(s.dismissed, null);
  s = R.lowDiskNext(s, { level: 'low', freeBytes: GB });
  assert.equal(s.shown.level, 'low', 'filled up again after room: shown');
});

test('the page has the banner slot under the toolbar and loads its script and styles', () => {
  const html = readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="toolbar"><\/div>\s*<!--[^>]*-->\s*<div id="lowdisk" hidden><\/div>/);
  assert.match(html, /<script src="low-disk\.js"><\/script>/);
  assert.match(html, /href="css\/low-disk\.css"/);
});
