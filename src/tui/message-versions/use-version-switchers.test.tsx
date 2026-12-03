import { Text } from "ink";
import { render } from "ink-testing-library";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import type { ConversationTurn } from "../../session/conversation-turn.js";
import { listMessageVersions } from "../../session/session-message-versions.js";
import {
  createEmptySessionState,
  incrementTurnCount,
  recordTurn,
  type SessionState,
} from "../../session/session-state.js";
import { planLastTurnRollback } from "../../session/session-truncate.js";
import { MouseProvider } from "../mouse/mouse-context.js";
import { MouseTargetRegistry } from "../mouse/mouse-registry.js";
import type { TuiAppCallbacks } from "../tui-app.js";
import { createInitialTuiState, type ChatMessage, type TuiState } from "../tui-state.js";
import { fakeSession } from "../test-fixtures.js";
import { useVersionSwitchers } from "./use-version-switchers.js";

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

const MESSAGES = [
  { id: "u1", role: "user", text: "A" },
  { id: "a1", role: "assistant", text: "a2" },
] as ChatMessage[];

function Probe({ state }: { state: TuiState }): ReactElement {
  const switchers = useVersionSwitchers(MESSAGES, state);
  return <Text>{`switchers=${switchers.size}`}</Text>;
}

function frameWith(mouseOn: boolean | undefined): string {
  const versions = listMessageVersions(retried());
  const callbacks: TuiAppCallbacks = {
    onApprovalDecision: () => {},
    onAbort: () => {},
    onQuit: () => {},
    onMessageSubmitted: () => {},
    onMessageVersionsRequested: () => versions,
    ...(mouseOn === undefined ? {} : { isMouseReportingOn: () => mouseOn }),
  };
  const state = createInitialTuiState(fakeSession({ sessionId: "v" }));
  const { lastFrame, unmount } = render(
    <MouseProvider registry={new MouseTargetRegistry()} dispatch={() => {}} callbacks={callbacks} getState={() => state}>
      <Probe state={state} />
    </MouseProvider>,
  );
  const frame = lastFrame() ?? "";
  unmount();
  return frame;
}

// ATO-3924 review (G3-2196-2): no switcher that a click cannot reach.
describe("useVersionSwitchers", () => {
  it("draws the switcher while the terminal reports clicks", () => {
    expect(frameWith(true)).toContain("switchers=1");
    expect(frameWith(undefined)).toContain("switchers=1");
  });

  it("draws none under --no-mouse or /mouse off", () => {
    expect(frameWith(false)).toContain("switchers=0");
  });
});
