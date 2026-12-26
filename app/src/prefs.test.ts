import { describe, expect, it } from "vitest";
import { DEFAULT_SNIPPETS, matchSnippets, slashAt, stepZoom, togglePin } from "./prefs";

describe("prefs", () => {
  it("pins put the newest first and unpin", () => {
    expect(togglePin(["a"], "b")).toEqual(["b", "a"]);
    expect(togglePin(["b", "a"], "b")).toEqual(["a"]);
  });
  it("zoom steps stay in range and reset", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(0.8, -1)).toBe(0.8);
    expect(stepZoom(1.6, 1)).toBe(1.6);
    expect(stepZoom(1.4, 0)).toBe(1);
  });
  it("slash list opens only for a leading /word", () => {
    expect(slashAt("/rev")).toBe("rev");
    expect(slashAt("/")).toBe("");
    expect(slashAt("a /rev")).toBeNull();
    expect(slashAt("/rev x")).toBeNull();
  });
  it("prefix matches come first", () => {
    expect(matchSnippets(DEFAULT_SNIPPETS, "e").map((s) => s.name)).toEqual(["explain", "continue", "review", "tests", "changelog"]);
  });
});

import { quoteBlock } from "./prefs";
describe("quote", () => {
  it("quotes each line", () => {
    expect(quoteBlock("a\n\nb ")).toBe("> a\n>\n> b\n\n");
  });
});
