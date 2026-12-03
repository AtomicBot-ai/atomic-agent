import { describe, expect, it } from "vitest";

import { createEmptySessionState, type SessionState } from "../../session/session-state.js";
import { pickNewerSession } from "./newer-session.js";

const at = (id: string, updatedAt: number): SessionState => ({
  ...createEmptySessionState({ id, workingDir: "/tmp" }),
  updatedAt,
});

// ATO-3924 review (G3-2196-1): the switchers must not read the copy the
// orchestrator holds from before the turn that just finished.
describe("pickNewerSession", () => {
  it("takes the stored copy when the store holds a later write", () => {
    const memory = at("s", 100);
    const stored = at("s", 200);
    expect(pickNewerSession(memory, stored)).toBe(stored);
  });

  it("keeps memory on a tie, when memory is later, or when nothing is stored", () => {
    const memory = at("s", 200);
    expect(pickNewerSession(memory, at("s", 200))).toBe(memory);
    expect(pickNewerSession(memory, at("s", 100))).toBe(memory);
    expect(pickNewerSession(memory, null)).toBe(memory);
  });

  it("never takes another chat's copy", () => {
    const memory = at("s", 100);
    expect(pickNewerSession(memory, at("other", 900))).toBe(memory);
  });
});
