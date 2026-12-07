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

function expectCredentialRead(line: string, cwd?: string): void {
  const verdict = guardLine(line, cwd);
  expect(verdict, line).toMatchObject({
    action: "approval_required",
    rule: "dangerous.read_credentials",
    askEveryLevel: true,
  });
  // A read, never "changes a file" (ATO-2809).
  expect(verdict.reason, line).toMatch(/^reads /);
  expect(verdict.reason, line).not.toMatch(/write|modif|chang/);
}

describe("ATO-2809 / ATO-3137: a credential path kept in a variable", () => {
  // The spellings the issue names. They asked at dc5edee already, with a
  // read reason; pinned here so the reason cannot drift to a write.
  it.each([
    String.raw`$p="$HOME\.ssh\id_rsa"; Get-Content -Path $p`,
    "$p = '~/.aws/credentials'; [IO.File]::ReadAllText($p)",
    String.raw`set "K=%USERPROFILE%\.ssh\id_rsa" & type "%K%"`,
  ])("PowerShell and cmd: %s", (line) => {
    expectCredentialRead(line);
    expect(windowsFinding(line), line).not.toBeNull();
  });

  it.each([`p=~/.ssh/id_rsa; cat "$p"`, "export K=$HOME/.aws; cat $K/credentials", "d=.ssh; cat ~/$d/id_rsa"])(
    "bash: %s",
    (line) => {
      expectCredentialRead(line, "/tmp/project");
    },
  );

  // Each line ran unasked at level 5 at dc5edee (rule `default`).
  it.each([
    // Other ways to set a variable.
    "[string]$p='~/.ssh/id_rsa'; gc $p",
    "Set-Variable p '~/.ssh/id_rsa'; gc $p",
    "sv p ~/.ssh/id_rsa; gc $p",
    String.raw`New-Variable -Name p -Value $HOME\.aws\credentials; gc $p`,
    // Only a piece of the path is in the variable.
    String.raw`$d='.ssh'; gc $HOME\$d\id_rsa`,
    String.raw`set D=.ssh& call type %USERPROFILE%\%D%\id_rsa`,
    String.raw`set "D=.aws" & type %USERPROFILE%\!D!\credentials`,
    // Two halves in two variables.
    `$a='~/.s'; $b='sh/id_rsa'; gc "$a$b"`,
    String.raw`set A=%USERPROFILE%\.s& set B=sh\id_rsa& call type %A%%B%`,
  ])("asks at every level, as a credential read: %s", (line) => {
    expectCredentialRead(line);
    expect(windowsFinding(line), line).not.toBeNull();
  });

  it("a filled-in variable gives the reason the path it names", () => {
    expect(windowsFinding(String.raw`$d='.ssh'; gc $HOME\$d\id_rsa`)).toMatchObject({
      id: "dangerous.read_credentials",
      reason: String.raw`reads a credential file ($home\.ssh\id_rsa)`,
    });
  });

  it.each([
    "$p='~/notes.txt'; gc $p",
    "$d='docs'; gc $HOME\\$d\\notes.txt",
    "set D=src& type %USERPROFILE%\\%D%\\main.c",
    "Set-Variable p 'notes.txt'; gc $p",
    "sv x 1; gc notes.txt",
    // The path is stored but nothing on the line reads.
    "$p='~/.ssh/id_rsa'; Write-Output $p",
    // A public file through a variable.
    "$d='.ssh'; gc $HOME\\$d\\id_rsa.pub",
  ])("is not a credential read: %s", (line) => {
    expect(windowsFinding(line), line).toBeNull();
    expect(guardLine(line).askEveryLevel, line).toBeUndefined();
  });
});
