/**
 * ATO-2391: how the pet's Allow once / Deny reaches the agent (pet-ipc.ts
 * picks the request; this sends the answer).
 *
 * When the main window's page is up, the click is handed to it
 * (pet:relayAnswer) and its card is answered by its own code
 * (renderer/pet-relay.js → answerLive); the page replies on
 * pet:relayResult. Only when no page is up, or the page holds no card for
 * the request, the answer goes through agent:approve's own function
 * (`approve`). Never both: a relay the page did not confirm in time is
 * reported, not sent again.
 */

import { ipcMain, type BrowserWindow, type WebContents } from "electron";

import type { PetDecision } from "./pet-events.js";

export interface PetAnswerWiring {
  /** The main window as it is now, or null. */
  mainWindow: () => BrowserWindow | null;
  isMain: (wc: WebContents) => boolean;
  /** agent:approve's own function (main.ts approveFromUi). */
  approve: (approvalId: string, decision: PetDecision) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
}

export type PetAnswer = (approvalId: string, decision: PetDecision, gone: () => void) => Promise<{ ok: boolean; error?: string }>;

const RELAY_TIMEOUT_MS = 4_000;

type RelayResult = { handled: boolean; ok?: boolean; error?: string };

/** The resolve route's error, a string or `{message}` (renderer.js approvalNotWaiting reads it the same way). */
function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  const m = e && typeof e === "object" ? (e as { message?: unknown }).message : undefined;
  return typeof m === "string" ? m : "";
}

/** Wires pet:relayResult and returns the answer function; `gone` runs when the agent says the request is no longer waiting. */
export function wirePetAnswerRelay(w: PetAnswerWiring): PetAnswer {
  const relays = new Map<string, (r: RelayResult) => void>();
  let relaySeq = 0;

  const relay = (approvalId: string, decision: PetDecision): Promise<RelayResult> => {
    const main = w.mainWindow();
    if (!main || main.isDestroyed() || main.webContents.isLoading()) return Promise.resolve({ handled: false });
    const reqId = `pet-${Date.now()}-${++relaySeq}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        relays.delete(reqId);
        resolve({ handled: true, ok: false, error: "No answer from the main window. Open Atomic Agent to check." });
      }, RELAY_TIMEOUT_MS);
      relays.set(reqId, (r) => { clearTimeout(t); relays.delete(reqId); resolve(r); });
      main.webContents.send("pet:relayAnswer", { reqId, approvalId, decision: decision === "allow-once" ? "allow" : "deny" });
    });
  };

  ipcMain.on("pet:relayResult", (event, raw: unknown) => {
    if (!w.isMain(event.sender)) return;
    const r = raw && typeof raw === "object" ? (raw as { reqId?: unknown; handled?: unknown }) : {};
    const done = typeof r.reqId === "string" ? relays.get(r.reqId) : undefined;
    done?.({ handled: r.handled === true });
  });

  return async (approvalId, decision, gone) => {
    const relayed = await relay(approvalId, decision);
    if (relayed.handled) return { ok: relayed.ok !== false, ...(relayed.error ? { error: relayed.error } : {}) };
    const res = await w.approve(approvalId, decision);
    const data = res.data && typeof res.data === "object" ? (res.data as { resolved?: unknown; error?: unknown }) : null;
    if (res.ok && data?.resolved === true) return { ok: true };
    if (/not pending/i.test(`${errorText(data?.error)} ${res.error ?? ""}`)) {
      gone();
      return { ok: false, error: "This request is no longer waiting." };
    }
    return { ok: false, error: "The agent did not take the answer. Open Atomic Agent to answer it." };
  };
}
