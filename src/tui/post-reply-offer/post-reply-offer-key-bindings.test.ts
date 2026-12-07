import { describe, expect, it, vi } from "vitest";
import type { Key } from "ink";
import { handleAppKey, type AppKeyContext } from "../app-key-bindings.js";
import { fakeSession } from "../test-fixtures.js";
import { createInitialTuiState } from "../tui-state.js";
import { reduceTuiState } from "../agent-event-reducer.js";
import { postReplyOfferHotkey, postReplyOfferVisible } from "./post-reply-offer-key-bindings.js";
import type { PostReplyOfferPrompt } from "./post-reply-offer-state.js";

function key(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, super: false, hyper: false,
    capsLock: false, numLock: false, ...overrides,
  };
}

const repeat: PostReplyOfferPrompt = {
  kind: "repeat_task",
  question: "Repeat this every day at 09:00?",
  detail: "",
  sessionId: "session",
  cadence: "daily",
  hour: 9,
};

function context(prompt: PostReplyOfferPrompt = repeat) {
  const state = createInitialTuiState(fakeSession({ sessionId: "session" }));
  state.postReplyOffer = prompt;
  return {
    state,
    dispatch: vi.fn(),
    callbacks: {
      onApprovalDecision: vi.fn(), onAbort: vi.fn(), onQuit: vi.fn(),
      onPostReplyOfferAnswered: vi.fn(), onAppendLocalAnswered: vi.fn(),
    },
    ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
    menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
    activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
  } satisfies AppKeyContext;
}

/** ATO-4569 / ATO-4570: the post-reply offer line in the terminal. */
describe("post-reply offer keys", () => {
  it("opens, moves the cadence and closes through the reducer", () => {
    const initial = createInitialTuiState(fakeSession({ sessionId: "session" }));
    expect(initial.postReplyOffer).toBeNull();
    const shown = reduceTuiState(initial, { type: "post_reply_offer_shown", prompt: repeat });
    expect(shown.postReplyOffer).toEqual(repeat);
    const moved = reduceTuiState(shown, { type: "post_reply_offer_cadence_moved", delta: -1 });
    expect(moved.postReplyOffer?.cadence).toBe("weekly");
    expect(reduceTuiState(moved, { type: "post_reply_offer_closed" }).postReplyOffer).toBeNull();
  });

  it("moves the hour round midnight through the reducer", () => {
    const shown = reduceTuiState(createInitialTuiState(fakeSession({ sessionId: "session" })), {
      type: "post_reply_offer_shown", prompt: { ...repeat, hour: 23 },
    });
    const later = reduceTuiState(shown, { type: "post_reply_offer_hour_moved", delta: 1 });
    expect(later.postReplyOffer?.hour).toBe(0);
    expect(reduceTuiState(later, { type: "post_reply_offer_hour_moved", delta: -1 }).postReplyOffer?.hour).toBe(23);
  });

  it("drops the offer when the person leaves the chat view", () => {
    const shown = reduceTuiState(createInitialTuiState(fakeSession({ sessionId: "session" })), {
      type: "post_reply_offer_shown", prompt: repeat,
    });
    expect(reduceTuiState(shown, { type: "tab_changed", tab: "llm" }).postReplyOffer).toBeNull();
    expect(reduceTuiState(shown, { type: "ui_mode_set", mode: "debug" }).postReplyOffer).toBeNull();
  });

  it("closes when the next message is sent", () => {
    const shown = reduceTuiState(createInitialTuiState(fakeSession({ sessionId: "session" })), {
      type: "post_reply_offer_shown", prompt: repeat,
    });
    expect(reduceTuiState(shown, { type: "message_submitted" }).postReplyOffer).toBeNull();
  });

  it.each([["y", "accept"], ["Y", "accept"], ["d", "no_thanks"]] as const)("answers ctrl+%s as %s with the picked cadence", (input, answer) => {
    const ctx = context();
    expect(handleAppKey(input, key({ ctrl: true }), ctx)).toBe(true);
    expect(ctx.callbacks.onPostReplyOfferAnswered).toHaveBeenCalledWith(answer, "daily", 9);
    expect(ctx.dispatch).toHaveBeenCalledWith({ type: "post_reply_offer_closed" });
  });

  it.each(["y", "d", "n"])("treats a bare %s as typing", (input) => {
    const ctx = context();
    handleAppKey(input, key(), ctx);
    expect(ctx.callbacks.onPostReplyOfferAnswered).not.toHaveBeenCalled();
    expect(postReplyOfferHotkey(ctx.state, input, key())).toBeNull();
  });

  it("uses Esc and the arrows only with an empty composer", () => {
    const ctx = context();
    expect(postReplyOfferHotkey(ctx.state, "", key({ escape: true }))).toBe("later");
    expect(postReplyOfferHotkey(ctx.state, "", key({ rightArrow: true }))).toBe("cadence_next");
    expect(handleAppKey("", key({ leftArrow: true }), ctx)).toBe(true);
    expect(ctx.dispatch).toHaveBeenCalledWith({ type: "post_reply_offer_cadence_moved", delta: -1 });
    ctx.state.inputValue = "and also";
    expect(postReplyOfferHotkey(ctx.state, "", key({ escape: true }))).toBeNull();
    expect(postReplyOfferHotkey(ctx.state, "", key({ leftArrow: true }))).toBeNull();
  });

  it("leaves up and down to the editor and steps the hour with shift+left/right", () => {
    const ctx = context();
    // ↑/↓ on an empty composer belong to history recall and chat scroll:
    // the offer neither handles them nor claims them from the composer.
    const bare = context();
    bare.state.postReplyOffer = null;
    for (const arrow of [{ upArrow: true }, { downArrow: true }]) {
      expect(handleAppKey("", key(arrow), ctx)).toBe(handleAppKey("", key(arrow), bare));
    }
    expect(ctx.dispatch.mock.calls).toEqual(bare.dispatch.mock.calls);
    expect(postReplyOfferHotkey(ctx.state, "", key({ upArrow: true }))).toBeNull();
    expect(postReplyOfferHotkey(ctx.state, "", key({ downArrow: true }))).toBeNull();
    expect(ctx.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "post_reply_offer_hour_moved" }));
    expect(handleAppKey("", key({ rightArrow: true, shift: true }), ctx)).toBe(true);
    expect(ctx.dispatch).toHaveBeenCalledWith({ type: "post_reply_offer_hour_moved", delta: 1 });
    expect(handleAppKey("", key({ leftArrow: true, shift: true }), ctx)).toBe(true);
    expect(ctx.dispatch).toHaveBeenCalledWith({ type: "post_reply_offer_hour_moved", delta: -1 });
    // Plain ←/→ still pick the days.
    expect(postReplyOfferHotkey(ctx.state, "", key({ rightArrow: true }))).toBe("cadence_next");
    ctx.state.inputValue = "x";
    expect(postReplyOfferHotkey(ctx.state, "", key({ rightArrow: true, shift: true }))).toBeNull();
  });

  it("leaves Esc to an open menu", () => {
    const ctx = context();
    ctx.state.menuOpen = true;
    handleAppKey("", key({ escape: true }), ctx);
    expect(ctx.callbacks.onPostReplyOfferAnswered).not.toHaveBeenCalled();
    expect(ctx.dispatch).not.toHaveBeenCalledWith({ type: "post_reply_offer_closed" });
    expect(postReplyOfferVisible(ctx.state)).toBe(false);
  });

  it("leaves the arrows to the LLM tab", () => {
    const ctx = context();
    ctx.state.uiMode = "debug";
    ctx.state.activeTab = "llm";
    handleAppKey("", key({ leftArrow: true }), ctx);
    handleAppKey("", key({ rightArrow: true }), ctx);
    expect(ctx.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "post_reply_offer_cadence_moved" }));
    expect(postReplyOfferHotkey(ctx.state, "", key({ rightArrow: true }))).toBeNull();
  });

  it("leaves Esc to vim, where it ends insert mode", () => {
    const ctx = context();
    ctx.state.vimMode = true;
    handleAppKey("", key({ escape: true }), ctx);
    expect(ctx.callbacks.onPostReplyOfferAnswered).not.toHaveBeenCalled();
    expect(postReplyOfferHotkey(ctx.state, "", key({ escape: true }))).toBeNull();
    // The chords still answer in vim mode.
    expect(postReplyOfferHotkey(ctx.state, "y", key({ ctrl: true }))).toBe("accept");
  });

  it("has no cadence keys on the Telegram offer", () => {
    const ctx = context({ kind: "connect_channel", question: "Get results like this in Telegram?", detail: "", sessionId: "session" });
    expect(postReplyOfferHotkey(ctx.state, "", key({ rightArrow: true }))).toBeNull();
  });

  it("stands down for an approval, a running turn or another chat", () => {
    const approval = context();
    approval.state.pendingApproval = {
      approvalId: "ap", sessionId: "session", tool: "os.shell.run", category: "shell", reason: "r",
    };
    expect(postReplyOfferVisible(approval.state)).toBe(false);
    expect(postReplyOfferHotkey(approval.state, "y", key({ ctrl: true }))).toBeNull();
    const running = context();
    running.state.status = "running";
    expect(postReplyOfferHotkey(running.state, "y", key({ ctrl: true }))).toBeNull();
    const elsewhere = context({ ...repeat, sessionId: "other" });
    expect(postReplyOfferVisible(elsewhere.state)).toBe(false);
  });
});
