/**
 * ATO-4567: what the upgrade offer must remember across launches.
 *
 * - `declinedId`: the person said "not now" to downloading this model
 *   (ATO-1475; the desktop keeps the same answer in userData). Not asked
 *   again for that model.
 * - `downloadingId`: a background download this offer started. A worker
 *   that outlives the TUI is adopted on the next launch, and an adopted
 *   chat download normally lands (switches) by itself; this id tells the
 *   adoption that the person asked to be asked first.
 *
 * A small file beside the config, not a config key: neither is a setting
 * the person edits, and a missing or broken file reads as "nothing said".
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface StarterUpgradeMemory {
  declinedId: string | null;
  downloadingId: string | null;
}

const EMPTY: StarterUpgradeMemory = { declinedId: null, downloadingId: null };

export function starterUpgradeMemoryPath(stateDir: string): string {
  return join(stateDir, "starter-upgrade.json");
}

export function readStarterUpgradeMemory(path: string): StarterUpgradeMemory {
  let body: unknown;
  try {
    body = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return EMPTY;
  }
  if (!body || typeof body !== "object") return EMPTY;
  const rec = body as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  return { declinedId: str(rec.declinedId), downloadingId: str(rec.downloadingId) };
}

/** Merge `patch` into the file. A write that fails is dropped: the offer still works for this run. */
export function writeStarterUpgradeMemory(path: string, patch: Partial<StarterUpgradeMemory>): void {
  const next = { ...readStarterUpgradeMemory(path), ...patch };
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`);
    renameSync(tmp, path);
  } catch {
    // Remembering is a courtesy; the worst case is one more question.
  }
}
