import { describe, expect, it } from "vitest";
import { RegistryLocation } from "./registry-location.js";
import { lexShellLine } from "./shell-line-lexer.js";

/** Every command of `line` through one tracker, as `write-targets.ts` feeds it. */
function loginItems(line: string): string[] {
  const tracker = new RegistryLocation(line);
  const found: string[] = [];
  let words: { text: string; dynamic: boolean }[] = [];
  for (const token of [...(lexShellLine(line, "powershell") ?? []), { kind: "separator" } as const]) {
    if (token.kind === "word") {
      words.push(token);
      continue;
    }
    if (words.length > 0) found.push(...tracker.observe(words));
    words = [];
  }
  return found;
}

const RUN = String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`;

describe("RegistryLocation follows Set-Location into the registry (ATO-2823 review)", () => {
  it.each([
    `Set-Location ${RUN}; New-ItemProperty -Path . -Name x -Value calc.exe`,
    `cd ${RUN}; Set-ItemProperty . x calc`,
    String.raw`sl HKCU:\Software\Microsoft\Windows\CurrentVersion; sp Run x calc`,
    String.raw`chdir HKCU:\Software; New-ItemProperty -Path Microsoft\Windows\CurrentVersion\Run -Name x -Value calc`,
    String.raw`Set-Location -Path HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer; sp ..\Run x calc`,
    String.raw`cd HKCU:\Console; sp \Software\Microsoft\Windows\CurrentVersion\Run x calc`,
    String.raw`Push-Location HKCU:\Software\Microsoft\Windows\CurrentVersion\Ru?; New-ItemProperty . -Name x -Value calc`,
  ])("asks: %s", (line) => {
    expect(loginItems(line)).toHaveLength(1);
  });

  it("fails closed once the location in the registry is no longer known", () => {
    expect(loginItems(String.raw`cd HKCU:\Software; cd $k; sp . x calc`)).toHaveLength(1);
    expect(loginItems(String.raw`cd HKCU:\Software; popd; popd; sp . x calc`)).toHaveLength(1);
    expect(loginItems(`$k='${RUN}'; cd $k; New-ItemProperty -Path . -Name x -Value calc`)).toHaveLength(1);
  });

  // Review round 2 (N1): the variable holds a key the line never spells as a Run key.
  it.each([
    String.raw`$k='HKCU:\Software\Microsoft\Windows\CurrentVersion'; cd $k; sp Run x calc.exe`,
    String.raw`$k='HKCU:\Software\Microsoft\Windows\CurrentVersion'; Set-Location $k; New-ItemProperty -Path Run -Name x -Value calc.exe`,
    String.raw`cd $k; cd Microsoft\Windows\CurrentVersion; sp Run x calc.exe`,
  ])("asks after a move from the file system it cannot read: %s", (line) => {
    expect(loginItems(line)).toHaveLength(1);
  });

  it.each([
    `Set-Location ${RUN}; Get-ItemProperty -Path .`,
    String.raw`Set-Location HKCU:\Software\MyApp; Set-ItemProperty -Path . -Name x -Value 1`,
    String.raw`cd HKCU:\Software\Microsoft\Windows\CurrentVersion; sp Explorer x 1`,
    `pushd ${RUN}; popd; New-Item -Path . -Name notes.txt`,
    "cd $dir; New-Item notes.txt",
    "cd $dir; Set-Item notes.txt -Value x",
    "cd $dir; cd C:/project; sp notes.txt IsReadOnly $true",
    "cd C:/project; New-Item -Path . -Name notes.txt",
    `Set-ItemProperty -Path . -Name x -Value calc`,
  ])("does not ask: %s", (line) => {
    expect(loginItems(line)).toEqual([]);
  });
});
