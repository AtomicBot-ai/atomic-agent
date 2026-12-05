/**
 * screens-settings.mjs: Settings panes the first visual suite did not shoot.
 *
 * Each pane is opened with window.__settingsOpen. Content the pane would
 * fetch (a usage report, a phone pairing, a Fusion config) is put straight
 * into the pane's own state object and repainted, because the real source
 * is run-dependent (the agent's real clock, a LAN address and a one-time
 * token) or needs the network. The state objects are top-level names of
 * the classic renderer scripts (`US`, `PHONE`, `FZROLE`, `LIVE_CONFIG`...),
 * listed under `globals` so a renamed one leaves the screen out loudly.
 * Files the main process reads (Logbook, Meetings, My apps, guard.md) are
 * written before launch by seed.mjs.
 */

import { sleep } from '../drive.mjs';
import {
  FUSION_CONFIG, FUSION_ROLE_MODELS, KNOWN_HOSTS, LOGBOOK_DAY, PHONE_STATE, USAGE_REPORT,
} from './fixtures.mjs';
import { backToChat, call, callAsync, openPane } from './screen-helpers.mjs';

const json = (v) => JSON.stringify(v);

/** Put the window's config back to what the agent holds (undoes a LIVE_CONFIG override). */
async function restoreConfig(app) {
  await app.eval('window.__ctxRefreshCfg ? window.__ctxRefreshCfg() : null').catch(() => null);
}

/**
 * Settings › Models paints several sections after their own async reads:
 * "Find the best model" (FIT), "Models folder" (MDIR), "Share this model"
 * (MSH), the found GGUF files (LLMP.found) and running model servers (LSV).
 * A slow runner painted some of them after the quiet window, so the same
 * shot came out with different sections (CI on PR #2160). Here every read
 * is run and awaited before the pane opens, and the shot waits until none
 * is still in flight. The found files and running servers are this
 * machine's (LM Studio's cache, a running Ollama), so they are pinned to
 * "none found".
 */
export const MODELS_SETTLED = `(typeof FIT === 'undefined' || (FIT.probedAt > 0 && !FIT.probing))
  && (typeof MSH === 'undefined' || (MSH.askedAt > 0 && !MSH.busy && (!!MSH.view || !MSH.supported || !!MSH.error)))
  && (typeof LSV === 'undefined' || typeof lsvBridge !== 'function' || !lsvBridge() || (LSV.phase !== 'idle' && LSV.phase !== 'loading'))
  && (typeof LLMP === 'undefined' || !LLMP.foundBusy)`;

export async function settleModelsPane(app) {
  await callAsync(app, `
    const jobs = [];
    if (typeof fitProbe === 'function' && typeof FIT !== 'undefined' && !FIT.probing && FIT.probedAt === 0) jobs.push(fitProbe());
    if (typeof mdirLoad === 'function' && typeof MDIR !== 'undefined' && !MDIR.asked) { MDIR.asked = true; jobs.push(mdirLoad()); }
    if (typeof mshLoad === 'function' && typeof MSH !== 'undefined' && MSH.askedAt === 0) { MSH.askedAt = Date.now(); jobs.push(mshLoad()); }
    if (typeof lsvDetect === 'function') jobs.push(lsvDetect(false));
    if (window.__llmRefresh) jobs.push(window.__llmRefresh());
    if (typeof fzLoadFacts === 'function') jobs.push(fzLoadFacts());
    await Promise.allSettled(jobs)`);
}

export async function openModelsPane(app) {
  await settleModelsPane(app);
  await openPane(app, 'llm', { steady: false });
  await app.waitFor(MODELS_SETTLED, 'the Models pane sections', { timeout: 30000 });
  await call(app, `if (typeof LLMP !== 'undefined' && LLMP.found !== undefined) LLMP.found = [];
    if (typeof LSV !== 'undefined' && LSV.phase === 'ready') LSV.servers = [];
    if (typeof llmRepaint === 'function') llmRepaint()`);
  await app.waitSteady('#settings .setbody', { quietMs: 800 });
}

export const SETTINGS_SCREENS = [
  {
    id: 'settings-fusion-roles', label: 'Settings: Models, Fusion models by role', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose', '__llmAct', '__ctxRefreshCfg'],
    globals: ['LIVE_CONFIG', 'FZROLE', 'llmRepaint'],
    async run(app) {
      await openModelsPane(app);
      /* The roles block is drawn only while Fusion is the run mode, and a
         cloud role asks the provider for its models: both come from here. */
      await call(app, `LIVE_CONFIG = Object.assign({}, LIVE_CONFIG || {}, ${json(FUSION_CONFIG)});
        Object.assign(FZROLE.lists, ${json(FUSION_ROLE_MODELS)});
        Object.keys(${json(FUSION_ROLE_MODELS)}).forEach((id) => FZROLE.asked.add(id));
        window.__llmAct('show:fusion')`);
      await app.waitFor("!!document.querySelector('#settings .fzrole [data-fzrole-row]') && !document.querySelector('#settings .fzrole .tk-spin')",
        'the Fusion roles', { timeout: 8000 });
      await call(app, "(document.querySelector('#settings .fzrole') || {scrollIntoView() {}}).scrollIntoView({block: 'start'})");
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    /* A config refresh in between would drop the override and the roles with it. */
    check: "!!document.querySelector('#settings .fzrole [data-fzrole-row]')",
    after: async (app) => { await app.eval("window.__llmAct('show:local')").catch(() => null); await restoreConfig(app); await backToChat(app); },
  },
  {
    id: 'settings-usage-empty', label: 'Settings: Usage, nothing recorded', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    globals: ['US'],
    async run(app) {
      await openPane(app, 'usage', { steady: false });
      await app.waitFor("!US.loading && !document.querySelector('#settings .us-pane .tk-spin')", 'the usage report', { timeout: 15000 });
      /* A fresh state dir has no usage-history.json: "No usage yet". */
      await call(app, "US.data = {days: [], total: {}, savedByLocal: {status: 'none'}, sessions: null, tools: [], projects: []}; US.err = null; usRepaint()");
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: backToChat,
  },
  {
    id: 'settings-usage', label: 'Settings: Usage, a week of chats', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    globals: ['US', 'usRepaint'],
    async run(app) {
      await openPane(app, 'usage', { steady: false });
      await app.waitFor("!US.loading && !document.querySelector('#settings .us-pane .tk-spin')", 'the usage report', { timeout: 15000 });
      /* The agent reports against its own real today, so a seeded history
         file would age out of the 7-day window. The report goes in as is. */
      await call(app, `US.days = 7; US.err = null; US.data = ${json(USAGE_REPORT)}; usRepaint()`);
      await app.waitFor("!!document.querySelector('#settings .us-cards')", 'the usage cards', { timeout: 8000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    check: "!!document.querySelector('#settings .us-cards')",
    after: backToChat,
  },
  {
    id: 'settings-phone', label: 'Settings: Connect phone, QR code', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    globals: ['PHONE', 'render'],
    async run(app) {
      await openPane(app, 'phone', { steady: false });
      await app.waitFor('!PHONE.loading', 'the phone status', { timeout: 15000 });
      /* The real pairing URL holds this machine's LAN address, a port and a
         one-time token; the QR is a pure function of the fixed URL here. */
      await call(app, `const f = ${json(PHONE_STATE)}; PHONE.status = f.status; PHONE.pairing = f.pairing; PHONE.devices = f.devices;
        PHONE.devicesErr = null; PHONE.err = null; PHONE.busy = null; render()`);
      await app.waitFor("!!document.querySelector('#settings [data-phone-qr] svg')", 'the QR code', { timeout: 8000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    check: "!!document.querySelector('#settings [data-phone-qr] svg')",
    after: async (app) => { await call(app, 'PHONE.pairing = null; PHONE.status = null; PHONE.devices = null').catch(() => null); await backToChat(app); },
  },
  {
    id: 'settings-logbook', label: 'Settings: Logbook', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    async run(app) {
      await openPane(app, 'logbook', { steady: false });
      await app.waitFor("!!document.querySelector('#settings .lbs-form, #settings .lbs-pane .tk-notice--amber') && !document.querySelector('#settings .lbs-pane .tk-spin')",
        'the Logbook settings', { timeout: 15000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: backToChat,
  },
  {
    id: 'logbook-day', label: 'Logbook: day feed', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose', 'logbookTimelineOpen'],
    async run(app) {
      await openPane(app, 'logbook', { steady: false });
      /* A fixed day (seed.mjs wrote it), never "today": that is the agent's real clock. */
      await call(app, `logbookTimelineOpen(${json(LOGBOOK_DAY)})`);
      await app.waitFor("!!document.querySelector('#lbt-root .lbt-list .lbt-row')", 'the day feed', { timeout: 15000 });
      /* #lbt-root itself is a 0x0 fixed box (css/logbook.css) that waitSteady
         never counts as on screen; the sheet inside it is what is drawn. */
      await app.waitSteady('#lbt-root .lbt-sheet', { quietMs: 600 });
    },
    after: async (app) => {
      /* The header's X, not the first [data-lbt="close"]: that is the scrim,
         and at 1100x700 the sheet with four notes covers the scrim's centre,
         so the click landed on the sheet, the timeline stayed open over
         everything and later screens (wizard-key-error) could not be reached. */
      await app.clickSel('#lbt-root .lbt-head [data-lbt="close"]', { timeout: 2000, scroll: false }).catch(() => null);
      await sleep(150);
      if (await app.eval("!!document.querySelector('#lbt-root .lbt-sheet')").catch(() => false)) {
        await app.press('Escape').catch(() => null);
        await sleep(150);
      }
      await backToChat(app);
    },
  },
  {
    id: 'settings-meetings', label: 'Settings: Meetings', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    async run(app) {
      await openPane(app, 'meetings', { steady: false });
      await app.waitFor(`(() => { const p = document.querySelector('#settings .ms-pane'); return !!p && !p.querySelector('.tk-spin')
        && !/Checking the speaker model/.test(p.innerText) && !!p.querySelector('.ms-item, .mf-empty'); })()`, 'the meetings list', { timeout: 20000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: backToChat,
  },
  {
    id: 'settings-my-apps', label: 'Settings: My apps', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    async run(app) {
      await openPane(app, 'myapps', { steady: false });
      await app.waitFor("!document.querySelector('#settings .ma-pane .tk-spin') && !!document.querySelector('#settings .ma-row, #settings .ma-pane .mf-empty')",
        'the apps list', { timeout: 15000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: backToChat,
  },
  {
    id: 'settings-privacy', label: 'Settings: Privacy', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose'],
    async run(app) {
      await openPane(app, 'privacy', { steady: false });
      await app.waitFor("!document.querySelector('#settings .set-privacy .tk-spin') && !!document.querySelector('#settings .set-guard')",
        'the Privacy pane', { timeout: 15000 });
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    after: backToChat,
  },
  {
    id: 'settings-privacy-hosts', label: 'Settings: Privacy, known hosts and guard.md', phase: 'app',
    hooks: ['__settingsOpen', '__settingsPane', '__settingsClose', '__ctxRefreshCfg'],
    globals: ['LIVE_CONFIG', 'render'],
    async run(app) {
      await openPane(app, 'privacy', { steady: false });
      await app.waitFor("!document.querySelector('#settings .set-privacy .tk-spin') && !!document.querySelector('#settings .set-guard [data-act=\"guard:open\"]')",
        'guard.md read', { timeout: 15000 });
      /* The hosts go into the window's config only; adding them through the
         form would PATCH config.json and stack up on every run of the screen. */
      await call(app, `const c = Object.assign({}, LIVE_CONFIG || {}); const a = Object.assign({}, c.agent || {});
        a.security = Object.assign({}, a.security || {}, {knownHosts: ${json(KNOWN_HOSTS)}}); c.agent = a; LIVE_CONFIG = c; render()`);
      await app.waitFor("!!document.querySelector('#settings [data-khost]')", 'the known hosts', { timeout: 8000 });
      await call(app, "document.querySelector('#settings .set-khosts-sh').scrollIntoView({block: 'start'})");
      await app.waitSteady('#settings .setbody', { quietMs: 600 });
    },
    check: "!!document.querySelector('#settings [data-khost]')",
    after: async (app) => { await restoreConfig(app); await backToChat(app); },
  },
];
