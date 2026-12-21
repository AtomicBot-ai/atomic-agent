// Running the Guard on a live turn, in the order Forgeworks AI does
// (desktop/main/main.ts, its chat event handler): record the tool outcome
// for the project, then let the observer warn, steer once, or stop.
import { guidance, label, observe } from "./guard-desktop";

/** One live turn the Guard watches. */
export interface GuardTurn {
  turnId: string;
  sessionId: string;
  /** The project id its records belong to, or "local". */
  project: string;
  /** False in plan mode: the desktop then keeps no records and does not steer, but still warns and stops. */
  local?: boolean;
  loopWatch?: { factorio?: boolean; calls?: number; failures?: number; [key: string]: unknown };
}

export type GuardAction =
  | { kind: "record"; tool: string; status: string }
  | { kind: "note"; text: string; stop?: boolean }
  | { kind: "steer"; text: string }
  | { kind: "memo"; factorio: boolean; calls: number; failures: number }
  | { kind: "cancel" };

/** What to do for one chat frame of a watched turn. */
export function guardStep(rec: GuardTurn, event: string, data: unknown): GuardAction[] {
  const p = data && typeof data === "object" ? (data as Record<string, any>) : null;
  const out: GuardAction[] = [];
  const local = rec.local !== false;
  if (local && event === "tool_result" && p && typeof p.tool === "string" && typeof p.status === "string") {
    out.push({ kind: "record", tool: p.tool, status: p.status });
  }
  const warning = observe(rec, event, p);
  if (!warning) return out;
  if (warning.redirect) {
    if (!local) return out;
    out.push({ kind: "note", text: label + " detected repetition. Requesting a different next step." });
    out.push({ kind: "steer", text: guidance(rec.loopWatch?.factorio) });
    return out;
  }
  if (warning.stop && local) {
    const g = rec.loopWatch ?? {};
    out.push({ kind: "memo", factorio: !!g.factorio, calls: Number(g.calls) || 0, failures: Number(g.failures) || 0 });
  }
  out.push({ kind: "note", text: warning.text, stop: warning.stop === true });
  if (warning.stop) out.push({ kind: "cancel" });
  return out;
}

export { label as guardLabel };
