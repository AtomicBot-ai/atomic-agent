import { basenameCommand } from "./normalise.js";
import { foldRegistryText, isRunKeyPath, mentionsRunKey } from "./registry-key-path.js";
import type { ShellWord } from "./shell-line-lexer.js";
import type { UserConfigWrites } from "./user-config-writes.js";
import { serviceOrImportOnUnreadLine, windowsServiceWrites } from "./windows-service-writes.js";

/**
 * Windows ways to make a program start again later, for
 * `user-config-writes.ts` (ATO-2823). The macOS and Linux ones were
 * already there (`crontab`, `launchctl load`, `systemctl --user enable`);
 * these went by as ordinary commands:
 *
 *  - a scheduled task (ATO-3446): `schtasks /create|/change`,
 *    `Register-ScheduledTask`, `Set-ScheduledTask`,
 *    `Register-ScheduledJob`, and the old `at` with a time. A query, a
 *    run, an end or a delete is not one, nor are the cmdlets that only
 *    build a task object (`New-ScheduledTaskAction`, ...).
 *  - a registry Run key (ATO-3448): `reg add|copy|restore|load` and
 *    PowerShell's item-property cmdlets on
 *    `HKCU|HKLM\Software\Microsoft\Windows\CurrentVersion\Run`, `RunOnce`,
 *    `RunOnceEx`, `Policies\Explorer\Run`, and the same below
 *    `WOW6432Node` or a user hive (`HKU\<sid>`), with wildcards and `..`
 *    resolved as PowerShell does (`registry-key-path.ts`). Any other key
 *    is an ordinary setting. `reg query` and `Get-ItemProperty` read.
 *
 * Coverage is exactly those four Run leaves plus, in
 * `fs/sensitive-write-targets.ts`, the Startup folder below home; it is
 * not all of MITRE ATT&CK T1547.001 (not `User Shell Folders`,
 * `RunServices`, Winlogon `Shell` / `Userinit`, `Windows\Load`, nor the
 * all-users Startup folder under ProgramData).
 *
 * Failing closed, as the rest of the write check: a registry write whose
 * key is a variable, or sits on a line that cannot be read, counts when
 * the line names a Run key anywhere; a scheduled task named on a line
 * that cannot be read counts too.
 */

const SCHEDULED_TASK_CMDLETS: ReadonlySet<string> = new Set([
  "register-scheduledtask",
  "set-scheduledtask",
  "register-scheduledjob",
]);
/** `at -l`, `at -c 3`, `at -r 3`, `at 1 /delete`: a list, a print or a removal. */
const AT_READS_OR_REMOVES = /^(?:-[a-z]*[lcrd]|\/delete|\/\?)$/i;

const REG_WRITES: ReadonlySet<string> = new Set(["add", "copy", "restore", "load"]);
/** PowerShell cmdlets that write a registry key or value, with their aliases. */
export const REGISTRY_CMDLETS: ReadonlySet<string> = new Set([
  "new-itemproperty", "set-itemproperty", "sp", "copy-itemproperty", "cpp", "move-itemproperty", "mp",
  "rename-itemproperty", "rnp", "new-item", "ni", "set-item", "si",
]);

export const LOGIN_ITEM = String.raw`a login item in the registry (...\Run)`;
/** A registry write by name, on a line that cannot be split into words. */
const REGISTRY_WRITE_TEXT =
  /(?:^|[^a-z0-9_-])(?:reg(?:\.exe)?\s+(?:add|copy|restore|load)|(?:new|set|copy|move|rename)-itemproperty|new-item|set-item|sp|ni|si|cpp|mp|rnp)(?![a-z0-9_-])/;
/** A scheduled task by name, on a line that cannot be split into words. */
const SCHEDULED_TASK_TEXT =
  /(?:^|[^a-z0-9_-])(?:schtasks(?:\.exe)?\s(?:[\s\S]*\s)?[/-](?:create|change)|(?:register|set|new)-scheduledtask|register-scheduledjob)(?![a-z0-9_-])/;

const program = (word: string): string => basenameCommand(word).toLowerCase().replace(/\.exe$/, "");

function writesRegistry(name: string, args: readonly ShellWord[]): boolean {
  if (name === "reg") return REG_WRITES.has(args[0]?.text.toLowerCase() ?? "");
  return REGISTRY_CMDLETS.has(name);
}

const other = (what: string): UserConfigWrites => ({ files: [], other: [what] });

/** What `name args` leaves to start later, the Windows way; `undefined` for any other command. */
export function windowsPersistenceWrites(name: string, args: readonly ShellWord[]): UserConfigWrites | undefined {
  if (name === "schtasks") {
    const verb = args.map((arg) => /^[/-](create|change)$/i.exec(arg.text)?.[1]).find((sub) => sub !== undefined);
    return verb === undefined ? undefined : other(`a scheduled task (schtasks /${verb.toLowerCase()})`);
  }
  if (SCHEDULED_TASK_CMDLETS.has(name)) return other("a scheduled task (Register-ScheduledTask)");
  if (name === "at") {
    const schedules = args.length > 0 && !args.some((arg) => AT_READS_OR_REMOVES.test(arg.text));
    return schedules ? other("a scheduled job (at)") : undefined;
  }
  if (writesRegistry(name, args) && args.some((arg) => isRunKeyPath(arg.text))) return other(LOGIN_ITEM);
  // ATO-3449: a registry file import and a Windows service.
  return windowsServiceWrites(name, args);
}

/**
 * `$k='HKCU:\...\Run'; Set-ItemProperty $k x calc`: a registry write
 * whose words hold a variable and no Run key, on a line that names one.
 */
export function runKeyWriteThroughVariable(words: readonly ShellWord[], line: string): string[] {
  if (!mentionsRunKey(line)) return [];
  const at = words.findIndex((word, index) => !word.dynamic && writesRegistry(program(word.text), words.slice(index + 1)));
  if (at === -1) return [];
  const args = words.slice(at + 1);
  const variable = args.find((arg) => arg.dynamic);
  if (variable === undefined || args.some((arg) => isRunKeyPath(arg.text))) return [];
  return [`${LOGIN_ITEM}, through ${variable.text}`];
}

/** A registry write next to a Run key on a line the lexer cannot read (`$(...)`, an open quote). */
export function runKeyWriteOnUnreadLine(line: string): string[] {
  if (!mentionsRunKey(line) || !REGISTRY_WRITE_TEXT.test(foldRegistryText(line))) return [];
  return [`${LOGIN_ITEM}, on a line that cannot be read before it runs`];
}

/** A scheduled task named on a line the lexer cannot read (`$(...)`, a backtick continuation). */
export function scheduledTaskOnUnreadLine(line: string): string[] {
  if (!SCHEDULED_TASK_TEXT.test(line.toLowerCase())) return [];
  return ["a scheduled task, on a line that cannot be read before it runs"];
}

/** The login items a line that cannot be read still names (ATO-3446, ATO-3448, ATO-3449). */
export function persistenceOnUnreadLine(line: string): string[] {
  return [...runKeyWriteOnUnreadLine(line), ...scheduledTaskOnUnreadLine(line), ...serviceOrImportOnUnreadLine(line)];
}
