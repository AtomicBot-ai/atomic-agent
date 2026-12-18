import { basenameCommand } from "./normalise.js";
import { liftSubstitutions } from "./command-substitution.js";
import { lexShellLine } from "./shell-line-lexer.js";

/**
 * Split the guard's joined command line into simple commands, each a
 * list of words. `&&`, `||`, `;`, `|`, `&`, newlines and parentheses
 * (subshells, process substitution) end a command; redirects and the
 * word they apply to are dropped. Quotes come off, so `git push
 * "--force"` reads the same as the bare flag.
 *
 * The shell lexer does the work when it can read the line. When it
 * cannot (command substitution, backticks, an unbalanced quote) a plain
 * split on the same operators is used instead, so a rule still sees
 * every word: the guard must not go quiet because a line is hard to
 * parse.
 *
 * Case is kept: `git branch -D` and `-d` differ.
 */
export function splitCommandSegments(line: string): string[][] {
  // `$(…)` and backticks come out first: the line around them is read
  // with a placeholder word in their place, and each inner command line
  // adds its own segments after it (ATO-1263).
  const lifted = liftSubstitutions(line);
  if (lifted !== null && lifted.inner.length > 0) {
    return [
      ...splitCommandSegments(lifted.outer),
      ...lifted.inner.flatMap((inner) => splitCommandSegments(inner)),
    ];
  }
  const tokens = lexShellLine(lifted?.outer ?? line, "posix");
  if (tokens === null) return fallbackSegments(line);
  const segments: string[][] = [];
  let current: string[] = [];
  let skipNextWord = false;
  const flush = (): void => {
    if (current.length > 0) segments.push(current);
    current = [];
  };
  for (const token of tokens) {
    if (token.kind === "word") {
      if (skipNextWord) {
        skipNextWord = false;
        continue;
      }
      current.push(token.text);
      continue;
    }
    if (token.kind === "redirect") {
      skipNextWord = true;
      continue;
    }
    // separator, open, close
    skipNextWord = false;
    flush();
  }
  flush();
  return segments;
}

const FALLBACK_SEPARATORS = /&&|\|\||[;|&\n()`]|\$\(/;

function fallbackSegments(line: string): string[][] {
  return line
    .split(FALLBACK_SEPARATORS)
    .map((segment) =>
      segment
        .split(/\s+/)
        .map(stripQuotes)
        .filter((word) => word.length > 0),
    )
    .filter((words) => words.length > 0);
}

function stripQuotes(word: string): string {
  return word.replace(/^["']+|["']+$/g, "");
}

/**
 * Lowercased program name of a word as the OS would resolve it:
 * directory and a Windows `.exe` suffix dropped, so `/usr/bin/git` and
 * `git.exe` both read as `git`.
 */
export function programName(word: string): string {
  return basenameCommand(word).toLowerCase().replace(/\.exe$/, "");
}

/**
 * For every occurrence of `program` in every segment, the words after
 * it. Wrappers in front (`sudo`, `env X=1`, `xargs`, `time`) are
 * covered because the program is looked for anywhere in the segment,
 * the way the older whole-line patterns matched it.
 */
export function invocationsOf(
  segments: readonly (readonly string[])[],
  program: string,
): (readonly string[])[] {
  const found: (readonly string[])[] = [];
  for (const words of segments) {
    words.forEach((word, index) => {
      if (programName(word) === program) found.push(words.slice(index + 1));
    });
  }
  return found;
}

/**
 * Letters of a bundled short-option word (`-fu` → `f`, `u`), stopping
 * at the first letter in `valueLetters`: everything after it is that
 * option's value (`git clean -fe pattern` vs `-efoo`). `null` for a
 * word that is not a short-option bundle (`--long`, `-`, `+ref`, `.`).
 */
export function shortOptionLetters(
  word: string,
  valueLetters = "",
): string[] | null {
  if (!/^-[A-Za-z0-9]/.test(word) || word.startsWith("--")) return null;
  const letters: string[] = [];
  for (const letter of word.slice(1)) {
    letters.push(letter);
    if (valueLetters.includes(letter)) break;
  }
  return letters;
}

/**
 * How many of the following words a `+`/`-` option bundle takes as the
 * values of its `-o` / `-O` letters. The shells disagree:
 *
 *  - zsh reads the rest of the word as the value (`-opipefail`, `-eo
 *    pipefail`), so only an `o` that ends the word takes the next word.
 *  - bash, dash, ksh and sh take the NEXT word for every `o` / `O` in the
 *    bundle and keep reading its letters (bash `parse_shell_options`:
 *    `case 'o': o_option = argv[next_arg]; next_arg++`), so `-oe pipefail`
 *    and `-oc pipefail` are `-o pipefail` plus `-e` / `-c`.
 *
 * A program we do not know is read the bash way, which is how the guard
 * read every shell before ATO-3978.
 */
function optionValueWords(word: string, program: string): number {
  const letters = [...word.slice(1)];
  if (program === "zsh") {
    const at = letters.findIndex((letter) => letter === "o" || letter === "O");
    return at === letters.length - 1 ? 1 : 0;
  }
  return letters.filter((letter) => letter === "o" || letter === "O").length;
}

/**
 * Whether `word` names the long option `name`, either exactly, as
 * `name=value`, or as an abbreviation of at least `minLength`
 * characters: git and GNU getopt both accept an unambiguous prefix
 * (`git reset --har`, `chmod --rec`).
 */
export function isLongOption(
  word: string,
  name: string,
  minLength = name.length,
): boolean {
  if (word === name || word.startsWith(`${name}=`)) return true;
  return word.length >= minLength && name.startsWith(word);
}

/**
 * Shells whose `-c` runs the next word as a command line. The guard's
 * browser-bypass layer and saved deny rules both look inside them.
 */
export const NESTED_SHELL_PROGRAMS: readonly string[] = [
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
];

/**
 * Commands that run the command after them, and the flags of each that
 * take the next word as their value (`sudo -u root`, `nice -n 5`).
 */
export const PREFIX_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  sudo: ["-u", "-g", "-h", "-p", "-c", "-r", "-t", "-C", "-D", "-U"],
  doas: ["-u", "-C"],
  env: ["-u", "-C", "-P", "--unset", "--chdir"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nohup: [],
  nice: ["-n", "--adjustment"],
  time: ["-f", "-o", "--format", "--output"],
  caffeinate: ["-t", "-w"],
  arch: [],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  gtimeout: ["-s", "-k", "--signal", "--kill-after"],
  stdbuf: ["-i", "-o", "-e"],
  unbuffer: [],
  noglob: [],
  xargs: ["-I", "-i", "-n", "-L", "-l", "-P", "-d", "-E", "-e", "-s", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--replace"],
  watch: ["-n", "-d", "--interval"],
};

export interface NestedShellOptions {
  /** `-c` (alone or bundled, `-lc`, `-ec`) or `--command` was given. */
  runsCommand: boolean;
  /**
   * The command lines it runs: the first word after the options (or the
   * value of `--command=…`), and for fish an `-C` / `--init-command`.
   */
  scripts: string[];
  /** No `-c` and no script file: the shell reads its commands from stdin. */
  readsStdin: boolean;
}

/**
 * Read the options of a nested shell, `args` being the words after the
 * program (`bash -lc 'cd x && rm y'` → `-lc`, `cd x && rm y`). Only the
 * options before the first operand count: `bash run.sh -c` passes `-c`
 * to the script. `+x` / `+o pipefail` are options too.
 */
export function scanNestedShellOptions(
  args: readonly string[],
  program = "",
): NestedShellOptions {
  let runsCommand = false;
  let explicitStdin = false;
  const scripts: string[] = [];
  let inline = false;
  let i = 0;
  for (; i < args.length; i += 1) {
    const word = args[i] ?? "";
    if (word === "--") {
      i += 1;
      break;
    }
    if (word === "-") {
      explicitStdin = true;
      i += 1;
      break;
    }
    if (word.startsWith("+")) {
      if (!/^\+[A-Za-z]+$/.test(word)) break;
      // `+o pipefail`: the value is the next word; zsh `+opipefail` carries it.
      i += optionValueWords(word, program);
      continue;
    }
    if (!word.startsWith("-")) break;
    if (isLongOption(word, "--command")) {
      runsCommand = true;
      if (word.startsWith("--command=")) {
        scripts.push(word.slice("--command=".length));
        inline = true;
      }
      continue;
    }
    if (program === "fish" && isLongOption(word, "--init-command")) {
      if (word.startsWith("--init-command=")) scripts.push(word.slice("--init-command=".length));
      else if (args[i + 1] !== undefined) scripts.push(args[(i += 1)]!);
      continue;
    }
    if (word === "--rcfile" || word === "--init-file") {
      i += 1;
      continue;
    }
    if (word.startsWith("--")) continue;
    // zsh and fish stop at the value letter (its value may follow in the
    // same word); the other shells read every letter of the bundle.
    const valueLetters = program === "fish" ? "oOC" : program === "zsh" ? "oO" : "";
    const letters = shortOptionLetters(word, valueLetters);
    if (letters === null) continue;
    if (letters.includes("c")) runsCommand = true;
    if (letters.includes("s")) explicitStdin = true;
    const last = letters.at(-1);
    const attached = word.slice(letters.length + 1);
    if (program === "fish" && last === "C") {
      if (attached.length > 0) scripts.push(attached);
      else if (args[i + 1] !== undefined) scripts.push(args[(i += 1)]!);
      continue;
    }
    if (program === "fish") {
      if ((last === "o" || last === "O") && attached.length === 0) i += 1;
      continue;
    }
    // `-o pipefail`: the value is the next word. zsh `-opipefail` carries it
    // in the same word, so the next word is still an option (`-c`); bash
    // `-oe pipefail` takes the next word and still reads `-e`.
    i += optionValueWords(word, program);
  }
  if (runsCommand && !inline && args[i] !== undefined) scripts.push(args[i]!);
  const readsStdin = !runsCommand && (explicitStdin || args[i] === undefined);
  return { runsCommand, scripts, readsStdin };
}
