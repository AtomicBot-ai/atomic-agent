import { describe, expect, it } from "vitest";
import * as desktop from "../../desktop/main/file-mention-block";
import { mentionTokens } from "../../desktop/main/file-mentions";
import { appendMentionBlock, mentionAt, splitMentions, type MentionedFile } from "./mentions";

const FILES: MentionedFile[][] = [
  [{ path: "scripts/a.lua", bytes: 12, content: "local a = 1\n" }],
  [{ path: "big.txt", bytes: 40000, content: "x".repeat(32768), truncatedTo: 32768 }, { path: "bin.dat", bytes: 3, content: "", skipped: "binary file" },
   { path: "info.json", bytes: 7, content: "{\"a\":1}" }],
];

describe("@file mentions match Forgeworks AI", () => {
  it("writes the same block", () => {
    for (const f of FILES) expect(appendMentionBlock("look at these", f)).toBe(desktop.appendMentionBlock("look at these", f));
    expect(appendMentionBlock("x", [])).toBe("x");
  });

  it("reads the same @words as src-tauri/src/mentions.rs expects", () => {
    // The Rust test pins this same list for the same text.
    expect(mentionTokens("look at @scripts/a.lua, and me@site.com (@info.json) @scripts/a.lua @info.json)")).toEqual(["scripts/a.lua,", "info.json)", "scripts/a.lua"]);
  });

  it("splits a stored message and finds the word at the caret", () => {
    const t = appendMentionBlock("cont @scripts/a.lua", FILES[0]);
    expect(splitMentions(t)).toEqual({ text: "cont @scripts/a.lua", paths: ["scripts/a.lua"] });
    expect(mentionAt("see @scr", 8)).toEqual({ start: 4, query: "scr" });
    expect(mentionAt("me@site", 7)).toBeNull();
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
  });
});
