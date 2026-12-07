import { describe, expect, it, vi } from "vitest";

import type { AnalyticsClient } from "./analytics-client.js";
import { captureMessageSent } from "./analytics-events.js";
import type { AnalyticsStateStore } from "./analytics-state-store.js";

describe("message_sent tool_calls (ATO-4571)", () => {
  it("carries the turn's tool call count as tool_calls", () => {
    const capture = vi.fn();
    const client = { capture } as unknown as AnalyticsClient;
    const store = {
      isFirstMessageSent: () => true,
      markFirstMessageSent: vi.fn(),
    } as unknown as AnalyticsStateStore;
    captureMessageSent(client, store, { provider: "p", model: "m", stepCount: 2, toolCalls: 5 });
    captureMessageSent(client, store, { provider: "p", model: "m" });
    expect(capture.mock.calls[0]?.[1]).toMatchObject({ step_count: 2, tool_calls: 5 });
    expect(capture.mock.calls[1]?.[1]).not.toHaveProperty("tool_calls");
  });
});
