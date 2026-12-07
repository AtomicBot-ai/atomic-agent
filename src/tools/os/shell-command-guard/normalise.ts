import type { GuardInput, NormalisedCommand } from "./guard-types.js";

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[a-zA-Z]/g;
const NULL_BYTES = /\x00/g;
const CONTROL_CHARS = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** `NAME=value`: a shell assignment, not a program path. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * The program part of a command word: `/usr/bin/git` reads as `git`.
 * An assignment word (`K=~/.ssh;`) is kept whole: cutting it at its
 * last `/` would turn it into `.ssh;` and hide the assignment from the
 * rules that track variables set on the line.
 */
export function basenameCommand(cmd: string): string {
  if (ASSIGNMENT_WORD.test(cmd)) return cmd;
  const normalised = cmd.replace(/\\/g, "/");
  const idx = normalised.lastIndexOf("/");
  return idx === -1 ? normalised : normalised.slice(idx + 1);
}

/**
 * A first word that is code, not a program path: PowerShell's
 * `[IO.StreamReader]::new('C:\Users\x\.ssh\id_rsa')` or `$p='~/.ssh/id_rsa';`.
 * Cutting it at its last `\` or `/` would drop the path the rules read
 * (review round 3 of ATO-2728), so it is kept whole.
 */
const CODE_WORD = /[()[\]{}]|^\$[A-Za-z_][A-Za-z0-9_:]*=/;

/**
 * cmd's `cd..`, `cd..\..`, `cd\`, `cd/d X` (ATO-2811 review, round 2): the
 * target or switch is glued to the command, so cutting the word at its
 * last `\` or `/` would leave `..`, `d` or nothing and lose the `cd`. Kept
 * whole for the folder tracker. `pushd..` too, failing closed.
 */
const GLUED_CD_WORD = /^(?:cd|chdir|pushd)(?:\.|[\\/])/i;

export function normaliseCommand(input: GuardInput): NormalisedCommand {
  const keepWhole = CODE_WORD.test(input.cmd) || GLUED_CD_WORD.test(input.cmd);
  const program = keepWhole ? input.cmd : basenameCommand(input.cmd);
  const cmdOriginal = normaliseField(program);
  const args = input.rawArgs.map(normaliseField);
  const joined = normaliseWhitespace(`${cmdOriginal} ${args.join(" ")}`.trim());
  return {
    cmd: cmdOriginal.toLowerCase(),
    cmdOriginal,
    args,
    joined,
    joinedLower: joined.toLowerCase(),
  };
}

function normaliseField(value: string): string {
  return value
    .normalize("NFKC")
    .replace(ANSI_ESCAPE, "")
    .replace(NULL_BYTES, "")
    .replace(CONTROL_CHARS, " ");
}

function normaliseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
