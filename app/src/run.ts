// What a finished run shows: its steps folded into one "Worked" line, and
// cards made from the bridge's own results (never from what the model wrote).
import { cleanSummary, failures, toolName, type Item, type Step } from "./model";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function result(step: Step): Json | null {
  const text = cleanSummary(step.summary ?? "");
  const from = text.indexOf("{"), to = text.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  try { return obj(JSON.parse(text.slice(from, to + 1))); } catch { return null; }
}

export interface NativeRow { name: string; pass: boolean; tick: number | null }
export interface NativeRun { rows: NativeRow[]; passed: number; engine: string | null; mods: Array<{ name: string; version: string }> }
export interface RunFile { path: string; label: string }

const words = (id: string) => { const t = id.replace(/[_-]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** The headless Factorio checks of a run: one row per case, the latest result of each. Null when none ran. */
export function nativeRun(steps: Step[]): NativeRun | null {
  const rows = new Map<string, NativeRow>();
  let engine: string | null = null;
  let mods: NativeRun["mods"] = [];
  for (const s of steps) {
    if (toolName(s.tool) !== "factorio_aio") continue;
    const r = result(s);
    const cases = obj(r?.cases);
    if (!r || !cases) continue;
    engine = /Version:\s*([\d.]+)/.exec(String(r.version ?? ""))?.[1] ?? engine;
    if (Array.isArray(r.mods)) mods = r.mods.flatMap((m) => { const o = obj(m); const name = str(o?.name), version = str(o?.version); return name && version ? [{ name, version }] : []; });
    const scenario = str(r.scenario)?.split("/").pop() ?? "Saved game";
    const clean = r.status === "PASS";
    const ids = Object.keys(cases);
    for (const id of ids) {
      const c = obj(cases[id]);
      const seen = Array.isArray(c?.observations) ? c!.observations as unknown[] : [];
      const tick = obj(seen[seen.length - 1])?.tick;
      const label = ids.length > 1 || id.replace(/\W|_/g, "") !== scenario.replace(/\W|_/g, "") ? `${words(scenario)}: ${words(id).toLowerCase()}` : words(scenario);
      // A case inside a run that failed as a whole (crash, reported failure) is not shown as a pass.
      rows.set(`${scenario}/${str(r.phase) ?? ""}/${id}`, { name: label, pass: clean && c?.status === "PASS", tick: typeof tick === "number" ? tick : null });
    }
  }
  if (!rows.size) return null;
  const list = [...rows.values()];
  return { rows: list, passed: list.filter((x) => x.pass).length, engine, mods };
}

/** Records the bridge wrote in this run: the numbered continuation record and the last build's record. */
export function runFiles(steps: Step[]): RunFile[] {
  let record: string | null = null, build: string | null = null;
  for (const s of steps) {
    if (s.status !== "ok") continue;
    const tool = toolName(s.tool);
    if (tool !== "factorio_checkpoint" && tool !== "factorio_mod_build") continue;
    const r = result(s);
    if (tool === "factorio_checkpoint") {
      const c = obj(r?.continuation);
      if (c?.written === true) record = str(c.absolute_path) ?? record;
    } else if (r?.ok === true) {
      const zip = str(r.absolute_path), state = str(obj(r.handoff)?.path);
      if (zip && state) build = `${zip.slice(0, zip.lastIndexOf("/"))}/${state.split("/").pop()}`;
    }
  }
  return [...(record ? [{ path: record, label: "Continuation record" }] : []), ...(build ? [{ path: build, label: "Build record" }] : [])];
}

/**
 * The `cont <mod>` commands a finished run offers, one per mod it built: from the bridge's results,
 * else from the answer's own last `cont …` line. `text` is the answer without that line.
 */
export function nextCommands(steps: Step[], answer: string): { commands: string[]; text: string } {
  const lines = answer.trimEnd().split("\n");
  const own = /^(?:`([^`\n]+)`|([^`\n]+))$/.exec(lines.at(-1)?.trim() ?? "");
  const line = (own?.[1] ?? own?.[2] ?? "").replace(/\*\*/g, "").trim();
  const written = /^cont\s+\S[^?\n]{0,179}$/i.test(line) && line.length <= 120 && !/[.!]$/.test(line) ? line : null;
  const found: string[] = [];
  for (const s of steps) {
    const tool = toolName(s.tool);
    if (s.status !== "ok" || (tool !== "factorio_mod_build" && tool !== "factorio_checkpoint")) continue;
    const r = result(s);
    const c = str(obj(tool === "factorio_mod_build" ? r?.handoff : r?.continuation)?.next_command);
    if (c && /^cont \S[^?\n]{0,179}$/.test(c) && !found.includes(c)) found.push(c);
  }
  const commands = found.length ? found : written ? [written] : [];
  return { commands, text: written && commands.length ? lines.slice(0, -1).join("\n").trimEnd() : answer };
}

export interface Run { from: number; answer: number; steps: Step[]; count: number; failed: number; ms: number }

/**
 * Finished runs in a list: everything between a question and its final answer.
 * A run still going, or one that ended without an answer (an error, a stop), stays open.
 */
export function finishedRuns(items: Item[], busy: boolean): Run[] {
  const runs: Run[] = [];
  let from = 0;
  for (let i = 0; i <= items.length; i++) {
    const it = items[i];
    if (it && (it.kind !== "user" || it.steered)) continue;
    const last = i - 1;
    const answer = last >= from ? items[last] : undefined;
    const running = busy && i === items.length;
    if (!running && answer?.kind === "assistant" && !answer.note && !answer.streaming && last > from) {
      const steps = items.slice(from, last).flatMap((x) => (x.kind === "activity" ? x.steps : []));
      if (steps.length) runs.push({ from, answer: last, steps, count: steps.length, failed: failures(steps), ms: steps.reduce((n, s) => n + (s.durationMs ?? 0), 0) });
    }
    from = i + 1;
  }
  return runs;
}
