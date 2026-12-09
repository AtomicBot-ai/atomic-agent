// The visual suite's fake Windows home must look like a real profile,
// Documents included: Settings, Meetings reads app.getPath("documents"), and
// a missing Documents is the suspected cause of the 8 settings-meetings
// snapshot timeouts on Windows (ATO-4771).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeFakeWindowsHome } from './visual/fake-home.mjs';

test('the fake Windows home has AppData and Documents, and the env points inside it', () => {
  const root = mkdtempSync(join(tmpdir(), 'atag-fake-home-'));
  try {
    const h = makeFakeWindowsHome(root);
    assert.equal(h.home, join(root, 'home'));
    assert.equal(h.documents, join(root, 'home', 'Documents'));
    for (const d of [h.home, h.appData, h.localAppData, h.documents]) {
      assert.ok(statSync(d).isDirectory(), `${d} should exist`);
    }
    assert.deepEqual(h.env, {
      HOME: h.home, USERPROFILE: h.home, APPDATA: h.appData, LOCALAPPDATA: h.localAppData,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('making the fake home twice is fine', () => {
  const root = mkdtempSync(join(tmpdir(), 'atag-fake-home-'));
  try {
    makeFakeWindowsHome(root);
    const h = makeFakeWindowsHome(root);
    assert.ok(statSync(h.documents).isDirectory());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
