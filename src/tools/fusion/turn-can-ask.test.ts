import { describe, expect, it } from "vitest";
import { turnCanAsk } from "./turn-can-ask.js";

describe("turnCanAsk", () => {
  it("a person's turn can be asked", () => {
    for (const origin of ["tui", "cli", "telegram", "discord", "http", "sidecar"] as const) {
      expect(turnCanAsk(origin)).toBe(true);
    }
  });

  it("a scheduled task or a worker turn has nobody to ask", () => {
    expect(turnCanAsk("scheduler")).toBe(false);
    expect(turnCanAsk("fusion")).toBe(false);
    expect(turnCanAsk("subagent")).toBe(false);
  });

  it("an unknown origin asks nobody", () => {
    expect(turnCanAsk(undefined)).toBe(false);
  });
});
