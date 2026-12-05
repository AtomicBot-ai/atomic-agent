import { describe, expect, it } from "vitest";
import { collapseDotSegments, collapseSegments, trimSegment } from "./windows-path-segments.js";

describe("Windows path segments, as Win32 reads them (ATO-2811 review)", () => {
  it.each([
    ["users.", "users"],
    ["users ", "users"],
    ["users. .", "users"],
    [".ssh", ".ssh"],
    [".", "."],
    ["..", ".."],
    ["...", "."],
  ])("trims %j to %j", (segment, trimmed) => {
    expect(trimSegment(segment)).toBe(trimmed);
  });

  it("collapses `.` and `x\\..`, clamping or keeping a `..` that climbs out", () => {
    expect(collapseSegments(["users", "~", "proj", "..", "..", "..", ".."], false)).toEqual([]);
    expect(collapseSegments(["..", "a", ".", "b", ".."], true)).toEqual(["..", "a"]);
  });

  it.each([
    [String.raw`type alice\.\.ssh\id_rsa`, String.raw`type alice\.ssh\id_rsa`],
    [String.raw`type alice\..\alice\.ssh\id_rsa`, String.raw`type alice\.ssh\id_rsa`],
    [String.raw`type alice\.ssh.\id_rsa`, String.raw`type alice\.ssh\id_rsa`],
    [String.raw`type \\?\c:\x`, String.raw`type \\?\c:\x`],
    ["type notes.txt", "type notes.txt"],
  ])("collapses the path words of %j", (command, collapsed) => {
    expect(collapseDotSegments(command)).toBe(collapsed);
  });
});
