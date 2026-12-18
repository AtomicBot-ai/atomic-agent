import { describe, expect, it } from "vitest";

import type { ConversationTurn } from "../../session/conversation-turn.js";
import {
  createEmptySessionState,
  incrementTurnCount,
  recordTurn,
  type SessionState,
} from "../../session/session-state.js";
import { planLastTurnRollback } from "../../session/session-truncate.js";
import { applyVersionSwitch, versionSwitchRefusalText } from "./apply-version-switch.js";

const user = (text: string, at: number): ConversationTurn => ({ kind: "user", text, at });
const reply = (text: string, at: number): ConversationTurn => ({ kind: "assistant_reply", text, at });

function turn(state: SessionState, ...rows: ConversationTurn[]): SessionState {
  let next = state;
  for (const row of rows) next = recordTurn(next, row);
  return { ...incrementTurnCount(next), status: "completed" };
}

function retried(): SessionState {
  const first = turn(createEmptySessionState({ id: "sw-1", workingDir: "/tmp" }), user("A", 1), reply("a1", 2));
  const plan = planLastTurnRollback(first);
  if (!plan.ok) throw new Error(plan.code);
  return turn(plan.state, user("A", 3), reply("a2", 4));
}

function deps(busy = false) {
  const saved: SessionState[] = [];
  const cleared: string[] = [];
  const cancelled: string[] = [];
  return {
    saved,
    cleared,
    cancelled,
    value: {
      store: { save: (s: SessionState) => void saved.push(s), clearTurnProgress: (id: string) => void cleared.push(id) },
      busy,
      cancelCompaction: (id: string) => void cancelled.push(id),
    },
  };
}

const lastReply = (state: SessionState): string | undefined => {
  const row = [...state.turns].reverse().find((t) => t.kind === "assistant_reply");
  return row?.kind === "assistant_reply" ? row.text : undefined;
};

// ATO-3924: a click on "‹" under the answer puts the kept answer back, saved.
describe("applyVersionSwitch", () => {
  it("puts the kept answer in the chat and saves it", () => {
    const d = deps();
    const out = applyVersionSwitch(retried(), { priorQuestions: 0, expectText: "A", ref: "r0" }, d.value);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(lastReply(out.state)).toBe("a1");
    expect(d.saved).toEqual([out.state]);
    expect(d.cleared).toEqual(["sw-1"]);
    expect(d.cancelled).toEqual(["sw-1"]);
  });

  it("refuses while anything could still write the chat, and saves nothing", () => {
    const d = deps(true);
    const out = applyVersionSwitch(retried(), { priorQuestions: 0, expectText: "A", ref: "r0" }, d.value);
    expect(out).toEqual({ ok: false, text: versionSwitchRefusalText("turn_in_progress"), stale: false });
    expect(d.saved).toEqual([]);
  });

  it("says the chat changed and asks for a redraw when the question is not the one drawn", () => {
    const d = deps();
    const out = applyVersionSwitch(retried(), { priorQuestions: 0, expectText: "B", ref: "r0" }, d.value);
    expect(out).toMatchObject({ ok: false, stale: true });
    expect(d.saved).toEqual([]);
  });
});
