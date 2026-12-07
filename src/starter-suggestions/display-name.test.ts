import { describe, expect, it } from "vitest";
import { displayName } from "./display-name.js";

describe("displayName", () => {
  it("strips control and bidi characters and line breaks", () => {
    expect(displayName("a\u001b]8;;x\u0007b\nc\u202ed")).toBe("a]8;;xb cd");
  });

  it("cuts a long name in the middle so the extension survives", () => {
    const out = displayName(`${"x".repeat(80)}.pdf`, 20);
    expect(out).toHaveLength(20);
    expect(out.endsWith(".pdf")).toBe(true);
    expect(out).toContain("\u2026");
  });
});
