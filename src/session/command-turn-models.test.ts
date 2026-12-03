import { describe, expect, it } from "vitest";

import { commandTurnModelOf, rememberCommandTurnModel } from "./command-turn-models.js";

describe("a command's model, looked up by its message (ATO-2285)", () => {
  it("returns the model remembered for that text and nothing for other text", () => {
    rememberCommandTurnModel("review a", { providerId: "openrouter", model: "m-1" });
    expect(commandTurnModelOf("review a")).toEqual({ providerId: "openrouter", model: "m-1" });
    expect(commandTurnModelOf("review b")).toBeUndefined();
  });

  it("forgets the model when the same text is rendered by a command without one", () => {
    rememberCommandTurnModel("same text", { providerId: "openrouter", model: "m-1" });
    rememberCommandTurnModel("same text", null);
    expect(commandTurnModelOf("same text")).toBeUndefined();
  });

  it("keeps at most 64 texts, dropping the oldest", () => {
    for (let i = 0; i < 65; i += 1) rememberCommandTurnModel(`cap-${i}`, { providerId: "p", model: `m-${i}` });
    expect(commandTurnModelOf("cap-0")).toBeUndefined();
    expect(commandTurnModelOf("cap-64")).toEqual({ providerId: "p", model: "m-64" });
  });
});
