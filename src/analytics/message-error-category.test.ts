import { describe, expect, it } from "vitest";
import { MESSAGE_ERROR_CATEGORIES, messageErrorCategoryProps } from "./message-error-category.js";

describe("message_sent error_category (ATO-4753)", () => {
  it("matches the desktop's ERROR_CATEGORIES list", () => {
    expect([...MESSAGE_ERROR_CATEGORIES]).toEqual(["transport", "grammar", "model", "tool", "cancelled"]);
  });

  it.each(MESSAGE_ERROR_CATEGORIES)("sends %s on a failed turn", (category) => {
    expect(messageErrorCategoryProps("failed", category)).toEqual({ error_category: category });
  });

  it("sends nothing on any other outcome", () => {
    for (const outcome of ["reply", "finish", "cancelled", "max_steps", undefined]) {
      expect(messageErrorCategoryProps(outcome, "transport")).toEqual({});
    }
  });

  it("drops a value outside the list, including error text", () => {
    expect(messageErrorCategoryProps("failed", "network")).toEqual({});
    expect(messageErrorCategoryProps("failed", "fetch failed: ECONNREFUSED 127.0.0.1")).toEqual({});
    expect(messageErrorCategoryProps("failed", undefined)).toEqual({});
    expect(messageErrorCategoryProps("failed", 3)).toEqual({});
  });
});
