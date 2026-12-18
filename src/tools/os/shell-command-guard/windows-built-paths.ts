import { SECRET_HOME_PATHS } from "../../../sandbox/os-sandbox.js";
import type { ArgScanFinding } from "./arg-scan-finding.js";
import { HOME_MENTION } from "./windows-credential-paths.js";
import { READERS, STRING_BUILD } from "./windows-readers.js";
import { powershellAssignmentsAnywhere, powershellUse } from "./powershell-variable-names.js";

/**
 * A path put together from strings on a line that reads something
 * (ATO-2728 review round 3, ATO-2809). The guard cannot tell what the
 * string becomes, so it asks, as a credential read, when the statement
 * that builds it also
 * - names the home folder in any spelling (`HOME_MENTION`), or
 * - names a piece of a credential entry: a dot folder or file of
 *   `SECRET_HOME_PATHS` (`.ssh`, `.aws`, `.netrc`), the same name bare as
 *   a whole quoted string (`'ssh'`, also `'gcloud'`, `'keychains'`), or a
 *   private key file name (`id_rsa`, `id_ed25519`).
 * For the piece check a path joiner counts as a build too (`Join-Path`,
 * `[IO.Path]::Combine`): `Join-Path 'C:\Users\x' '.ssh\id_rsa'`. It does
 * not for the home check, or every `Join-Path $HOME notes.txt` would ask.
 *
 * Kept narrow on purpose: `ssh` as a program word, inside a longer string
 * (`'ssh ' + $host`) or as a plain folder (`docs/aws/setup.md`) is no piece, `credentials` alone is too
 * common a word to be one, and `.ssh` next to public files only
 * (`*.pub`, `known_hosts`, `authorized_keys`) is not a finding.
 * Every pattern reads lowercased text.
 *
 * The build and the read may be two statements (ATO-2809 review):
 * `$p='{0}{1}' -f '.s','sh'; gc "$HOME\$p\id_rsa"`. When a statement
 * stores a built string in a variable that a later statement uses, the
 * home and piece checks read the whole line (`builtVariableFinding`). An
 * append of a string (`$p='.s'; $p+='sh'`) is a build too, and so is an
 * assignment inside a block (`if(1){$p=...}`; review round 2).
 */

const SECRET_CONFIDENCE = 0.9;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `Join-Path`, `[IO.Path]::Combine`, `Join-String`: parts handed over as separate values. */
const PATH_JOIN = /\bjoin-path\b|\bpath\]::combine\b|\bjoin-string\b/;
/** `.ssh` -> `ssh`: the one-part dot entries of `SECRET_HOME_PATHS`. */
const DOT_NAMES = SECRET_HOME_PATHS.map((entry) => entry.toLowerCase())
  .filter((entry) => entry.startsWith(".") && !entry.includes("/"))
  .map((entry) => entry.slice(1));
const names = (list: readonly string[]): string => list.map(escapeRegex).join("|");
const dotted = (list: readonly string[]): RegExp =>
  new RegExp(String.raw`(?:^|[\s"'/\\(,=])\.(?:${names(list)})(?=$|[/\\'"\s),;])`);
/**
 * A string method on the pipeline item handed straight to a reader as its
 * path (ATO-3934): `'~/.sXh/id_rsa' | % { gc $_.Replace('X','s') }`.
 * `STRING_BUILD` leaves a method on `$_` alone, since after a reader it
 * changes content that was read (`gc a.txt | % { $_.Replace('a','b') }`);
 * as the reader's own argument (options such as `-Path` may come first)
 * it builds the path the reader opens.
 */
const READER_ITEM_BUILD = new RegExp(
  String.raw`(?:^|[\s({;|&])(?:${names([...READERS])})(?:\s+-[a-z]+)*\s+\(?\$(?:_|psitem)\.(?:insert|substring|replace|remove|trim(?:start|end)?)\s*\(`,
);

/** The bare name as a whole quoted string: `'{0}ssh' -f '.'` has no dot folder to see. */
const bare = (list: readonly string[]): RegExp => new RegExp(String.raw`['"](?:${names(list)})['"]`);

const OTHER_NAMES = DOT_NAMES.filter((name) => name !== "ssh");
const SSH_PIECE = new RegExp(`${dotted(["ssh"]).source}|${bare(["ssh"]).source}`);
const OTHER_PIECE = new RegExp(
  `${dotted(OTHER_NAMES).source}|${bare([...OTHER_NAMES, "gcloud", "keychains"]).source}`,
);
const PRIVATE_KEY_NAME = /(?:^|[^a-z0-9_])id_(?:rsa|dsa|ecdsa|ed25519)(?![a-z0-9_]|\.pub)/;
const PUBLIC_SSH = /known_hosts|authorized_keys|\.pub\b/;

/** Whether `text` names a piece of a credential entry. */
export function namesSecretPiece(text: string): boolean {
  if (PRIVATE_KEY_NAME.test(text) || OTHER_PIECE.test(text)) return true;
  return SSH_PIECE.test(text) && !PUBLIC_SSH.test(text);
}

/** `statement`: one statement of the line, lowercased; `reads`: the line reads something. */
export function builtPathFinding(statement: string, reads: boolean): ArgScanFinding | null {
  if (!reads) return null;
  const builds = STRING_BUILD.test(statement) || READER_ITEM_BUILD.test(statement);
  if (builds && HOME_MENTION.test(statement)) {
    return {
      id: "dangerous.read_credentials",
      reason: "reads a path built from strings next to the home folder; it may be a credential file",
      confidence: SECRET_CONFIDENCE,
    };
  }
  if ((builds || PATH_JOIN.test(statement)) && namesSecretPiece(statement)) {
    return {
      id: "dangerous.read_credentials",
      reason: "reads a path built from strings that names a credential entry; it may be a credential file",
      confidence: SECRET_CONFIDENCE,
    };
  }
  return null;
}

/**
 * `statements`: the line's statements, lowercased; `reads`: the line reads
 * something. A built string stored in a variable the line uses later asks
 * when the line, not only the statement, names the home folder or a piece.
 */
export function builtVariableFinding(statements: readonly string[], reads: boolean): ArgScanFinding | null {
  if (!reads) return null;
  const line = statements.join(";");
  for (const [index, statement] of statements.entries()) {
    const later = statements.slice(index + 1).join(";");
    const built = powershellAssignmentsAnywhere(statement).some(
      (assignment) =>
        STRING_BUILD.test(assignment.appends ? `+${assignment.value}` : assignment.value) &&
        powershellUse(assignment.name).test(later),
    );
    if (!built) continue;
    if (HOME_MENTION.test(line) || namesSecretPiece(line)) {
      return {
        id: "dangerous.read_credentials",
        reason: "reads a path built from strings in a variable the line uses; it may be a credential file",
        confidence: SECRET_CONFIDENCE,
      };
    }
  }
  return null;
}
