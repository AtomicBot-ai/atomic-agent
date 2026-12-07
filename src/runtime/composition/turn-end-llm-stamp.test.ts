import { describe, expect, it } from "vitest";
import { createEmptySessionState } from "../../session/index.js";
import { pickTurnEndLlmStamp, readStoredLlmStamp } from "./turn-end-llm-stamp.js";

const turn = { providerId: "openrouter", chatModel: "a" };
const old = { providerId: "local-llama", chatModel: null };
const picked = { providerId: "groq", chatModel: "b" };

describe("pickTurnEndLlmStamp (ATO-3920)", () => {
  it("writes the turn's stamp when the stored one did not move during the turn", () => {
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: old, storedAtEnd: old })).toEqual(turn);
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: null, storedAtEnd: null })).toEqual(turn);
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: old, storedAtEnd: null })).toEqual(turn);
  });

  it("keeps a stamp written mid-turn", () => {
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: old, storedAtEnd: picked })).toEqual(picked);
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: null, storedAtEnd: picked })).toEqual(picked);
    expect(pickTurnEndLlmStamp({ turnStamp: turn, storedAtStart: old, storedAtEnd: { ...old, chatModel: "x" } }))
      .toEqual({ ...old, chatModel: "x" });
  });
});

describe("readStoredLlmStamp", () => {
  const row = { ...createEmptySessionState({ id: "s", workingDir: "/w" }), metadata: { llm: picked } };

  it("reads the stored row, else the fallback metadata", () => {
    expect(readStoredLlmStamp({ load: () => row }, "s", { llm: old })).toEqual(picked);
    expect(readStoredLlmStamp({ load: () => null }, "s", { llm: old })).toEqual(old);
    expect(readStoredLlmStamp({ load: () => null }, "s", undefined)).toBeNull();
  });

  it("falls back when the store throws", () => {
    const store = { load: () => { throw new Error("closed"); } };
    expect(readStoredLlmStamp(store, "s", { llm: old })).toEqual(old);
  });
});
