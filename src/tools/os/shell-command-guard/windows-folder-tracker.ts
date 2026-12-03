import {
  BELOW_ROOT_SECRET_PATH,
  BELOW_USERS_SECRET_PATH,
  HOME_LEAD,
  NESTED_SECRET_PATH,
  RELATIVE_SECRET_PATH,
} from "./windows-credential-paths.js";
import { program, wordsOf } from "./windows-readers.js";

/**
 * Which folder a command of a Windows line runs in, for
 * `rules-credentials-windows.ts` (ATO-2811). The rule used to keep one
 * fact, "the last `cd` went to the home folder", so a `cd` to a folder
 * above it left the key path relative and unread:
 *
 *   cd C:\Users; type alice\.ssh\id_rsa
 *   cd C:\; gc Users\alice\.ssh\id_rsa
 *   cd $d; gc alice\.ssh\id_rsa
 *
 * The tracker follows every `cd` / `Set-Location` on the line, relative
 * ones and `..` included, and says how a relative credential entry reads
 * from where it ended up:
 *  - the home folder: `.ssh\id_rsa`;
 *  - the folder that holds the home folders: `<name>\.ssh\id_rsa`;
 *  - a drive root: `Users\<name>\.ssh\id_rsa`;
 *  - a folder it cannot read (a variable, a subexpression, a glob,
 *    `cd -`): a credential entry at any depth, since the path may be a
 *    home path. Fail closed, as the rest of the rule.
 * Anywhere else a relative path is not a home path.
 *
 * Folders are kept lowercased with `/` separators; `~` stands for every
 * spelling of the home folder, so `C:\Users\x\src` and `%USERPROFILE%\src`
 * are both `~/src` and a `cd ..` from there is the home folder.
 */

export const CD: ReadonlySet<string> = new Set(["cd", "chdir", "pushd", "set-location", "sl", "push-location"]);

const HOME = "~";
/** The tool gave no working folder: nothing is known to be above it. */
const NOWHERE = "?";
/** `cd /d X`, `Set-Location -Path X`: not the folder. */
const CD_OPTION = /^(?:\/d|-[a-z]+)$/;
/** A variable, a glob, a subexpression, `cd -` / `cd +`: the folder cannot be read. */
const UNREADABLE = /[%$*?!]|^[(@]|^[-+]$/;
/** `C:\Users`, `/Users`, Git Bash `/c/Users`, WSL `/mnt/c/Users`. */
const USERS_FOLDER = /^(?:[a-z]:|\/[a-z]|\/mnt\/[a-z])?\/users$/;
/** `C:\`, `/`, Git Bash `/c`, WSL `/mnt/c`. */
const DRIVE_ROOT = /^(?:[a-z]:\/|\/[a-z]?|\/mnt\/[a-z])$/;

interface Rooted {
  root: string;
  rest: string;
}

function rooted(path: string): Rooted | null {
  const match = /^(~|\?|[a-z]:)(?=\/|$)/.exec(path);
  if (match !== null) return { root: match[1]!, rest: path.slice(match[1]!.length) };
  return path.startsWith("/") ? { root: "", rest: path } : null;
}

/** The folder `target` names from `from`; `null` when it cannot be read. */
function resolveFolder(target: string, from: string | null): string | null {
  // `\\?\C:\Users` is `C:\Users`.
  const bare = target.replace(/^[/\\]{2}[?.][/\\]+(?!unc[/\\])/, "");
  const path = bare.replace(HOME_LEAD, HOME).replace(/[/\\]+/g, "/");
  if (UNREADABLE.test(path)) return null;
  let place = rooted(path);
  if (place === null) {
    const base = from === null ? null : rooted(from);
    if (base === null) return null;
    place = { root: base.root, rest: `${base.rest}/${path}` };
  }
  const segments: string[] = [];
  for (const segment of place.rest.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.length > 0 && segments.at(-1) !== "..") segments.pop();
    // Above the home folder: `~/..` holds the home folders, `~/../..` is the drive.
    else if (place.root === HOME) segments.push("..");
  }
  // `cd C:\; cd Users\x` ends in the home folder too.
  const folder = `${place.root}/${segments.join("/")}`.replace(HOME_LEAD, HOME);
  return folder === HOME ? `${HOME}/` : folder;
}

export class WindowsFolderTracker {
  private dir: string | null;

  /** `cwd`: the tool's working folder, as the tool names it. */
  constructor(cwd: string) {
    const start = cwd.trim().toLowerCase();
    this.dir = (start.length === 0 ? null : resolveFolder(start, null)) ?? `${NOWHERE}/`;
  }

  /** Read one command: a `cd` / `Set-Location` in it moves the folder. */
  step(command: string): void {
    const words = wordsOf(command);
    const at = words.findIndex((word) => CD.has(program(word)));
    if (at === -1) return;
    const target = words.slice(at + 1).find((word) => !CD_OPTION.test(word));
    if (target !== undefined) this.dir = resolveFolder(target, this.dir);
  }

  /**
   * How a relative credential path reads from the current folder; `null`
   * when a relative path here is not a home path.
   */
  relativeSecrets(): RegExp | null {
    const dir = this.dir;
    if (dir === null) return NESTED_SECRET_PATH;
    if (dir === `${HOME}/`) return RELATIVE_SECRET_PATH;
    if (dir === `${HOME}/..` || USERS_FOLDER.test(dir)) return BELOW_USERS_SECRET_PATH;
    if (dir === `${HOME}/../..` || DRIVE_ROOT.test(dir)) return BELOW_ROOT_SECRET_PATH;
    return null;
  }
}
