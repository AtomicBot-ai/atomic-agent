import { describe, expect, it } from "vitest";
import {
  createRecentActions,
  downloadResultWord,
  messageOutcomeWord,
  onboardingStepWord,
  RECENT_ACTIONS_LIMIT,
  uiActionWord,
} from "./recent-actions.js";

describe("recent actions (ATO-4755)", () => {
  it("keeps the last 15 words in order, oldest first", () => {
    expect(RECENT_ACTIONS_LIMIT).toBe(15);
    const ring = createRecentActions();
    for (let i = 1; i <= 20; i += 1) ring.push(`tab:t${i}`);
    expect(ring.list()).toEqual(Array.from({ length: 15 }, (_, i) => `tab:t${i + 6}`));
  });

  it("ignores a word outside its list", () => {
    const ring = createRecentActions();
    ring.push(null);
    ring.push(uiActionWord("/discord foo"));
    ring.push(messageOutcomeWord("exploded"));
    ring.push(downloadResultWord("paused"));
    ring.push(onboardingStepWord("Intro Screen"));
    expect(ring.list()).toEqual([]);
  });

  it("builds each feeder's word from its closed list", () => {
    expect(uiActionWord("/report")).toBe("cmd:report");
    expect(uiActionWord("tab:models")).toBe("tab:models");
    expect(uiActionWord("menu:go.manage.tasks")).toBe("menu:go.manage.tasks");
    expect(onboardingStepWord("local_pick")).toBe("onb:local_pick");
    expect(messageOutcomeWord("reply")).toBe("turn:reply");
    expect(messageOutcomeWord("max_steps")).toBe("turn:max_steps");
    expect(messageOutcomeWord(undefined)).toBeNull();
    expect(downloadResultWord("cancelled")).toBe("download:cancelled");
  });

  it("adds the error category to a failed turn only, and only a known one", () => {
    expect(messageOutcomeWord("failed", "transport")).toBe("turn:failed/transport");
    expect(messageOutcomeWord("failed")).toBe("turn:failed");
    expect(messageOutcomeWord("failed", "Exploded at /home/x")).toBe("turn:failed");
    expect(messageOutcomeWord("cancelled", "transport")).toBe("turn:cancelled");
  });

  it("hands out a copy, not its own array", () => {
    const ring = createRecentActions();
    ring.push("cmd:report");
    (ring.list() as string[]).push("tab:x");
    expect(ring.list()).toEqual(["cmd:report"]);
  });
});
