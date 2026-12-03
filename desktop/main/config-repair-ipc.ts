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
 * (`lastInvalidField`): the window cannot ask to delete any other path.
 */

import { ipcMain, shell } from "electron";

import { repairConfigFile, type InvalidConfigField } from "./config-repair.js";

export interface ConfigRepairDeps {
  configPath(): string;
  /** The field the agent's last exit named, or null. */
  lastInvalidField(): InvalidConfigField | null;
  /** Stops and starts the agent, answering its status (the same as Restart agent). */
  restart(): Promise<unknown>;
  /** A line for the Diagnostics pane and agent.log. */
  say(line: string): void;
}

export function wireConfigRepairIpc(deps: ConfigRepairDeps): void {
  ipcMain.handle("agent:openConfig", async () => {
    const err = await shell.openPath(deps.configPath());
    return err ? { ok: false, reason: err } : { ok: true };
  });
  ipcMain.handle("agent:repairConfig", async (_event, field: unknown) => {
    const named = deps.lastInvalidField();
    if (!named || typeof field !== "string" || field !== named.field) return { ok: false, reason: "not_named" };
    const res = repairConfigFile(deps.configPath(), field);
    if (!res.ok) {
      deps.say(`[desktop] could not repair the settings file at ${field}: ${res.reason}`);
      return res;
    }
    deps.say(`[desktop] removed the invalid setting ${field}; the previous file is kept as ${res.backup}`);
    const status = await deps.restart();
    return { ok: true, backup: res.backup, status };
  });
}
