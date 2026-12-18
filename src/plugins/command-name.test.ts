import { describe, expect, it } from "vitest";
import { isValidCommandSegment, normalizeCommandName } from "./command-name.js";

describe("isValidCommandSegment", () => {
  it("accepts letters and digits of any script, as Claude Code does", () => {
    for (const ok of ["review", "v2.1", "team_review", "дописать", "статья", "Статья-2", "コマンド", "命令", "hindi-हिंदी", "ёлка".normalize("NFD")]) {
      expect(isValidCommandSegment(ok), ok).toBe(true);
    }
  });

  it("still rejects what cannot be typed as one command word", () => {
    for (const bad of ["", "bad name", "a/b", "a:b", "-dash", ".hidden", "_x", "😀", "go😀", "tab\there", "nul\u0000", "a!b", "zero​width"]) {
      expect(isValidCommandSegment(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("normalizeCommandName", () => {
  it("compares in composed lower case", () => {
    expect(normalizeCommandName("Дописать")).toBe("дописать");
    expect(normalizeCommandName("ЁЛКА".normalize("NFD"))).toBe("ёлка".normalize("NFC"));
  });
});
