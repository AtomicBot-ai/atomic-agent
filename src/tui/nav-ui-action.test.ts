import { describe, expect, it } from "vitest";
import { MENU } from "./menu/menu-registry.js";
import {
  backendAction,
  createNavUiActionTracker,
  menuNodeAction,
  NAV_INPUT_WINDOW_MS,
  tabAction,
} from "./nav-ui-action.js";
import { isUiActionWord } from "../analytics/index.js";
import type { TuiTab } from "./tui-state.js";

describe("navigation ui_action words (ATO-4756)", () => {
  it("names a tab in Manage / Observe and the chat otherwise", () => {
    expect(tabAction("debug", "models")).toBe("tab:models");
    expect(tabAction("debug", "llm-logs")).toBe("tab:llm-logs");
    expect(tabAction("chat", "models")).toBe("tab:chat");
    expect(tabAction("debug", "not-a-tab" as TuiTab)).toBeNull();
  });

  it("names only menu registry nodes, and every one passes the analytics guard", () => {
    expect(menuNodeAction("go.observe.llm-logs")).toBe("menu:go.observe.llm-logs");
    expect(menuNodeAction("go.nowhere")).toBeNull();
    for (const node of MENU) {
      const act = menuNodeAction(node.id);
      expect(act !== null && isUiActionWord(act)).toBe(true);
    }
  });

  it("names only the four composer backends", () => {
    for (const b of ["cloud", "local", "custom", "fusion"]) expect(backendAction(b)).toBe(`backend:${b}`);
    expect(backendAction("openrouter")).toBeNull();
  });

  it("every tab word passes the analytics guard", () => {
    const tabs: TuiTab[] = ["feed", "world", "reasoning", "logs", "tasks", "skills", "memory", "llm", "models", "llm-logs", "mcp", "providers", "import", "privacy", "integrations", "swarm", "plugins"];
    for (const tab of tabs) expect(isUiActionWord(tabAction("debug", tab) ?? "")).toBe(true);
  });
});

describe("navigation tracker (ATO-4756)", () => {
  it("gives the last input's via, and other once it is stale", () => {
    let t = 0;
    const tracker = createNavUiActionTracker(() => t);
    expect(tracker.via()).toBe("other");
    tracker.noteInput("click");
    expect(tracker.via()).toBe("click");
    tracker.noteInput("shortcut");
    t += NAV_INPUT_WINDOW_MS + 1;
    expect(tracker.via()).toBe("other");
  });

  /** A deferred-task queue run by hand: one call ends a synchronous pass. */
  function passes() {
    const queue: (() => void)[] = [];
    return {
      defer: (task: () => void) => void queue.push(task),
      endPass: () => { for (const task of queue.splice(0)) task(); },
    };
  }

  it("remembers that the current input already sent a ui_action, until the next input", () => {
    const p = passes();
    const tracker = createNavUiActionTracker(() => 0, p.defer);
    tracker.noteInput("shortcut");
    expect(tracker.acted()).toBe(false);
    tracker.noteActed();
    expect(tracker.acted()).toBe(true);
    p.endPass();
    tracker.noteInput("click");
    expect(tracker.acted()).toBe(false);
  });

  it("keeps a mark set earlier in the same pass when a listener notes the key late", () => {
    // The editor's Enter submits `/tasks` before TuiApp's listener sees the key.
    const p = passes();
    const tracker = createNavUiActionTracker(() => 0, p.defer);
    tracker.noteActed();
    tracker.noteInput("shortcut");
    expect(tracker.acted()).toBe(true);
    p.endPass();
    tracker.noteInput("shortcut");
    expect(tracker.acted()).toBe(false);
  });

  it("a consumed mark suppresses exactly one tab change", () => {
    const p = passes();
    const tracker = createNavUiActionTracker(() => 0, p.defer);
    tracker.noteInput("shortcut");
    tracker.noteActed();
    tracker.consumeActed();
    expect(tracker.acted()).toBe(false);
  });
});
