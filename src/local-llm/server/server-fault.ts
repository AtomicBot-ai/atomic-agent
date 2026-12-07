/**
 * Read the managed server's own log for the faults that leave it *up*
 * and useless.
 *
 * A llama-server that cannot allocate keeps its socket, answers
 * `/health`, accepts tasks and fails every decode. Nothing above it can
 * tell that apart from a slow model: the request simply never produces
 * a token. Observed in the field — 298 Metal out-of-memory errors in
 * one session, the daemon listening the whole time, and the operator's
 * report was "huge memory spend with no result".
 *
 * So the signal has to be read where it exists, which is the log. This
 * is deliberately a small table of exact strings rather than anything
 * clever: a fault that is not recognised produces nothing, and nothing
 * is what every caller did before.
 */

/**
 * Which recognised fault it is, for callers that act on it rather than
 * print it: an out-of-memory turn restarts the model with a smaller
 * context window instead of waiting the outage out (ATO-334).
 */
export type ServerFaultKind = "out_of_memory" | "port_in_use" | "decode_failed";

export interface ServerFault {
  readonly kind: ServerFaultKind;
  /** What the operator should read. One line, already actionable. */
  readonly summary: string;
  /** How many times the signature appears in the tail that was read. */
  readonly occurrences: number;
}

interface FaultPattern {
  readonly kind: ServerFaultKind;
  readonly needle: string;
  readonly describe: (count: number) => string;
}

/**
 * What to do about memory, in the words of the person at the chat, not
 * of the config file: the context window is what grows with the
 * conversation and what a restart can shrink, and a model whose weights
 * alone do not fit needs replacing, not tuning.
 */
const OUT_OF_MEMORY_REMEDY =
  "Restart the model with a smaller context window; if it still does not fit, pick a smaller model.";

/**
 * Ordered: the first match wins, so the most specific cause is the one
 * reported. A GPU that ran out of memory also produces decode failures,
 * and naming the decode failure would send the operator looking at the
 * model instead of at the memory.
 */
const PATTERNS: readonly FaultPattern[] = [
  {
    kind: "out_of_memory",
    needle: "kIOGPUCommandBufferCallbackErrorOutOfMemory",
    describe: (n) =>
      `the GPU ran out of memory ${n} time${n === 1 ? "" : "s"} — the server kept its socket and failed every request. ` +
      OUT_OF_MEMORY_REMEDY,
  },
  {
    kind: "out_of_memory",
    needle: "out of memory",
    describe: (n) =>
      `the backend reported out of memory ${n} time${n === 1 ? "" : "s"} — the server kept its socket and failed requests. ` +
      OUT_OF_MEMORY_REMEDY,
  },
  {
    kind: "port_in_use",
    needle: "couldn't bind HTTP server socket",
    describe: () =>
      `the server could not take its port — another llama-server already has it. ` +
      `Stop the other one, or change \`localModels.url\`.`,
  },
  {
    kind: "decode_failed",
    needle: "failed to decode",
    describe: (n) =>
      `the model failed to decode ${n} time${n === 1 ? "" : "s"} — the server answered but produced no tokens. ` +
      `The log above the first failure says why.`,
  },
];

/**
 * The first recognised fault in `logText`, or `null`.
 *
 * Counts every occurrence, because one is a hiccup and three hundred is
 * the answer: the number is what tells an operator whether they are
 * looking at the cause or at a symptom they can ignore.
 */
/**
 * The marker every managed launch writes before llama.cpp says anything
 * of its own. Everything after the last one belongs to the daemon that
 * is running now.
 */
export const LAUNCH_MARKER = "[atomic-agent] launch: model ";

/**
 * Narrow a log to the current daemon's own run.
 *
 * The log file is append-only across restarts, so without this a fault
 * from a daemon that died hours ago is reported beside a `daemon:
 * running / health: ok` line — which is exactly the mistake the fault
 * line exists to prevent, made in the other direction. Caught on the
 * first live run of this feature: 298 out-of-memory errors from an
 * earlier launch were reported against a healthy server.
 *
 * A log with no marker at all (an external server, a truncated tail) is
 * returned whole: something is better than nothing, and the alternative
 * is silence on every non-managed setup.
 */
export function currentRunLog(logText: string): string {
  const at = logText.lastIndexOf(LAUNCH_MARKER);
  return at === -1 ? logText : logText.slice(at);
}

export function describeServerFault(logText: string): ServerFault | null {
  const scoped = currentRunLog(logText);
  for (const pattern of PATTERNS) {
    // Case-insensitive on purpose: llama.cpp spells its own errors
    // inconsistently across backends, and this table exists to be
    // matched, not to be a grammar.
    const haystack = scoped.toLowerCase();
    const needle = pattern.needle.toLowerCase();
    let count = 0;
    let at = haystack.indexOf(needle);
    while (at !== -1) {
      count += 1;
      at = haystack.indexOf(needle, at + needle.length);
    }
    if (count > 0) {
      return { kind: pattern.kind, summary: pattern.describe(count), occurrences: count };
    }
  }
  return null;
}

/**
 * Why the managed model failed a request, as one fixed word for an error
 * report (ATO-1279). Read from the current run's log by fixed strings
 * only; the log text itself never leaves this function, since it can
 * quote the conversation.
 *
 *  - `out_of_memory`: the patterns `describeServerFault` reads as memory.
 *  - `server_crashed`: an assertion, a fatal signal or an uncaught
 *    exception in llama.cpp.
 *  - `decode_failed`: decode failures with neither of the above.
 *  - `none`: nothing recognised.
 */
export type LocalFaultTag = "out_of_memory" | "server_crashed" | "decode_failed" | "none";

/** Signatures of a llama.cpp process that died, matched case-insensitively. */
const CRASH_NEEDLES: readonly string[] = [
  "ggml_assert",
  "assertion failed",
  "segmentation fault",
  "sigsegv",
  "sigabrt",
  "sigbus",
  "illegal instruction",
  "terminate called",
  "core dumped",
  "exception_access_violation",
  "unhandled exception",
];

export function classifyLocalFault(logText: string): LocalFaultTag {
  const fault = describeServerFault(logText);
  if (fault?.kind === "out_of_memory") return "out_of_memory";
  const scoped = currentRunLog(logText).toLowerCase();
  if (CRASH_NEEDLES.some((needle) => scoped.includes(needle))) return "server_crashed";
  if (fault?.kind === "decode_failed") return "decode_failed";
  return "none";
}
