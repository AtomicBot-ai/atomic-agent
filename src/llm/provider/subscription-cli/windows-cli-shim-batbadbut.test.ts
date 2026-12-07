import { describe, expect, it } from "vitest";

import { resolveWindowsCliInvocation } from "./windows-cli-shim.js";

/**
 * GHSA-ghv9-86vm-4v8m (cross-spawn < 7.1.0): the parts of that advisory
 * that also applied to our own `.cmd` shim layer.
 */
const WIN_ENV = {
  PATH: "C:\\npm",
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
};

const NPM_CMD_SHIM = '@ECHO off\r\n"%_prog%" "%dp0%\\cli.js" %*';

function onWindows(binary: string, args: readonly string[]) {
  return resolveWindowsCliInvocation({
    binary,
    args,
    platform: "win32",
    env: WIN_ENV,
    fileStatus: () => "present",
    readTarget: () => NPM_CMD_SHIM,
  });
}

describe("windows cli shim: GHSA-ghv9-86vm-4v8m", () => {
  it("still escapes a batch target whose name ends in dots or spaces", () => {
    // Windows strips the trailing characters and runs the .cmd anyway,
    // so a raw `" & calc & "` here would reach cmd unescaped.
    for (const binary of [
      "C:\\npm\\claude.cmd.",
      "C:\\npm\\claude.cmd ",
      "C:\\npm\\claude.bat. .",
    ]) {
      const out = onWindows(binary, ['" & calc & "']);
      expect(out.command).toBe("C:\\Windows\\System32\\cmd.exe");
      expect(out.windowsVerbatimArguments).toBe(true);
      const line = out.args[out.args.length - 1] ?? "";
      // No bare `&`: every one is caret-escaped.
      expect(line).not.toMatch(/(^|[^^])&/);
    }
  });

  it("runs cmd with delayed expansion off, so !VAR! in an argument stays literal", () => {
    const out = onWindows("C:\\npm\\claude.cmd", ["!PATH!"]);
    expect(out.args.slice(0, 4)).toEqual(["/d", "/v:off", "/s", "/c"]);
  });
});
