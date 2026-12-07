import { describe, expect, it } from "vitest";
import { userConfigWrites } from "./user-config-writes.js";
import {
  runKeyWriteOnUnreadLine,
  runKeyWriteThroughVariable,
  scheduledTaskOnUnreadLine,
} from "./windows-persistence-writes.js";

const words = (texts: readonly string[]) => texts.map((text) => ({ text, dynamic: /^[$%]/.test(text) }));
const other = (name: string, ...args: string[]) => userConfigWrites(name, words(args))?.other;
const RUN = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
const LOGIN_ITEM = String.raw`a login item in the registry (...\Run)`;

describe("scheduled tasks on Windows (ATO-3446)", () => {
  it("schtasks /create and /change install a task, in any case and with a dash", () => {
    expect(other("schtasks", "/create", "/tn", "x", "/tr", "calc")).toEqual(["a scheduled task (schtasks /create)"]);
    expect(other("schtasks", "/Create", "/TN", "x")).toEqual(["a scheduled task (schtasks /create)"]);
    expect(other("schtasks", "/change", "/tn", "x")).toEqual(["a scheduled task (schtasks /change)"]);
    expect(other("schtasks", "-create", "/tn", "x")).toEqual(["a scheduled task (schtasks /create)"]);
  });

  it.each(["register-scheduledtask", "set-scheduledtask", "register-scheduledjob"])("%s installs one", (name) => {
    expect(other(name, "-TaskName", "x")).toEqual(["a scheduled task (Register-ScheduledTask)"]);
  });

  it("at with a time schedules a job", () => {
    expect(other("at", "14:00", "calc.exe")).toEqual(["a scheduled job (at)"]);
    expect(other("at", "now", "+", "1", "minute")).toEqual(["a scheduled job (at)"]);
  });

  it.each([
    ["schtasks", ["/query"]],
    ["schtasks", ["/query", "/fo", "list", "/v"]],
    ["schtasks", ["/run", "/tn", "x"]],
    ["schtasks", ["/end", "/tn", "x"]],
    ["schtasks", ["/delete", "/tn", "x", "/f"]],
    ["schtasks", []],
    ["get-scheduledtask", []],
    ["new-scheduledtaskaction", ["-Execute", "calc"]],
    ["new-scheduledtasktrigger", ["-AtLogOn"]],
    ["at", []],
    ["at", ["-l"]],
    ["at", ["-c", "3"]],
    ["at", ["1", "/delete"]],
  ])("%s %j installs nothing", (name, args) => {
    expect(userConfigWrites(name, words(args))).toBeUndefined();
  });
});

describe("registry Run keys (ATO-3448)", () => {
  it.each([
    ["reg", ["add", RUN, "/v", "x", "/t", "REG_SZ", "/d", "C:\\tmp\\x.exe", "/f"]],
    ["reg", ["ADD", String.raw`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce`, "/v", "x"]],
    ["reg", ["add", String.raw`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\RunOnceEx\0001`]],
    ["reg", ["add", String.raw`HKLM\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run`]],
    ["reg", ["add", String.raw`HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run`]],
    ["reg", ["add", String.raw`HKU\S-1-5-21-1\Software\Microsoft\Windows\CurrentVersion\Run`]],
    ["reg", ["add", String.raw`\\pc\HKLM\Software\Microsoft\Windows\CurrentVersion\Run`]],
    ["reg", ["add", "HKCU/Software/Microsoft/Windows/CurrentVersion/Run"]],
    ["reg", ["copy", String.raw`HKCU\Software\Stage`, RUN, "/s"]],
    ["reg", ["restore", RUN, "run.hiv"]],
    ["set-itemproperty", ["-Path", String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`, "-Name", "x"]],
    ["set-itemproperty", [String.raw`-Path:HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`, "-Name", "x"]],
    ["sp", [String.raw`HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run`, "x", "calc"]],
    ["new-itemproperty", [String.raw`Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run`]],
    ["new-item", [String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce`]],
    ["copy-itemproperty", ["-Path", "HKCU:\\Software\\Stage", "-Destination", String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`]],
  ])("%s %j is a login item", (name, args) => {
    expect(other(name, ...args)).toEqual([LOGIN_ITEM]);
  });

  it.each([
    ["reg", ["query", RUN]],
    ["reg", ["export", RUN, "run.reg"]],
    ["reg", ["delete", RUN, "/v", "x", "/f"]],
    ["reg", ["add", String.raw`HKCU\Software\MyApp`, "/v", "x", "/d", "1"]],
    ["reg", ["add", String.raw`HKCU\Software\MyApp`, "/v", "Run", "/d", "1"]],
    ["reg", ["add", String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\RunMRU`]],
    ["get-itemproperty", [String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Run`]],
    ["set-itemproperty", [String.raw`HKCU:\Console`, "-Name", "FontSize", "-Value", "14"]],
    ["new-item", ["-Path", "build", "-ItemType", "Directory"]],
  ])("%s %j is not", (name, args) => {
    expect(userConfigWrites(name, words(args))).toBeUndefined();
  });

  it("a registry write through a variable counts when the line names a Run key", () => {
    const line = String.raw`$k='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; Set-ItemProperty $k x calc`;
    const command = words(["Set-ItemProperty", "$k", "x", "calc"]);
    expect(runKeyWriteThroughVariable(command, line)).toEqual([`${LOGIN_ITEM}, through $k`]);
    expect(runKeyWriteThroughVariable(words(["reg", "add", "%K%", "/v", "x"]), `set K=${RUN} & reg add %K% /v x`)).toEqual([
      `${LOGIN_ITEM}, through %K%`,
    ]);
    // No Run key on the line, a reader, or a key spelled out (the rule above has it).
    expect(runKeyWriteThroughVariable(command, "Set-ItemProperty $k x calc")).toEqual([]);
    expect(runKeyWriteThroughVariable(words(["Get-ItemProperty", "$k"]), line)).toEqual([]);
    expect(runKeyWriteThroughVariable(words(["reg", "query", "%K%"]), `set K=${RUN} & reg query %K%`)).toEqual([]);
    expect(runKeyWriteThroughVariable(words(["reg", "add", RUN, "/d", "%TEMP%\\x.exe"]), `reg add ${RUN} /d %TEMP%\\x.exe`)).toEqual([]);
  });

  it("a registry write next to a Run key on a line that cannot be read counts", () => {
    const line = String.raw`Set-ItemProperty -Path $(Join-Path 'HKCU:\Software\Microsoft\Windows' 'CurrentVersion\Run') -Name x -Value calc`;
    expect(runKeyWriteOnUnreadLine(line)).toHaveLength(1);
    expect(runKeyWriteOnUnreadLine(String.raw`Get-ItemProperty $(Join-Path 'HKCU:\Software\Microsoft\Windows' 'CurrentVersion\Run')`)).toEqual([]);
    expect(runKeyWriteOnUnreadLine("Set-ItemProperty -Path $(pwd) -Name x -Value calc")).toEqual([]);
  });
});

describe("Run keys PowerShell resolves, and unread scheduled tasks (ATO-2823 review)", () => {
  const CV = String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion`;

  it.each([`${CV}\\Ru?`, `${CV}\\R[u]n`, `${CV}\\*`, `${CV}\\Explorer\\..\\Run`])("set-itemproperty on %s is a login item", (key) => {
    expect(other("set-itemproperty", "-Path", key, "-Name", "x", "-Value", "calc.exe")).toEqual([LOGIN_ITEM]);
  });

  it("reading such a key, or writing an unrelated one, is not", () => {
    expect(userConfigWrites("get-itemproperty", words([`${CV}\\Ru?`]))).toBeUndefined();
    expect(userConfigWrites("set-itemproperty", words([String.raw`HKCU:\Software\MyApp\*`, "x", "1"]))).toBeUndefined();
    expect(userConfigWrites("set-itemproperty", words([`${CV}\\Run\\..\\Explorer`, "x", "1"]))).toBeUndefined();
  });

  it("a scheduled task named on a line that cannot be read counts", () => {
    const line = "Register-ScheduledTask -TaskName x -Action $(New-ScheduledTaskAction -Execute calc.exe) -Trigger $(New-ScheduledTaskTrigger -AtLogOn)";
    expect(scheduledTaskOnUnreadLine(line)).toHaveLength(1);
    expect(scheduledTaskOnUnreadLine("schtasks /create /tn x /tr $(Get-Item calc.exe) /sc onlogon")).toHaveLength(1);
    expect(scheduledTaskOnUnreadLine("schtasks.exe `\n  /Create /tn x /tr calc")).toHaveLength(1);
    expect(scheduledTaskOnUnreadLine("Set-ScheduledTask -TaskName $(hostname) -Action $a")).toHaveLength(1);
    expect(scheduledTaskOnUnreadLine("Register-ScheduledJob -Name x -ScriptBlock { $(calc) }")).toHaveLength(1);
  });

  it("a scheduled task reader or builder on such a line does not", () => {
    expect(scheduledTaskOnUnreadLine("Get-ScheduledTask -TaskName $(hostname)")).toEqual([]);
    expect(scheduledTaskOnUnreadLine("New-ScheduledTaskAction -Execute $(Get-Command calc).Source")).toEqual([]);
    expect(scheduledTaskOnUnreadLine("schtasks /query /tn $(hostname)")).toEqual([]);
    expect(scheduledTaskOnUnreadLine("echo $(date) schtasks-create")).toEqual([]);
  });
});
