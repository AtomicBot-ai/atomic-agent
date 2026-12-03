/**
 * ATO-2769 — the give-up card's two ways out of a settings file the agent
 * refuses (config-repair.ts):
 *
 *   agent:openConfig()          → { ok: true } | { ok: false, reason }
 *       opens config.json in the system's editor for .json files;
 *   agent:repairConfig(field)   → { ok: true, backup, status } | { ok: false, reason }
 *       keeps a dated copy, removes the value the agent named, starts the agent.
 *
 * The field must be the one the agent itself named on its last exit
 * (`lastInvalidField`): the window cannot ask to delete any other path. The
 * rules for when a repair runs (once per refusal, one at a time, only while
 * the file still holds the refused value) live in config-repair-handler.ts.
 */

import { ipcMain, shell } from "electron";

import { createRepairConfigHandler, type RepairHandlerDeps } from "./config-repair-handler.js";

export type ConfigRepairDeps = RepairHandlerDeps;

export function wireConfigRepairIpc(deps: ConfigRepairDeps): void {
  ipcMain.handle("agent:openConfig", async () => {
    const err = await shell.openPath(deps.configPath());
    return err ? { ok: false, reason: err } : { ok: true };
  });
  const repair = createRepairConfigHandler(deps);
  ipcMain.handle("agent:repairConfig", (_event, field: unknown) => repair(field));
}
