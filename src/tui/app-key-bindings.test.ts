import { describe, it, expect, vi } from "vitest";
import type { Key } from "ink";

import { handleAppKey, handlePanelEscape } from "./app-key-bindings.js";
import type { MenuNode } from "./menu/menu-registry.js";
import { createOnboardingState } from "./onboarding/onboarding-state.js";
import { RAIL_PAGE_SIZE } from "./session-rail/index.js";
import { createInitialTuiState, type TuiSessionInfo } from "./tui-state.js";
import type { ApprovalRequest } from "../approval/approval-gate.js";

function pendingRequest(
  overrides: Partial<ApprovalRequest> = {},
): ApprovalRequest {
  return {
    approvalId: "ap-1",
    sessionId: "s-x",
    tool: "os.shell.run",
    category: "shell",
    reason: "no guard rule matched",
    commandShape: "git",
    ...overrides,
  };
}

function emptyKey(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    hyper: false,
    capsLock: false,
    numLock: false,
    ...overrides,
  } as Key;
}

function stubSession(): TuiSessionInfo {
  return {
    sessionId: "s-x",
    workingDir: "/tmp/w",
    llamaUrl: "http://127.0.0.1:8080",
    browserChannel: "chromium",
    browserHeadless: true,
    approvalLevel: 5,
    maxSteps: 8,
    skillCount: 0,
  };
}

describe("handleAppKey", () => {
  it.each([
    { phase: "queued", escape: false },
    { phase: "running", escape: false },
    { phase: "queued", escape: true },
    { phase: "running", escape: true },
  ] as const)("cancels idle compaction with keyboard (phase: $phase, Escape: $escape)", ({ phase, escape }) => {
    const state = createInitialTuiState(stubSession());
    state.contextCompactions = { "s-x": { phase, sinceTs: Date.now() } };
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const onQuit = vi.fn();
    const handled = handleAppKey(escape ? "" : "c", emptyKey({ escape, ctrl: !escape }), {
      state, dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit },
      ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onQuit).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_requested" });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_armed" });
  });

  it("leaves an Esc vim spends to vim: no compaction cancel, no abort arm (ATO-662)", () => {
    const idle = createInitialTuiState(stubSession());
    idle.contextCompactions = { "s-x": { phase: "running", sinceTs: Date.now() } };
    const running = { ...createInitialTuiState(stubSession()), status: "running" as const };
    for (const state of [idle, running]) {
      const dispatch = vi.fn();
      const onAbort = vi.fn();
      handleAppKey("", emptyKey({ escape: true }), {
        state, dispatch,
        callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
        ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
        menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
        activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
        vimClaimsEsc: true,
      });
      expect(onAbort).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_armed" });
    }
  });

  it("does not take a meta+1 in vim INSERT as the abort confirm (ATO-662)", () => {
    const state = { ...createInitialTuiState(stubSession()), status: "running" as const };
    const onAbort = vi.fn();
    handleAppKey("1", emptyKey({ meta: true }), {
      state, dispatch: vi.fn(),
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false, setCtrlCArmed: vi.fn(), sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
      vimClaimsEsc: true,
    });
    expect(onAbort).not.toHaveBeenCalled();
  });

  it("returns false when no binding matches", () => {
    const state = createInitialTuiState(stubSession());
    const handled = handleAppKey("z", emptyKey(), {
      state,
      dispatch: vi.fn(),
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(false);
  });

  it("PageUp dispatches a chat_scrolled action with a positive delta in chat mode", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("", emptyKey({ pageUp: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_scrolled",
      delta: expect.any(Number),
    });
    const call = dispatch.mock.calls[0]?.[0];
    expect(call?.delta).toBeGreaterThan(0);
  });

  it("PageDown dispatches a chat_scrolled action with a negative delta in chat mode", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("", emptyKey({ pageDown: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    const call = dispatch.mock.calls[0]?.[0];
    expect(call?.type).toBe("chat_scrolled");
    expect(call?.delta).toBeLessThan(0);
  });

  it("treats bare Up/Down arrows as chat scroll when the editor is empty", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("", emptyKey({ upArrow: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_scrolled",
      delta: expect.any(Number),
    });
    const call = dispatch.mock.calls[0]?.[0];
    expect(call?.delta).toBeGreaterThan(0);
  });

  it("leaves Up/Down arrows for the editor when the input has content", () => {
    const state = createInitialTuiState(stubSession());
    state.inputValue = "draft";
    const dispatch = vi.fn();
    const handled = handleAppKey("", emptyKey({ upArrow: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not consume PageUp / PageDown when an approval is pending", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = {
      approvalId: "ap-1",
      tool: "shell.run",
      args: {},
      reason: "test",
    } as never;
    const dispatch = vi.fn();
    const handled = handleAppKey("", emptyKey({ pageUp: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("Tab from editor lands focus into the sidebar when it is visible", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_focus_set",
      focus: "sidebar",
    });
    // It does not also cycle nav slots — that is Ctrl+B's job.
    const tabChanges = dispatch.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === "tab_changed",
    );
    expect(tabChanges).toHaveLength(0);
  });

  it("Tab cycles nav slots when the sidebar is hidden (narrow terminal)", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui_mode_set",
      mode: "debug",
    });
    expect(dispatch).toHaveBeenCalledWith({ type: "tab_changed", tab: "feed" });
  });

  it("↓ at the foot of the loaded rail asks for the next page", () => {
    // The rail holds one page of the store; reaching its end is the
    // request for the next one. Anywhere above the tail margin the key
    // is a plain cursor move and touches no store.
    const railOf = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        sessionId: `s-${i}`,
        workingDir: "/tmp/w",
        turnCount: 1,
        stepCount: 0,
        updatedAt: 1_000 + i,
        preview: `thread ${i}`,
        pinned: false,
      }));
    const press = (cursor: number, rows: number) => {
      const state = createInitialTuiState(stubSession());
      state.chatFocus = "sidebar";
      state.sidebarSection = "sessions";
      state.recentSessions = railOf(rows);
      state.sidebarCursor = cursor;
      const onSessionsEndReached = vi.fn();
      const dispatch = vi.fn();
      handleAppKey("", emptyKey({ downArrow: true }), {
        state,
        dispatch,
        callbacks: {
          onApprovalDecision: vi.fn(),
          onAbort: vi.fn(),
          onQuit: vi.fn(),
          onSessionsEndReached,
        },
        ctrlCArmed: false,
        setCtrlCArmed: vi.fn(),
        sidebarVisible: true,
      });
      expect(dispatch).toHaveBeenCalledWith({
        type: "sidebar_cursor_moved",
        delta: 1,
      });
      return onSessionsEndReached;
    };
    expect(press(0, RAIL_PAGE_SIZE)).not.toHaveBeenCalled();
    expect(press(RAIL_PAGE_SIZE - 2, RAIL_PAGE_SIZE)).toHaveBeenCalledTimes(1);
    // Parked on the last row already: the key still asks, since the
    // reducer clamps the cursor and the operator is pressing for more.
    expect(press(RAIL_PAGE_SIZE - 1, RAIL_PAGE_SIZE)).toHaveBeenCalledTimes(1);
  });

  it("↓ in the Tasks pane never asks the rail for another page", () => {
    const state = createInitialTuiState(stubSession());
    state.chatFocus = "sidebar";
    state.sidebarSection = "tasks";
    const onSessionsEndReached = vi.fn();
    handleAppKey("", emptyKey({ downArrow: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
        onSessionsEndReached,
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(onSessionsEndReached).not.toHaveBeenCalled();
  });

  it("Tab inside sidebar(sessions) advances to the Tasks pane", () => {
    const state = createInitialTuiState(stubSession());
    state.chatFocus = "sidebar";
    state.sidebarSection = "sessions";
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "sidebar_section_focused",
      section: "tasks",
    });
  });

  it("Tab inside sidebar(tasks) hands focus back to the editor", () => {
    const state = createInitialTuiState(stubSession());
    state.chatFocus = "sidebar";
    state.sidebarSection = "tasks";
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_focus_set",
      focus: "editor",
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "sidebar_section_focused",
      section: "sessions",
    });
  });

  it("Shift+Tab cycles nav slots backward regardless of sidebar focus", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true, shift: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui_mode_set",
      mode: "debug",
    });
    // Shift+Tab from chat wraps to the last Manage tab (Privacy).
    expect(dispatch).toHaveBeenCalledWith({
      type: "tab_changed",
      tab: "privacy",
    });
  });

  it("Ctrl+B always cycles nav slots forward (escape valve)", () => {
    const state = createInitialTuiState(stubSession());
    const dispatch = vi.fn();
    const handled = handleAppKey("b", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui_mode_set",
      mode: "debug",
    });
    expect(dispatch).toHaveBeenCalledWith({ type: "tab_changed", tab: "feed" });
  });

  it("Up/Down inside sidebar Tasks pane moves the tasks cursor", () => {
    const state = createInitialTuiState(stubSession());
    state.chatFocus = "sidebar";
    state.sidebarSection = "tasks";
    const dispatch = vi.fn();
    handleAppKey("", emptyKey({ downArrow: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "sidebar_tasks_cursor_moved",
      delta: 1,
    });
  });

  it("Tab on Memory list mode still cycles Manage tabs", () => {
    const state = createInitialTuiState(stubSession());
    state.uiMode = "debug";
    state.activeTab = "memory";
    state.memoryPanel.mode = "list";
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({ type: "tab_changed", tab: "mcp" });
  });

  it("Tab on Memory detail mode is blocked so Esc can close detail first", () => {
    const state = createInitialTuiState(stubSession());
    state.uiMode = "debug";
    state.activeTab = "memory";
    state.memoryPanel.mode = "detail";
    const dispatch = vi.fn();
    const handled = handleAppKey("\t", emptyKey({ tab: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("ctrl+y on a pending approval resolves it with no grant", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest();
    const onApprovalDecision = vi.fn();
    const handled = handleAppKey("y", emptyKey({ ctrl: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).toHaveBeenCalledWith("ap-1", true);
  });

  it("keys never answer a background session's approval — Ctrl+C keeps its normal meaning", () => {
    // A request owned by an off-screen session (the reducer keeps it
    // out of the slot, but the keys must not trust that blind): Ctrl+C
    // must behave exactly as it does with no prompt up — arm the abort
    // of the visible run (ATO-4565) — and NOT deny the background
    // session's tool call.
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({ sessionId: "s-background" });
    state.status = "running";
    const onApprovalDecision = vi.fn();
    const onAbort = vi.fn();
    const dispatch = vi.fn();
    const handled = handleAppKey("c", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision, onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).not.toHaveBeenCalled();
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_armed" });
  });

  it("y is not a verdict on a background session's approval", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({ sessionId: "s-background" });
    const onApprovalDecision = vi.fn();
    handleAppKey("y", emptyKey(), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(onApprovalDecision).not.toHaveBeenCalled();
  });

  it("ctrl+f on a grantable approval resolves with a category grant and confirms it", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest();
    const onApprovalDecision = vi.fn();
    const dispatch = vi.fn();
    const handled = handleAppKey("f", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).toHaveBeenCalledWith("ap-1", true, "category");
    // A system message confirms the grant at the point of action.
    expect(dispatch).toHaveBeenCalledWith({
      type: "system_message",
      text: "granted: shell command for this session",
    });
  });

  it("ctrl+b on a shell approval with a shape resolves with a shape grant and confirms it", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({ commandShape: "git" });
    const onApprovalDecision = vi.fn();
    const dispatch = vi.fn();
    const handled = handleAppKey("b", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).toHaveBeenCalledWith("ap-1", true, "shape");
    expect(dispatch).toHaveBeenCalledWith({
      type: "system_message",
      text: "granted: git commands for this session",
    });
  });

  it("a first ctrl+n only arms Allow always; nothing is saved yet (ATO-2759)", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({
      commandArgv: ["git", "status"],
      workdir: "/work/app",
    });
    const onApprovalDecision = vi.fn();
    const dispatch = vi.fn();
    const handled = handleAppKey("n", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false,
      setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(),
      activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "approval_always_armed", approvalId: "ap-1" });
  });

  it("an arm left on another prompt does not save on this one (ATO-2759)", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({
      commandArgv: ["git", "status"],
      workdir: "/work/app",
    });
    state.approvalAlwaysArmed = "some-earlier-prompt";
    const onApprovalDecision = vi.fn();
    handleAppKey("n", emptyKey({ ctrl: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false,
      setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(),
      activateComposerSwitch: vi.fn(),
    });
    expect(onApprovalDecision).not.toHaveBeenCalled();
  });

  it("the second ctrl+n saves an Allow always rule where one is offered, and says so (ATO-1142, ATO-2759)", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({
      commandArgv: ["git", "status"],
      workdir: "/work/app",
    });
    state.approvalAlwaysArmed = "ap-1";
    const onApprovalDecision = vi.fn();
    const dispatch = vi.fn();
    const handled = handleAppKey("n", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false,
      setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(),
      activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    expect(onApprovalDecision).toHaveBeenCalledWith("ap-1", true, "always");
    expect(dispatch).toHaveBeenCalledWith({
      type: "system_message",
      text: expect.stringContaining('saved: Always allow "git status" in this project'),
    });
  });

  it("ctrl+n is no decision where Allow always is not offered", () => {
    const state = createInitialTuiState(stubSession());
    // No argv: a compound or opaque shell line has nothing a rule can name.
    state.pendingApproval = pendingRequest({ workdir: "/work/app" });
    state.approvalAlwaysArmed = "ap-1";
    const onApprovalDecision = vi.fn();
    handleAppKey("n", emptyKey({ ctrl: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false,
      setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(),
      activateComposerSwitch: vi.fn(),
    });
    expect(onApprovalDecision).not.toHaveBeenCalled();
  });

  it("ctrl+f is inert on a trust_config approval (never grantable)", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({
      category: "trust_config",
      tool: "os.fs.write",
      commandShape: undefined,
    });
    const onApprovalDecision = vi.fn();
    const handled = handleAppKey("f", emptyKey({ ctrl: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    // The key is not routed as a grant; nothing resolves the approval.
    expect(handled).toBe(false);
    expect(onApprovalDecision).not.toHaveBeenCalled();
  });

  it("ctrl+b is inert on a non-shell approval with no retarget", () => {
    const state = createInitialTuiState(stubSession());
    state.pendingApproval = pendingRequest({
      category: "fs_write_home",
      tool: "os.fs.write",
      commandShape: undefined,
    });
    const onApprovalDecision = vi.fn();
    const handled = handleAppKey("a", emptyKey(), {
      state,
      dispatch: vi.fn(),
      callbacks: { onApprovalDecision, onAbort: vi.fn(), onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(false);
    expect(onApprovalDecision).not.toHaveBeenCalled();
  });

  it("Enter on a sidebar Task fires onSidebarTaskActivated with the row id", () => {
    const state = createInitialTuiState(stubSession());
    state.chatFocus = "sidebar";
    state.sidebarSection = "tasks";
    state.tasksPanel = {
      ...state.tasksPanel,
      rows: [
        {
          id: "task-id-42",
          status: "running",
          origin: "tui",
          triggerSource: "user",
          sessionId: null,
          userMessage: "do the thing",
          scheduleKind: null,
          scheduleLabel: "-",
          recurring: false,
          scheduledFor: null,
          createdAt: 0,
          updatedAt: 0,
          startedAt: null,
          completedAt: null,
          attempts: 0,
          maxAttempts: 3,
          lastError: null,
        },
      ],
    };
    const onSidebarTaskActivated = vi.fn();
    handleAppKey("", emptyKey({ return: true }), {
      state,
      dispatch: vi.fn(),
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
        onSidebarTaskActivated,
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: true,
    });
    expect(onSidebarTaskActivated).toHaveBeenCalledWith("task-id-42");
  });

  it("Esc while running arms the abort but does not take it", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const handled = handleAppKey("", emptyKey({ escape: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_armed" });
  });

  it("`1` after that Esc is what actually aborts", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.abortArmed = true;
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const handled = handleAppKey("1", emptyKey(), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_requested" });
  });

  it("Ctrl+C while running arms the abort but does not take it (ATO-4565)", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const onQuit = vi.fn();
    const setCtrlCArmed = vi.fn();
    const handled = handleAppKey("c", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit },
      ctrlCArmed: false,
      setCtrlCArmed,
      sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    expect(onAbort).not.toHaveBeenCalled();
    expect(onQuit).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_armed" });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_requested" });
    // The quit chord is armed too: a second Ctrl+C still leaves.
    expect(setCtrlCArmed).toHaveBeenCalledWith(true);
  });

  it("a second Ctrl+C while running quits, quitting before the abort (ATO-4565)", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.abortArmed = true;
    const dispatch = vi.fn();
    const calls: string[] = [];
    const handled = handleAppKey("c", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: () => calls.push("abort"),
        onQuit: () => calls.push("quit"),
      },
      ctrlCArmed: true,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    });
    expect(handled).toBe(true);
    // Quit first: the turn it stops reports `cancel_by: app`, not `user`.
    expect(calls).toEqual(["quit", "abort"]);
    expect(dispatch).toHaveBeenCalledWith({ type: "quit_requested" });
  });

  it("Ctrl+C then `1` under the slash palette does not stop the turn (ATO-4565)", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.slashPaletteOpen = true;
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const ctx = {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false, setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(), activateComposerSwitch: vi.fn(),
    };
    handleAppKey("c", emptyKey({ ctrl: true }), ctx);
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_armed" });
    // Even with the abort already armed, a `1` the palette owns is not the confirm.
    handleAppKey("1", emptyKey(), { ...ctx, state: { ...state, abortArmed: true } });
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_requested" });
  });

  it("Ctrl+C on a turn waiting for an approval still stops it at once", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "awaiting_approval";
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    handleAppKey("c", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_requested" });
  });

  it("`1` on its own never aborts", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    handleAppKey("1", emptyKey(), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(onAbort).not.toHaveBeenCalled();
  });

  it("any other key stands the armed abort down", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.abortArmed = true;
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    handleAppKey("x", emptyKey(), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_disarmed" });
  });

  it("Esc while running snaps the scrolled-back chat home instead of aborting", () => {
    // Reported sequence: submit, PageUp to read back through the
    // streaming answer, Esc. The scroll-reset rung documents that it
    // runs "before doing anything else"; the abort claim must not eat
    // the turn out from under an operator who was only scrolling.
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.chatScrollOffset = 8;
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const handled = handleAppKey("", emptyKey({ escape: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "chat_scroll_reset" });
    expect(dispatch).not.toHaveBeenCalledWith({ type: "abort_requested" });
  });

  it("Esc while running on a debug tab arms even with a stale scroll offset", () => {
    // Nothing resets `chatScrollOffset` on a mode switch, and the chat
    // is off-screen in debug mode — snapping an invisible log back would
    // just make Esc look dead there.
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    state.uiMode = "debug";
    state.activeTab = "logs";
    state.chatScrollOffset = 8;
    const dispatch = vi.fn();
    const onAbort = vi.fn();
    const handled = handleAppKey("", emptyKey({ escape: true }), {
      state,
      dispatch,
      callbacks: { onApprovalDecision: vi.fn(), onAbort, onQuit: vi.fn() },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
    });
    expect(handled).toBe(true);
    expect(onAbort).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "abort_armed" });
  });
});

describe("handleAppKey while a turn is running", () => {
  it("the retired Ctrl+P no longer opens the menu — it falls through unclaimed", () => {
    // The chord is gone, not remapped: nothing on this rung answers to
    // it, so the press reaches the editor as an ordinary control chord
    // the editor ignores. Esc-from-idle and the `ctrl+g` leader are the
    // keyboard's surviving routes to the menu.
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    const dispatch = vi.fn();
    const handled = handleAppKey("p", emptyKey({ ctrl: true }), {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      menuLeaderArmed: false,
      setMenuLeaderArmed: vi.fn(),
      activateMenuNode: vi.fn(),
    });
    expect(handled).toBe(false);
    expect(dispatch).not.toHaveBeenCalledWith({ type: "menu_opened" });
  });
});

describe("handleAppKey with the ctrl+g leader armed", () => {
  function pressWhileArmed(
    input: string,
    key: Key,
    state = createInitialTuiState(stubSession()),
  ) {
    const activated: MenuNode[] = [];
    const dispatch = vi.fn();
    const setMenuLeaderArmed = vi.fn();
    const setCtrlCArmed = vi.fn();
    const onAbort = vi.fn();
    const onQuit = vi.fn();
    const handled = handleAppKey(input, key, {
      state,
      dispatch,
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort,
        onQuit,
      },
      ctrlCArmed: false,
      setCtrlCArmed,
      sidebarVisible: false,
      menuLeaderArmed: true,
      setMenuLeaderArmed,
      activateMenuNode: (node) => activated.push(node),
    });
    return {
      handled,
      activated,
      dispatch,
      setMenuLeaderArmed,
      setCtrlCArmed,
      onAbort,
      onQuit,
    };
  }

  it("a bare chord key activates its node", () => {
    const run = pressWhileArmed("c", emptyKey());
    expect(run.activated.map((n) => n.id)).toEqual(["go.manage.mcp"]);
    expect(run.handled).toBe(true);
    expect(run.setMenuLeaderArmed).toHaveBeenCalledWith(false);
  });

  it("the new-session and switch-session chords fire while a turn is running", () => {
    // The controls-stay-live rule: a running turn must not block
    // creating or switching sessions — the semantics (detach, keep the
    // turn running in its thread) live in the orchestrator, so the key
    // table's only job is to still deliver the activation.
    for (const [chord, nodeId] of [
      ["n", "session.new"],
      ["u", "session.switch"],
    ] as const) {
      const state = createInitialTuiState(stubSession());
      state.status = "running";
      const run = pressWhileArmed(chord, emptyKey(), state);
      expect(run.activated.map((n) => n.id)).toEqual([nodeId]);
      expect(run.handled).toBe(true);
    }
  });

  it("an unclaimed bare key is swallowed rather than leaked to the prompt", () => {
    const run = pressWhileArmed("z", emptyKey());
    expect(run.activated).toEqual([]);
    expect(run.handled).toBe(true);
  });

  it("Ctrl+C disarms and arms the abort instead of jumping to the MCP tab", () => {
    const state = createInitialTuiState(stubSession());
    state.status = "running";
    const run = pressWhileArmed("c", emptyKey({ ctrl: true }), state);
    expect(run.activated).toEqual([]);
    expect(run.setMenuLeaderArmed).toHaveBeenCalledWith(false);
    expect(run.setCtrlCArmed).toHaveBeenCalledWith(true);
    expect(run.onAbort).not.toHaveBeenCalled();
    expect(run.dispatch).toHaveBeenCalledWith({ type: "abort_armed" });
    expect(run.handled).toBe(true);
  });

  it("Ctrl+Q disarms without quitting the app", () => {
    const run = pressWhileArmed("q", emptyKey({ ctrl: true }));
    expect(run.activated).toEqual([]);
    expect(run.onQuit).not.toHaveBeenCalled();
    expect(run.dispatch).not.toHaveBeenCalledWith({ type: "quit_requested" });
    // Nothing else binds ctrl+q, so the key falls through unclaimed —
    // which is the point: the leader no longer stands in the way.
    expect(run.handled).toBe(false);
  });

  it("Ctrl+L disarms and falls through instead of opening the LLM tab", () => {
    const run = pressWhileArmed("l", emptyKey({ ctrl: true }));
    expect(run.activated).toEqual([]);
    expect(run.dispatch).not.toHaveBeenCalled();
    expect(run.handled).toBe(false);
  });

  it("Esc disarms and is swallowed, so it cancels the leader", () => {
    const run = pressWhileArmed("", emptyKey({ escape: true }));
    expect(run.activated).toEqual([]);
    expect(run.setMenuLeaderArmed).toHaveBeenCalledWith(false);
    expect(run.handled).toBe(true);
  });
});

describe("handlePanelEscape", () => {
  it("sends an unclaimed Esc home to Run", () => {
    const dispatch = vi.fn();
    const consumed = handlePanelEscape(emptyKey({ escape: true }), {
      panelHandled: false,
      editorFocus: false,
      dispatch,
    });
    expect(consumed).toBe(true);
    expect(dispatch).toHaveBeenCalledWith({
      type: "ui_mode_set",
      mode: "chat",
    });
  });

  it("leaves the panel alone when its own layer already claimed Esc", () => {
    // A modal, an open search input or a detail view returns `true` from
    // the panel's key layer — the operator meant "close that", not
    // "leave the panel", so the fallback must stay out of the way.
    const dispatch = vi.fn();
    const consumed = handlePanelEscape(emptyKey({ escape: true }), {
      panelHandled: true,
      editorFocus: false,
      dispatch,
    });
    expect(consumed).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("defers to the chat editor when the editor holds focus", () => {
    // On tabs that keep the editor focused, Esc already means
    // abort / scroll-reset / quit inside the editor's own hook.
    const dispatch = vi.fn();
    const consumed = handlePanelEscape(emptyKey({ escape: true }), {
      panelHandled: false,
      editorFocus: true,
      dispatch,
    });
    expect(consumed).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("ignores every key that is not Esc", () => {
    const dispatch = vi.fn();
    const consumed = handlePanelEscape(emptyKey({ tab: true }), {
      panelHandled: false,
      editorFocus: false,
      dispatch,
    });
    expect(consumed).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("Ctrl+T — Enter-while-busy mode", () => {
  function ctx(state: ReturnType<typeof createInitialTuiState>, extra = {}) {
    return {
      state,
      dispatch: vi.fn(),
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
        onWhileBusyModePersistRequested: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      ...extra,
    };
  }

  it("toggles the mode and asks for it to be persisted", () => {
    const state = createInitialTuiState(stubSession());
    expect(state.whileBusyMode).toBe("steer");
    const c = ctx(state);
    const handled = handleAppKey("t", emptyKey({ ctrl: true }), c);
    expect(handled).toBe(true);
    expect(c.dispatch).toHaveBeenCalledWith({
      type: "while_busy_mode_changed",
      mode: "queue",
    });
    expect(c.callbacks.onWhileBusyModePersistRequested).toHaveBeenCalledWith(
      "queue",
    );
  });

  it("persists the opposite direction from queue mode", () => {
    const state = {
      ...createInitialTuiState(stubSession()),
      whileBusyMode: "queue" as const,
    };
    const c = ctx(state);
    handleAppKey("t", emptyKey({ ctrl: true }), c);
    expect(c.callbacks.onWhileBusyModePersistRequested).toHaveBeenCalledWith(
      "steer",
    );
  });

  it("leaves a pending approval alone — y/n/esc own the keyboard there", () => {
    const state = {
      ...createInitialTuiState(stubSession()),
      pendingApproval: pendingRequest(),
    };
    const c = ctx(state);
    const handled = handleAppKey("t", emptyKey({ ctrl: true }), c);
    expect(handled).toBe(false);
    expect(c.dispatch).not.toHaveBeenCalledWith({
      type: "while_busy_mode_changed",
    });
  });

  it("ignores a plain t", () => {
    const c = ctx(createInitialTuiState(stubSession()));
    handleAppKey("t", emptyKey(), c);
    expect(c.dispatch).not.toHaveBeenCalledWith({
      type: "while_busy_mode_changed",
    });
  });
});

describe("handleAppKey during onboarding", () => {
  function splashState() {
    // The splash is the first onboarding step; the quit path must not
    // depend on which step is up, but intro is where the gap was seen.
    const onboarding = createOnboardingState("http://127.0.0.1:8080");
    return { ...createInitialTuiState(stubSession()), onboarding };
  }

  function ctx(
    state: ReturnType<typeof createInitialTuiState>,
    extra: Record<string, unknown> = {},
  ) {
    return {
      state,
      dispatch: vi.fn(),
      callbacks: {
        onApprovalDecision: vi.fn(),
        onAbort: vi.fn(),
        onQuit: vi.fn(),
      },
      ctrlCArmed: false,
      setCtrlCArmed: vi.fn(),
      sidebarVisible: false,
      ...extra,
    };
  }

  it("first Ctrl+C on the splash arms the quit chord, exactly as in chat", () => {
    const c = ctx(splashState());
    const handled = handleAppKey("c", emptyKey({ ctrl: true }), c);
    expect(handled).toBe(true);
    expect(c.setCtrlCArmed).toHaveBeenCalledWith(true);
    expect(c.callbacks.onQuit).not.toHaveBeenCalled();
    expect(c.dispatch).not.toHaveBeenCalledWith({ type: "quit_requested" });
  });

  it("second Ctrl+C inside the window quits from the splash", () => {
    const c = ctx(splashState(), { ctrlCArmed: true });
    const handled = handleAppKey("c", emptyKey({ ctrl: true }), c);
    expect(handled).toBe(true);
    expect(c.callbacks.onAbort).toHaveBeenCalled();
    // ATO-4755: `app_closed.how` tells Ctrl+C apart from `/quit`.
    expect(c.callbacks.onQuit).toHaveBeenCalledWith("ctrl_c");
    expect(c.dispatch).toHaveBeenCalledWith({ type: "quit_requested" });
  });

  it("any other key is swallowed and breaks an armed chord, as chat keys do", () => {
    const c = ctx(splashState(), { ctrlCArmed: true });
    const handled = handleAppKey("x", emptyKey(), c);
    expect(handled).toBe(true);
    expect(c.setCtrlCArmed).toHaveBeenCalledWith(false);
    expect(c.callbacks.onQuit).not.toHaveBeenCalled();
    expect(c.dispatch).not.toHaveBeenCalled();
  });
});
