import { BrowserWindow, clipboard, ipcMain, Notification, screen, shell } from "electron";
import { join } from "node:path";

import { quickEntryBounds, quickEntryText, quickEntryWindowLevel } from "./quick-entry.js";
import { wireQuickEntryHotkey } from "./quick-entry-hotkey.js";
import { MINI_CHAT_SIZE, miniChatPagePath } from "./mini-chat.js";
import { keystrokesAllowed, pasteIntoFrontApp } from "./keystroke-clipboard-host.js";
import { activateApp } from "./replace-front-app-host.js";
import { pasteKeyLabel, replaceFocusMs } from "./replace-front-app.js";
import { replacePreview } from "./replace-preview.js";
import { replaceInSourceApp, replaceLabel, replacementText, type SourceApp } from "./replace-selection.js";
import { selectionMissNotice, type SelectionGrab, type SelectionNotice } from "./selected-text-grab.js";

/**
 * The Electron half of ATO-523 (quick-entry.ts holds the rest; the hotkey
 * and its Settings routes are quick-entry-hotkey.ts).
 *
 * The box is created when the hotkey is pressed and destroyed when it hides,
 * never kept hidden: a hidden window would count as "a window of the app",
 * so closing the main window off macOS would no longer quit, and the Dock
 * click would not bring the main window back (main.ts window-all-closed,
 * activate). What was typed and not sent is kept here and put back next time.
 *
 * The box has no connection of its own: Enter hands the text to the main
 * window, which starts a new chat and sends it the way a message typed in
 * its composer goes.
 *
 * ATO-1609: the window now loads the mini chat page (ATO-1063,
 * renderer/mini-chat.html) instead of the one-line box, the way ChatGPT's
 * companion window and Claude's quick entry work: the hotkey opens a small
 * chat that stays in front, the reply streams there, and "Open in big window"
 * moves it to the main window. The page keeps the unsent draft through
 * app:quickEntryOpened / app:quickEntryDraft as the box did. The same window
 * also opens from the menu (File › New Mini Chat) and the tray (`show`). The text waits here until the page takes it
 * (`app:quickEntryTake`): `app:quickEntry` only says there is one, and a
 * page that was still loading asks once it is up, so nothing is lost to a
 * window opened again from closed and nothing is sent twice.
 */

export interface QuickEntryWiring {
  userData: string;
  platform: NodeJS.Platform;
  smoke: boolean;
  probe: boolean;
  modelsTest: boolean;
  /** Shows and focuses the main window, creating it again when it was closed. */
  showMainWindow: () => BrowserWindow | null;
  /** ATO-2478: the main window as it is, not brought up; null when it is closed. */
  mainWindow?: () => BrowserWindow | null;
  log: (line: string) => void;
  /** ATO-985: the text selected in the app in front, read before the mini chat window takes the keyboard (selected-text-ipc.ts). */
  grabSelection?: () => Promise<SelectionGrab>;
}

const quickWindows = new WeakSet<BrowserWindow>();

const ACCESSIBILITY_PANE_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/** True for the quick-entry box: not "a window of the app" for the Dock reopen. */
export function isQuickEntryWindow(win: BrowserWindow): boolean {
  return quickWindows.has(win);
}

export function wireQuickEntry(w: QuickEntryWiring): { dispose: () => void; show: () => void } {
  let box: BrowserWindow | null = null;
  let draft = "";
  let pending: string | null = null;
  // ATO-2478: the waiting text goes to a new background chat, not the chat on screen.
  let pendingBackground = false;
  let selection: string | null = null;
  // ATO-2268: the app the selection came from, for "Replace in …" (ATO-2738: its window on Windows and Linux).
  let source: SourceApp | null = null;
  // ATO-2736: why the hotkey brought no selection, as the mini chat's one line (null: nothing to say).
  let notice: SelectionNotice | null = null;
  let opening = false;
  /* ATO-2750: true while Replace has the box out of sight and the source
     app in front. That switch blurs the box; the blur must not destroy it,
     or a failed paste has no window to come back to. */
  let replacing = false;
  /* The mini chat's "Allow access" sent the user to System Settings. That
     blurs the box too; it stays up (out of the way) until it has the focus
     again, so the "Access granted" line has somewhere to show. */
  let granting = false;
  let disposed = false;

  const hide = () => {
    const b = box;
    box = null;
    selection = null;
    source = null;
    notice = null;
    replacing = false;
    granting = false;
    if (b && !b.isDestroyed()) b.destroy();
  };

  const open = () => {
    if (box && !box.isDestroyed()) {
      /* A second press while it shows: the hotkey toggles, as Spotlight's does.
         Not when it was left up for System Settings: then the press comes
         from the app with the new selection, so the box opens again with it. */
      const regrab = granting && !box.isFocused();
      hide();
      if (!regrab) return;
    }
    if (opening) return;
    if (!w.grabSelection) { create(null); return; }
    /* ATO-985: the copy has to reach the app in front, so it runs before
       the box exists and takes the keyboard. */
    opening = true;
    void w.grabSelection().catch((): SelectionGrab => ({ selection: null, miss: "failed" })).then((grab) => {
      opening = false;
      if (!disposed) create(grab.selection, selectionMissNotice(grab.miss));
    });
  };

  const create = (sel: SelectionGrab["selection"], why: typeof notice = null) => {
    selection = sel ? sel.text : null;
    source = sel ? sel.app : null;
    notice = why;
    const cursor = screen.getCursorScreenPoint();
    const bounds = quickEntryBounds(cursor, screen.getAllDisplays().map((d) => ({ bounds: d.bounds, workArea: d.workArea })), MINI_CHAT_SIZE);
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: "#191C21",
      title: "Mini Chat",   // ATO-2750: the name the menu and the tray use (New Mini Chat)
      /* macOS: a panel takes the keyboard without bringing the app (and its
         main window) to the front, over full-screen apps too. */
      ...(w.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: {
        preload: join(__dirname, "..", "preload", "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });
    quickWindows.add(win);
    box = win;
    win.setAlwaysOnTop(true, quickEntryWindowLevel(w.platform));
    if (w.platform === "darwin") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    // Clicking another app puts the box away; the typed text waits for next time.
    win.on("blur", () => { if (box === win && !replacing && !granting) hide(); });
    win.on("focus", () => { if (box === win) granting = false; });
    win.on("closed", () => { if (box === win) box = null; });
    win.once("ready-to-show", () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    void win.loadFile(miniChatPagePath(__dirname)).catch(() => {});
  };
  // The menu and tray item: brings the window up, never toggles it away.
  const show = () => {
    if (box && !box.isDestroyed()) {
      box.show();
      box.focus();
      return;
    }
    /* ATO-985: no selected text from here. The app in front is this one
       (the menu) or the taskbar (the tray), not the one the user was in. */
    if (!opening) create(null);
  };

  const hotkey = wireQuickEntryHotkey(w, open);

  // The box's own page.
  ipcMain.handle("app:quickEntryOpened", () => ({
    draft,
    label: hotkey.label(),
    replace: source ? replaceLabel(source) : null,
    // The app the selection came from, for the chip's "from Safari".
    app: source && source.name ? source.name : null,
    platform: w.platform,
    selection,
    notice,
  }));
  /* The line's "Allow access" on macOS: the Accessibility pane itself, the
     mini chat left up so it can say when the permission lands. */
  ipcMain.handle("app:quickEntryOpenAccessibility", (event) => {
    if (w.platform !== "darwin" || !box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false };
    granting = true;
    // Puts Atomic Agent in the list, so the user only has to switch it on.
    if (!keystrokesAllowed(false)) keystrokesAllowed(true);
    return shell.openExternal(ACCESSIBILITY_PANE_URL).then(() => ({ ok: true }), () => { granting = false; return { ok: false }; });
  });
  // Asked every few seconds while the permission line shows (asking is cheap, it never prompts).
  ipcMain.handle("app:quickEntryTrust", (event) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { trusted: false };
    return { trusted: w.platform !== "darwin" || keystrokesAllowed(false) };
  });
  // The failed read's "Paste": the clipboard into the message box. Only from the mini chat.
  ipcMain.handle("app:quickEntryPaste", async (event) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { text: "" };
    // Electron 44: readText() is async.
    const text = await clipboard.readText();
    return { text: String(text || "").slice(0, 20_000) };
  });
  /* ATO-2736: the line's button. Settings › General in the main window,
     where "Use selected text" and its Accessibility button are. */
  ipcMain.handle("app:quickEntryOpenSettings", (event) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false };
    hide();
    const main = w.showMainWindow();
    if (!main || main.isDestroyed()) return { ok: false };
    const go = () => { if (!main.isDestroyed()) main.webContents.send("app:menu", "settings:general"); };
    if (main.webContents.isLoading()) main.webContents.once("did-finish-load", go);
    else go();
    return { ok: true };
  });
  ipcMain.on("app:quickEntryDraft", (_event, text: unknown) => { draft = typeof text === "string" ? text.slice(0, 20_000) : ""; });
  ipcMain.on("app:quickEntryHide", () => hide());
  /* ATO-2268: an answer put back in place of the selection, in the app it
     came from (replace-selection.ts). Only from the mini chat that has it. */
  ipcMain.handle("app:quickEntryReplace", (event, raw: unknown) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false, hidden: false, error: "This window cannot replace text." };
    return replaceInSourceApp({
      allowed: (prompt) => keystrokesAllowed(prompt),
      /* ATO-2750: out of sight while the paste runs, not destroyed, so a
         failed paste brings it back with the line and "Copy answer". */
      hide: () => { replacing = true; if (box && !box.isDestroyed()) box.hide(); },
      bringBack: () => {
        replacing = false;
        if (!box || box.isDestroyed()) return false;
        box.show();
        box.focus();
        return true;
      },
      close: hide,
      activate: activateApp,
      sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
      paste: pasteIntoFrontApp,
      copy: (text) => clipboard.writeText(text),
      notify: (body) => {
        try { if (Notification.isSupported()) new Notification({ title: "Atomic Agent", body, silent: true }).show(); } catch { /* no notifications */ }
      },
    }, source, raw, { focusMs: replaceFocusMs(source), pasteKey: pasteKeyLabel(w.platform), selection }).finally(() => { replacing = false; });
  });
  // ATO-2750: "Copy answer" beside a failed Replace. Only from the mini chat.
  ipcMain.handle("app:quickEntryCopy", (event, raw: unknown) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false };
    const text = replacementText(raw, selection);   // ATO-2738: the same text Replace pastes
    if (!text) return { ok: false };
    clipboard.writeText(text);
    return { ok: true };
  });
  /* ATO-2738: before anything is pasted, what the selection was and what
     the answer will put there (the same text the paste sends, the model's
     lead-in already off), shown by the mini chat with Replace / Cancel. */
  ipcMain.handle("app:quickEntryReplacePreview", (event, raw: unknown) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false, error: "This window cannot replace text." };
    return replacePreview(selection, source, raw);
  });
  ipcMain.handle("app:quickEntrySubmit", (_event, raw: unknown) => {
    const text = quickEntryText(raw);
    if (!text) return { ok: false };
    draft = "";
    pending = text;
    pendingBackground = false;
    hide();
    const main = w.showMainWindow();
    if (!main || main.isDestroyed()) return { ok: false };
    // A page still loading has no listener yet; it takes the text when it is up.
    if (!main.webContents.isLoading()) main.webContents.send("app:quickEntry");
    return { ok: true };
  });
  /* ATO-2478: ⌘↩ in the mini chat. The text starts a new chat in the
     background in the main window (renderer/background-chat.js), which is
     not brought up: the person stays in the app they were in. Only a main
     window that is closed is opened again, since the chat runs there. */
  ipcMain.handle("app:quickEntryBackground", (event, raw: unknown) => {
    if (!box || box.isDestroyed() || event.sender !== box.webContents) return { ok: false };
    const text = quickEntryText(raw);
    if (!text) return { ok: false };
    draft = "";
    pending = text;
    pendingBackground = true;
    hide();
    const have = w.mainWindow ? w.mainWindow() : null;
    const main = have && !have.isDestroyed() ? have : w.showMainWindow();
    if (!main || main.isDestroyed()) return { ok: false };
    if (!main.webContents.isLoading()) main.webContents.send("app:quickEntry");
    return { ok: true };
  });
  // The main window's page: the text waiting, once.
  ipcMain.handle("app:quickEntryTake", () => {
    const text = pending;
    const background = pendingBackground;
    pending = null;
    pendingBackground = false;
    return text ? { text, background } : null;
  });

  return {
    dispose: () => {
      disposed = true;
      hotkey.dispose();
      hide();
    },
    show,
  };
}
