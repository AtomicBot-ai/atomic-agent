import type { GuardVerdict, NormalisedCommand } from "./guard-types.js";

/**
 * Hardware probes that run without an approval prompt (ATO-1722): the
 * commands a person types to learn what CPU, memory, GPU or disks a
 * machine has, in their read-only forms only. Every argument must be
 * one this list names; anything else (a write flag such as `sysctl -w`,
 * a log file such as `nvidia-smi -f`, a loop such as `free -s`, a
 * redirect, a pipe, a second command on the line) falls through to the
 * default verdict and asks as before.
 *
 * In subshell mode the guard reads the line split on whitespace, so
 * `df -h > out.txt` arrives as `df ["-h", ">", "out.txt"]` and
 * `nvidia-smi;rm x` as one word: neither matches a shape here.
 *
 * Precedent: Codex's `is_known_safe_command` and Claude Code's read-only
 * command list auto-approve a fixed set of read-only argv shapes and
 * ask for everything else.
 */

type ArgCheck = (args: readonly string[]) => boolean;

/** Every argument is one of `allowed`; any count, including none. */
const onlyFlags =
  (allowed: readonly string[]): ArgCheck =>
  (args) =>
    args.every((arg) => allowed.includes(arg));

/** `sysctl` names a person reads hardware from; no `=` (a write), no other tree. */
const SYSCTL_NAME = /^(?:hw|machdep\.cpu)(?:\.[A-Za-z0-9_]+)+$/;

/** The `system_profiler` data types that describe hardware. */
const PROFILER_TYPES: ReadonlySet<string> = new Set([
  "SPHardwareDataType",
  "SPDisplaysDataType",
  "SPMemoryDataType",
  "SPStorageDataType",
  "SPNVMeDataType",
  "SPSerialATADataType",
  "SPPowerDataType",
  "SPUSBDataType",
  "SPThunderboltDataType",
]);

/** `nvidia-smi -q -d <TYPE>` display types. */
const NVIDIA_DISPLAY = /^(?:MEMORY|UTILIZATION|TEMPERATURE|POWER|CLOCK|COMPUTE|PERFORMANCE)(?:,(?:MEMORY|UTILIZATION|TEMPERATURE|POWER|CLOCK|COMPUTE|PERFORMANCE))*$/;
const NVIDIA_QUERY_GPU = /^--query-gpu=[A-Za-z0-9_.,]+$/;
const NVIDIA_FORMAT = /^--format=csv(?:,(?:noheader|nounits))*$/;

/** `wmic <alias> get <fields> [/format:list]`: hardware aliases and classes only. */
const WMIC_ALIASES: ReadonlySet<string> = new Set([
  "cpu",
  "memorychip",
  "memphysical",
  "computersystem",
  "os",
  "diskdrive",
  "logicaldisk",
  "baseboard",
  "bios",
]);
const WMIC_CLASSES: ReadonlySet<string> = new Set([
  "win32_videocontroller",
  "win32_processor",
  "win32_physicalmemory",
  "win32_computersystem",
  "win32_diskdrive",
]);
const WMIC_FIELDS = /^[A-Za-z0-9_,]+$/;
const WMIC_FORMAT = /^\/format:(?:list|csv|table)$/i;

function sysctlRead(args: readonly string[]): boolean {
  const names = args.filter((arg) => arg !== "-n");
  return names.length > 0 && names.every((name) => SYSCTL_NAME.test(name));
}

function profilerRead(args: readonly string[]): boolean {
  const rest = args.filter((arg) => arg !== "-json" && arg !== "-xml");
  if (rest[0] === "-detailLevel") {
    if (!["mini", "basic", "full"].includes(rest[1] ?? "")) return false;
    rest.splice(0, 2);
  }
  return rest.length > 0 && rest.every((type) => PROFILER_TYPES.has(type));
}

function nvidiaRead(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  if (args.length === 1) return ["-L", "--list-gpus", "-q", "--query"].includes(args[0]!);
  if (args.length === 3 && (args[0] === "-q" || args[0] === "--query") && args[1] === "-d") {
    return NVIDIA_DISPLAY.test(args[2]!);
  }
  const [query, format, ...rest] = args;
  return rest.length === 0 && NVIDIA_QUERY_GPU.test(query ?? "") && (format === undefined || NVIDIA_FORMAT.test(format));
}

function wmicRead(args: readonly string[]): boolean {
  const lower = args.map((arg) => arg.toLowerCase());
  let at = 0;
  if (lower[0] === "path" && WMIC_CLASSES.has(lower[1] ?? "")) at = 2;
  else if (WMIC_ALIASES.has(lower[0] ?? "")) at = 1;
  else return false;
  if (lower[at] !== "get" || !WMIC_FIELDS.test(args[at + 1] ?? "")) return false;
  const tail = args.slice(at + 2);
  return tail.length === 0 || (tail.length === 1 && WMIC_FORMAT.test(tail[0]!));
}

/** `Get-CimInstance Win32_VideoController` or `-ClassName Win32_...`; no `-ComputerName`, no `-Query`. */
function cimRead(args: readonly string[]): boolean {
  const lower = args.map((arg) => arg.toLowerCase());
  const named = lower[0] === "-classname" || lower[0] === "-class";
  const className = named ? lower[1] : lower[0];
  return args.length === (named ? 2 : 1) && WMIC_CLASSES.has(className ?? "");
}

/** A Map, not an object literal: `constructor` or `__proto__` must not find a check. */
const PROBES: ReadonlyMap<string, ArgCheck> = new Map<string, ArgCheck>([
  ["uname", (args) => args.every((arg) => /^-[asmrnpvoi]+$/.test(arg) || arg === "--all")],
  ["sw_vers", onlyFlags(["-productName", "-productVersion", "-buildVersion"])],
  ["sysctl", sysctlRead],
  ["system_profiler", profilerRead],
  ["nvidia-smi", nvidiaRead],
  ["nvidia-smi.exe", nvidiaRead],
  ["lscpu", onlyFlags(["-J", "--json"])],
  ["nproc", onlyFlags([])],
  ["free", onlyFlags(["-h", "-m", "-g", "-b", "-k", "--human"])],
  ["df", onlyFlags(["-h", "-H", "-k", "-m", "-g", "-l"])],
  ["lspci", onlyFlags(["-v", "-vv", "-nn", "-k", "-mm", "-t"])],
  ["lsblk", onlyFlags(["-f", "-J", "-d"])],
  ["systeminfo", (args) => args.length === 0 || (args.length === 2 && args[0]!.toLowerCase() === "/fo" && ["list", "csv", "table"].includes(args[1]!.toLowerCase()))],
  ["wmic", wmicRead],
  ["wmic.exe", wmicRead],
  ["get-ciminstance", cimRead],
  ["gcim", cimRead],
  ["get-wmiobject", cimRead],
]);

/** An allow verdict for a read-only hardware probe; `null` for anything else. */
export function matchHardwareProbe(input: NormalisedCommand): GuardVerdict | null {
  const check = PROBES.get(input.cmd);
  if (check === undefined || !check(input.args)) return null;
  return {
    action: "allow",
    rule: "safe.hardware_probe",
    reason: `${input.cmd} read-only hardware probe`,
  };
}
