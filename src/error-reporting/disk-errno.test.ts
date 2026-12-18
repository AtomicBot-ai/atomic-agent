import { describe, expect, it } from "vitest";

import { errnoOf, isDiskFullError } from "./disk-errno.js";

describe("isDiskFullError (ATO-2821)", () => {
  it("knows SQLite's full database and Node's full disk and quota", () => {
    expect(isDiskFullError(Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" }))).toBe(true);
    expect(isDiskFullError(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }))).toBe(true);
    expect(isDiskFullError(Object.assign(new Error("disk quota exceeded"), { code: "EDQUOT" }))).toBe(true);
  });

  it("follows the cause chain", () => {
    const inner = Object.assign(new Error("no space"), { code: "ENOSPC" });
    expect(isDiskFullError(new Error("save failed", { cause: inner }))).toBe(true);
  });

  it("is false for other write errors and a read-only disk", () => {
    expect(isDiskFullError(Object.assign(new Error("permission denied"), { code: "EACCES" }))).toBe(false);
    expect(isDiskFullError(Object.assign(new Error("read-only"), { code: "EROFS" }))).toBe(false);
    expect(isDiskFullError(new Error("plain"))).toBe(false);
    expect(isDiskFullError("ENOSPC")).toBe(false);
  });

  it("errnoOf reads the first code on the chain", () => {
    expect(errnoOf(new Error("x", { cause: { code: "EDQUOT" } }))).toBe("EDQUOT");
    expect(errnoOf(null)).toBeNull();
  });
});
