import { describe, expect, it, vi } from "vitest";
import type { AnalyticsClient } from "./analytics-client.js";
import { captureSuggestionShown } from "./capture-suggestion-shown.js";

describe("captureSuggestionShown", () => {
  it("sends suggestion_shown with no properties", () => {
    const capture = vi.fn();
    captureSuggestionShown({ capture } as unknown as AnalyticsClient);
    expect(capture).toHaveBeenCalledWith("suggestion_shown", {});
  });

  it("is a no-op while analytics is off", () => {
    expect(() => captureSuggestionShown(null)).not.toThrow();
  });
});
