import { render } from "ink-testing-library";
import type { Key } from "ink";
import { describe, expect, it, vi } from "vitest";

import { handleAppKey, type AppKeyContext } from "./app-key-bindings.js";
import { modelUpgradePromptVisible } from "./local-models/model-upgrade-key-bindings.js";
import type { ModelUpgradePrompt } from "./local-models/model-upgrade-prompt.js";
import { makeTuiEventBus } from "./make-event-bus.js";
import { postReplyOfferVisible } from "./post-reply-offer/post-reply-offer-key-bindings.js";
import type { PostReplyOfferPrompt } from "./post-reply-offer/post-reply-offer-state.js";
import { fakeSession } from "./test-fixtures.js";
import { TuiApp, type TuiAppCallbacks } from "./tui-app.js";
import { createInitialTuiState, type TuiState } from "./tui-state.js";

/**
 * One offer line above the composer at a time (ATO-4567, ATO-4569): the
 * approval card first, then the bigger-model line, then the post-reply
 * offer. Both lines answer ctrl+y, so two on screen would let one chord
 * answer the line the person is not reading.
 */

const ask: ModelUpgradePrompt = { phase: "ask", name: "Gemma 4 26B-A4B QAT", sizeLabel: "14.2 GB" };
const ready: ModelUpgradePrompt = { ...ask, phase: "ready" };
const repeat: PostReplyOfferPrompt = {
  kind: "repeat_task",
  question: "Repeat this every day at 09:00?",
  detail: "",
  sessionId: "session",
  cadence: "daily",
  hour: 9,
};

function key(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, super: false, hyper: false,
    capsLock: false, numLock: false, ...overrides,
  };
}

function bothOffers(upgrade: ModelUpgradePrompt | null = ask): TuiState {
  const state = createInitialTuiState(fakeSession({ sessionId: "session" }));
  return { ...state, postReplyOffer: repeat, modelUpgradePrompt: upgrade };
}

function press(state: TuiState, input: string, overrides: Partial<Key>) {
  const onModelUpgradeAnswered = vi.fn();
  const onPostReplyOfferAnswered = vi.fn();
  const dispatch = vi.fn();
  const ctx = {
    state,
    dispatch,
    callbacks: {
      onApprovalDecision: vi.fn(), onAbort: vi.fn(), onQuit: vi.fn(),
      onModelUpgradeAnswered, onPostReplyOfferAnswered,
    },
    ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
    menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
    activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
  } satisfies AppKeyContext;
  const handled = handleAppKey(input, key(overrides), ctx);
  return { handled, dispatch, onModelUpgradeAnswered, onPostReplyOfferAnswered };
}

describe("one offer line at a time (keys)", () => {
  it("with both offers pending only the bigger-model line is visible", () => {
    const state = bothOffers();
    expect(modelUpgradePromptVisible(state)).toBe(true);
    expect(postReplyOfferVisible(state)).toBe(false);
  });

  it("ctrl+y answers the bigger-model line and nothing else", () => {
    const r = press(bothOffers(), "y", { ctrl: true });
    expect(r.handled).toBe(true);
    expect(r.onModelUpgradeAnswered).toHaveBeenCalledTimes(1);
    expect(r.onModelUpgradeAnswered).toHaveBeenCalledWith("yes");
    expect(r.onPostReplyOfferAnswered).not.toHaveBeenCalled();
  });

  it("on the switch question ctrl+d and the arrows do not fall through to the hidden offer", () => {
    const state = bothOffers(ready);
    for (const [input, overrides] of [
      ["d", { ctrl: true }],
      ["", { upArrow: true }],
      ["", { leftArrow: true }],
    ] as const) {
      const r = press(state, input, overrides);
      expect(r.onPostReplyOfferAnswered).not.toHaveBeenCalled();
      expect(r.onModelUpgradeAnswered).not.toHaveBeenCalled();
      expect(r.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "post_reply_offer_hour_moved" }));
      expect(r.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "post_reply_offer_cadence_moved" }));
    }
  });

  it("the post-reply offer comes back once the bigger-model line is answered", () => {
    const state = bothOffers(null);
    expect(postReplyOfferVisible(state)).toBe(true);
    const r = press(state, "y", { ctrl: true });
    expect(r.onPostReplyOfferAnswered).toHaveBeenCalledTimes(1);
  });

  it("an approval card wins over both lines", () => {
    const pendingApproval = {
      approvalId: "ap-1", sessionId: "session", tool: "os.shell.run", category: "shell", reason: "r",
    } as unknown as TuiState["pendingApproval"];
    const state = { ...bothOffers(), pendingApproval };
    expect(modelUpgradePromptVisible(state)).toBe(false);
    expect(postReplyOfferVisible(state)).toBe(false);
  });
});

const CTRL_Y = String.fromCharCode(25);
const ESC = String.fromCharCode(27);
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));
const strip = (value: string): string => value.replace(new RegExp(ESC + "\\[[0-9;]*m", "g"), "");

describe("one offer line at a time (screen)", () => {
  it("renders only the bigger-model line, and ctrl+y fires only its callback", async () => {
    const onModelUpgradeAnswered = vi.fn();
    const onPostReplyOfferAnswered = vi.fn();
    const callbacks: TuiAppCallbacks = {
      onApprovalDecision: () => {},
      onAbort: () => {},
      onQuit: () => {},
      onMessageSubmitted: () => {},
      onModelUpgradeAnswered,
      onPostReplyOfferAnswered,
    };
    const bus = makeTuiEventBus();
    const app = render(
      <TuiApp session={fakeSession({ sessionId: "session" })} bus={bus} callbacks={callbacks} />,
    );
    await settle();
    bus.emit({ type: "post_reply_offer_shown", prompt: repeat });
    bus.emit({ type: "model_upgrade_prompt_set", prompt: ask });
    await settle();

    const frame = strip(app.lastFrame() ?? "");
    expect(frame).toContain("Download Gemma 4 26B-A4B QAT (14.2 GB)?");
    expect(frame).not.toContain("Repeat this every day");

    app.stdin.write(CTRL_Y);
    await settle();
    expect(onModelUpgradeAnswered).toHaveBeenCalledTimes(1);
    expect(onModelUpgradeAnswered).toHaveBeenCalledWith("yes");
    expect(onPostReplyOfferAnswered).not.toHaveBeenCalled();

    // The bigger-model line is gone; the post-reply offer takes its place.
    const after = strip(app.lastFrame() ?? "");
    expect(after).not.toContain("Download Gemma 4 26B-A4B QAT");
    expect(after).toContain("Repeat this every day");
    app.unmount();
  });
});
