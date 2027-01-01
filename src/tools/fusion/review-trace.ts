import { label, plain, requireEvidence as check, sha, shape, digestPattern } from "./review-contract.js";
import type { Entry } from "./review-store.js";

export type TaskTrace = { taskId: string; purpose: string };

// External metering cannot start an attempt, cast a vote or unlock a delivery.
// Keep the full identity for inspection. Different payloads for one key conflict.
export function importReceipts(raw: unknown): Entry[] {
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 4096, "expected a bounded receipt batch");
  return raw.map((r) => {
    shape(r, [
      "runId",
      "taskId",
      "attemptId",
      "purpose",
      "role",
      "provider",
      "requested",
      "actual",
      "at",
      "input",
      "output",
      "cache",
      "ms",
      "costUsd",
      "transport",
      "quality",
      "promptSha256",
      "answerSha256",
      "server",
      "stop",
    ]);
    for (const k of ["runId", "taskId", "attemptId", "purpose", "role", "provider", "quality", "transport"])
      check(label(r[k]), "invalid receipt identity");
    for (const k of ["requested", "actual", "stop"])
      check((k !== "requested" && r[k] === undefined) || plain(r[k], 256), "invalid model or stop code");
    for (const k of ["promptSha256", "answerSha256"])
      check(r[k] === undefined || (typeof r[k] === "string" && digestPattern.test(r[k])), "invalid digest");
    check(
      r.server === undefined || (typeof r.server === "string" && /^[a-zA-Z0-9.:-]{1,253}$/.test(r.server)),
      "expected server without credentials or path",
    );
    check(Number.isSafeInteger(r.at) && Number(r.at) >= 0, "invalid timestamp");
    for (const n of [r.input, r.output, r.cache, r.ms])
      check(n == null || (Number.isSafeInteger(n) && Number(n) >= 0), "invalid token or time");
    const { runId, attemptId, ...rest } = r;
    return {
      ...rest,
      id: "ext-" + sha(JSON.stringify([runId, r.taskId, attemptId])),
      sourceRun: runId,
      sourceAttempt: attemptId,
      phase: "direct",
      path: "direct",
      location: locationOf(r.server),
    } as Entry;
  });
}
export function locationOf(server: unknown) {
  return typeof server === "string" && /^(?:127\.0\.0\.1|localhost|::1)(?::\d+)?$/i.test(server)
    ? "loopback"
    : "unknown";
}
