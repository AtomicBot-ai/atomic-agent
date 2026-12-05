import { describe, expect, it } from "vitest";
import { expandLineVariables } from "./windows-line-variables.js";

describe("expandLineVariables (ATO-2809)", () => {
  it.each([
    // PowerShell: quoted, bare, typed, env, braced use.
    [String.raw`$d='.ssh'; gc $home\$d\id_rsa`, String.raw`$d='.ssh'; gc $home\.ssh\id_rsa`],
    [`$d = ".ssh"; gc "$home/$d/id_rsa"`, `$d = ".ssh"; gc "$home/.ssh/id_rsa"`],
    ["$d=.aws; gc ~/${d}/credentials", "$d=.aws; gc ~/.aws/credentials"],
    ["[string]$d='.ssh'; gc ~/$d/id_rsa", "[string]$d='.ssh'; gc ~/.ssh/id_rsa"],
    ["$env:k='~/.ssh/id_rsa'; gc $env:k", "$env:k='~/.ssh/id_rsa'; gc ~/.ssh/id_rsa"],
    // Braced and scoped assignments (ATO-2809 review).
    ["${d}='.ssh'; gc ~/${d}/id_rsa", "${d}='.ssh'; gc ~/.ssh/id_rsa"],
    ["$script:d='.ssh'; gc ~/$d/id_rsa", "$script:d='.ssh'; gc ~/.ssh/id_rsa"],
    ["${global:d}='.ssh'; gc ~/$script:d/id_rsa", "${global:d}='.ssh'; gc ~/.ssh/id_rsa"],
    // Two halves, one path.
    [`$a='~/.s'; $b='sh/id_rsa'; gc "$a$b"`, `$a='~/.s'; $b='sh/id_rsa'; gc "~/.ssh/id_rsa"`],
    // A value that uses an earlier variable.
    ["$a='~/.ssh'; $b=\"$a/id_rsa\"; gc $b", "$a='~/.ssh'; $b=\"~/.ssh/id_rsa\"; gc ~/.ssh/id_rsa"],
    // cmd: plain, quoted, delayed expansion.
    [String.raw`set d=.ssh& type %userprofile%\%d%\id_rsa`, String.raw`set d=.ssh& type %userprofile%\.ssh\id_rsa`],
    [String.raw`set "d=.ssh" & type %userprofile%\!d!\id_rsa`, String.raw`set "d=.ssh" & type %userprofile%\.ssh\id_rsa`],
  ])("fills in a variable the line sets: %s", (line, filled) => {
    expect(expandLineVariables(line)).toBe(filled);
  });

  it("keeps the name being assigned, and a longer name that starts the same", () => {
    expect(expandLineVariables("$p='a'; $p = 'b'; $path='c'; gc $paths")).toBe(
      "$p='a'; $p = 'b'; $path='c'; gc $paths",
    );
  });

  it.each([
    "gc ~/notes.txt",
    "gc $p",
    "if ($a -eq 'x') { gc $a }",
    "set /p k=enter a value",
    "type %k%",
  ])("leaves a line that sets no plain value as it is: %s", (line) => {
    expect(expandLineVariables(line)).toBe(line);
  });

  it("stops at a value that names itself instead of growing without end", () => {
    const filled = expandLineVariables("$a=\"$a$a$a$a\"; gc $a");
    expect(filled.length).toBeLessThanOrEqual(8000);
  });
});
