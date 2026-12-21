import type { Item, Step } from "./model";
import { skippedStep, toolName } from "./model";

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
