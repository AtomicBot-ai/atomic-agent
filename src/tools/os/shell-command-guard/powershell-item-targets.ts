import type { ShellWord } from "./shell-line-lexer.js";

/**
 * The files a PowerShell item cmdlet changes: `Copy-Item` / `cpi` (its
 * destination), `Move-Item` / `mi` (both ends), `Remove-Item` / `ri`,
 * `New-Item` / `ni`.
 *
 * Arguments are bound the way PowerShell binds them (ATO-3444). A
 * parameter can be named in any order, shortened to a prefix (`-Dest`),
 * and carry its value after a space or a `:` (`-Destination:C:\x`). A
 * word that no name claimed goes to the first positional parameter still
 * free, so in `Copy-Item -Path a b` the destination is `b`. The old
 * reading took positional words only up to the first flag, so that line
 * named no destination at all and a copy into `~\.ssh` went unasked.
 *
 * Failing closed: an unknown flag is read as a switch, and a positional
 * word past the last parameter counts as a target. `New-Item -Path d
 * -Name n` creates `d\n`, so that join, `..` collapsed, is a target too
 * (`-Name '..\.ssh\authorized_keys'`, ATO-2823 review).
 */
interface ItemCmdlet {
  /** Positional parameters, in order. */
  positional: readonly string[];
  /** The parameters whose value is a file the cmdlet changes. */
  targets: readonly string[];
  /** `-Name` is the file's name inside `-Path` (New-Item). */
  joinsName?: true;
}

const COPY: ItemCmdlet = { positional: ["path", "destination"], targets: ["destination"] };
const MOVE: ItemCmdlet = { positional: ["path", "destination"], targets: ["path", "destination"] };
const ONE: ItemCmdlet = { positional: ["path"], targets: ["path"] };
const NEW: ItemCmdlet = { positional: ["path"], targets: ["path"], joinsName: true };

export const POWERSHELL_ITEM_CMDLETS: Readonly<Record<string, ItemCmdlet>> = {
  "copy-item": COPY,
  cpi: COPY,
  "move-item": MOVE,
  mi: MOVE,
  "remove-item": ONE,
  ri: ONE,
  "new-item": NEW,
  ni: NEW,
};

/** Parameters whose value is the next word and never a file the cmdlet changes. */
const VALUE_PARAMETERS: readonly string[] = [
  "filter", "include", "exclude", "credential", "fromsession", "tosession", "itemtype", "type",
  "value", "stream", "erroraction", "warningaction", "informationaction", "errorvariable",
  "warningvariable", "informationvariable", "outvariable", "outbuffer", "pipelinevariable",
];
const VALUE_ALIASES: ReadonlySet<string> = new Set(["ea", "wa", "infa", "ev", "wv", "iv", "ov", "ob", "pv"]);

const isPrefix = (flag: string, name: string, min: number): boolean =>
  flag.length >= min && name.startsWith(flag);

/** The parameter a flag names: a path slot, `skip` (a value to pass over) or `switch`. */
function parameterOf(flag: string): string {
  // `-LiteralPath` fills the same slot as `-Path`.
  if (isPrefix(flag, "literalpath", 1) || flag === "lp" || flag === "pspath") return "path";
  if (isPrefix(flag, "path", 2)) return "path";
  if (isPrefix(flag, "destination", 1)) return "destination";
  if (isPrefix(flag, "name", 2)) return "name";
  if (VALUE_ALIASES.has(flag) || VALUE_PARAMETERS.some((name) => isPrefix(flag, name, 3))) return "skip";
  return "switch";
}

function boundTargets(args: readonly ShellWord[], cmdlet: ItemCmdlet): ShellWord[] {
  const named = new Map<string, ShellWord[]>();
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
    if (value === undefined || parameter === "skip") continue;
    named.set(parameter, [...(named.get(parameter) ?? []), value]);
  }
  const free = cmdlet.positional.filter((parameter) => !named.has(parameter));
  const found = cmdlet.targets.flatMap((parameter) => named.get(parameter) ?? []);
  loose.forEach((word, at) => {
    const parameter = free[at];
    if (parameter === undefined || cmdlet.targets.includes(parameter)) found.push(word);
  });
  if (cmdlet.joinsName !== true) return found;
  const paths = named.get("path") ?? (free[0] === "path" && loose[0] !== undefined ? [loose[0]] : []);
  for (const name of named.get("name") ?? []) {
    if (paths.length === 0) found.push(name);
    for (const path of paths) found.push(joinedItemPath(path, name));
  }
  return found;
}

/**
 * A head that swallows a `..`: the root (`/x`) and a drive (`C:`), which
 * have no parent. `~` and a variable (`$HOME`, `$env:USERPROFILE`) do have
 * one, so a `..` above them stays in the path (`~/../alice/.ssh`) for the
 * caller to resolve against the real folder (review round 2).
 */
const isHead = (segment: string): boolean => segment === "" || /^[a-z]:$/i.test(segment);

/** Applies one `..` to `out` when it can be collapsed; false when it has to stay (`../x`, above a root). */
function climbs(out: { sep: string; segment: string }[]): boolean {
  const last = out[out.length - 1]!;
  if (last.segment === "..") return false;
  if (out.length > 1) {
    out.pop();
    return true;
  }
  if (isHead(last.segment)) return true;
  if (last.segment === "~" || last.segment.includes("$")) return false;
  out[0] = { sep: "", segment: last.segment === "." ? ".." : "." };
  return true;
}

/** `path` and `name` as one path, each `\` or `/` kept, `.` dropped and `..` collapsed. */
function joinedItemPath(path: ShellWord, name: ShellWord): ShellWord {
  const sep = path.text.includes("\\") && !path.text.includes("/") ? "\\" : "/";
  const pieces = `${path.text}${sep}${name.text}`.split(/([\\/])/);
  const out: { sep: string; segment: string }[] = [{ sep: "", segment: pieces[0]! }];
  for (let k = 1; k < pieces.length; k += 2) {
    const segment = pieces[k + 1]!;
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && climbs(out)) continue;
    out.push({ sep: pieces[k]!, segment });
  }
  const text = out.map((piece) => piece.sep + piece.segment).join("");
  // `/a/..`: the root itself.
  return { text: text === "" ? (pieces[1] ?? sep) : text, dynamic: path.dynamic || name.dynamic };
}

/** The words of an item cmdlet that name a file it changes; `undefined` for any other command. */
export function powershellItemTargets(name: string, args: readonly ShellWord[]): ShellWord[] | undefined {
  const cmdlet = POWERSHELL_ITEM_CMDLETS[name];
  return cmdlet === undefined ? undefined : boundTargets(args, cmdlet);
}

/** `cp` / `copy` and `mv` / `move` are aliases of the two cmdlets in PowerShell. */
const ALIASED: Readonly<Record<string, ItemCmdlet>> = { cp: COPY, copy: COPY, mv: MOVE, move: MOVE };
/** A PowerShell path parameter by name; four letters, so a POSIX flag cluster is not one. */
const NAMED_PATH = /^-(?:dest[a-z]*|path|lite[a-z]*)(?::.*)?$/i;

/**
 * `cp -Destination ~\.ssh\id_rsa k`: a copy or move alias with a
 * PowerShell parameter name, which the POSIX and cmd readings place
 * wrongly. Nothing when no such name is on the command.
 */
export function powershellAliasTargets(name: string, args: readonly ShellWord[]): ShellWord[] {
  const cmdlet = ALIASED[name];
  if (cmdlet === undefined || !args.some((arg) => NAMED_PATH.test(arg.text))) return [];
  return boundTargets(args, cmdlet);
}
