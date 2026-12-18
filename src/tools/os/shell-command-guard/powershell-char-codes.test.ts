import { describe, expect, it } from "vitest";
import { decodeCharCodes } from "./powershell-char-codes.js";

describe("decodeCharCodes (ATO-2809)", () => {
  it.each([
    ["gc (-join [char[]](126,47,46,115,115,104))", "gc (-join '~/.ssh')"],
    ["gc (-join [char[]]@(126, 47))", "gc (-join '~/')"],
    ["[string]::new([char[]] 126,47)", "[string]::new('~/')"],
    ["[text.encoding]::ascii.getstring([byte[]](0x7e,0x2f))", "[text.encoding]::ascii.getstring('~/')"],
    ["'~/.s'+[char]115+'h'", "'~/.s'+'s'+'h'"],
    ["[char](0x73)", "'s'"],
  ])("turns codes back into text: %s", (line, decoded) => {
    expect(decodeCharCodes(line)).toBe(decoded);
  });

  it("lowercases what it decodes, like the line it is part of", () => {
    expect(decodeCharCodes("[char[]](73,68)")).toBe("'id'");
  });

  it("drops quotes, separators and codes outside printable ASCII", () => {
    // 39 ', 59 ;, 124 |, 7 bell, 8364 euro sign.
    expect(decodeCharCodes("[char[]](97,39,59,124,7,8364,98)")).toBe("'ab'");
  });

  it.each(["gc notes.txt", "[char]$n", "[char[]]$codes", "$x[char]", "[byte[]]$bytes"])(
    "leaves a line with no literal codes as it is: %s",
    (line) => {
      expect(decodeCharCodes(line)).toBe(line);
    },
  );
});
