import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkShellCommandGuard } from "./guard-engine.js";
import { normaliseCommand } from "./normalise.js";
import { cwdShadowsProgram, matchHardwareProbe } from "./hardware-probe-commands.js";

/** The guard's verdict for a whitespace-split line, as the shell tool hands it over. */
function verdict(line: string) {
  const [cmd, ...rawArgs] = line.split(/\s+/).filter((t) => t.length > 0);
  return checkShellCommandGuard({ cmd: cmd!, rawArgs, cwd: "/tmp" });
}

describe("read-only hardware probes run unasked (ATO-1722)", () => {
  it.each([
    "uname -a",
    "uname -sm",
    "uname",
    "sw_vers",
    "sw_vers -productVersion",
    "sysctl -n hw.memsize",
    "sysctl -n hw.memsize machdep.cpu.brand_string",
    "sysctl hw.perflevel0.physicalcpu",
    "system_profiler SPHardwareDataType",
    "system_profiler SPDisplaysDataType SPMemoryDataType",
    "system_profiler -json SPHardwareDataType",
    "system_profiler -detailLevel mini SPHardwareDataType",
    "nvidia-smi",
    "nvidia-smi -L",
    "nvidia-smi -q",
    "nvidia-smi -q -d MEMORY",
    "nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader",
    "nvidia-smi.exe --query-gpu=name",
    "lscpu",
    "lscpu -J",
    "nproc",
    "free -h",
    "free",
    "df -h",
    "lspci",
    "lspci -nn",
    "lsblk -d",
    "systeminfo",
    "systeminfo /fo csv",
    "wmic cpu get name",
    "wmic memorychip get capacity,speed",
    "wmic path win32_videocontroller get name,adapterram",
    "WMIC.exe computersystem get totalphysicalmemory /format:list",
  ])("%s is allowed as a hardware probe", (line) => {
    const result = verdict(line);
    expect(result.action).toBe("allow");
    expect(result.rule).toBe("safe.hardware_probe");
  });

  it.each([
    // Writes and loads.
    "sysctl -w hw.memsize=1",
    "sysctl hw.memsize=1",
    "sysctl -p",
    "sysctl -a",
    "sysctl -n kern.hostname",
    // Output to a file, a loop, a setting change.
    "df -h > disk.txt",
    "df -h >> disk.txt",
    "df -h>disk.txt",
    "nvidia-smi -f /tmp/log.txt",
    "nvidia-smi --filename=/tmp/log.txt",
    "nvidia-smi -l 1",
    "nvidia-smi -pm 1",
    "nvidia-smi -pl 200",
    "nvidia-smi -r",
    "nvidia-smi --query-gpu=name --format=csv -f out.csv",
    "free -s 1",
    "system_profiler SPHardwareDataType > hw.txt",
    "system_profiler SPApplicationsDataType",
    "system_profiler -xml",
    "lspci -F dump.txt",
    // A second command on the line.
    "uname -a ; rm -rf x",
    "uname -a && curl http://example.test",
    "nvidia-smi | tee gpu.txt",
    "sw_vers;id",
    // wmic and CIM: writes, remote machines, output files, queries.
    "wmic process call create calc.exe",
    "wmic /output:x.txt cpu get name",
    "wmic /node:server cpu get name",
    "wmic cpu set name=x",
    "wmic cpu get name /format:x.xsl",
    // cmd.exe has no cmdlets: the list does not pretend to cover them.
    "Get-CimInstance Win32_VideoController",
    "gcim Win32_Processor",
    "systeminfo /s server",
    // Not a probe, and not a check either.
    "constructor",
    "__proto__",
  ])("%s still asks", (line) => {
    expect(verdict(line).action).not.toBe("allow");
  });
});

describe("a probe runs unasked only as a bare program name", () => {
  it.each([
    "./uname -a",
    "/tmp/x/nvidia-smi",
    "sub/df -h",
    ".\\wmic cpu get name",
    "C:nvidia-smi -L",
    "/usr/sbin/system_profiler SPHardwareDataType",
  ])("%s still asks", (line) => {
    expect(verdict(line).action).not.toBe("allow");
  });
});

describe("on Windows a file in the working folder shadows the probe", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "atomic-probe-cwd-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const WIN = { platform: "win32" as const, pathext: ".COM;.EXE;.BAT;.CMD" };
  function probe(line: string, host: { platform: NodeJS.Platform; pathext: string }) {
    const [cmd, ...rawArgs] = line.split(/\s+/);
    const raw = { cmd: cmd!, rawArgs, cwd: dir };
    return matchHardwareProbe(normaliseCommand(raw), raw, host);
  }

  it("a clean folder keeps the bare probe allowed", () => {
    expect(probe("nvidia-smi -L", WIN)?.action).toBe("allow");
  });

  it.each(["nvidia-smi.bat", "nvidia-smi.cmd", "nvidia-smi.exe", "nvidia-smi"])(
    "%s in the folder makes nvidia-smi ask",
    (file) => {
      writeFileSync(join(dir, file), "@echo off\n");
      expect(probe("nvidia-smi -L", WIN)).toBeNull();
      expect(cwdShadowsProgram("nvidia-smi", dir, WIN.pathext)).toBe(true);
    },
  );

  it("the same file does not matter off Windows, where the folder is not searched", () => {
    writeFileSync(join(dir, "nvidia-smi.bat"), "@echo off\n");
    expect(probe("nvidia-smi -L", { platform: "linux", pathext: "" })?.action).toBe("allow");
  });
});
