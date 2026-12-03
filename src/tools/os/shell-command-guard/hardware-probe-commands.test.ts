import { describe, expect, it } from "vitest";
import { checkShellCommandGuard } from "./guard-engine.js";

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
    "/usr/sbin/system_profiler SPHardwareDataType",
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
    "Get-CimInstance Win32_VideoController",
    "Get-CimInstance -ClassName Win32_PhysicalMemory",
    "gcim Win32_Processor",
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
    "Get-CimInstance Win32_VideoController -ComputerName server",
    "Get-CimInstance -Query select",
    "Get-CimInstance Win32_Process",
    "systeminfo /s server",
    // Not a probe, and not a check either.
    "constructor",
    "__proto__",
  ])("%s still asks", (line) => {
    expect(verdict(line).action).not.toBe("allow");
  });
});
