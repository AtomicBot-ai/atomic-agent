/**
 * ATO-2818: the route behind Settings › Models › Fusion › "Send tasks too
 * big for this machine to the cloud" (renderer/fusion-auto-place.js).
 *
 *   cli:fusionAutoPlace  { on?: boolean, providerId?: string | null }
 *
 * One hold of the config lock: read, plan (fusion-auto-place.ts), write
 * with `--expect-sha256`, as the workers' reasoning level does
 * (fusion-reasoning-ipc.ts). The agent reads the switch from its cached
 * config, so the window says it applies after Restart Agent Runtime.
 */

import { ipcMain } from "electron";

import { CONFIG_CHANGED_ELSEWHERE, rewriteWholeConfig } from "./agent-cli.js";
import { parseAutoPlaceChoice, planAutoPlace, type AutoPlaceState } from "./fusion-auto-place.js";

export type AutoPlaceAnswer =
  | { ok: true; changed: boolean; after: AutoPlaceState }
  | { ok: false; error: string; refusal?: string };

export async function setFusionAutoPlace(payload: unknown): Promise<AutoPlaceAnswer> {
  const choice = parseAutoPlaceChoice(payload);
  if (choice === null) return { ok: false, error: "send on (true or false) and/or a provider id or null" };
  const res = await rewriteWholeConfig((cfg) => planAutoPlace(cfg, choice));
  const v = res.verdict;
  if (v?.refusal) return { ok: false, error: v.refusal, refusal: v.refusal };
  if (!res.ok) return { ok: false, error: res.error ?? CONFIG_CHANGED_ELSEWHERE };
  return { ok: true, changed: res.changed, after: v ? v.after : { on: false, providerId: null } };
}

export function wireFusionAutoPlaceIpc(): void {
  ipcMain.handle("cli:fusionAutoPlace", (_event, payload: unknown) => setFusionAutoPlace(payload));
}
