import { describe, expect, it, vi } from "vitest";
import type { AnalyticsClient } from "./analytics-client.js";
import { captureStarterSuggestionShown } from "./capture-starter-suggestion-shown.js";

describe("captureStarterSuggestionShown", () => {
  it("sends starter_suggestion_shown with no properties", () => {
    const capture = vi.fn();
    captureStarterSuggestionShown({ capture } as unknown as AnalyticsClient);
    expect(capture).toHaveBeenCalledWith("starter_suggestion_shown", {});
  });

  it("is a no-op while analytics is off", () => {
    expect(() => captureStarterSuggestionShown(null)).not.toThrow();
  });
});
