import { describe, expect, it, vi } from "vitest";
import type { Key } from "ink";

import type { ApprovalRequest } from "../approval/approval-gate.js";
import { handleAppKey, type AppKeyContext } from "./app-key-bindings.js";
import { createInitialTuiState, type TuiSessionInfo } from "./tui-state.js";

const key = (overrides: Partial<Key> = {}): Key => ({
  upArrow: false, downArrow: false, leftArrow: false, rightArrow: false, pageDown: false, pageUp: false,
  home: false, end: false, return: false, escape: false, ctrl: false, shift: false, tab: false,
  backspace: false, delete: false, meta: false, super: false, hyper: false, capsLock: false, numLock: false,
  ...overrides,
}) as Key;

/** ATO-4571: Ctrl+C on an approval prompt is reported as `abort`, so the TUI says so before the deny. */
describe("Ctrl+C on an approval prompt", () => {
  it("announces the abort before the deny; n does not", () => {
    const session: TuiSessionInfo = {
      sessionId: "s-x", workingDir: "/tmp/w", llamaUrl: "http://127.0.0.1:8080", browserChannel: "chromium",
      browserHeadless: true, approvalLevel: 5, maxSteps: 8, skillCount: 0,
      completionMaxTokens: 8192, localBackendConfigured: false,
    };
    const state = createInitialTuiState(session);
    state.pendingApproval = {
      approvalId: "ap-1", sessionId: "s-x", tool: "os.shell.run", category: "shell", reason: "r",
    } as ApprovalRequest;
    const order: string[] = [];
    const callbacks = {
      onApprovalAborted: vi.fn(() => { order.push("aborted"); }),
      onApprovalDecision: vi.fn(() => { order.push("decision"); }),
      onAbort: vi.fn(() => { order.push("abort"); }),
      onQuit: vi.fn(),
    };
    const ctx: AppKeyContext = {
      state, dispatch: vi.fn(), callbacks, ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    };

    handleAppKey("c", key({ ctrl: true }), ctx);
    expect(order).toEqual(["aborted", "decision", "abort"]);
    expect(callbacks.onApprovalAborted).toHaveBeenCalledWith("ap-1");

    order.length = 0;
    handleAppKey("n", key(), ctx);
    expect(callbacks.onApprovalAborted).toHaveBeenCalledTimes(1);
  });
});
