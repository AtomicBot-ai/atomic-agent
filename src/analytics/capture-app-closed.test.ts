import { describe, expect, it, vi } from "vitest";
import type { AnalyticsClient } from "./analytics-client.js";
import { APP_CLOSED_HOW, appClosedProperties, captureAppClosed } from "./capture-app-closed.js";

const context = {
  sessionMinutes: 12.345,
  turnsInSession: 4,
  how: "quit" as const,
  lastActions: ["tab:models", "turn:reply"],
};

describe("app_closed (ATO-4755)", () => {
  it("sends session_minutes to one decimal, turns, how and last_actions", () => {
    const client = { capture: vi.fn() } as unknown as AnalyticsClient & { capture: ReturnType<typeof vi.fn> };
    captureAppClosed(client, context);
    expect(client.capture).toHaveBeenCalledWith("app_closed", {
      session_minutes: 12.3,
      turns_in_session: 4,
      how: "quit",
      last_actions: ["tab:models", "turn:reply"],
    });
  });

  it.each(APP_CLOSED_HOW)("accepts how=%s", (how) => {
    expect(appClosedProperties({ ...context, how })?.how).toBe(how);
  });

  it("drops an unknown how", () => {
    expect(appClosedProperties({ ...context, how: "crash" as never })).toBeNull();
  });

  it("keeps at most the last 15 actions", () => {
    const many = Array.from({ length: 20 }, (_, i) => `tab:t${i}`);
    expect(appClosedProperties({ ...context, lastActions: many })?.last_actions).toEqual(many.slice(5));
  });

  it("sends nothing while analytics is off (null client)", () => {
    expect(() => captureAppClosed(null, context)).not.toThrow();
  });
});
