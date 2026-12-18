import { describe, expect, it } from "vitest";

import { SESSION_LLM_METADATA_KEY } from "./session-llm.js";
import { withStoredLlmStamp } from "./session-llm-carry.js";
import { createEmptySessionState } from "./session-state.js";

const stale = createEmptySessionState({
  id: "s",
  workingDir: "/w",
  metadata: { [SESSION_LLM_METADATA_KEY]: { providerId: "a", chatModel: "m-a" }, other: 1 },
});

describe("withStoredLlmStamp (ATO-3920)", () => {
  it("takes the stored stamp over the copy's", () => {
    const next = withStoredLlmStamp(stale, JSON.stringify({ providerId: "b", chatModel: "m-b" }));
    expect(next.metadata?.[SESSION_LLM_METADATA_KEY]).toEqual({ providerId: "b", chatModel: "m-b" });
    expect(next.metadata?.other).toBe(1);
  });

  it("leaves the copy alone when the row has no stamp or a malformed one", () => {
    expect(withStoredLlmStamp(stale, null)).toBe(stale);
    expect(withStoredLlmStamp(stale, "{not json")).toBe(stale);
    expect(withStoredLlmStamp(stale, JSON.stringify({ providerId: "" }))).toBe(stale);
  });
});
