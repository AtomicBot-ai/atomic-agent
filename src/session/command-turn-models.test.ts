import { describe, expect, it } from "vitest";

import { rememberCommandTurnModel, takeCommandTurnModel } from "./command-turn-models.js";

describe("a command's model, one per submission (ATO-2285)", () => {
  it("returns the model remembered for that text once, and nothing for other text", () => {
    rememberCommandTurnModel("review a", { providerId: "openrouter", model: "m-1" });
    expect(takeCommandTurnModel("review b")).toBeUndefined();
    expect(takeCommandTurnModel("review a")).toEqual({ providerId: "openrouter", model: "m-1" });
  });

  // Review G3-2181-2: the same text typed by hand later is not pinned.
  it("is consumed by the first turn, so the same text sent again runs on the current model", () => {
    rememberCommandTurnModel("hi", { providerId: "openrouter", model: "x" });
    expect(takeCommandTurnModel("hi")).toEqual({ providerId: "openrouter", model: "x" });
    expect(takeCommandTurnModel("hi")).toBeUndefined();
  });

  it("pins each submission of the same text once, in order", () => {
    rememberCommandTurnModel("twice", { providerId: "p", model: "first" });
    rememberCommandTurnModel("twice", { providerId: "p", model: "second" });
    expect(takeCommandTurnModel("twice")).toEqual({ providerId: "p", model: "first" });
    expect(takeCommandTurnModel("twice")).toEqual({ providerId: "p", model: "second" });
    expect(takeCommandTurnModel("twice")).toBeUndefined();
  });

  it("records nothing for a command without a model", () => {
    expect(rememberCommandTurnModel("plain", null)).toBeNull();
    expect(takeCommandTurnModel("plain")).toBeUndefined();
  });

  it("keeps at most 64 pending submissions, dropping the oldest", () => {
    for (let i = 0; i < 65; i += 1) rememberCommandTurnModel(`cap-${i}`, { providerId: "p", model: `m-${i}` });
    expect(takeCommandTurnModel("cap-0")).toBeUndefined();
    expect(takeCommandTurnModel("cap-64")).toEqual({ providerId: "p", model: "m-64" });
  });
});
