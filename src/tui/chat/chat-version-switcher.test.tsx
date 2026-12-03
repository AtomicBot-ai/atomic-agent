import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";

import type { SwitchVersionRequest } from "../../session/session-message-versions.js";
import type { VersionSwitcher } from "../message-versions/message-version-views.js";
import { MouseProvider } from "../mouse/mouse-context.js";
import type { TuiMouseEvent } from "../mouse/mouse-event.js";
import { MouseTargetRegistry } from "../mouse/mouse-registry.js";
import type { TuiAppCallbacks } from "../tui-app.js";
import { createInitialTuiState } from "../tui-state.js";
import { fakeSession } from "../test-fixtures.js";
import { ChatVersionSwitcher } from "./chat-version-switcher.js";

const strip = (value: string): string => value.replace(/\[[0-9;]*m/g, "");

function locate(frame: string, needle: string): { x: number; y: number } {
  for (const [y, line] of frame.split("\n").entries()) {
    const x = line.indexOf(needle);
    if (x !== -1) return { x, y };
  }
  throw new Error(`"${needle}" is not on screen:\n${frame}`);
}

const click = (x: number, y: number): TuiMouseEvent => ({
  kind: "press",
  button: "left",
  wheel: null,
  x,
  y,
  shift: false,
  alt: false,
  ctrl: false,
});

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const SWITCHER: VersionSwitcher = {
  kind: "answer",
  view: { refs: ["r0", null], pos: 2, total: 2 },
  priorQuestions: 3,
  expectText: "A",
};

function mount(switcher: VersionSwitcher) {
  const registry = new MouseTargetRegistry();
  const requests: SwitchVersionRequest[] = [];
  const callbacks: TuiAppCallbacks = {
    onApprovalDecision: () => {},
    onAbort: () => {},
    onQuit: () => {},
    onMessageSubmitted: () => {},
    onMessageVersionSwitchRequested: (request) => requests.push(request),
  };
  const state = createInitialTuiState(fakeSession({ sessionId: "v" }));
  const { lastFrame, unmount } = render(
    <MouseProvider registry={registry} dispatch={() => {}} callbacks={callbacks} getState={() => state}>
      <ChatVersionSwitcher switcher={switcher} />
    </MouseProvider>,
  );
  return { frame: () => strip(lastFrame() ?? ""), registry, requests, unmount };
}

// ATO-3924: "‹ 2/3 ›" in the terminal, the desktop's switcher.
describe("ChatVersionSwitcher", () => {
  it("shows its place and switches to the earlier version on a click on ‹", async () => {
    const h = mount(SWITCHER);
    expect(h.frame()).toContain("‹ 2/2 ›");
    const deadline = Date.now() + 5_000;
    while (h.requests.length === 0 && Date.now() < deadline) {
      const at = locate(h.frame(), "‹");
      h.registry.dispatch(click(at.x, at.y));
      await delay(40);
    }
    expect(h.requests).toEqual([{ priorQuestions: 3, ref: "r0", expectText: "A" }]);
    h.unmount();
  });

  it("does nothing on the arrow past the end", async () => {
    const h = mount(SWITCHER);
    await delay(100);
    const at = locate(h.frame(), "›");
    h.registry.dispatch(click(at.x, at.y));
    await delay(40);
    expect(h.requests).toEqual([]);
    h.unmount();
  });
});
