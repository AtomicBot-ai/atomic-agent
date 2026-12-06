/**
 * screens-chat.mjs: what shows in and beside the chat: file previews, the
 * project tree, ui.render and MCP App cards, the task board, a chat in
 * Trash, a danger confirm and the chat window (mini-chat.html).
 *
 * Files come from the workspace seed.mjs wrote before launch. Cards and
 * board rows are put into renderer state with fixed data (fixtures.mjs):
 * the real sources need a model turn or the agent's task store, whose ids
 * and timestamps change per run.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sleep } from '../drive.mjs';
import {
  BOARD_CARDS, DANGER_ALERT, MCP_APP_FRAME, NOTE_BEFORE, NOTE_FILE, NOTE_ON_DISK, PARQUET_FILE,
  TRASH_ANSWER, TRASH_ENTRY, TRASH_QUESTION, UI_RENDER_FRAME,
} from './fixtures.mjs';
import { attachWindow, detachWindow } from './second-window.mjs';
import { backToChat, call, callAsync } from './screen-helpers.mjs';
import { pinPage, setViewport } from './stabilize.mjs';

const json = (v) => JSON.stringify(v);
const inWorkspace = (app, name) => join(app.opts.workspace, name);

async function closePreview(app) {
  await call(app, 'if (typeof FP !== "undefined") FP.edit = null; if (typeof filePreviewClose === "function") filePreviewClose()').catch(() => null);
  await backToChat(app);
}

/** A fresh chat with one question and a reply, then `body` runs on the reply row (`m`). */
async function replyWith(app, body) {
  await call(app, `window.__newSession(); window.__pushUser('Show me the result.'); window.__pushAssistant('Here it is.');
    const m = S.log[S.log.length - 1]; ${body}; render()`);
}

/** The chat window's size (main/chat-popout.ts CHAT_POPOUT_SIZE). */
export const CHAT_WINDOW_SIZE = { width: 760, height: 780 };
const CHAT_WINDOW_ID = 'visual-pop-1';

export const CHAT_SCREENS = [
  {
    id: 'preview-parquet', label: 'File preview: Parquet table', phase: 'app',
    hooks: ['__newSession', 'filePreviewOpen', 'filePreviewClose'],
    async run(app) {
      await call(app, `filePreviewOpen(${json(inWorkspace(app, PARQUET_FILE))})`);
      await app.waitFor("!!document.querySelector('#fpreview .fp-tbl tbody tr')", 'the Parquet table', { timeout: 15000 });
      await app.waitSteady('#fpreview', { quietMs: 500 });
    },
    after: closePreview,
  },
  {
    id: 'preview-compare', label: 'File preview: Compare after a change on disk', phase: 'app',
    hooks: ['filePreviewOpen', 'filePreviewClose', 'fpBridge', 'fpEditDiskChanged'], globals: ['FP'],
    async run(app) {
      const path = inWorkspace(app, NOTE_FILE);
      writeFileSync(path, NOTE_BEFORE); // the screen runs once per theme and size
      await call(app, `filePreviewOpen(${json(path)})`);
      await app.clickSel('#fpreview [data-fp="edit"]', { timeout: 10000 });
      // The editor exists only once Edit has reloaded the file; keys typed before that are lost.
      await app.waitFor('!!FP.edit', 'the editor', { timeout: 10000 });
      await app.clickSel('#fpreview textarea.fp-editor');
      await app.type(' (draft)'); // a dirty editor: a change on disk then asks instead of reloading
      await app.waitFor('!!(FP.edit && FP.edit.draft !== FP.edit.orig)', 'the draft', { timeout: 5000 });
      writeFileSync(path, NOTE_ON_DISK);
      // The panel notices the change from a 2.5 s poll that skips a window the OS counts as hidden,
      // which a window under others on the test Mac can be; do the poll's step here instead.
      await callAsync(app, 'const r = await fpBridge().statPaths([FP.data.path]); await fpEditDiskChanged(r.files[0])');
      await app.waitFor("!!document.querySelector('#fpreview [data-fp=\"edit-compare\"]')", 'the changed-on-disk bar', { timeout: 15000 });
      await app.clickSel('#fpreview [data-fp="edit-compare"]');
      await app.waitFor("!!document.querySelector('#fpreview .fp-compare .fp-compare-diff')", 'the comparison', { timeout: 8000 });
    },
    after: async (app) => { await closePreview(app); writeFileSync(inWorkspace(app, NOTE_FILE), NOTE_BEFORE); },
  },
  {
    id: 'project-tree', label: 'Files: project tree', phase: 'app',
    hooks: ['filePreviewShowList', 'filePreviewClose'], globals: ['PTREE'],
    async run(app) {
      await call(app, 'filePreviewShowList()');
      await app.clickSel('#fpreview [data-ptx="mode"][data-pt-mode="tree"]', { timeout: 10000 });
      await app.waitFor("!!document.querySelector('#fpreview .pt-tree .pt-row') && !document.querySelector('#fpreview .pt-msg')", 'the tree', { timeout: 15000 });
      await app.clickSel('#fpreview [data-ptx="toggle"][data-pt-rel="src"]', { timeout: 5000 });
      await app.waitSteady('#fpreview', { quietMs: 600 });
    },
    after: async (app) => {
      await call(app, "PTREE.mode = 'chat'; PTREE.open = new Set(); PTREE.nodes = new Map()").catch(() => null);
      await closePreview(app);
    },
  },
  {
    id: 'chat-ui-render', label: 'Chat: ui.render decision card', phase: 'app',
    hooks: ['__newSession', '__pushUser', '__pushAssistant', 'chatUiRender'], globals: ['S'],
    async run(app) {
      await replyWith(app, `chatUiRender(m, ${json(UI_RENDER_FRAME)})`);
      await app.waitFor("!!document.querySelector('.uir[data-uir] .uir-opt')", 'the decision card', { timeout: 8000 });
    },
    after: async (app) => { await call(app, 'window.__newSession()').catch(() => null); await backToChat(app); },
  },
  {
    id: 'chat-mcp-app', label: 'Chat: MCP App card', phase: 'app',
    hooks: ['__newSession', '__pushUser', '__pushAssistant', 'chatMcpApp'], globals: ['S'],
    async run(app) {
      await replyWith(app, `chatMcpApp(m, ${json(MCP_APP_FRAME)}, S.sessionId, S.log)`);
      await app.waitFor("!!document.querySelector('.chat-art:not(.loading) iframe.chat-art-frame')", 'the app frame', { timeout: 15000 });
      /* The page is a separate document: its height arrives by postMessage. */
      await app.waitSteady('.chat-art', { quietMs: 800 });
    },
    after: async (app) => { await call(app, 'window.__newSession()').catch(() => null); await backToChat(app); },
  },
  {
    id: 'task-board', label: 'Task board', phase: 'app',
    hooks: ['act', 'render'], globals: ['WB', 'S'],
    async run(app) {
      await call(app, "act('board:open')");
      await app.waitFor('WB.cards !== null || !!WB.error || WB.unsupported', 'the board to load', { timeout: 15000 });
      /* The agent's task store gives random ids and real times: stop the
         8 s re-read and show fixed cards instead. */
      await call(app, `clearInterval(WB.timer); WB.timer = null; WB.seq++; WB.error = null; WB.unsupported = false; WB.cards = ${json(BOARD_CARDS)}; render()`);
      await app.waitFor("document.querySelectorAll('.wb-lane').length === 5 && !!document.querySelector('.wb-card')", 'the board cards', { timeout: 8000 });
      await sleep(200);
    },
    check: "!!document.querySelector('.wb-card')",
    after: async (app) => { await call(app, "S.room = 'chat'; WB.cards = null; render()").catch(() => null); await backToChat(app); },
  },
  {
    id: 'trash-chat', label: 'Trash: a deleted chat, read only', phase: 'app',
    hooks: ['__newSession', '__pushUser', '__pushAssistant', 'render'], globals: ['TRASH', 'S'],
    async run(app) {
      /* A stored chat needs a model turn; the read-only view keys on the
         open chat's id being in Trash, so that is what is set. */
      await call(app, `window.__newSession(); window.__pushUser(${json(TRASH_QUESTION)}); window.__pushAssistant(${json(TRASH_ANSWER)});
        S.sessionId = ${json(TRASH_ENTRY.id)}; TRASH.entries = [${json(TRASH_ENTRY)}]; TRASH.loaded = true; TRASH.open = true; render()`);
      await app.waitFor("!!document.querySelector('.trash-ro') && !!document.querySelector('.sb-trashrow')", 'the read-only chat', { timeout: 8000 });
    },
    check: "!!document.querySelector('.trash-ro')",
    after: async (app) => { await call(app, 'TRASH.entries = []; TRASH.open = false; window.__newSession()').catch(() => null); await backToChat(app); },
  },
  {
    id: 'danger-confirm', label: 'Confirm with a danger button', phase: 'app',
    hooks: ['act', 'render'], globals: ['S'],
    async run(app) {
      await call(app, `S.alert = ${json(DANGER_ALERT)}; render()`);
      await app.waitFor("!!document.querySelector('.alertbox .btn-df')", 'the confirm', { timeout: 8000 });
    },
    after: async (app) => { await call(app, "act('close')").catch(() => null); await backToChat(app); },
  },
  {
    id: 'chat-window', label: 'Chat window (mini-chat.html)', phase: 'app',
    hooks: ['__newSession'], globals: ['atomic'],
    async run(app, { variant } = {}) {
      /* The quick-entry mini window opens only from the global hotkey, the
         menu or the tray. The chat window is the same page in a window of
         its own, opened here for an id with no stored chat: its frame,
         composer and the note it shows for a chat it cannot read. */
      await callAsync(app, `await window.atomic.chatPopoutOpen(${json(CHAT_WINDOW_ID)})`);
      const win = await attachWindow(app, /mini-chat\.html/);
      await pinPage(win);
      await setViewport(win, { ...CHAT_WINDOW_SIZE, scale: variant ? variant.scale : 1 });
      await win.waitFor("!!document.getElementById('mc-input')", 'the chat window composer', { timeout: 15000 });
      await sleep(500);
      return { target: win, viewport: CHAT_WINDOW_SIZE };
    },
    async after(app, { target } = {}) {
      /* A run that failed half way still leaves the window open: find it and close it. */
      const win = target || await attachWindow(app, /mini-chat\.html/, { timeout: 1500 }).catch(() => null);
      if (win) { await win.eval('window.close()').catch(() => null); detachWindow(win); }
      await sleep(300);
      /* The chat window told the main window its chat id (mini:session), and
         the main window drew a waiting "(empty)" row for it in Chats
         (mini-chat-handoff.js mchoStandIn). No chat is stored under that id
         and no turn runs to re-read the list, so the row would stay in every
         later shot: take it out. */
      await call(app, `if (typeof MCHO_KNOWN !== 'undefined') MCHO_KNOWN.delete(${json(CHAT_WINDOW_ID)});
        if (typeof PENDING_CHATS !== 'undefined') PENDING_CHATS.delete(${json(CHAT_WINDOW_ID)});
        if (typeof render === 'function') render()`).catch(() => null);
      await backToChat(app);
    },
  },
];
