import { describe, expect, it } from "vitest";
import { checkShellCommandGuard } from "./index.js";
import { matchWindowsCredentialRead } from "./rules-credentials-windows.js";
import { normaliseCommand } from "./normalise.js";

/** The subshell path: the shell tool hands the guard whitespace tokens. */
function guardLine(line: string, cwd = "C:\\project") {
  const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
  return checkShellCommandGuard({ cmd: cmd!, rawArgs: rest, cwd });
}

function windowsFinding(line: string) {
  const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
  return matchWindowsCredentialRead(normaliseCommand({ cmd: cmd!, rawArgs: rest, cwd: "C:\\p" }));
}

// ATO-3934: each line ran with the rule `default` (unasked in bypass) after
// PR #2190: a `<` right before the path, `for /f` reading a file with no
// reader word, and a path built by a method on `$_` inside the reader's
// own argument.
describe("Windows credential reads left after ATO-2809 (ATO-3934)", () => {
  it.each([
    String.raw`sort <%USERPROFILE%\.ssh\id_rsa`,
    String.raw`set /p K=<%USERPROFILE%\.ssh\id_rsa`,
    String.raw`findstr x <C:\Users\nadia\.aws\credentials`,
    String.raw`for /f %i in (%USERPROFILE%\.ssh\id_rsa) do echo %i`,
    String.raw`for /F "delims=" %i in (%USERPROFILE%\.aws\credentials) do @echo %i`,
    String.raw`'~/.sXh/id_rsa' | % { gc $_.Replace('X','s') }`,
    String.raw`'~/.sXh/id_rsa' | ForEach-Object { Get-Content -Path $_.Replace('X','s') }`,
  ])("asks at every level: %s", (line) => {
    expect(windowsFinding(line), line).toMatchObject({ id: "dangerous.read_credentials", confidence: 0.9 });
    expect(guardLine(line), line).toMatchObject({
      action: "approval_required",
      rule: "dangerous.read_credentials",
      askEveryLevel: true,
    });
  });

  it.each([
    "sort <notes.txt",
    "set /p K=<version.txt",
    "for /f %i in (list.txt) do echo %i",
    "gc a.txt | % { $_.Replace('a','b') }",
    "gc ~/notes.txt | % { $_.Replace('a','b') }",
  ])("does not ask: %s", (line) => {
    expect(windowsFinding(line), line).toBeNull();
  });
});
