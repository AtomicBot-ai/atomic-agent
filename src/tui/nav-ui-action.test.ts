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

  it("remembers that the current input already sent a ui_action, until the next input", () => {
    const tracker = createNavUiActionTracker(() => 0);
    tracker.noteInput("shortcut");
    expect(tracker.acted()).toBe(false);
    tracker.noteActed();
    expect(tracker.acted()).toBe(true);
    tracker.noteInput("click");
    expect(tracker.acted()).toBe(false);
  });
});
