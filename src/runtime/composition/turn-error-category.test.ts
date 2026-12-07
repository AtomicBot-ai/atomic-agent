import { describe, expect, it } from "vitest";
import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import { TransportError, ToolExecutionError } from "../../llm/reliability/index.js";
import { createTurnErrorCategoryWatch, errorCategoryFieldsFor } from "./turn-error-category.js";

const loopFailed = (category: string): AgentLoopEvent =>
  ({ type: "loop_failed", error: new Error("boom"), category }) as unknown as AgentLoopEvent;

describe("turn error category (ATO-4753)", () => {
  it.each(["transport", "grammar", "model", "tool", "cancelled"])(
    "reads %s from the turn's loop_failed",
    (category) => {
      const watch = createTurnErrorCategoryWatch();
      watch.observe({ type: "user_message", text: "hi" } as unknown as AgentLoopEvent);
      watch.observe(loopFailed(category));
      expect(errorCategoryFieldsFor("failed", watch)).toEqual({ errorCategory: category });
    },
  );

  it("sends nothing on a turn that did not fail", () => {
    const watch = createTurnErrorCategoryWatch();
    watch.observe(loopFailed("transport"));
    for (const outcome of ["reply", "finish", "cancelled", "max_steps"]) {
      expect(errorCategoryFieldsFor(outcome, watch)).toEqual({});
    }
  });

  it("classifies a thrown error when the loop announced nothing", () => {
    const watch = createTurnErrorCategoryWatch();
    expect(
      errorCategoryFieldsFor("failed", watch, { error: new TransportError("fetch failed", null, "") }),
    ).toEqual({ errorCategory: "transport" });
  });

  it("prefers the loop's announcement over the thrown value", () => {
    const watch = createTurnErrorCategoryWatch();
    watch.observe(loopFailed("model"));
    expect(
      errorCategoryFieldsFor("failed", watch, { error: new ToolExecutionError("x", "boom") }),
    ).toEqual({ errorCategory: "model" });
  });

  it("leaves the field off a failed turn with nothing to classify", () => {
    expect(errorCategoryFieldsFor("failed", createTurnErrorCategoryWatch())).toEqual({});
  });
});
