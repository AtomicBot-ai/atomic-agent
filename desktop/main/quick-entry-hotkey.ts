/**
 * ATO-523: the global hotkey of the mini chat window and its Settings ›
 * General row (quick-entry.ts holds the pure parts; quick-entry-window.ts
 * the window the hotkey opens).
 *
 *   app:quickEntryGet    the row reads {enabled, accelerator, label, state, error}
 *   app:quickEntrySet    the row changes the switch or the combo
 *   app:quickEntryPause  while Settings records a new combo, the old one does not open the box
 */

import { globalShortcut, ipcMain } from "electron";

import {
  acceleratorLabel,
  quickEntrySkipReason,
  quickEntryStateLine,
  QuickEntryShortcut,
  readQuickEntryPref,
  settleQuickEntrySet,
  writeQuickEntryPref,
  type QuickEntryPref,
} from "./quick-entry.js";

export interface QuickEntryHotkeyWiring {
  userData: string;
  platform: NodeJS.Platform;
  smoke: boolean;
  probe: boolean;
  modelsTest: boolean;
  log: (line: string) => void;
}

export interface QuickEntryHotkey {
  /** The combo as the mini chat shows it, e.g. ⌘⇧Space. */
  label: () => string;
  dispose: () => void;
}

/** Registers the hotkey (pressing it runs `open`) and the Settings routes. */
export function wireQuickEntryHotkey(w: QuickEntryHotkeyWiring, open: () => void): QuickEntryHotkey {
  let pref: QuickEntryPref = readQuickEntryPref(w.userData);

  const shortcut = new QuickEntryShortcut(
    {
      register: (acc, cb) => globalShortcut.register(acc, cb),
      unregister: (acc) => globalShortcut.unregister(acc),
      isRegistered: (acc) => globalShortcut.isRegistered(acc),
    },
    open,
    quickEntrySkipReason({ smoke: w.smoke, probe: w.probe, modelsTest: w.modelsTest, envOff: process.env.ATOMIC_AGENT_NO_GLOBAL_SHORTCUT === "1" }),
  );

  const describe = () => {
    const st = shortcut.state();
    return {
      ok: true,
      enabled: pref.enabled,
      accelerator: pref.accelerator,
      label: acceleratorLabel(pref.accelerator, w.platform),
      state: st.state,
      error: quickEntryStateLine(st),
    };
  };

  const first = shortcut.apply(pref);
  if (first.state === "taken") w.log(`[desktop] quick entry: ${pref.accelerator} is taken by another app`);
  else if (first.state === "invalid") w.log(`[desktop] quick entry: ${pref.accelerator} cannot be used (${first.error})`);

  // Settings › General.
  ipcMain.handle("app:quickEntryGet", () => describe());
  ipcMain.handle("app:quickEntrySet", (_event, patch: unknown) => {
    const out = settleQuickEntrySet(pref, patch, shortcut, (p) => writeQuickEntryPref(w.userData, p));
    pref = out.pref;
    return out.ok ? describe() : { ...describe(), ok: false, error: out.error };
  });
  // While Settings records a new combo, the old one does not open the box.
  ipcMain.handle("app:quickEntryPause", (_event, paused: unknown) => {
    if (paused === true) shortcut.pause();
    else shortcut.apply(pref);
    return describe();
  });

  return {
    label: () => acceleratorLabel(pref.accelerator, w.platform),
    dispose: () => shortcut.dispose(),
  };
}
