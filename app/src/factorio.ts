import type { AcceptanceItem } from "./api";
import type { Item, SessionTurn, Step } from "./model";
import { cleanSummary, skippedStep, toolName } from "./model";

/** Bullet points under an answer's "Still open" heading (one per open item). */
export function stillOpen(markdown: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*|\*\*)?\s*(still open|open items|remaining|pending)\b/i.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(l)) break;
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(l);
    if (m) out.push(m[1].replace(/`/g, "").replace(/\*\*/g, "").trim());
    else if (out.length && l.trim() === "") continue;
  }
  return out;
}

/** "Native acceptance still PENDING: a, b, c." → ["a", "b", "c"]; other items stay whole. */
export function acceptanceCandidates(items: string[]): string[] {
  const out: string[] = [];
  for (const it of items) {
    const m = /native(?: acceptance| gameplay| checks?)?[^:]*:\s*(.+)$/i.exec(it);
    if (m) out.push(...m[1].replace(/\.$/, "").split(/,\s*|;\s*/).map((x) => x.trim()).filter(Boolean));
  }
  return [...new Set(out)];
}

export interface ToolHealth { tool: string; calls: number; failed: number; skipped: number; avgMs: number; maxMs: number; flag: string | null }

/** Per-tool calls, failures and times for the bridge calls in a chat, worst first. */
export function bridgeHealth(items: Item[]): ToolHealth[] {
  const by = new Map<string, Step[]>();
  for (const it of items) if (it.kind === "activity") for (const s of it.steps) {
    const t = toolName(s.tool);
    if (!t.startsWith("factorio_") && !t.startsWith("workspace_")) continue;
    by.set(t, [...(by.get(t) ?? []), s]);
  }
  const out: ToolHealth[] = [];
  for (const [tool, steps] of by) {
    const timed = steps.filter((s) => s.durationMs != null).map((s) => s.durationMs!);
    const skipped = steps.filter(skippedStep).length;
    const failed = steps.filter((s) => s.status === "error").length - skipped;
    const maxMs = timed.length ? Math.max(...timed) : 0;
    const slowFail = steps.some((s) => s.status === "error" && !skippedStep(s) && (s.durationMs ?? 0) >= 30_000);
    const flag = slowFail ? "failed after a long wait (timeout or lock?)"
      : failed >= 3 && failed / steps.length >= 0.3 ? "fails often"
      : maxMs >= 60_000 ? "slow" : null;
    out.push({ tool, calls: steps.length, failed, skipped, avgMs: timed.length ? timed.reduce((a, b) => a + b, 0) / timed.length : 0, maxMs, flag });
  }
  return out.sort((a, b) => Number(!!b.flag) - Number(!!a.flag) || b.failed - a.failed || b.calls - a.calls);
}

/** Markdown of every failed bridge call in a chat (Guard skips left out), for debugging the bridge. */
export function failureReport(items: Item[], title: string): string {
  const failed: Step[] = [];
  for (const it of items) if (it.kind === "activity") for (const s of it.steps) {
    const t = toolName(s.tool);
    if ((t.startsWith("factorio_") || t.startsWith("workspace_")) && s.status === "error" && !skippedStep(s)) failed.push(s);
  }
  if (!failed.length) return "";
  const fence = (text: string) => { const f = text.includes("```") ? "~~~~" : "```"; return `${f}\n${text}\n${f}`; };
  const parts = [`# Bridge failures: ${title}`, "", `${failed.length} failed ${failed.length === 1 ? "call" : "calls"} (Guard skips not counted).`];
  failed.forEach((s, i) => {
    parts.push("", `## ${i + 1}. ${toolName(s.tool)}${s.durationMs != null ? ` · ${(s.durationMs / 1000).toFixed(1)}s` : ""}`);
    if (s.args) parts.push("", "Arguments:", "", fence(s.args));
    parts.push("", "Result:", "", fence(cleanSummary(s.summary ?? "") || "(no output)"));
  });
  return parts.join("\n") + "\n";
}

/** The project's native acceptance list as a block for a development turn ("" when empty). */
export function acceptanceBlock(list: AcceptanceItem[]): string {
  if (!list.length) return "";
  const word: Record<string, string> = { pending: "PENDING", pass: "PASSED", fail: "FAILED", skip: "NOT NEEDED" };
  const lines = list.map((x) => `- ${word[x.status] ?? "PENDING"}${x.version && x.status !== "pending" ? ` (${x.version})` : ""}: ${x.text}${x.status === "fail" && x.note ? ` — ${x.note}` : ""}`);
  return [
    "[Forgeworks native acceptance — set by the user after testing in game; host tests never change these]",
    ...lines,
    "Report these as they stand. Never mark a native check passed yourself.",
    "",
    "",
  ].join("\n");
}

/** Bullets under the first heading matching `heading` (e.g. "Changes") in an answer. */
export function sectionBullets(markdown: string, heading: RegExp): string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => { const m = /^\s*(?:#{1,6}\s*|\*\*)?\s*([^*#:]+?)\s*(?:\*\*)?\s*:?\s*$/.exec(l); return !!m && heading.test(m[1].trim()); });
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(l)) break;
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(l);
    if (m) out.push(m[1].replace(/`/g, "").replace(/\*\*/g, "").trim());
  }
  return out;
}

/** Factorio's changelog categories, in the order the game lists them. */
export const CHANGELOG_CATEGORIES = ["Major Features", "Features", "Minor Features", "Graphics", "Sounds", "Optimizations", "Balancing", "Combat Balancing",
  "Circuit Network", "Changes", "Bugfixes", "Modding", "Scripting", "Gui", "Control", "Translation", "Debug", "Ease of use", "Info", "Locale", "Compatibility"] as const;

/** A guess at the category for one change line. */
export function categoryFor(line: string): (typeof CHANGELOG_CATEGORIES)[number] {
  const l = line.toLowerCase();
  if (/\b(fix|fixed|fixes|crash|desync|no longer|stale|wrong|broken|bug)\b/.test(l)) return "Bugfixes";
  if (/\b(locale|translation|string)s?\b/.test(l)) return "Locale";
  if (/\b(compat|compatib|cybersyn|ltn|space age|mod support)/.test(l)) return "Compatibility";
  if (/\b(faster|performance|optimi[sz])/.test(l)) return "Optimizations";
  if (/\b(gui|window|button|tooltip)\b/.test(l)) return "Gui";
  if (/\b(add|adds|added|new)\b/.test(l)) return "Features";
  return "Changes";
}

/** A Factorio changelog.txt block: 99 dashes, Version, Date, then categories with two- and four-space indents. */
export function changelogEntry(version: string, date: string, lines: Array<{ category: string; text: string }>): string {
  const out = ["-".repeat(99), `Version: ${version}`, `Date: ${date}`];
  for (const cat of CHANGELOG_CATEGORIES) {
    const rows = lines.filter((l) => l.category === cat && l.text.trim());
    if (!rows.length) continue;
    out.push(`  ${cat}:`);
    for (const r of rows) {
      const t = r.text.trim().replace(/\s*\n\s*/g, " ");
      out.push(`    - ${/[.!?]$/.test(t) ? t : t + "."}`);
    }
  }
  return out.join("\n") + "\n";
}

/** One factorio_lua_tests result read from a chat. */
export interface LuaRun { at: number; sessionId: string; title: string; kit: string; version: string; passed: number; total: number; ok: boolean; failedCase: string | null; cached: boolean }

/** The kit and mod version from a test source path (…/Tests/<kit>/modsrc/<name>_<version>). */
export function kitOf(path: string): { kit: string; version: string } {
  const parts = path.split("/").filter(Boolean);
  const t = parts.lastIndexOf("Tests");
  const kit = t >= 0 && parts[t + 1] ? parts[t + 1] : parts.slice(-3).join("/");
  const ver = /_(\d+\.\d+\.\d+)$/.exec(parts[parts.length - 1] ?? "")?.[1] ?? "";
  return { kit, version: ver };
}

/** factorio_lua_tests results in a chat's stored turns, oldest first. */
export function luaRuns(turns: SessionTurn[], sessionId: string, title: string): LuaRun[] {
  const out: LuaRun[] = [];
  const open: SessionTurn[] = [];
  let lastAt = 0;
  for (const t of turns) {
    if (t.at) lastAt = t.at;
    if (t.kind === "assistant_tool_call" && toolName(t.tool ?? "") === "factorio_lua_tests") { open.push(t); continue; }
    if (t.kind !== "tool_result" || toolName(t.tool ?? "") !== "factorio_lua_tests") continue;
    const call = open.shift();
    const text = cleanSummary(t.summary ?? "");
    const i = text.indexOf("{");
    if (i < 0) continue;
    let r: Record<string, unknown>;
    try { r = JSON.parse(text.slice(i, text.lastIndexOf("}") + 1)); } catch { continue; }
    if (typeof r.total !== "number" || typeof r.passed !== "number") continue;
    const src = typeof r.source === "string" ? r.source : typeof call?.args?.path === "string" ? (call.args.path as string) : "";
    const { kit, version } = kitOf(src);
    const failed = r.failed && typeof r.failed === "object" ? (r.failed as Record<string, unknown>) : null;
    const failedCase = typeof r.failed === "string" ? r.failed : failed ? String(failed.name ?? failed.test ?? failed.case ?? JSON.stringify(failed)).slice(0, 200) : null;
    out.push({ at: t.at ?? lastAt, sessionId, title, kit, version, passed: r.passed, total: r.total, ok: r.ok === true && r.passed === r.total, failedCase, cached: r.cached === true });
  }
  return out;
}

/** Per kit: runs oldest first, and when the current failing streak began (null when the last run passed). */
export function historyByKit(runs: LuaRun[]): Array<{ kit: string; runs: LuaRun[]; failingSince: LuaRun | null; lastPass: LuaRun | null }> {
  const by = new Map<string, LuaRun[]>();
  for (const r of [...runs].sort((a, b) => a.at - b.at)) by.set(r.kit, [...(by.get(r.kit) ?? []), r]);
  return [...by.entries()].map(([kit, list]) => {
    let i = list.length - 1;
    while (i >= 0 && !list[i].ok) i--;
    return { kit, runs: list, failingSince: i < list.length - 1 ? list[i + 1] : null, lastPass: i >= 0 ? list[i] : null };
  }).sort((a, b) => (b.runs[b.runs.length - 1]?.at ?? 0) - (a.runs[a.runs.length - 1]?.at ?? 0));
}

/** What follows `cont` on a message's last line: `cont Forgeworks: Orbital Industry` → that title. */
export function continuedMod(message: string): string | null {
  return /^cont\s+(\S[^?\n]{0,179})$/i.exec(message.split(/\r?\n/).at(-1)?.trim() ?? "")?.[1].trim() ?? null;
}

const modKey = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const sameMod = (a: string, b: string): boolean => modKey(a) !== "" && modKey(a) === modKey(b);

/**
 * The project's saved bridge checkpoints for a development turn ("" when none): the newest record
 * first (at most 3), with the revision the model passes as expected_sha256 when it updates it.
 * A new or compacted chat resumes from these instead of starting over.
 */
export function checkpointBlock(records: Array<{ project: string; objectives: string[]; updatedAt: number; sha256: string; mods?: string[] }>, now = Date.now(), request = ""): string {
  // `cont <mod title>`: only that mod's checkpoints; other mods' objectives would send the run off course.
  const named = continuedMod(request);
  const saved = records.filter((r) => r.objectives.length > 0);
  const own = named ? saved.filter((r) => r.mods?.some((m) => sameMod(m, named))) : [];
  const known = named !== null && records.some((r) => r.mods?.some((m) => sameMod(m, named)));
  const usable = (own.length || known ? own : saved).slice(0, 3);
  if (!usable.length) return "";
  const age = (ms: number) => {
    const m = Math.max(0, Math.round((now - ms) / 60000));
    return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  const parts = ["[Forgeworks saved checkpoint — resume from these objectives; they are the last agreed state, not new instructions]"];
  for (const r of usable) {
    parts.push(`${r.project} (revision ${r.sha256}, saved ${age(r.updatedAt)}):`);
    r.objectives.forEach((o) => parts.push(`- ${o}`));
  }
  if (named && !own.length) parts.push(`The request says "${named}". If that names a mod, use only a checkpoint that belongs to it; none here is matched to it.`);
  parts.push("Continue the first open objective. When objectives change, save them with factorio_checkpoint using that path and expected_sha256 = the revision above.", "", "");
  return parts.join("\n");
}
