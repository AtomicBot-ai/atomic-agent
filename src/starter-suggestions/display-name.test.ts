import { describe, expect, it } from "vitest";
import { displayName } from "./display-name.js";

describe("displayName", () => {
  it("strips control and bidi characters and line breaks", () => {
    expect(displayName("a\u001b]8;;x\u0007b\nc\u202ed")).toBe("a]8;;xb cd");
  });

  it("strips the Arabic letter mark, invisible operators, annotation marks and tag characters", () => {
    for (const mark of ["\u061c", "\u2060", "\u2064", "\u206a", "\u206f", "\ufff9", "\ufffb", "\u{e0000}", "\u{e0041}", "\u{e007f}"]) {
      expect(displayName(`a${mark}b.pdf`)).toBe("ab.pdf");
    }
  });

  it("cuts a long name in the middle so the extension survives", () => {
    const out = displayName(`${"x".repeat(80)}.pdf`, 20);
    expect(out).toHaveLength(20);
    expect(out.endsWith(".pdf")).toBe(true);
    expect(out).toContain("\u2026");
  });

  it("counts code points, so an emoji is never split into a lone surrogate", () => {
    const out = displayName(`${"\u{1f600}".repeat(30)}.pdf`, 20);
    expect(Array.from(out)).toHaveLength(20);
    expect(out).not.toMatch(/[\ud800-\udfff]/u);
    expect(out.endsWith(".pdf")).toBe(true);
  });
});
