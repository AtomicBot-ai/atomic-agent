/**
 * ATO-4601: the agent's warning that the model about to load uses a quant
 * type the local engine runs wrong (or does not know), turned into the
 * app's own words.
 *
 * `models start` reads the model file's header before the load and compares
 * it with the engine's llama.cpp build
 * (src/local-llm/catalog/quant-engine-gate.ts). Weights stored in a
 * Hadamard-rotated basis (`prism.hadamard.*`, Ternary-Bonsai's Q2_0) do not
 * fail on an engine older than llama.cpp b11556, they load and answer with
 * nonsense. The start still goes ahead (a warning, never a refusal), and
 * prints one line on stderr:
 *
 *   warning: <model> is quantized as Q2_0, which needs an engine based on llama.cpp b11556 or newer for its Hadamard-rotated weights; ...
 *   warning: <model> uses a quantization type (file type 141) the installed engine (...) does not know, ...
 *
 * The agent's line names its terminal command (`atomic-agent update`); the
 * window says "Update Atomic Agent" instead, as its engine card does for a
 * model newer than the engine (engine-failure.ts, model_unsupported).
 *
 * Pure: no fs, no Electron. The unit tests drive it straight.
 */

const NEEDS_NEWER = /^warning: (.+?) is quantized as ([A-Za-z0-9_]+), which needs an engine based on llama\.cpp b\d+ or newer/m;
const UNKNOWN_TYPE = /^warning: (.+?) uses a quantization type \(file type \d+\) the installed engine/m;

/** Longest model name kept: the line is one status line, not a paragraph. */
const NAME_MAX = 80;

function nameOf(raw: string): string {
  const name = raw.trim();
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}

/** The window's sentence for a `models start` output that carries the warning, or null. */
export function quantWarningIn(text: unknown): string | null {
  if (typeof text !== "string" || !text) return null;
  const needs = NEEDS_NEWER.exec(text);
  if (needs) {
    return `${nameOf(needs[1]!)} is quantized as ${needs[2]}, which this version of the local engine runs wrong: its replies may be nonsense. Update Atomic Agent, or pick another quantization.`;
  }
  const unknown = UNKNOWN_TYPE.exec(text);
  if (unknown) {
    return `${nameOf(unknown[1]!)} uses a quantization this version of the local engine does not know, so it will likely fail to load. Update Atomic Agent, or pick another quantization.`;
  }
  return null;
}

/**
 * What a `models start` that ran its course tells the watchers: the window's
 * sentence or null for a start that served, null for one that failed (so a
 * failed start of model B clears model A's old warning; review round 1),
 * and undefined (tell nothing) for one that was stopped on purpose.
 */
export function quantWarningAfterStart(res: { ok: boolean; stderr?: string }, aborted: boolean): string | null | undefined {
  if (aborted) return undefined;
  return res.ok ? quantWarningIn(res.stderr) : null;
}
