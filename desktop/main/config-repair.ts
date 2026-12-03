/**
 * ATO-2769 — a way out when the agent will not start because of its settings
 * file.
 *
 * The agent refuses a config.json that fails its schema with
 * `ConfigValidationError` ("invalid config: <field>: <reason>",
 * src/config/config-validation-error.ts) and exits. The app restarted it
 * three times into the same refusal, then showed "The agent's settings file
 * could not be read." with a Restart button that failed the same way: the
 * only way out was to find and hand-edit a file the person never saw
 * (Sentry CLI-HJ, 46 events).
 *
 * This reads the field the agent named out of its last lines, so the card
 * can say which setting is wrong, and repairs the file the way VS Code and
 * Cursor treat a broken settings.json: the file is kept as a dated copy
 * beside it first, then only the value at that path is removed, so the
 * agent's own default applies to it on the next start. Nothing else in the
 * file changes. A file that is not JSON at all is not touched: only opening
 * it is offered (the agent's `doctor` takes the same line, "doctor does not
 * guess at broken JSON").
 *
 * The field and reason are the agent's own words about a config path, never
 * a value, and stay on this machine (the Sentry report keeps only the
 * category, sentry/exit-reason.ts).
 */

import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** What the agent said was wrong with its settings. */
export interface InvalidConfigField {
  field: string;
  reason: string;
}

const INVALID_RE = /invalid config: ([A-Za-z0-9_$.[\]-]{1,200}): (.{1,300}?)\s*$/;

/** The newest `invalid config: <field>: <reason>` in the agent's lines, or null. */
export function invalidConfigFieldOf(lines: readonly string[]): InvalidConfigField | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = INVALID_RE.exec(String(lines[i] ?? ""));
    if (m) return { field: m[1]!, reason: m[2]! };
  }
  return null;
}

/** The card's cause line for an invalid setting. */
export function invalidConfigSentence(bad: InvalidConfigField): string {
  return `The agent's settings file has an invalid value at ${bad.field} (${bad.reason}).`;
}

/** `llm.providers[2].baseUrl` → ["llm", "providers", 2, "baseUrl"]; null when it is not a plain path. */
export function configPathSegments(field: string): Array<string | number> | null {
  const out: Array<string | number> = [];
  for (const part of field.split(".")) {
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part);
    if (!m) return null;
    if (m[1]) out.push(m[1]);
    else if (!m[2]) return null;
    for (const idx of m[2]!.match(/\d+/g) ?? []) out.push(Number(idx));
  }
  return out.length > 0 ? out : null;
}

/**
 * Removes the value at `field` from `tree` in place: an object key is
 * deleted, an array element spliced out. False when the path does not lead
 * to a value (nothing to remove), so the caller never writes an unchanged file.
 */
export function removeConfigPath(tree: unknown, field: string): boolean {
  const path = configPathSegments(field);
  if (!path || typeof tree !== "object" || tree === null) return false;
  let node: unknown = tree;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    if (typeof node !== "object" || node === null) return false;
    node = (node as Record<string | number, unknown>)[key];
  }
  const last = path[path.length - 1]!;
  if (Array.isArray(node) && typeof last === "number") {
    if (last >= node.length) return false;
    node.splice(last, 1);
    return true;
  }
  if (typeof node === "object" && node !== null && !Array.isArray(node) && typeof last === "string") {
    if (!Object.prototype.hasOwnProperty.call(node, last)) return false;
    delete (node as Record<string, unknown>)[last];
    return true;
  }
  return false;
}

/** The copy's name: `config.json.broken-20261203-141502`. */
export function brokenCopyPath(configPath: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `${configPath}.broken-${stamp}`;
}

export type RepairResult =
  | { ok: true; backup: string }
  | { ok: false; reason: "unreadable" | "not_json" | "no_such_value" | "write_failed" };

/** Keeps a dated copy of config.json, then removes the value at `field` from it. */
export function repairConfigFile(configPath: string, field: string, at: Date = new Date()): RepairResult {
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf8");
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  let tree: unknown;
  try {
    tree = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "not_json" };
  }
  if (!removeConfigPath(tree, field)) return { ok: false, reason: "no_such_value" };
  const backup = brokenCopyPath(configPath, at);
  try {
    copyFileSync(configPath, backup);
    const tmp = `${configPath}.repair-tmp`;
    writeFileSync(tmp, `${JSON.stringify(tree, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, configPath);
  } catch {
    return { ok: false, reason: "write_failed" };
  }
  return { ok: true, backup };
}
