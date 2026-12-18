import { describe, expect, it } from "vitest";
import type { GuardVerdict } from "./guard-types.js";
import type { ShellDialect } from "./shell-line-lexer.js";
import { shellSecurityCheck } from "../shell/shell-security-check.js";
import { userConfigWrites } from "./user-config-writes.js";
import { serviceOrImportOnUnreadLine } from "./windows-service-writes.js";

const words = (texts: readonly string[]) => texts.map((text) => ({ text, dynamic: /^[$%]/.test(text) }));
const other = (name: string, ...args: string[]) => userConfigWrites(name, words(args))?.other;

const safe = { action: "allow", rule: "safe.echo", reason: "echo" } as GuardVerdict;
const check = (line: string, dialect: ShellDialect) => shellSecurityCheck(safe, [], "/tmp/project", line, dialect);
const ASKS = { forcesGate: true, askEveryLevel: true, finding: { rule: "dangerous.write_startup_file" } };
const QUIET = { forcesGate: false, askEveryLevel: false };

describe("registry file imports and Windows services always ask (ATO-3449)", () => {
  it.each([
    ["reg", ["import", "C:/tmp/x.reg"], "a registry file import (reg import)"],
    ["reg", ["IMPORT", "x.reg", "/reg:64"], "a registry file import (reg import)"],
    ["regedit", ["/s", "C:/tmp/x.reg"], "a silent registry file import (regedit /s)"],
    ["regedit", ["-S", "x.reg"], "a silent registry file import (regedit /s)"],
    ["regedt32", ["/s", "x.reg"], "a silent registry file import (regedit /s)"],
    ["sc", ["create", "x", "binPath=", "C:/tmp/x.exe", "start=", "auto"], "a Windows service (sc create)"],
    ["sc", ["\\\\server", "create", "x", "binPath=", "C:/tmp/x.exe"], "a Windows service (sc create)"],
    ["sc", ["config", "x", "binPath=", "C:/tmp/y.exe"], "a Windows service (sc config)"],
    ["sc", ["Failure", "x", "actions=", "run/0", "command=", "C:/tmp/x.exe"], "a Windows service (sc failure)"],
    ["new-service", ["-Name", "x", "-BinaryPathName", "C:/tmp/x.exe"], "a Windows service (New-Service)"],
  ])("%s %j counts", (name, args, what) => {
    expect(other(name, ...args)).toEqual([what]);
  });

  it.each([
    ["reg", ["export", "HKCU\\Software\\MyApp", "C:/tmp/x.reg"]],
    ["reg", ["query", "HKCU\\Software\\MyApp"]],
    ["regedit", ["C:/tmp/x.reg"]],
    ["regedit", ["/e", "C:/tmp/x.reg", "HKEY_CURRENT_USER\\Software\\MyApp"]],
    ["sc", ["query"]],
    ["sc", ["qc", "x"]],
    ["sc", ["\\\\server", "query", "x"]],
    ["get-service", []],
  ])("%s %j installs nothing", (name, args) => {
    expect(userConfigWrites(name, words(args))).toBeUndefined();
  });

  it.each([
    ["reg import C:/tmp/x.reg", "cmd"],
    ["regedit /s C:/tmp/x.reg", "cmd"],
    ["sc.exe create x binPath= C:/tmp/x.exe start= auto", "cmd"],
    ["sc create x binPath= C:/tmp/x.exe start= auto", "posix"],
    ["New-Service -Name x -BinaryPathName C:/tmp/x.exe", "powershell"],
    ["cmd /c reg import C:/tmp/x.reg", "cmd"],
    // Review round 1: a wrapper in front of the command does not hide it.
    ["start /wait regedit /s C:/tmp/x.reg", "cmd"],
    ["start /wait /b regedit /s C:/tmp/x.reg", "cmd"],
    ['start "" regedit /s C:/tmp/x.reg', "cmd"],
    ['start "title" regedit /s C:/tmp/x.reg', "cmd"],
    ["call reg import C:/tmp/x.reg", "cmd"],
    ["if exist x.reg reg import x.reg", "cmd"],
    ["if not exist done.txt sc create x binPath= C:/tmp/x.exe", "cmd"],
    ["start sc create x binPath= C:/tmp/x.exe", "cmd"],
    ["regedt32 /s C:/tmp/x.reg", "cmd"],
    ["Start-Process regedit -ArgumentList '/s','x.reg'", "powershell"],
    ["Start-Process regedit -ArgumentList '/s C:/tmp/x.reg'", "powershell"],
    ["saps -FilePath reg.exe -ArgumentList 'import x.reg' -Wait", "powershell"],
    ["& reg.exe import x.reg", "powershell"],
  ] as const)("asks at every level: %s (%s)", (line, dialect) => {
    expect(check(line, dialect), line).toMatchObject(ASKS);
  });

  it.each([
    ["reg export HKCU/Software/MyApp C:/tmp/x.reg", "cmd"],
    ["sc query", "cmd"],
    ["Get-Service", "powershell"],
  ] as const)("does not ask as a write: %s (%s)", (line, dialect) => {
    expect(check(line, dialect), line).toMatchObject(QUIET);
  });

  it("names an import or a service on a line that cannot be read", () => {
    expect(serviceOrImportOnUnreadLine("reg import $(Get-Item x.reg)")).toHaveLength(1);
    expect(serviceOrImportOnUnreadLine("New-Service -Name x -BinaryPathName `\n C:/tmp/x.exe")).toHaveLength(1);
    expect(serviceOrImportOnUnreadLine("sc \\\\server create x binPath= $(x)")).toHaveLength(1);
    expect(serviceOrImportOnUnreadLine("regedit /s $(x)")).toHaveLength(1);
    expect(serviceOrImportOnUnreadLine("regedt32 /s $(x)")).toHaveLength(1);
    expect(serviceOrImportOnUnreadLine("reg export $(x) out.reg")).toEqual([]);
    expect(serviceOrImportOnUnreadLine("sc query $(x)")).toEqual([]);
  });
});
