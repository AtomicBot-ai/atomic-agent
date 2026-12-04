import { homedir } from "node:os";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import type { GuardVerdict } from "../shell-command-guard/index.js";
import type { ShellDialect } from "../shell-command-guard/shell-line-lexer.js";
import { shellSecurityCheck } from "./shell-security-check.js";

const safe = { action: "allow", rule: "safe.echo", reason: "echo" } as GuardVerdict;
const check = (line: string, dialect: ShellDialect) => shellSecurityCheck(safe, [], "/tmp/project", line, dialect);
const ASKS = { forcesGate: true, askEveryLevel: true, finding: { rule: "dangerous.write_startup_file" } };
const QUIET = { forcesGate: false, askEveryLevel: false };

/**
 * ATO-2823: Windows forms that reached no question at dc5edee, bypass
 * included. Paths use `/` or a `$env:` variable so the lines read the
 * same on every platform the tests run on (`$HOME\x` only resolves where
 * `\` is a separator; the win32-only block covers it).
 */
describe("Copy-Item / Move-Item into a key folder (ATO-3444)", () => {
  it.each([
    "Copy-Item -Path C:/tmp/x $HOME/.ssh/id_rsa",
    "Copy-Item -Path C:/tmp/x ~/.ssh/id_rsa",
    String.raw`Copy-Item -Path C:\tmp\x $env:USERPROFILE\.ssh\id_rsa`,
    String.raw`Copy-Item -Path C:\tmp\x -Destination:$env:USERPROFILE\.ssh\authorized_keys`,
    "Copy-Item -Path C:/tmp/x -Destination:~/.ssh/authorized_keys",
    "Copy-Item -LiteralPath C:/tmp/x ~/.ssh/id_rsa",
    "Copy-Item -Dest ~/.ssh/id_rsa C:/tmp/x",
    "Copy-Item -Filter *.pub -Path C:/tmp/x ~/.ssh",
    "Copy-Item -Recurse -Force C:/tmp/x ~/.ssh",
    "cpi C:/tmp/x ~/.ssh/id_rsa",
    "mi C:/tmp/x ~/.aws/credentials",
    "Move-Item -Path C:/tmp/k -Destination ~/.ssh/authorized_keys",
    "Copy-Item C:/tmp/k ~/.atomic-agent/.env",
    "cp -Destination ~/.ssh/id_rsa C:/tmp/k",
    "copy -Destination:~/.ssh/id_rsa C:/tmp/k",
    "Remove-Item -Recurse -Force ~/.ssh",
  ])("asks at every level: %s", (line) => {
    expect(check(line, "powershell"), line).toMatchObject(ASKS);
  });

  it("asks inside a nested PowerShell line too", () => {
    expect(check('pwsh -c "Copy-Item -Path /tmp/x ~/.ssh/id_rsa"', "posix")).toMatchObject(ASKS);
  });

  it.runIf(process.platform === "win32").each([
    String.raw`Copy-Item -Path C:\tmp\x $HOME\.ssh\id_rsa`,
    String.raw`cpi C:\tmp\x $HOME\.ssh\id_rsa`,
    String.raw`mi C:\tmp\x $HOME\.aws\credentials`,
    String.raw`Copy-Item -Recurse -Force C:\tmp\x $HOME\.ssh`,
    String.raw`Copy-Item C:\tmp\k $HOME\.atomic-agent\.env`,
  ])("asks at every level with backslash paths: %s", (line) => {
    expect(check(line, "powershell"), line).toMatchObject(ASKS);
  });

  it.each([
    "Copy-Item -Path a.txt b.txt",
    "Copy-Item -Recurse -Force src dist",
    "cpi a.txt b.txt",
    "mi a.txt b.txt",
    // Reading a public key out of the folder is not a write into it.
    "Copy-Item -Path ~/.ssh/id_rsa.pub C:/tmp/x",
    "Copy-Item -Path $HOME/.ssh/id_rsa.pub -Destination out.pub",
    "New-Item -ItemType Directory -Path build",
    "Remove-Item -Recurse -Force node_modules",
  ])("is not a sensitive write: %s", (line) => {
    expect(check(line, "powershell"), line).toEqual(QUIET);
  });
});

describe("scheduled tasks on Windows (ATO-3446)", () => {
  it.each([
    [String.raw`schtasks /create /tn x /tr C:\tmp\x.exe /sc onlogon`, "cmd"],
    [String.raw`SCHTASKS.EXE /Create /TN x /TR calc /SC DAILY`, "cmd"],
    [String.raw`cmd /c schtasks /change /tn x /tr C:\tmp\y.exe`, "cmd"],
    [String.raw`powershell -c "Register-ScheduledTask -TaskName x -Action $a -Trigger $t"`, "cmd"],
    [String.raw`powershell -c "Register-ScheduledTask -TaskName x -Action $a -Trigger $t"`, "posix"],
    ["Register-ScheduledTask -TaskName x -Action $a -Trigger $t", "powershell"],
    ["Set-ScheduledTask -TaskName x -Action $a", "powershell"],
    ["schtasks /create /tn x /tr calc /sc onlogon", "powershell"],
    ["schtasks /create /tn x /tr calc /sc onlogon", "posix"],
    ["at 14:00 calc.exe", "cmd"],
  ] as const)("asks at every level: %s (%s)", (line, dialect) => {
    const found = check(line, dialect);
    expect(found, line).toMatchObject(ASKS);
    expect(found.finding?.reason).toMatch(/scheduled (?:task|job)/);
  });

  it.each([
    ["schtasks /query", "cmd"],
    ["schtasks /query /fo list /v", "cmd"],
    ["schtasks /run /tn x", "cmd"],
    ["schtasks /delete /tn x /f", "cmd"],
    ["Get-ScheduledTask", "powershell"],
    ["New-ScheduledTaskAction -Execute calc", "powershell"],
    ["at -l", "posix"],
  ] as const)("is not a write: %s (%s)", (line, dialect) => {
    expect(check(line, dialect), line).toEqual(QUIET);
  });
});

describe("registry Run keys (ATO-3448)", () => {
  it.each([
    [String.raw`reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v x /t REG_SZ /d C:\tmp\x.exe /f`, "cmd"],
    [String.raw`reg.exe ADD "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce" /v x /d calc`, "cmd"],
    [String.raw`reg copy HKCU\Software\Stage HKCU\Software\Microsoft\Windows\CurrentVersion\Run /s /f`, "cmd"],
    [String.raw`set K=HKCU\Software\Microsoft\Windows\CurrentVersion\Run & reg add %K% /v x /d calc`, "cmd"],
    [String.raw`powershell -c "Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name x -Value C:\tmp\x.exe"`, "cmd"],
    [String.raw`powershell -c "Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name x -Value calc"`, "posix"],
    [String.raw`Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name x -Value C:\tmp\x.exe`, "powershell"],
    [String.raw`New-ItemProperty Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run -Name x -Value calc`, "powershell"],
    [String.raw`sp HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run x calc`, "powershell"],
    [String.raw`$k='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; Set-ItemProperty $k x calc`, "powershell"],
    [String.raw`Set-ItemProperty -Path $(Join-Path 'HKCU:\Software\Microsoft\Windows' 'CurrentVersion\Run') -Name x -Value calc`, "powershell"],
  ] as const)("asks at every level: %s (%s)", (line, dialect) => {
    const found = check(line, dialect);
    expect(found, line).toMatchObject(ASKS);
    expect(found.finding?.reason).toContain("login item in the registry");
  });

  it.each([
    [String.raw`reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, "cmd"],
    [String.raw`reg export HKCU\Software\Microsoft\Windows\CurrentVersion\Run run.reg`, "cmd"],
    [String.raw`reg add HKCU\Software\MyApp /v x /d 1`, "cmd"],
    [String.raw`reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\RunMRU /v a /d x`, "cmd"],
    [String.raw`Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`, "powershell"],
    [String.raw`Set-ItemProperty HKCU:\Console -Name FontSize -Value 14`, "powershell"],
    [String.raw`New-Item -Path HKCU:\Software\MyApp`, "powershell"],
    ["Set-ItemProperty $k x calc", "powershell"],
  ] as const)("is not a write: %s (%s)", (line, dialect) => {
    expect(check(line, dialect), line).toEqual(QUIET);
  });
});

describe("Run keys and tasks the first reading let through (ATO-2823 review)", () => {
  const CV = String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion`;

  it.each([
    `Set-ItemProperty -Path '${CV}\\Ru?' -Name x -Value calc.exe`,
    `Set-ItemProperty -Path '${CV}\\R[u]n' -Name x -Value calc.exe`,
    `Set-ItemProperty -Path '${CV}\\Explorer\\..\\Run' -Name x -Value calc.exe`,
    `Set-Location ${CV}\\Run; New-ItemProperty -Path . -Name x -Value calc.exe`,
    `cd ${CV}; sp Run x calc.exe`,
    `$k='${CV}\\Run'; Set-Location $k; New-ItemProperty -Path . -Name x -Value calc.exe`,
    // Review round 2 (N1): a move to a variable from the file system is a move to an unknown place.
    `$k='${CV}'; cd $k; sp Run x calc.exe`,
    `$k='${CV}'; Set-Location $k; New-ItemProperty -Path Run -Name x -Value calc.exe`,
  ])("asks at every level: %s", (line) => {
    const found = check(line, "powershell");
    expect(found, line).toMatchObject(ASKS);
    expect(found.finding?.reason).toContain("login item in the registry");
  });

  it.each([
    "Register-ScheduledTask -TaskName x -Action $(New-ScheduledTaskAction -Execute calc.exe) -Trigger $(New-ScheduledTaskTrigger -AtLogOn)",
    "schtasks /create /tn x /tr $(Get-Item calc.exe) /sc onlogon",
  ])("asks at every level for a task on a line that cannot be read: %s", (line) => {
    const found = check(line, "powershell");
    expect(found, line).toMatchObject(ASKS);
    expect(found.finding?.reason).toMatch(/scheduled task/);
  });

  it.each([
    "New-Item -Path ~/Desktop -Name '../.ssh/authorized_keys' -Value x",
    String.raw`New-Item -Path $env:USERPROFILE\Desktop -Name '..\.ssh\authorized_keys' -Value x`,
  ])("asks at every level when New-Item's -Name climbs into a key folder: %s", (line) => {
    expect(check(line, "powershell"), line).toMatchObject(ASKS);
  });

  it("asks when New-Item's -Name climbs above ~ and back into the home folder (review round 2, N2)", () => {
    const line = `New-Item -Path ~ -Name '../${basename(homedir())}/.ssh/authorized_keys' -Value x`;
    expect(check(line, "powershell"), line).toMatchObject(ASKS);
  });

  it.runIf(process.platform === "win32")("asks for New-Item -Name below $HOME with backslashes", () => {
    const line = String.raw`New-Item -Path $HOME\Desktop -Name '..\.ssh\authorized_keys' -Value x`;
    expect(check(line, "powershell"), line).toMatchObject(ASKS);
  });

  it.each([
    `Get-ItemProperty -Path '${CV}\\Ru?'`,
    `Set-Location ${CV}\\Run; Get-ItemProperty -Path .`,
    String.raw`Set-Location HKCU:\Software\MyApp; Set-ItemProperty -Path . -Name x -Value 1`,
    String.raw`Set-ItemProperty -Path 'HKCU:\Software\MyApp\*' -Name x -Value 1`,
    "Get-ScheduledTask -TaskName $(hostname)",
    "New-Item -Path ~/Desktop -Name notes.txt -Value x",
    "New-Item -Path . -Name build -ItemType Directory",
  ])("is not a sensitive write: %s", (line) => {
    expect(check(line, "powershell"), line).toEqual(QUIET);
  });
});
