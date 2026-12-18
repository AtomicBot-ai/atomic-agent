import { describe, expect, it, vi } from "vitest";
import type { Key } from "ink";

import { handleAppKey, type AppKeyContext } from "../app-key-bindings.js";
import { createInitialTuiState, type TuiSessionInfo } from "../tui-state.js";
import type { ModelUpgradePrompt } from "./model-upgrade-prompt.js";

function emptyKey(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, super: false, hyper: false,
    capsLock: false, numLock: false,
    ...overrides,
  } as Key;
}

function stubSession(): TuiSessionInfo {
  return {
    sessionId: "s-x", workingDir: "/tmp/w", llamaUrl: "http://127.0.0.1:8080",
    browserChannel: "chromium", browserHeadless: true, approvalLevel: 5, maxSteps: 8,
    completionMaxTokens: 8192, skillCount: 0, localBackendConfigured: true,
  };
}

const ask: ModelUpgradePrompt = { phase: "ask", name: "Gemma 4 26B-A4B QAT", sizeLabel: "14.2 GB" };
const ready: ModelUpgradePrompt = { ...ask, phase: "ready" };

function press(
  input: string,
  key: Partial<Key>,
  patch: Partial<ReturnType<typeof createInitialTuiState>> = {},
) {
  const state = { ...createInitialTuiState(stubSession()), modelUpgradePrompt: ask, ...patch };
  const dispatch = vi.fn();
  const onModelUpgradeAnswered = vi.fn();
  const ctx: AppKeyContext = {
    state, dispatch,
    callbacks: { onApprovalDecision: vi.fn(), onAbort: vi.fn(), onQuit: vi.fn(), onModelUpgradeAnswered },
    ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
    menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
    activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
  };
  const handled = handleAppKey(input, emptyKey(key), ctx);
  return { handled, dispatch, onModelUpgradeAnswered };
}

describe("the bigger-model line's keys (ATO-4567)", () => {
  it("ctrl+y answers yes, Esc later, ctrl+d don't ask again, and the line closes", () => {
    for (const [input, key, answer] of [
      ["y", { ctrl: true }, "yes"],
      ["", { escape: true }, "later"],
      ["d", { ctrl: true }, "never"],
    ] as const) {
      const r = press(input, key);
      expect(r.handled).toBe(true);
      expect(r.onModelUpgradeAnswered).toHaveBeenCalledWith(answer);
      expect(r.dispatch).toHaveBeenCalledWith({ type: "model_upgrade_prompt_set", prompt: null });
    }
  });

  it("on the switch question ctrl+y switches and ctrl+d means nothing", () => {
    expect(press("y", { ctrl: true }, { modelUpgradePrompt: ready }).onModelUpgradeAnswered).toHaveBeenCalledWith("yes");
    expect(press("d", { ctrl: true }, { modelUpgradePrompt: ready }).onModelUpgradeAnswered).not.toHaveBeenCalled();
  });

  it("a bare letter is text, not an answer", () => {
    expect(press("y", {}).onModelUpgradeAnswered).not.toHaveBeenCalled();
  });

  it("Esc with a draft is left to the composer", () => {
    expect(press("", { escape: true }, { inputValue: "half typed" }).onModelUpgradeAnswered).not.toHaveBeenCalled();
  });

  it("never fires during an approval, off the chat screen, with the menu open, or while a turn runs", () => {
    const pendingApproval = {
      approvalId: "ap-1", sessionId: "s-x", tool: "os.shell.run", category: "shell", reason: "r",
    } as unknown as ReturnType<typeof createInitialTuiState>["pendingApproval"];
    for (const patch of [
      { pendingApproval },
      { uiMode: "debug" as const },
      { menuOpen: true },
      { status: "running" as const },
    ]) {
      expect(press("y", { ctrl: true }, patch).onModelUpgradeAnswered).not.toHaveBeenCalled();
      expect(press("", { escape: true }, patch).onModelUpgradeAnswered).not.toHaveBeenCalled();
    }
  });

  it("stands down with the sidebar focused or the composer switch open", () => {
    const composerSwitch = { kind: "model", cursor: 0, filter: "" } as const;
    for (const patch of [{ chatFocus: "sidebar" as const }, { composerSwitch }]) {
      const esc = press("", { escape: true }, patch);
      expect(esc.onModelUpgradeAnswered).not.toHaveBeenCalled();
      expect(esc.dispatch).not.toHaveBeenCalledWith({ type: "model_upgrade_prompt_set", prompt: null });
      expect(press("y", { ctrl: true }, patch).onModelUpgradeAnswered).not.toHaveBeenCalled();
    }
  });
});
