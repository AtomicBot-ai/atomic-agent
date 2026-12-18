import { describe, expect, it } from "vitest";

import { DISK_FULL_CHAT_LINE, DiskFullError, surfaceTurnError } from "./disk-full-turn-error.js";

describe("surfaceTurnError (ATO-2821)", () => {
  it("turns a full-disk failure into the chat sentence and keeps the original as cause", () => {
    const raw = Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    const surfaced = surfaceTurnError(raw);
    expect(surfaced).toBeInstanceOf(DiskFullError);
    expect((surfaced as Error).message).toBe(DISK_FULL_CHAT_LINE);
    expect((surfaced as Error).cause).toBe(raw);
  });

  it("wraps once and passes every other error through unchanged", () => {
    const once = new DiskFullError(new Error("x"));
    expect(surfaceTurnError(once)).toBe(once);
    const other = Object.assign(new Error("permission denied"), { code: "EACCES" });
    expect(surfaceTurnError(other)).toBe(other);
  });
});
