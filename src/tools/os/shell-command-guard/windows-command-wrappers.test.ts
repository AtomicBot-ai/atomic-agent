import { describe, expect, it } from "vitest";
import type { ShellDialect } from "./shell-line-lexer.js";
import { unwrapWindowsCommand } from "./windows-command-wrappers.js";
import { shellWriteAnalysis } from "./write-targets.js";

const words = (line: string) => line.split(" ").map((text) => ({ text, dynamic: false }));
const texts = (line: string) => unwrapWindowsCommand(words(line)).words.map((word) => word.text);
const TASK = "a scheduled task (schtasks /create)";
const other = (line: string, dialect: ShellDialect) => shellWriteAnalysis(line, "C:/project", dialect)?.other ?? [];

describe("Windows wrappers run the command after them (review round 1 of ATO-3449)", () => {
  it.each([
    ["call reg import x.reg", "reg import x.reg"],
    ["start regedit /s x.reg", "regedit /s x.reg"],
    ["start /wait /b regedit /s x.reg", "regedit /s x.reg"],
    ["start /d C:/tmp /min sc create x", "sc create x"],
    ["if exist x.reg reg import x.reg", "reg import x.reg"],
    ["if /i not exist x.reg reg import y.reg", "reg import y.reg"],
    ["if errorlevel 1 call sc create x", "sc create x"],
    ["if a==a reg import x.reg", "reg import x.reg"],
    ["if a equ a reg import x.reg", "reg import x.reg"],
    ["Start-Process regedit -ArgumentList /s,x.reg", "regedit /s x.reg"],
    ["saps -FilePath reg.exe -ArgumentList import,x.reg -Wait", "reg.exe import x.reg"],
    ["Start-Process -Wait -FilePath sc -Arg create,x", "sc create x"],
    ["schtasks /query", "schtasks /query"],
  ])("%s runs %s", (line, runs) => {
    expect(texts(line)).toEqual(runs.split(" "));
  });

  it("an empty or spaced start title is skipped; a one-word title is kept as an alternate", () => {
    const empty = unwrapWindowsCommand([{ text: "start", dynamic: false }, { text: "", dynamic: false }, ...words("regedit /s x.reg")]);
    expect(empty.words.map((w) => w.text)).toEqual(["regedit", "/s", "x.reg"]);
    const titled = unwrapWindowsCommand(words("start title regedit /s x.reg"));
    expect(titled.alternates.map((alt) => alt.map((w) => w.text))).toContainEqual(["regedit", "/s", "x.reg"]);
  });

  it.each([
    ["start /wait schtasks /create /tn x /tr calc", "cmd"],
    ["call schtasks /create /tn x /tr calc", "cmd"],
    ["if exist calc.exe schtasks /create /tn x /tr calc", "cmd"],
    ['start "" schtasks /create /tn x /tr calc', "cmd"],
    ['start "t" schtasks /create /tn x /tr calc', "cmd"],
    ["Start-Process schtasks -ArgumentList '/create /tn x /tr calc'", "powershell"],
  ] as const)("a scheduled task behind a wrapper is still seen: %s", (line, dialect) => {
    expect(other(line, dialect)).toContain(TASK);
  });

  it.skipIf(process.platform === "win32")("a POSIX line is not unwrapped", () => {
    expect(other("call schtasks /create /tn x /tr calc", "posix")).toEqual([]);
  });
});
