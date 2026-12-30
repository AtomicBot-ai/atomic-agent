import type { ExecutionEvidence } from "./judge-evidence.js";
import { validPrerequisites } from "./listing-prerequisites.js";

/** A path alone requires the whole file. Intervals are inclusive and 1-based. */
export type RequiredRead = { path: string; startLine?: number; endLine?: number };

export function validRequiredReads(
  value: unknown, outputs: readonly string[], root?: string,
): value is RequiredRead[] {
  if (!Array.isArray(value) || !value.length || value.length > 12) return false;
  const paths: string[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        Object.keys(row).some(k => !["path", "startLine", "endLine"].includes(k))) return false;
    const { path, startLine, endLine } = row;
    if (startLine !== undefined || endLine !== undefined) {
      if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) ||
          startLine < 1 || endLine < startLine) return false;
    }
    paths.push(path);
  }
  // Same safe workspace vocabulary as listing proofs. No disk access or grants.
  return validPrerequisites(paths, outputs, root);
}

// Compatibility with the original D1 brief. Only a leading, unambiguous
// whole-file command is supported. General prose is not a proof contract.
export function legacyRead(instructions: string, outputs: readonly string[]): RequiredRead[] | undefined {
  const match = /^\s*(?:read all of|leggi integralmente)\s+["'`]?([\w./-]+\.\w+)["'`]?(?=\s*[,;.!]?\s*(?:$|write\b|scrivi\b))/i.exec(instructions);
  return match && validPrerequisites([match[1]], outputs) ? [{ path: match[1]! }] : undefined;
}

export type ReadCheck = {
  code: "MATCH" | "MISSING" | "INCOMPLETE" | "OMITTED";
  path?: string;
  actionIds: string[];
  nextLine?: number;
};

function matchesPath(left: string, right: string) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Never join different sessions, versions, or phases. Only the last observed
 * version for each target is eligible. Ranges may overlap or arrive out of order. */
export function checkRequiredReads(
  required: readonly RequiredRead[], execution: ExecutionEvidence | undefined,
): ReadCheck {
  const actionIds: string[] = [];
  if (execution?.omitted || execution?.sessionsOmitted) return { code: "OMITTED", actionIds };
  for (const { path, startLine, endLine } of required) {
    const spans: { id: string; first: number; last: number }[] = [];
    let identity = "";
    let total = -1;
    for (const action of execution?.actions ?? []) {
      if (!matchesPath(action.path, path)) continue;
      if (action.tool !== "os.fs.read") {
        if (action.status === "ok" && /^os\.fs\.(write|edit|patch|move|delete|append)$/.test(action.tool)) {
          spans.length = 0;
        }
        continue;
      }
      if (action.status !== "ok") continue;
      const c = action.readCoverage;
      if (!c || !action.sessionId || action.sessionId === "unavailable" ||
          c.truncated !== false || !/^[a-f0-9]{16}$/.test(c.prefixHash) ||
          ![c.startLine, c.endLine, c.totalLines].every(Number.isSafeInteger) ||
          c.totalLines < 0 || c.endLine > c.totalLines ||
          !(c.startLine === 0 && c.endLine === 0 || c.startLine >= 1 && c.endLine >= c.startLine)) {
        spans.length = 0;
        continue;
      }
      const key = JSON.stringify([action.sessionId, action.phase, c.prefixHash, c.totalLines]);
      if (key !== identity) spans.length = 0;
      identity = key;
      total = c.totalLines;
      spans.push({ id: action.id, first: c.startLine, last: c.endLine });
    }
    if (!spans.length) return { code: "MISSING", path, actionIds };
    let next = startLine ?? 1;
    const target = endLine ?? total;
    if (total === 0 && endLine === undefined) {
      actionIds.push(spans[0]!.id);
      continue;
    }
    for (const span of spans.sort((a, b) => a.first - b.first)) {
      if (span.first > next) break;
      if (span.last < next) continue;
      actionIds.push(span.id);
      next = span.last + 1;
      if (next > target) break;
    }
    if (next <= target) return { code: "INCOMPLETE", path, nextLine: next, actionIds };
  }
  return { code: "MATCH", actionIds };
}
