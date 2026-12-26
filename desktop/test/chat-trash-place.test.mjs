// ATO-3932 (follow-up to core #2183 / ATO-3925): the window tells the agent
// where a chat sat when it goes to Trash (POST /api/sessions/{id}/trashed
// `place`), and a chat restored in the terminal gets its pin back in the
// window, with the folders read again before this window can save its old
// copy of chat-folders.json over the folder the terminal put back.
// Run: npm run build && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const M = require("../out/main/chat-trash.js");
const S = require("../out/main/chat-trash-sync.js");
const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 3, 12);

test("a move to Trash sends the place; a move out and an empty place send only trashed", async () => {
  const calls = [];
  const route = async (...args) => { calls.push(args); return { status: 200, body: null }; };
  assert.equal(await M.stampTrashed(route, "s1", true, { pinned: true, archived: true, folder: "f1" }), null);
  assert.deepEqual(calls[0][3], { trashed: true, place: { pinned: true, archived: true, folder: "f1" } });
  await M.stampTrashed(route, "s1", true, {});
  assert.deepEqual(calls[1][3], { trashed: true });
  await M.stampTrashed(route, "s1", false, { pinned: true });
  assert.deepEqual(calls[2][3], { trashed: false });
  // Malformed fields are not sent.
  await M.stampTrashed(route, "s1", true, { pinned: "yes", folder: "" });
  assert.deepEqual(calls[3][3], { trashed: true });
});

test("the put route stamps with the place it saves", () => {
  const ipc = src("../main/chat-trash-ipc.ts");
  const put = ipc.slice(ipc.indexOf('ipcMain.handle("chatTrash:put"'), ipc.indexOf('ipcMain.handle("chatTrash:restore"'));
  assert.match(put, /await stamp\(id, true, place\)/);
  assert.match(ipc, /restored: followed \? followed\.restored : \[\]/);
});

test("a chat restored in the terminal comes back with its place fields", async () => {
  const entries = [{ id: "a", title: "A", deletedAt: NOW, pinned: true, folder: "f1" }, { id: "b", title: "B", deletedAt: NOW }];
  const rows = [{ id: "a", title: "A", trashed: false, trashedAt: null }, { id: "b", title: "B", trashed: true, trashedAt: NOW }];
  const out = await S.followAgentTrash(entries, rows, { migrated: true, now: NOW, stamp: async () => null });
  assert.deepEqual(out.dropped, ["a"]);
  assert.deepEqual(out.restored, [{ id: "a", title: "A", deletedAt: NOW, pinned: true, folder: "f1" }]);
});

test("the window rereads the folders first, then puts the pin back and saves it once", async () => {
  const order = [];
  const c = {
    BR: { chatTrashList: async () => ({ ok: true, entries: [], restored: [{ id: "s1", title: "T", deletedAt: NOW, pinned: true }, { id: "s2", title: "U", deletedAt: NOW }] }) },
    S: { alert: null }, SESSIONS: [], esc: (s) => String(s), ic: () => "",
    PREFS: { pinned: ["other"], archived: [] }, FOLDERS: { state: { folders: [], chats: {}, auto: {} } },
    saves: 0,
  };
  c.loadFolders = async () => { order.push("folders"); c.FOLDERS.state = { folders: [{ id: "f1" }], chats: { s1: "f1" }, auto: {} }; };
  c.archiveSet = (list) => list; c.folderById = () => null; c.folderPut = () => false;
  c.savePrefs = () => { order.push("prefs:" + c.PREFS.pinned.join(",")); c.saves++; };
  c.render = () => {}; c.nameVisibleSessions = () => {}; c.toast = () => {};
  vm.createContext(c);
  vm.runInContext(src("../renderer/chat-trash.js"), c);
  await vm.runInContext("chatTrashLoad()", c);
  assert.deepEqual(order, ["folders", "prefs:s1,other"]);
  assert.equal(c.saves, 1);
  // The folder is the terminal's, read back, not this window's old copy.
  assert.equal(c.FOLDERS.state.chats.s1, "f1");
});
