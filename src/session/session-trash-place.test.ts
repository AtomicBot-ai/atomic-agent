import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionStore } from "./session-store.js";
import { createEmptySessionState } from "./session-state.js";
import { putChatBackInFolder, readChatFolderOf } from "./session-trash-folder.js";
import {
  coerceTrashPlace,
  mergeTrashPlaces,
  readTrashPlace,
  withTrashPlaceMetadata,
} from "./session-trash-place.js";
import { parseStoredTrashPlace, readSessionTrashed, withStoredTrashed } from "./session-trashed.js";

// ATO-3925: where a chat sat when it went to Trash, kept on the session.
describe("Trash place", () => {
  it("keeps only well-formed fields", () => {
    expect(coerceTrashPlace({ pinned: true, archived: true, folder: "fwork" })).toEqual({
      pinned: true,
      archived: true,
      folder: "fwork",
    });
    expect(coerceTrashPlace({ pinned: "yes", archived: 1, folder: "../x" })).toEqual({});
    expect(coerceTrashPlace(null)).toEqual({});
    expect(coerceTrashPlace([true])).toEqual({});
  });

  it("merges two places field by field, the first one's folder first", () => {
    expect(mergeTrashPlaces({ pinned: true, folder: "fa" }, { archived: true, folder: "fb" })).toEqual({
      pinned: true,
      archived: true,
      folder: "fa",
    });
    expect(mergeTrashPlaces({}, { folder: "fb" })).toEqual({ folder: "fb" });
  });

  it("stores a place and drops the key for an empty one", () => {
    const meta = withTrashPlaceMetadata({ title: "t" }, { folder: "fwork" });
    expect(readTrashPlace(meta)).toEqual({ folder: "fwork" });
    expect(withTrashPlaceMetadata(meta, {})).toEqual({ title: "t" });
    expect(withTrashPlaceMetadata(meta, null)).toEqual({ title: "t" });
  });

  it("goes into Trash with the chat, keeps the first place on a second move in, and leaves on restore", () => {
    const store = new SessionStore({ dbFile: ":memory:" });
    store.save(createEmptySessionState({ id: "s-1", workingDir: "/w" }));
    store.setSessionTrashed("s-1", true, 1_000, { pinned: true, folder: "fwork" });
    expect(readTrashPlace(store.load("s-1")?.metadata)).toEqual({ pinned: true, folder: "fwork" });
    store.setSessionTrashed("s-1", true, 2_000, { archived: true });
    expect(readTrashPlace(store.load("s-1")?.metadata)).toEqual({ pinned: true, folder: "fwork" });
    store.setSessionTrashed("s-1", false, 3_000);
    expect(store.load("s-1")?.metadata?.trashedPlace).toBeUndefined();
    store.close();
  });

  it("keeps the place when a copy read before the move is saved after it (stale write)", () => {
    const store = new SessionStore({ dbFile: ":memory:" });
    store.save(createEmptySessionState({ id: "s-1", workingDir: "/w" }));
    const stale = store.load("s-1");
    if (stale === null) throw new Error("no session");
    store.setSessionTrashed("s-1", true, 1_000, { folder: "fabc" });
    store.save(stale);
    expect(readSessionTrashed(store.load("s-1")?.metadata)).toBe(true);
    expect(readTrashPlace(store.load("s-1")?.metadata)).toEqual({ folder: "fabc" });
    store.close();
  });

  it("re-applies the stored place with the stored flag, and leaves the copy's place when none was read", () => {
    const next = { ...createEmptySessionState({ id: "s-1", workingDir: "/w" }), metadata: { trashedSetAt: 10 } };
    const stored = { chatTrashed: true, chatTrashedSetAt: 20, chatTrashedPlace: { pinned: true as const } };
    expect(readTrashPlace(withStoredTrashed(next, stored).metadata)).toEqual({ pinned: true });
    const out = { chatTrashed: false, chatTrashedSetAt: 20, chatTrashedPlace: {} };
    const placed = { ...next, metadata: { trashedSetAt: 10, trashedPlace: { folder: "fx" } } };
    expect(withStoredTrashed(placed, out).metadata?.trashedPlace).toBeUndefined();
    expect(readTrashPlace(withStoredTrashed(placed, { chatTrashed: true, chatTrashedSetAt: 20 }).metadata)).toEqual({
      folder: "fx",
    });
    expect(parseStoredTrashPlace('{"folder":"fabc","archived":true}')).toEqual({ folder: "fabc", archived: true });
    expect(parseStoredTrashPlace("not json")).toEqual({});
    expect(parseStoredTrashPlace(null)).toEqual({});
  });
});

describe("Trash place: the chat folder", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const folders = (chats: Record<string, string | null>) => {
    dir = mkdtempSync(join(tmpdir(), "atomic-agent-trash-folder-"));
    writeFileSync(
      join(dir, "chat-folders.json"),
      JSON.stringify({ version: 1, folders: [{ id: "fwork", name: "Work", collapsed: false }], chats }),
    );
    return dir;
  };
  const chatsIn = (stateDir: string) =>
    (JSON.parse(readFileSync(join(stateDir, "chat-folders.json"), "utf8")) as { chats: Record<string, unknown> }).chats;

  it("reads the folder a chat is in, and nothing for a missing file", () => {
    const stateDir = folders({ "s-1": "fwork", "s-2": null });
    expect(readChatFolderOf(stateDir, "s-1")).toBe("fwork");
    expect(readChatFolderOf(stateDir, "s-2")).toBeUndefined();
    expect(readChatFolderOf(join(stateDir, "nope"), "s-1")).toBeUndefined();
  });

  it("puts a chat back in its folder when the folder exists and the chat has no place now", () => {
    const stateDir = folders({});
    expect(putChatBackInFolder(stateDir, "s-1", "fwork")).toBe(true);
    expect(chatsIn(stateDir)).toEqual({ "s-1": "fwork" });
  });

  it("skips a folder deleted meanwhile and a chat the person filed again", () => {
    const stateDir = folders({ "s-2": null });
    expect(putChatBackInFolder(stateDir, "s-1", "fgone")).toBe(false);
    expect(putChatBackInFolder(stateDir, "s-2", "fwork")).toBe(false);
    expect(chatsIn(stateDir)).toEqual({ "s-2": null });
  });
});
