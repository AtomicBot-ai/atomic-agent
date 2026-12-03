/**
 * seed.mjs: files the visual run writes before the app starts.
 *
 * Some screens read from disk in the main process or the agent, not from
 * renderer state: the Logbook day feed, Meetings, My apps, guard.md, file
 * previews and the project tree. Those files go into the run's throwaway
 * state dir and workspace here, once, before launch. Everything else a
 * screen needs is set in the page by the screen itself (screens-*.mjs).
 *
 * Nothing here touches config.json: a seeded config would change every
 * other screen (first run, the model picker, the empty MCP list).
 */

import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { DESKTOP_DIR } from '../drive.mjs';
import {
  GUARD_MD, LOGBOOK_DAY, LOGBOOK_ENTRIES, MEETING_BASENAME, MEETING_NOTES, MEETING_TRANSCRIPT,
  MY_APP, NOTE_BEFORE, NOTE_FILE, PARQUET_FILE, PROJECT_FILES,
} from './fixtures.mjs';

/** The Parquet fixture the preview shows: 6 columns x 5 rows. */
export const PARQUET_SOURCE = join(DESKTOP_DIR, 'test', 'fixtures', 'parquet', 'people-snappy.parquet');

/** The meetings folder, inside the workspace so the path on screen is already scrubbed. */
export function meetingsFolder(workspace) {
  return join(workspace, 'Meetings');
}

function put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * Write every seed file. Returns the list of paths written (for the log
 * and the unit test).
 *
 * @param {{stateDir: string, workspace: string, parquetSource?: string}} o
 */
export function seedFiles({ stateDir, workspace, parquetSource = PARQUET_SOURCE }) {
  const wrote = [];
  const w = (path, text) => { put(path, text); wrote.push(path); };

  // Logbook: one JSON line per observation, <stateDir>/logbook/<day>.jsonl (src/logbook/logbook-store.ts).
  w(join(stateDir, 'logbook', `${LOGBOOK_DAY}.jsonl`), LOGBOOK_ENTRIES.map((e) => JSON.stringify(e)).join('\n') + '\n');

  // guard.md, <stateDir>/guard.md (main/guard-rules-file.ts).
  w(join(stateDir, 'guard.md'), GUARD_MD);

  // My apps, <stateDir>/apps/<id>/app.json + index.html (main/my-apps-store.ts).
  w(join(stateDir, 'apps', MY_APP.id, 'app.json'), JSON.stringify(MY_APP.manifest, null, 2));
  w(join(stateDir, 'apps', MY_APP.id, MY_APP.manifest.entry), MY_APP.html);

  // Meetings: the folder lives in Electron's userData, which drive.mjs puts at
  // <stateDir>/.chromium-profile (main/meeting-prefs.ts MEETING_PREFS_FILE).
  const folder = meetingsFolder(workspace);
  w(join(stateDir, '.chromium-profile', 'meetings.json'), JSON.stringify({ folder, systemAudio: true, voices: false }));
  w(join(folder, `${MEETING_BASENAME}.txt`), MEETING_TRANSCRIPT);
  w(join(folder, `${MEETING_BASENAME}.notes.md`), MEETING_NOTES);

  // File previews and the project tree read the workspace.
  w(join(workspace, NOTE_FILE), NOTE_BEFORE);
  for (const [rel, text] of Object.entries(PROJECT_FILES)) w(join(workspace, ...rel.split('/')), text);
  mkdirSync(workspace, { recursive: true });
  copyFileSync(parquetSource, join(workspace, PARQUET_FILE));
  wrote.push(join(workspace, PARQUET_FILE));

  return wrote;
}
