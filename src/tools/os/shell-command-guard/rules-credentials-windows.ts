import type { NormalisedCommand } from "./guard-types.js";
import type { ArgScanFinding } from "./arg-scan-finding.js";
import {
  HOME_VALUE,
  SECRET_PATH,
  SECRET_PIECE,
  SHORT_NAME_PATH,
  UNRESOLVED_SECRET_PATH,
  USERS_SECRET_PATH,
} from "./windows-credential-paths.js";
import { COPIERS, copyOperands, homeFolderCopy } from "./windows-copy-operands.js";
import { CD, WindowsFolderTracker } from "./windows-folder-tracker.js";
import { collapseDotSegments } from "./windows-path-segments.js";
import { ASSIGNMENT, PIPE_READERS, READERS, program, stageReads, stageRunsCode, wordsOf } from "./windows-readers.js";
import { builtPathFinding, builtVariableFinding } from "./windows-built-paths.js";
import { decodeCharCodes } from "./powershell-char-codes.js";
import { expandLineVariables } from "./windows-line-variables.js";

/**
 * `dangerous.read_credentials` for Windows paths and readers (ATO-2728).
 * The POSIX rule (`rules-credentials.ts`) reads the line through a POSIX
 * lexer, where `\` is an escape: `type %USERPROFILE%\.ssh\id_rsa` comes
 * out as one unreadable word and the read went by unasked, bypass
 * included. This rule reads the joined line as text instead, and takes
 * `\` and `/` alike as a folder separator.
 *
 * The home folder spellings are in `windows-credential-paths.ts`; `~` and
 * `$HOME` count with `/` too, since PowerShell takes both (review round
 * 1). The credential folders are `SECRET_HOME_PATHS` plus the Windows ones
 * below (gcloud and GitHub CLI under AppData, the Credential Manager and
 * DPAPI key folders, PowerShell history, browser saved logins).
 *
 * A command counts when one of its words is a reader: the POSIX readers
 * Git Bash brings, cmd's `type`, `more`, `copy`, `xcopy`, `robocopy`,
 * `findstr`, `certutil`, PowerShell's `Get-Content` / `gc`, `Copy-Item`,
 * `Compress-Archive`, `Select-String`, `[IO.File]::Read*`, or a `cd` /
 * `Set-Location` into the folder. A `cd /d %USERPROFILE%` (or a tool
 * working folder that is the home folder) makes `.ssh\id_rsa` after it a
 * home path, and a `cd` to a folder above the home folder or to one the
 * guard cannot read makes a longer relative path one
 * (`windows-folder-tracker.ts`, ATO-2811); so does the home folder as a
 * value of its own next to a credential entry (`Join-Path $env:USERPROFILE
 * .ssh\id_rsa`). cmd's `^`
 * escape is dropped before reading. A copy whose only credential path is
 * the destination is a write, not a read. `cmdkey /list`, `vaultcmd
 * /listcreds`, `Get-StoredCredential`, the `PasswordVault` class and a
 * `reg save|export` of the SAM / SECURITY hive name saved credentials
 * themselves. Public material stays out, as on POSIX: `*.pub`,
 * `known_hosts`, `authorized_keys`; `.ssh/config` is the low 0.6.
 *
 * Fail closed (review round 2). Spelling out every form one at a time
 * kept missing one, so a credential path the guard cannot follow asks:
 * - behind a folder it cannot resolve (`UNRESOLVED_SECRET_PATH`: an
 *   unknown variable, a subexpression, `..`, a `+` concatenation) or an
 *   8.3 short name below the home folder, with a reader;
 * - anywhere on a line with a PowerShell block or subexpression (`{`,
 *   `}`, `$(`, `@(`): `& {gc ~/.ssh/id_rsa}`, `foreach`, `.Invoke()`;
 * - in a pipeline stage followed by a reader (`gci ~/.ssh/id_rsa | gc`,
 *   `ls ~/.ssh | xargs cat`), since the path and the reader are then
 *   different commands.
 * A copy or archive of the whole home folder (`robocopy %USERPROFILE%
 * D:\x /E`, `Compress-Archive -Path $HOME`) takes the credential folders
 * with it and asks too, and a provider variable (`${C:\Users\x\.ssh\id_rsa}`)
 * is a read on its own. Each is a `dangerous.read_credentials` finding,
 * so the reason says what the command reads.
 *
 * Review round 3, still failing closed:
 * - PowerShell's backtick escape is dropped like cmd's `^` (`.s`sh`);
 * - quoted strings joined with `+` are read as one (`'~/.s'+'sh/id_rsa'`),
 *   and a statement that builds a string (`+` next to a quote, `-f`,
 *   `-replace`, `-join`, `[char]`) next to a home folder spelling asks when
 *   the line reads anything: the guard cannot tell what the string becomes;
 * - `\Users\<name>\<entry>` counts after any prefix (`%SystemDrive%`, `..`);
 * - .NET and object reads count as readers with no reader word
 *   (`StreamReader`, `FileStream`, `.OpenText()`, `.OpenRead()`, `New-Object`);
 * - a credential path stored in a variable (`$p='~/.ssh/id_rsa'`, `set
 *   K=%USERPROFILE%\.ssh\id_rsa`) asks when the line reads anything.
 *
 * ATO-2809, the forms left after that: more ways to build a string and a
 * credential name piece with no home folder (`windows-built-paths.ts`),
 * text spelled as character codes (`powershell-char-codes.ts`), variables
 * set on the line (`windows-line-variables.ts`), and a credential path in
 * inline code after a `;` (`python -c "import os;open(...)"`).
 */

const SECRET_CONFIDENCE = 0.9;
const LOW_CONFIDENCE = 0.6;

/** A PowerShell block or subexpression: the guard cannot tell what runs inside. */
const STRUCTURE = /[{}]|[$@]\(/;
const SAVED_CREDENTIALS: readonly RegExp[] = [
  /(?:^|[\s;&|(])cmdkey(?:\.exe)?\s+[/-]list\b/,
  /(?:^|[\s;&|(])vaultcmd(?:\.exe)?\s+[/-]list(?:creds|properties)?\b/,
  /\bget-storedcredential\b/,
  /\bwindows\.security\.credentials\.passwordvault\b/,
  /(?:^|[\s;&|(])reg(?:\.exe)?\s+(?:save|export)\s+(?:hklm|hkey_local_machine)[/\\]+(?:sam|security)\b/,
];

const nonEmpty = (parts: readonly string[]): string[] =>
  parts.map((part) => part.trim()).filter((part) => part.length > 0);

/** The joined line split into statements, each split into its pipeline stages. */
function statementsOf(line: string): string[][] {
  return nonEmpty(line.split(/&&|\|\||[;&\n]/)).map((statement) => nonEmpty(statement.split("|")));
}

interface SecretHit {
  entry: string;
  rest: string;
  /** The path as written on the line. */
  text: string;
  /** The path is the target of a `<` redirect. */
  redirected: boolean;
}

function hitsOf(command: string, pattern: RegExp): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const match of command.matchAll(pattern)) {
    const groups = match.slice(1);
    const rest = (groups.pop() ?? "").replace(/[/\\]+/g, "/");
    let entry = groups[0];
    if (pattern === SECRET_PATH) {
      if (groups[1] !== undefined) entry = `appdata/roaming/${groups[1]}`;
      if (groups[2] !== undefined) entry = `appdata/local/${groups[2]}`;
    }
    const text = match[0]!.replace(/^[\s"'=(,@:<]/, "");
    const before = command.slice(0, match.index! + match[0]!.length - text.length);
    hits.push({
      entry: (entry ?? "").replace(/[/\\]+/g, "/"),
      rest,
      text,
      redirected: /(?:^|[^<])<\s*["']?$/.test(before),
    });
  }
  return hits;
}

/** `gc (Join-Path $env:USERPROFILE '.ssh\id_rsa')`: home and entry as separate values. */
function pieceHits(command: string, words: readonly string[]): SecretHit[] {
  if (!HOME_VALUE.test(command)) return [];
  const hits: SecretHit[] = [];
  for (const word of words) {
    const match = SECRET_PIECE.exec(word.replace(/[),]+$/, ""));
    if (match === null) continue;
    const entry = match[1]!.replace(/[/\\]+/g, "/");
    hits.push({ entry, rest: match[2]!.replace(/[/\\]+/g, "/"), text: word, redirected: false });
  }
  return hits;
}

/**
 * `relative`: how a relative credential path reads from the command's
 * folder, if it is a home path there. Paths are read as written and with
 * dot segments collapsed (`alice\..\alice\.ssh`, `windows-path-segments.ts`).
 */
function secretHits(command: string, words: readonly string[], relative: RegExp | null): SecretHit[] {
  const patterns = [SECRET_PATH, UNRESOLVED_SECRET_PATH, USERS_SECRET_PATH, SHORT_NAME_PATH];
  if (relative !== null) patterns.push(relative);
  const collapsed = collapseDotSegments(command);
  const texts = collapsed === command ? [command] : [command, collapsed];
  const hits = texts.flatMap((text) => patterns.flatMap((pattern) => hitsOf(text, pattern)));
  return [...hits, ...pieceHits(command, words)];
}

function hitFinding(hit: SecretHit, verb: string): ArgScanFinding | null {
  if (hit.entry === ".ssh" && /^\/(?:known_hosts\S*|authorized_keys\S*|\S*\.pub)$/.test(hit.rest)) {
    return null;
  }
  const confidence = hit.entry === ".ssh" && hit.rest === "/config" ? LOW_CONFIDENCE : SECRET_CONFIDENCE;
  return { id: "dangerous.read_credentials", reason: `${verb} (${hit.text})`, confidence };
}

/**
 * Only the destination of a copy names the credential folder: a write,
 * not a read. A hit is matched by its text anywhere in the word, since a
 * fail-closed hit starts inside it (`%\.ssh\id_rsa` in
 * `%USERPROFILE%\.ssh\id_rsa`), and in the word dot-collapsed as well,
 * since `secretHits` reads the line that way too (`~\.ssh\id_rsa`).
 */
function onlyDestination(words: readonly string[], hits: readonly SecretHit[]): boolean {
  const at = words.findIndex((word) => COPIERS.has(program(word)) || program(word) === "robocopy");
  if (at === -1) return false;
  const { destination, sources } = copyOperands(words, at, program(words[at]!) === "robocopy");
  if (destination === undefined) return false;
  const holds = (word: string, hit: SecretHit): boolean =>
    word.includes(hit.text) || collapseDotSegments(word).includes(hit.text);
  return (
    hits.every((hit) => holds(destination, hit)) && !sources.some((word) => hits.some((hit) => holds(word, hit)))
  );
}

/** The strongest finding among `hits`, whatever reads them. */
function anyHit(hits: readonly SecretHit[], verb: string): ArgScanFinding | null {
  let best: ArgScanFinding | null = null;
  for (const hit of hits) best = stronger(best, hitFinding(hit, verb));
  return best;
}

function stronger(best: ArgScanFinding | null, hit: ArgScanFinding | null): ArgScanFinding | null {
  if (hit === null) return best;
  return best === null || hit.confidence > best.confidence ? hit : best;
}

function lineReads(statements: readonly (readonly string[])[]): boolean {
  return statements.flat().some((stage) => {
    const words = wordsOf(stage);
    return stageReads(stage, words, words.map(program));
  });
}

function commandFinding(command: string, relative: RegExp | null): ArgScanFinding | null {
  for (const pattern of SAVED_CREDENTIALS) {
    if (pattern.test(command)) {
      return {
        id: "dangerous.read_credentials",
        reason: "lists or exports saved Windows credentials",
        confidence: SECRET_CONFIDENCE,
      };
    }
  }
  const words = wordsOf(command);
  const programs = words.map(program);
  const home = homeFolderCopy(words, programs);
  if (home !== undefined) {
    return {
      id: "dangerous.read_credentials",
      reason: `copies the whole home folder, credential folders included (${home})`,
      confidence: SECRET_CONFIDENCE,
    };
  }
  const hits = secretHits(command, words, relative);
  if (hits.length === 0) return null;
  if (programs.some((name) => CD.has(name))) {
    let best: ArgScanFinding | null = null;
    for (const hit of hits) best = stronger(best, hitFinding(hit, "enters a credential folder"));
    if (best !== null) return { ...best, confidence: SECRET_CONFIDENCE };
  }
  const reads = stageReads(command, words, programs);
  // Without a reader only a `<` redirect of the path itself reads it.
  const read = reads ? (onlyDestination(words, hits) ? [] : hits) : hits.filter((hit) => hit.redirected);
  return anyHit(read, "reads a credential file");
}

/** A pipeline stage that reads what the stage before it hands on. */
const readsInput = (stage: string): boolean =>
  wordsOf(stage).some((word) => READERS.has(program(word)) || PIPE_READERS.has(program(word)));

/** A credential path in `command`, whether or not it has a reader. */
function failClosedFinding(command: string, relative: RegExp | null, verb: string): ArgScanFinding | null {
  return anyHit(secretHits(command, wordsOf(command), relative), verb);
}

/**
 * `cwd`: the tool's working folder; relative entries are read from it and
 * from every `cd` after it (ATO-2811). ATO-2809: read decoded, as written
 * (decoding erases the `[char]` a built path shows) and with the line's
 * variables filled in.
 */
export function matchWindowsCredentialRead(input: NormalisedCommand, cwd = ""): ArgScanFinding | null {
  // cmd drops `^` and PowerShell drops a backtick before the program sees
  // its arguments: `.s^sh` and `.s`sh` are `.ssh`. Quoted strings joined
  // by `+` are one string: `'~/.s'+'sh/id_rsa'` is `'~/.ssh/id_rsa'`.
  const unescaped = input.joinedLower.replace(/[\^`]/g, "");
  const joinQuoted = (text: string): string => text.replace(/['"]\s*\+\s*['"]/g, "");
  const line = joinQuoted(decodeCharCodes(unescaped));
  const raw = joinQuoted(unescaped);
  const filled = expandLineVariables(line);
  const best = stronger(lineFinding(line, cwd), raw === line ? null : lineFinding(raw, cwd));
  return stronger(best, filled === line ? null : lineFinding(filled, cwd));
}

/** One reading of the line; the folder is followed afresh from `cwd` each time. */
function lineFinding(line: string, cwd: string): ArgScanFinding | null {
  const folder = new WindowsFolderTracker(cwd);
  // A braced variable (`${HOME}`) is a path root, read by the patterns, not a block.
  const structured = STRUCTURE.test(line.replace(/\$\{[^{}\s]*\}/g, ""));
  const statements = statementsOf(line);
  const reads = lineReads(statements);
  let best = builtVariableFinding(statements.map((stages) => stages.join("|")), reads);
  // Inline code holds `;` and `|` of its own, so every piece of the line may be code.
  const code = statements.flat().some(stageRunsCode);
  for (const stages of statements) {
    best = stronger(best, builtPathFinding(stages.join("|"), reads));
    for (const [index, stage] of stages.entries()) {
      const relative = folder.relativeSecrets();
      best = stronger(best, commandFinding(stage, relative));
      if (reads && ASSIGNMENT.test(stage)) {
        best = stronger(best, failClosedFinding(stage, relative, "reads a credential path stored in a variable"));
      }
      if (structured) best = stronger(best, failClosedFinding(stage, relative, "reads a credential file in a block"));
      if (code) best = stronger(best, failClosedFinding(stage, relative, "reads a credential file in inline code"));
      if (stages.slice(index + 1).some(readsInput)) {
        best = stronger(best, failClosedFinding(stage, relative, "pipes a credential path into a reader"));
      }
      folder.step(stage);
    }
  }
  return best;
}
