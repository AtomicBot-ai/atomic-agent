import { describe, expect, it } from "vitest";
import { classifyFailure } from "../llm/reliability/index.js";
import { cancelByForSignal, TurnCancelledError, turnCancelBy } from "./turn-cancel-reason.js";

describe("turn cancel reason (ATO-4565)", () => {
  it("reads who stopped the turn off the abort", () => {
    const controller = new AbortController();
    expect(turnCancelBy(controller.signal)).toBeUndefined();
    controller.abort(new TurnCancelledError("window_closed"));
    expect(turnCancelBy(controller.signal)).toBe("window_closed");
  });

  it("says nothing for a bare abort or no signal", () => {
    const controller = new AbortController();
    controller.abort();
    expect(turnCancelBy(controller.signal)).toBeUndefined();
    expect(turnCancelBy(undefined)).toBeUndefined();
  });

  it("still classifies as a cancellation wherever the reason is rethrown", () => {
    expect(classifyFailure(new TurnCancelledError("user"))).toBe("cancelled");
  });

  it("maps SIGHUP to a closed window and any other signal to signal", () => {
    expect(cancelByForSignal("SIGHUP")).toBe("window_closed");
    expect(cancelByForSignal("SIGTERM")).toBe("signal");
    expect(cancelByForSignal(undefined)).toBe("signal");
  });
});
