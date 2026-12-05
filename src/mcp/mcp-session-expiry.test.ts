import { describe, expect, it } from "vitest";

import { isMcpSessionExpired } from "./mcp-session-expiry.js";

describe("isMcpSessionExpired (ATO-4056)", () => {
  it("is a 404 on a request that carried a session", () => {
    expect(isMcpSessionExpired({ code: 404, message: "Session not found" }, true)).toBe(true);
  });

  it("is not a 404 before any session existed (wrong URL)", () => {
    expect(isMcpSessionExpired({ code: 404 }, false)).toBe(false);
  });

  it("is not any other failure", () => {
    expect(isMcpSessionExpired({ code: 401 }, true)).toBe(false);
    expect(isMcpSessionExpired(new Error("Connection closed"), true)).toBe(false);
    expect(isMcpSessionExpired(null, true)).toBe(false);
  });
});
