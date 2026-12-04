import { basenameCommand } from "./normalise.js";
import { isRegistryPath, isRunKeyPath, joinRegistryPath, mentionsRunKey } from "./registry-key-path.js";
import type { ShellWord } from "./shell-line-lexer.js";
import { LOGIN_ITEM, REGISTRY_CMDLETS } from "./windows-persistence-writes.js";

/**
 * The registry location a PowerShell line moves into (ATO-2823 review).
 * `Set-Location HKCU:\...\Run; New-ItemProperty -Path . -Name x -Value
 * calc` writes a Run key with no Run key among the write's own words, so
 * the location is followed across the line: `Set-Location`, `cd`, `sl`,
 * `chdir`, `Push-Location` / `pushd` into a registry drive (`HKCU:`,
 * `HKLM:`, `Registry::...`), relative moves inside it, and
 * `Pop-Location` / `popd`. A relative key a registry write names then
 * resolves against it.
 *
 * Failing closed: once the location could be in the registry but is not
 * known (`cd $k`, `cd -`, a `popd` with nothing pushed on this line), a
 * registry write with a relative key counts. That holds for a move to an
 * unknown place from the file system too, because the variable may hold a
 * registry key the line never spells (`$k='HKCU:\...\CurrentVersion';
 * cd $k; sp Run x calc`, review round 2). From the file system only the
 * item-property cmdlets count: a Run entry is a value, so `New-Item` /
 * `Set-Item` there cannot add one, and `cd $dir; New-Item notes.txt` stays
 * an ordinary file write.
 */

type Location =
  | { kind: "files" }
  | { kind: "registry"; key: string }
  | { kind: "unknown"; fromFiles: boolean };

const FILES: Location = { kind: "files" };
const UNKNOWN: Location = { kind: "unknown", fromFiles: false };
/** Moved from the file system to a place this cannot read (`cd $k`). */
const UNKNOWN_FROM_FILES: Location = { kind: "unknown", fromFiles: true };
/** Cmdlets that create keys or set a key's default value, never a named value such as a Run entry. */
const KEY_CMDLETS: ReadonlySet<string> = new Set(["new-item", "ni", "set-item", "si"]);

const MOVES: ReadonlySet<string> = new Set(["cd", "chdir", "sl", "set-location", "pushd", "push-location"]);
const PUSHES: ReadonlySet<string> = new Set(["pushd", "push-location"]);
const POPS: ReadonlySet<string> = new Set(["popd", "pop-location"]);
/** Item-property cmdlets whose second positional parameter is a destination key. */
const TWO_KEYS: ReadonlySet<string> = new Set(["copy-itemproperty", "cpp", "move-itemproperty", "mp"]);
/** Parameters whose value is the next word and not a key. */
const VALUE_PARAMETERS: readonly string[] = [
  "name", "value", "propertytype", "type", "itemtype", "newname", "filter", "include", "exclude",
  "credential", "stackname", "erroraction", "warningaction",
];

const program = (word: string): string => basenameCommand(word).toLowerCase().replace(/\.exe$/, "");

/** `-Path` / `-LiteralPath` / `-Destination` and their prefixes: a key; a value parameter: `skip`; else a switch. */
function parameterOf(flag: string): "key" | "skip" | "switch" {
  if (flag.length >= 2 && ("path".startsWith(flag) || "pspath".startsWith(flag))) return "key";
  if ("literalpath".startsWith(flag) || flag === "lp" || "destination".startsWith(flag)) return "key";
  return VALUE_PARAMETERS.some((name) => flag.length >= 2 && name.startsWith(flag)) ? "skip" : "switch";
}

/** The words a command names as keys or as its location: named ones first, then the free positional ones. */
function keyWords(args: readonly ShellWord[], positional: number): ShellWord[] {
  const named: ShellWord[] = [];
  const loose: ShellWord[] = [];
  for (let k = 0; k < args.length; k++) {
    const word = args[k]!;
    const flag = /^-([a-z]+)(?::(.*))?$/i.exec(word.text);
    if (flag === null) {
      loose.push(word);
      continue;
    }
    const parameter = parameterOf(flag[1]!.toLowerCase());
    if (parameter === "switch") continue;
    const inline = flag[2];
    const value = inline !== undefined && inline.length > 0 ? { ...word, text: inline } : args[(k += 1)];
    if (value !== undefined && parameter === "key") named.push(value);
  }
  return [...named, ...loose.slice(0, Math.max(0, positional - named.length))];
}

/** A file-system path that does not depend on the location (`C:\x`, `/x`, `~`, `\\pc\share`). */
const isFilePath = (text: string): boolean => /^(?:[a-z]:|[/~]|\\\\)/i.test(text) && !isRegistryPath(text);

export class RegistryLocation {
  private at: Location = FILES;
  private readonly pushed: Location[] = [];

  constructor(private readonly line: string) {}

  /** The login items one command writes relative to the location, after moving the location for a `cd`. */
  observe(words: readonly ShellWord[]): string[] {
    const head = words[0];
    if (head === undefined || head.dynamic) return [];
    const name = program(head.text);
    const args = words.slice(1);
    if (MOVES.has(name)) {
      if (PUSHES.has(name)) this.pushed.push(this.at);
      this.at = this.movedTo(keyWords(args, 1)[0]);
      return [];
    }
    if (POPS.has(name)) {
      const at = this.at;
      this.at = this.pushed.pop() ?? (at.kind === "registry" ? UNKNOWN : at);
      return [];
    }
    const at = this.at;
    if (at.kind === "files" || !REGISTRY_CMDLETS.has(name)) return [];
    if (at.kind === "unknown" && at.fromFiles && KEY_CMDLETS.has(name)) return [];
    const keys = keyWords(args, TWO_KEYS.has(name) ? 2 : 1).filter((word) => !isRegistryPath(word.text) && !isFilePath(word.text));
    if (keys.length === 0) return [];
    if (at.kind === "unknown") return [`${LOGIN_ITEM}, after a change of location this cannot follow`];
    const base = at.key;
    const lands = keys.some((word) => (word.dynamic ? isRunKeyPath(base) : isRunKeyPath(joinRegistryPath(base, word.text))));
    return lands ? [`${LOGIN_ITEM}, relative to ${base}`] : [];
  }

  private movedTo(to: ShellWord | undefined): Location {
    const at = this.at;
    // PowerShell's bare `cd` leaves the location where it is.
    if (to === undefined) return at;
    if (to.dynamic || to.text === "-" || to.text === "+") {
      if (at.kind !== "files") return at.kind === "unknown" ? at : UNKNOWN;
      return mentionsRunKey(this.line) ? UNKNOWN : UNKNOWN_FROM_FILES;
    }
    if (isRegistryPath(to.text)) return { kind: "registry", key: to.text };
    if (isFilePath(to.text) || at.kind === "files") return FILES;
    if (at.kind === "unknown") return at;
    return { kind: "registry", key: joinRegistryPath(at.key, to.text) };
  }
}
