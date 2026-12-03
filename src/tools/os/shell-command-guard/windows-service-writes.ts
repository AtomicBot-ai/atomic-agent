import type { ShellWord } from "./shell-line-lexer.js";
import type { UserConfigWrites } from "./user-config-writes.js";

/**
 * Two more Windows ways to leave a program behind that starts later
 * (ATO-3449, next to the scheduled tasks and Run keys of
 * `windows-persistence-writes.ts`). Decision 03.12: they always ask.
 *
 *  - A whole registry file loaded at once: `reg import x.reg` and the
 *    silent `regedit /s x.reg` (`-s` too). What the file holds is not
 *    known before it runs, so it is treated like a line that cannot be
 *    read. `regedt32` hands its arguments to regedit and counts the
 *    same. `regedit x.reg` without `/s` shows Windows' own yes/no box and
 *    `reg export` / `regedit /e` only read, so they are not counted.
 *  - A Windows service, which starts with the system: `sc create`,
 *    `sc config` (a new `binPath=` or start type), `sc failure` (a
 *    program run when the service fails), each also after a `\\server`
 *    name, and PowerShell's `New-Service`. `sc query`, `sc qc`,
 *    `Get-Service` only read.
 *
 * Each lands in `UserConfigWrites.other`, which the shell security check
 * asks about in every mode, bypass included.
 */

const SC_WRITES: ReadonlySet<string> = new Set(["create", "config", "failure"]);
const REGEDIT_SILENT = /^[/-]s$/i;

/** A registry import or a service install by name, on a line that cannot be split into words. */
const SERVICE_OR_IMPORT_TEXT =
  /(?:^|[^a-z0-9_-])(?:reg(?:\.exe)?\s+import|reged(?:it|t32)(?:\.exe)?\s(?:[\s\S]*\s)?[/-]s(?![a-z0-9_-])|sc(?:\.exe)?\s+(?:\\\\\S+\s+)?(?:create|config|failure)|new-service)(?![a-z0-9_-])/;

const other = (what: string): UserConfigWrites => ({ files: [], other: [what] });

/** What `name args` installs, as the card names it; `undefined` for any other command. */
export function windowsServiceWrites(name: string, args: readonly ShellWord[]): UserConfigWrites | undefined {
  if (name === "reg" && args[0]?.text.toLowerCase() === "import") return other("a registry file import (reg import)");
  if ((name === "regedit" || name === "regedt32") && args.some((arg) => REGEDIT_SILENT.test(arg.text))) {
    return other("a silent registry file import (regedit /s)");
  }
  if (name === "sc") {
    const words = args.map((arg) => arg.text.toLowerCase());
    const verb = words[0]?.startsWith("\\\\") ? words[1] : words[0];
    return verb !== undefined && SC_WRITES.has(verb) ? other(`a Windows service (sc ${verb})`) : undefined;
  }
  if (name === "new-service") return other("a Windows service (New-Service)");
  return undefined;
}

/** A registry import or a service install named on a line the lexer cannot read. */
export function serviceOrImportOnUnreadLine(line: string): string[] {
  if (!SERVICE_OR_IMPORT_TEXT.test(line.toLowerCase())) return [];
  return ["a registry import or a Windows service, on a line that cannot be read before it runs"];
}
