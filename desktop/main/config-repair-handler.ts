/**
 * ATO-2769 — the Repair settings request, without Electron so it can be
 * tested (config-repair-ipc.ts wires it to `agent:repairConfig`).
 *
 * Runs once per refusal and one at a time: while a repair's restart is in
 * flight a second request answers `busy`, and a refusal already repaired
 * answers `not_named` until the agent refuses again. The value is removed
 * only when the file still holds what the agent refused (`changed`
 * otherwise, nothing touched).
 */

import { isRepairableRefusal, repairConfigFile, type InvalidConfigField, type RepairResult } from "./config-repair.js";
import type { ConfigRefusalTracker } from "./config-refusal.js";

export interface RepairHandlerDeps {
  configPath(): string;
  /** The field the agent's last exit named, or null. */
  lastInvalidField(): InvalidConfigField | null;
  refusals: ConfigRefusalTracker;
  /** Stops and starts the agent, answering its status (the same as Restart agent). */
  restart(): Promise<unknown>;
  /** A line for the Diagnostics pane and agent.log. */
  say(line: string): void;
  now?(): Date;
}

export type RepairAnswer =
  | { ok: true; backup: string; status: unknown }
  | { ok: false; reason: "busy" | "not_named" }
  | Extract<RepairResult, { ok: false }>;

export function createRepairConfigHandler(deps: RepairHandlerDeps): (field: unknown) => Promise<RepairAnswer> {
  let inFlight = false;
  return async (field) => {
    if (inFlight) return { ok: false, reason: "busy" };
    const named = deps.lastInvalidField();
    if (!named || typeof field !== "string" || field !== named.field) return { ok: false, reason: "not_named" };
    const refusal = deps.refusals.claim(named);
    if (!refusal) return { ok: false, reason: "not_named" };
    // ATO-3959: a clash between entries, or a value the file does not hold, is not removed.
    if (!isRepairableRefusal(refusal, refusal.value)) {
      deps.say(`[desktop] did not repair the settings file at ${field}: removing it would not fix ${refusal.reason}`);
      return { ok: false, reason: "not_repairable" };
    }
    inFlight = true;
    try {
      const res = repairConfigFile(deps.configPath(), field, deps.now?.() ?? new Date(), refusal.value);
      if (!res.ok) {
        deps.say(`[desktop] did not repair the settings file at ${field}: ${res.reason}`);
        return res;
      }
      deps.say(`[desktop] removed the invalid setting ${field}; the previous file is kept as ${res.backup}`);
      const status = await deps.restart();
      return { ok: true, backup: res.backup, status };
    } finally {
      inFlight = false;
    }
  };
}
