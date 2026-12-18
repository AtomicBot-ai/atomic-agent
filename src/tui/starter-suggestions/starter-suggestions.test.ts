import { describe, expect, it, vi } from "vitest";
import type { Key } from "ink";

import { reduceTuiState } from "../agent-event-reducer.js";
import { handleAppKey } from "../app-key-bindings.js";
import { createInitialTuiState, type TuiSessionInfo, type TuiState } from "../tui-state.js";
import type { StarterSuggestion } from "../../starter-suggestions/index.js";
import { starterSuggestionKeyAction } from "./starter-suggestion-keys.js";
import { moveStarterCursor } from "./starter-suggestions-reducer.js";
import { fitStarterSuggestions } from "./splash-suggestion-fit.js";

function session(): TuiSessionInfo {
  return {
    sessionId: "s-1",
    workingDir: "/w/Downloads",
    llamaUrl: "http://127.0.0.1:8080",
    browserChannel: "chromium",
    browserHeadless: true,
    approvalLevel: 5,
    maxSteps: 8,
    skillCount: 0,
    completionMaxTokens: 2048,
    localBackendConfigured: false,
  };
}

function key(overrides: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false, return: false,
    escape: false, ctrl: false, shift: false, tab: false, backspace: false,
    delete: false, meta: false, super: false, hyper: false, capsLock: false,
    numLock: false,
    ...overrides,
  } as Key;
}

const ITEMS: StarterSuggestion[] = [
  { id: "sort-files", kind: "sort", title: "Sort the 214 files in Downloads", prompt: "Sort them.", source: "folder" },
  { id: "summarise-pdfs", kind: "pdf", title: "Summarise the 12 PDFs here", prompt: "Summarise the PDFs.", source: "folder" },
  { id: "summarise-folder", kind: "folder", title: "Summarise this folder", prompt: "Summarise the folder.", source: "folder" },
];

function loaded(): TuiState {
  return reduceTuiState(createInitialTuiState(session()), {
    type: "starter_suggestions_loaded",
    view: { dir: "/w/Downloads", folderName: "Downloads", specific: true, items: ITEMS },
  });
}

function press(state: TuiState, input: string, k: Partial<Key>) {
  const dispatch = vi.fn();
  const handled = handleAppKey(input, key(k), {
    state,
    dispatch,
    callbacks: { onApprovalDecision: vi.fn(), onAbort: vi.fn(), onQuit: vi.fn() },
    ctrlCArmed: false,
    setCtrlCArmed: vi.fn(),
    sidebarVisible: true,
    menuLeaderArmed: false,
    setMenuLeaderArmed: vi.fn(),
    activateMenuNode: vi.fn(),
    activateComposerSwitch: vi.fn(),
  });
  return { handled, dispatch };
}

describe("starter suggestion cursor", () => {
  it("enters from the composer on down, leaves from the top on up, never wraps", () => {
    expect(moveStarterCursor(null, 1, 3)).toBe(0);
    expect(moveStarterCursor(null, -1, 3)).toBeNull();
    expect(moveStarterCursor(0, -1, 3)).toBeNull();
    expect(moveStarterCursor(2, 1, 3)).toBe(2);
    expect(moveStarterCursor(null, 1, 0)).toBeNull();
  });
});

describe("starter suggestions on the empty chat (ATO-4566)", () => {
  it("down, down, enter fills the composer with the second prompt and does not send", () => {
    let state = loaded();
    for (const k of [{ downArrow: true }, { downArrow: true }, { return: true }] as Partial<Key>[]) {
      const { handled, dispatch } = press(state, "", k);
      expect(handled).toBe(true);
      for (const call of dispatch.mock.calls) state = reduceTuiState(state, call[0]);
    }
    expect(state.inputValue).toBe("Summarise the PDFs.");
    expect(state.starterSuggestionCursor).toBeNull();
    expect(state.messages).toHaveLength(0);
  });

  it("a number picks its row once the list has the arrows", () => {
    const inList = reduceTuiState(loaded(), { type: "starter_suggestion_moved", delta: 1 });
    expect(starterSuggestionKeyAction(inList, "3", key())).toEqual({
      type: "starter_suggestion_picked",
      index: 2,
    });
  });

  it("never steals a digit or up arrow from the composer itself", () => {
    const state = loaded();
    expect(starterSuggestionKeyAction(state, "1", key())).toBeNull();
    // Up from the composer stays history recall.
    expect(starterSuggestionKeyAction(state, "", key({ upArrow: true }))).toBeNull();
  });

  it("esc leaves the list without filling anything", () => {
    const inList = reduceTuiState(loaded(), { type: "starter_suggestion_moved", delta: 1 });
    const out = reduceTuiState(inList, starterSuggestionKeyAction(inList, "", key({ escape: true }))!);
    expect(out.starterSuggestionCursor).toBeNull();
    expect(out.inputValue).toBe("");
  });

  it("stands down once the chat has messages, the composer has text, or the folder changed", () => {
    const base = loaded();
    const down = key({ downArrow: true });
    expect(starterSuggestionKeyAction({ ...base, inputValue: "x" }, "", down)).toBeNull();
    expect(
      starterSuggestionKeyAction({ ...base, messages: [{ id: "m", role: "user", text: "hi" }] as unknown as TuiState["messages"] }, "", down),
    ).toBeNull();
    expect(
      starterSuggestionKeyAction({ ...base, session: { ...base.session, workingDir: "/elsewhere" } }, "", down),
    ).toBeNull();
    expect(starterSuggestionKeyAction({ ...base, slashPaletteOpen: true }, "", down)).toBeNull();
  });

  it("picking never overwrites a draft", () => {
    const inList = reduceTuiState(loaded(), { type: "starter_suggestion_moved", delta: 1 });
    const drafted = { ...inList, inputValue: "mine" };
    const out = reduceTuiState(drafted, { type: "starter_suggestion_picked" });
    expect(out.inputValue).toBe("mine");
  });
});

describe("fitStarterSuggestions", () => {
  it("keeps three rows for the rest of the splash and shrinks the list before that", () => {
    expect(fitStarterSuggestions(40, 3)).toEqual({ shown: 3, rows: 5 });
    expect(fitStarterSuggestions(7, 3)).toEqual({ shown: 2, rows: 4 });
    expect(fitStarterSuggestions(5, 3)).toEqual({ shown: 0, rows: 0 });
    expect(fitStarterSuggestions(40, 0)).toEqual({ shown: 0, rows: 0 });
  });
});
