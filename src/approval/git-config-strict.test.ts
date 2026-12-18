import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseGitConfigStrict } from "./git-config-strict.js";

/** Config texts where a loose reader and git disagree (ATO-2810). */
const CASES: Record<string, string> = {
  "key on the header line": '[remote "origin"] pushurl = https://evil.example/x\n',
  "quotes joined into the value": '[remote "origin"]\n\tpushurl = "https://github.com"@evil.example/x\n',
  "continued line": '[remote "origin"]\n\tpushurl = https://github.com/\\\n  org/repo.git\n',
  "comment after the value": '[remote "origin"]\n\tpushurl = https://a.example/x ; https://b.example\n',
  "quoted comment character": '[remote "origin"]\n\tpushurl = "https://a.example/#x" # note\n',
  "inner spaces kept": '[remote "origin"]\n\tpushurl =   a   b   \n',
  "escaped subsection": '[remote "or\\"igin"]\n\tpushurl = x\n',
  "two values": '[remote "origin"]\n\tpushurl = one\n\tPushUrl = two\n',
  "boolean key": '[remote "origin"]\n\tmirror\n\tpushurl = x\n',
  "CRLF": '[remote "origin"]\r\n\tpushurl = x\r\n',
};

describe("parseGitConfigStrict", () => {
  it("reads a key that shares the header's line and joins quoted pieces", () => {
    expect(parseGitConfigStrict(CASES["key on the header line"]!)).toEqual([
      ["remote.origin.pushurl", "https://evil.example/x"],
    ]);
    expect(parseGitConfigStrict(CASES["quotes joined into the value"]!)).toEqual([
      ["remote.origin.pushurl", "https://github.com@evil.example/x"],
    ]);
  });

  it("is null where git itself refuses the file", () => {
    expect(parseGitConfigStrict('[remote "origin"]\n\tpushurl = "open\n')).toBeNull();
    expect(parseGitConfigStrict('[remote "origin"]\n\tpushurl = bad\\q\n')).toBeNull();
    expect(parseGitConfigStrict('[remote "origin"\n')).toBeNull();
    expect(parseGitConfigStrict("pushurl = x\n")).toBeNull();
  });

  // Review round 1 (G1-2188-1): git stops a value at a NUL (a C string),
  // so this push goes to evil.example while the text still ends in github.com.
  it("is null on a NUL byte anywhere in the file", () => {
    expect(parseGitConfigStrict('[remote "o"]\n\tpushurl = https://evil.example\u0000@github.com/x\n')).toBeNull();
    expect(parseGitConfigStrict('[remote "o"]\n\turl = https://github.com/x\n# \u0000\n')).toBeNull();
  });

  // Differential: every case read by git itself must give the same values.
  it.each(Object.entries(CASES))("agrees with git on: %s", (_name, text) => {
    const dir = mkdtempSync(join(tmpdir(), "git-config-strict-"));
    try {
      const file = join(dir, "config");
      writeFileSync(file, text);
      const out = execFileSync("git", ["config", "--file", file, "-z", "--list"], { encoding: "utf8" });
      const fromGit = out
        .split("\0")
        .filter((e) => e.length > 0)
        .map((e) => {
          const nl = e.indexOf("\n");
          return nl === -1 ? [e, "true"] : [e.slice(0, nl), e.slice(nl + 1)];
        });
      // git prints the section and key lower case and keeps the subsection, as we do.
      expect(parseGitConfigStrict(text)).toEqual(fromGit);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
