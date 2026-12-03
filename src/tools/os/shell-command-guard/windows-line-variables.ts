import { POWERSHELL_TARGET, powershellUse } from "./powershell-variable-names.js";

/**
 * Variables set on a PowerShell or cmd line, filled in where the line
 * uses them (ATO-2809): `$d='.ssh'; gc $HOME\$d\id_rsa` reads
 * `$HOME\.ssh\id_rsa`, `set D=.ssh& call type %USERPROFILE%\%D%\id_rsa`
 * reads `%USERPROFILE%\.ssh\id_rsa`, and `$a='~/.s'; $b='sh/id_rsa'; gc
 * "$a$b"` reads `~/.ssh/id_rsa`. No word on such a line names the path,
 * so the Windows credential rule reads the filled-in line as well as the
 * line as written. The same idea as `ShellPathTracker` for POSIX lines
 * (`K=~/.ssh; cat $K/id_rsa`).
 *
 * Reads lowercased text. Only a plain value counts: a quoted string or
 * one bare word for PowerShell (`$p = 'x'`, `$env:K = x`, `[string]$p =
 * 'x'`), the text up to `&`, `|` or the closing quote for cmd (`set K=x`,
 * `set "K=x"`). `set /p` and `set /a` are not a path value. A use is
 * `$name`, `${name}`, `%name%` or `!name!`; the name being assigned
 * stays as written. A PowerShell scope prefix or braces are the same
 * variable (`${d}='.ssh'`, `$script:d='.ssh'`, see
 * `powershell-variable-names.ts`). Values may use earlier variables, so
 * the line is filled in a few times over, never growing past `MAX_LENGTH`.
 */

const POWERSHELL_SET = new RegExp(
  String.raw`(?:^|[\s"'(;{\]])${POWERSHELL_TARGET}\s*(?:'([^']*)'|"([^"]*)"|([^\s;|&)'"]+))`,
  "g",
);
const CMD_SET = /(?:^|[\s"'(;&])set\s+"?([a-z_][a-z_0-9]*)=([^"&|\n]*)/g;
const ROUNDS = 3;
const MAX_VALUE = 300;
const MAX_LENGTH = 8000;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Variable {
  /** Matches every use of the variable, not the place that sets it. */
  use: RegExp;
  value: string;
}

function variablesOf(line: string): Variable[] {
  const variables: Variable[] = [];
  for (const match of line.matchAll(POWERSHELL_SET)) {
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (value.length === 0 || value.length > MAX_VALUE) continue;
    variables.push({ use: powershellUse(match[1] ?? match[2]!), value });
  }
  for (const match of line.matchAll(CMD_SET)) {
    const value = match[2]!.trim();
    if (value.length === 0 || value.length > MAX_VALUE) continue;
    variables.push({ use: new RegExp(String.raw`[%!]${escapeRegex(match[1]!)}[%!]`, "g"), value });
  }
  return variables;
}

/** The line with every variable it sets filled in; the same line when it sets none. */
export function expandLineVariables(line: string): string {
  const variables = variablesOf(line);
  if (variables.length === 0) return line;
  let expanded = line;
  for (let round = 0; round < ROUNDS; round += 1) {
    let next = expanded;
    for (const { use, value } of variables) next = next.replace(use, () => value);
    if (next === expanded || next.length > MAX_LENGTH) break;
    expanded = next;
  }
  return expanded;
}
