import { basenameCommand } from "./normalise.js";
import type { ShellWord } from "./shell-line-lexer.js";

/**
 * Windows words that run the command after them, so the command the
 * guard must read is not the first word of the line (review round 1 of
 * ATO-3449, which applies to every Windows rule here):
 *
 *  - cmd.exe `call x …` and `if [/i] [not] exist|errorlevel|defined <v> x …`
 *    or `if [/i] [not] a==b x …` / `a equ b x …`;
 *  - cmd.exe `start [/wait] [/b] [/d dir] … ["title"] x …`;
 *  - PowerShell `Start-Process` / `saps` / `start x -ArgumentList '…'`,
 *    whose arguments for `x` travel in one string or a comma list.
 *
 * cmd.exe reads the first quoted word after `start` as a window title.
 * The lexer drops the quotes, so a one-word title (`start "t" regedit`)
 * cannot be told from a program: both readings are returned, the second
 * as an alternate the caller checks for service and config writes.
 * `cmd /c …`, `powershell -c …` and PowerShell's `& x` are read
 * elsewhere (a nested line, and a separator in the lexer).
 */
export interface UnwrappedCommand {
  /** The command that runs, its program first. */
  words: ShellWord[];
  /** Other readings of the same line (an ambiguous `start` title). */
  alternates: ShellWord[][];
}

const IF_TESTS: ReadonlySet<string> = new Set(["exist", "errorlevel", "defined", "cmdextversion"]);
const IF_COMPARE: ReadonlySet<string> = new Set(["==", "equ", "neq", "lss", "leq", "gtr", "geq"]);
const START_VALUE_SWITCHES = /^\/(?:d|node|affinity|machine)$/i;

/** PowerShell `Start-Process` parameters that take a value, by full name. */
const PS_VALUE_PARAMS = [
  "filepath",
  "argumentlist",
  "args",
  "verb",
  "windowstyle",
  "workingdirectory",
  "redirectstandardoutput",
  "redirectstandarderror",
  "redirectstandardinput",
  "credential",
];

function nameOf(word: ShellWord | undefined): string {
  return word === undefined ? "" : basenameCommand(word.text).toLowerCase().replace(/\.exe$/, "");
}

/** `if` and its test, past which the command runs. */
function afterIf(words: readonly ShellWord[]): number {
  let at = 1;
  if (words[at]?.text.toLowerCase() === "/i") at += 1;
  if (words[at]?.text.toLowerCase() === "not") at += 1;
  const test = words[at]?.text.toLowerCase() ?? "";
  if (IF_TESTS.has(test)) return at + 2;
  if (IF_COMPARE.has(words[at + 1]?.text.toLowerCase() ?? "")) return at + 3;
  return at + 1;
}

/** cmd.exe `start`: its switches, then a title when the word is plainly one. */
function cmdStart(words: readonly ShellWord[]): UnwrappedCommand {
  let at = 1;
  while (at < words.length && words[at]!.text.startsWith("/")) {
    at += START_VALUE_SWITCHES.test(words[at]!.text) ? 2 : 1;
  }
  const first = words[at];
  if (first !== undefined && (first.text === "" || /\s/.test(first.text))) {
    return { words: words.slice(at + 1), alternates: [] };
  }
  const titled = words.slice(at + 1);
  return { words: words.slice(at), alternates: titled.length > 0 ? [titled] : [] };
}

/** One argument string or comma list as the words the program receives. */
function splitArgumentList(word: ShellWord): ShellWord[] {
  return word.text
    .split(/[\s,]+/)
    .map((text) => text.replace(/^['"]+|['"]+$/g, ""))
    .filter((text) => text.length > 0)
    .map((text) => ({ text, dynamic: word.dynamic }));
}

/** PowerShell `Start-Process`: the program and the arguments it is handed. */
function psStart(words: readonly ShellWord[]): ShellWord[] {
  let file: ShellWord | undefined;
  const args: ShellWord[] = [];
  const positional: ShellWord[] = [];
  for (let at = 1; at < words.length; at++) {
    const text = words[at]!.text;
    if (/^-[A-Za-z]/.test(text)) {
      const flag = text.slice(1).toLowerCase().replace(/:.*$/, "");
      const param = PS_VALUE_PARAMS.find((name) => name.startsWith(flag));
      if (param === undefined) continue;
      const value = words[(at += 1)];
      if (value === undefined) break;
      if (param === "filepath") file = value;
      else if (param === "argumentlist" || param === "args") args.push(...splitArgumentList(value));
      continue;
    }
    positional.push(words[at]!);
  }
  const program = file ?? positional.shift();
  if (program === undefined) return [];
  for (const word of positional) args.push(...splitArgumentList(word));
  return [program, ...args];
}

/** The command a Windows wrapper runs; the words as they are when there is none. */
export function unwrapWindowsCommand(words: readonly ShellWord[]): UnwrappedCommand {
  let current: ShellWord[] = [...words];
  const alternates: ShellWord[][] = [];
  for (let guard = 0; guard < 8; guard++) {
    const name = nameOf(current[0]);
    if (name === "call") current = current.slice(1);
    else if (name === "if") current = current.slice(afterIf(current));
    else if (name === "start-process" || name === "saps") current = psStart(current);
    else if (name === "start") {
      const cmd = cmdStart(current);
      alternates.push(...cmd.alternates, psStart(current));
      current = cmd.words;
    } else break;
  }
  return {
    words: current,
    alternates: alternates
      .filter((alternate) => alternate.length > 0)
      .map((alternate) => unwrapWindowsCommand(alternate).words),
  };
}
