import { describe, expect, it } from "vitest";

import type { ConversationTurn } from "../../session/conversation-turn.js";
import { keepBranch } from "../../session/session-message-branches.js";
import { listMessageVersions } from "../../session/session-message-versions.js";
import {
  createEmptySessionState,
  incrementTurnCount,
  recordTurn,
  type SessionState,
} from "../../session/session-state.js";
import { planLastTurnRollback, truncateSessionAt } from "../../session/session-truncate.js";
import type { ChatMessage } from "../tui-state.js";
import { answerView, buildVersionSwitchers, editView, stepRef } from "./message-version-views.js";

const user = (text: string, at: number): ConversationTurn => ({ kind: "user", text, at });
const reply = (text: string, at: number): ConversationTurn => ({ kind: "assistant_reply", text, at });

function turn(state: SessionState, ...rows: ConversationTurn[]): SessionState {
  let next = state;
  for (const row of rows) next = recordTurn(next, row);
  return { ...incrementTurnCount(next), status: "completed" };
}

/** "A" answered "a1", `[try again]`, answered "a2": one kept answer. */
function retried(): SessionState {
  const first = turn(createEmptySessionState({ id: "v-1", workingDir: "/tmp" }), user("A", 1), reply("a1", 2));
  const plan = planLastTurnRollback(first);
  if (!plan.ok) throw new Error(plan.code);
  return turn(plan.state, user("A", 3), reply("a2", 4));
}

/** "A" / "a", "B" / "b", then "B" edited to "B2" and answered "b2". */
function edited(): SessionState {
  let before = createEmptySessionState({ id: "v-2", workingDir: "/tmp" });
  before = turn(before, user("A", 1), reply("a", 2));
  before = turn(before, user("B", 3), reply("b", 4));
  const { state: cut } = truncateSessionAt(before, 2);
  return turn(keepBranch(before, 2, cut, 50), user("B2", 5), reply("b2", 6));
}

const msg = (id: string, role: ChatMessage["role"], text: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, text, ...extra }) as ChatMessage;

// ATO-3924: the desktop's "‹ 2/3 ›" views (message-versions.js), in the terminal.
describe("version views", () => {
  it("puts the kept answer first and the one on screen last", () => {
    const [q] = listMessageVersions(retried());
    const view = answerView(q!, "A")!;
    expect(view).toEqual({ refs: ["r0", null], pos: 2, total: 2 });
    expect(stepRef(view, -1)).toBe("r0");
    expect(stepRef(view, 1)).toBeNull();
    expect(editView(q!, "A")).toBeNull();
  });

  it("lists an edited question's texts oldest first", () => {
    const [q] = listMessageVersions(edited());
    const view = editView(q!, "B2")!;
    expect(view).toEqual({ refs: ["b0", null], pos: 2, total: 2 });
    expect(answerView(q!, "B2")).toBeNull();
  });
});

describe("buildVersionSwitchers", () => {
  it("puts the answer switcher under the turn's last answer only", () => {
    const messages = [
      msg("u1", "user", "A"),
      msg("n1", "assistant", "working on it", { progressNote: true }),
      msg("a1", "assistant", "a2"),
    ];
    const switchers = buildVersionSwitchers(messages, listMessageVersions(retried()), 0);
    expect([...switchers.keys()]).toEqual(["a1"]);
    expect(switchers.get("a1")).toMatchObject({ kind: "answer", priorQuestions: 0, expectText: "A" });
  });

  it("puts the edit switcher on the edited question, counted by its place in the session", () => {
    const messages = [msg("u1", "user", "A"), msg("a1", "assistant", "a"), msg("u2", "user", "B2"), msg("a2", "assistant", "b2")];
    const switchers = buildVersionSwitchers(messages, listMessageVersions(edited()), 0);
    expect([...switchers.keys()]).toEqual(["u2"]);
    expect(switchers.get("u2")).toMatchObject({ kind: "edit", priorQuestions: 1, expectText: "B2" });
  });

  it("counts the questions /clear took off the screen", () => {
    // Only "B2" is on screen; "A" was cleared but the session still holds it.
    const messages = [msg("u2", "user", "B2"), msg("a2", "assistant", "b2")];
    expect([...buildVersionSwitchers(messages, listMessageVersions(edited()), 1).keys()]).toEqual(["u2"]);
    expect(buildVersionSwitchers(messages, listMessageVersions(edited()), 0).size).toBe(0);
  });

  it("puts the answer switcher on the failed-turn notice of the last question", () => {
    const first = turn(createEmptySessionState({ id: "v-3", workingDir: "/tmp" }), user("A", 1), reply("a1", 2));
    const plan = planLastTurnRollback(first);
    if (!plan.ok) throw new Error(plan.code);
    // The new try failed before it reached the store: the question is not in the transcript.
    const messages = [msg("u1", "user", "A"), msg("s1", "system", "Turn failed", { retryText: "A" })];
    const switchers = buildVersionSwitchers(messages, listMessageVersions(plan.state), 0);
    expect(switchers.get("s1")?.view).toEqual({ refs: ["r0", null], pos: 2, total: 2 });
  });

  it("draws nothing for a chat with no other version", () => {
    expect(buildVersionSwitchers([msg("u1", "user", "A")], [], 0).size).toBe(0);
  });
});
