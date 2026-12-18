// Reads `atomic-agent run --output-format stream-json` output for one task
// and folds it into what the cascade bench records: did the turn leave the
// local model, why, and what the cloud part cost. Lenient on purpose: an
// unknown line is skipped, so a new event type never breaks an old run.

/**
 * The plain words a local-first escalation carries, by weak-answer sign.
 * Mirrors `weakAnswerReason` in src/runtime/composition/local-first-weak-answer.ts;
 * cascade.test.ts fails when the two drift apart.
 */
export const WEAK_ANSWER_REASONS = {
  empty: "the local model's answer was empty",
  truncated: "the local model's answer was cut off",
  loop: "the local model was repeating itself",
  "verify-failed": "the local model's work failed its checks twice",
  "tool-refusals": "the local model's tool calls were refused twice",
};

/**
 * Why a turn moved: `weak-answer` with the sign when the reason is one of
 * the escalation sentences, otherwise `provider-error` (a fallover: the
 * local server failed, timed out or refused, or a daily limit).
 */
export function classifySwitch(reason) {
  for (const [signal, text] of Object.entries(WEAK_ANSWER_REASONS)) {
    if (reason === text) return { kind: "weak-answer", signal };
  }
  return { kind: "provider-error", signal: null };
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Fold the stdout of one stream-json run. */
export function foldRunStream(stdout) {
  const out = {
    started: false,
    switches: [],
    escalated: false,
    escalation: null,
    reply: null,
    fatalError: null,
    result: null,
  };
  for (const line of String(stdout ?? "").split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let e;
    try {
      e = JSON.parse(t);
    } catch {
      continue;
    }
    if (!e || typeof e !== "object" || typeof e.type !== "string") continue;
    switch (e.type) {
      case "start":
        out.started = true;
        break;
      case "provider_switched": {
        const sw = {
          direction: e.direction === "back" ? "back" : "away",
          from: String(e.from ?? ""),
          to: String(e.to ?? ""),
          reason: String(e.reason ?? ""),
          step: num(e.step),
          ...classifySwitch(String(e.reason ?? "")),
        };
        out.switches.push(sw);
        if (sw.direction === "away" && out.escalation === null) {
          out.escalated = true;
          out.escalation = sw;
        }
        break;
      }
      case "message":
        if (e.progress !== true && typeof e.text === "string") out.reply = e.text;
        break;
      case "error":
        if (e.fatal === true) out.fatalError = String(e.message ?? e.category ?? "error");
        break;
      case "result": {
        const usage = e.usage && typeof e.usage === "object" ? e.usage : {};
        out.result = {
          isError: e.isError === true,
          status: typeof e.status === "string" ? e.status : null,
          steps: num(e.steps),
          durationMs: num(e.durationMs),
          lastError: typeof e.lastError === "string" ? e.lastError : (typeof e.error === "string" ? e.error : null),
          costUsd: num(usage.costUsd) ?? 0,
          pricedCalls: num(usage.pricedCalls) ?? 0,
          unpricedCalls: num(usage.unpricedCalls) ?? 0,
          localCalls: num(usage.localCalls) ?? 0,
        };
        if (typeof e.result === "string") out.reply = e.result;
        break;
      }
      default:
        break;
    }
  }
  return out;
}
