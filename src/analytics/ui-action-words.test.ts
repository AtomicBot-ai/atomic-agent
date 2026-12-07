import { describe, expect, it } from "vitest";
import { createUiActionCap, isNavigationAction, isUiActionWord, UI_ACTION_CAP_PER_RUN, UI_ACTION_VIA } from "./ui-action-words.js";

describe("ui_action words (ATO-1465, ATO-4756)", () => {
  it("accepts a built-in slash name and the three navigation prefixes", () => {
    for (const ok of ["/report", "/runmode", "tab:models", "tab:llm-logs", "tab:chat", "menu:go.manage.tasks", "backend:fusion"]) {
      expect(isUiActionWord(ok)).toBe(true);
    }
  });

  it("refuses arguments, unknown prefixes, ids and paths", () => {
    for (const bad of ["/discord foo", "report", "tab:", "panel:models", "tab:Models", "menu:go/../x", "tab:models:1", "backend:/tmp/x", `tab:${"a".repeat(60)}`]) {
      expect(isUiActionWord(bad)).toBe(false);
    }
  });

  it("tells navigation acts from slash commands, for the cap", () => {
    expect(isNavigationAction("tab:models")).toBe(true);
    expect(isNavigationAction("backend:fusion")).toBe(true);
    expect(isNavigationAction("/report")).toBe(false);
  });

  it("uses the desktop's via words", () => {
    expect([...UI_ACTION_VIA]).toEqual(["slash", "palette", "menu", "click", "shortcut", "other"]);
  });

  it("caps at 200 per run, like the desktop per app session", () => {
    expect(UI_ACTION_CAP_PER_RUN).toBe(200);
    const cap = createUiActionCap(3);
    for (let i = 0; i < 3; i += 1) {
      expect(cap.allows()).toBe(true);
      cap.count();
    }
    expect(cap.allows()).toBe(false);
  });
});
