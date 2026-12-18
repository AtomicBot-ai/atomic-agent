import {
  BELOW_ROOT_SECRET_PATH,
  BELOW_USERS_SECRET_PATH,
  HOME_LEAD,
  NESTED_SECRET_PATH,
  RELATIVE_SECRET_PATH,
} from "./windows-credential-paths.js";
import { collapseSegments } from "./windows-path-segments.js";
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
 *
 * Review of ATO-2811 (#2177), following what cmd and Win32 do:
 *  - cmd takes `cd..`, `cd..\..`, `cd\` and `chdir..` with no space;
 *  - the home folder sits two levels below its drive root (`C:\Users\x`),
 *    held as `~:/users/~`, so any number of `..` clamps at the root;
 *  - segments read as Win32 reads them (`windows-path-segments.ts`):
 *    `C:\Users.` and `"C:\Users "` are `C:\Users`;
 *  - `-Path:X` / `-LiteralPath:X` and the `FileSystem::` provider are
 *    read; a folder it cannot follow makes the folder unknown, failing
 *    closed: `popd` / `Pop-Location` (a stack), another provider or a
 *    named drive (`HKLM:`, `Env:`), `-StackName`, a `cd` with no target
 *    (PowerShell's goes home).
 */

export const CD: ReadonlySet<string> = new Set(["cd", "chdir", "pushd", "set-location", "sl", "push-location"]);
const POP: ReadonlySet<string> = new Set(["popd", "pop-location"]);
/**
 * `cd..`, `cd..\x`, `cd\`, `chdir..`, `cd/d X`: cmd needs no space before a
 * target that starts with `..`, `.\` or a separator (`cd.txt` is no `cd`).
 * `pushd..` is read the same way (review round 2), failing closed: a
 * glued `pushd` cmd does not take is harmless to follow. Followed as the
 * command itself; anywhere else (`cmd /c "cd..\..`) the folder is unknown,
 * failing closed.
 */
const GLUED_CD = /^@?(?:cd|chdir|pushd)(?=\.\.?(?:[/\\]|$)|[/\\])/;

const HOME = "~";
/** The drive the home folder is on; the home folder is `~:/users/~`. */
const HOME_DRIVE = "~:";
/** The tool gave no working folder: nothing is known to be above it. */
const NOWHERE = "?";
/** `cd /d X`, `Set-Location -Path X`: not the folder. */
const CD_OPTION = /^(?:\/d|-[a-z]+)$/;
/** `-Path:X`, `-LiteralPath:X`: group 1 the folder. */
const NAMED_TARGET = /^-[a-z]+:(.+)$/;
/** `FileSystem::C:\Users`, `Microsoft.PowerShell.Core\FileSystem::C:\Users`. */
const FILESYSTEM_PROVIDER = /^(?:microsoft\.powershell\.core[/\\])?filesystem::/;
/** Another provider (`Registry::`) or a named drive (`HKLM:`, `Env:`): not a folder it can follow. */
const OTHER_PLACE = /::|^[a-z]{2,}:/;
/** A variable, a glob, a subexpression, `cd -` / `cd +`: the folder cannot be read. */
const UNREADABLE = /[%$*?!]|^[(@]|^[-+]$/;
/** `C:\Users`, `/Users`, Git Bash `/c/Users`, WSL `/mnt/c/Users`. */
const USERS_FOLDER = /^(?:[a-z]:|~:|\/[a-z]|\/mnt\/[a-z])?\/users$/;
/** `C:\`, `/`, Git Bash `/c`, WSL `/mnt/c`. */
const DRIVE_ROOT = /^(?:[a-z]:\/|~:\/|\/[a-z]?|\/mnt\/[a-z])$/;

interface Rooted {
  root: string;
  rest: string;
}

function rooted(path: string): Rooted | null {
  const match = /^(~:|~|\?|[a-z]:)(?=\/|$)/.exec(path);
  if (match !== null) return { root: match[1]!, rest: path.slice(match[1]!.length) };
  return path.startsWith("/") ? { root: "", rest: path } : null;
}

/** The folder `target` names from `from`; `null` when it cannot be read. */
function resolveFolder(target: string, from: string | null): string | null {
  // `\\?\C:\Users` is `C:\Users`.
  const bare = target.replace(/^[/\\]{2}[?.][/\\]+(?!unc[/\\])/, "").replace(FILESYSTEM_PROVIDER, "");
  if (OTHER_PLACE.test(bare)) return null;
  const path = bare.replace(HOME_LEAD, HOME).replace(/[/\\]+/g, "/");
  if (UNREADABLE.test(path)) return null;
  let place = rooted(path);
  if (place === null) {
    const base = from === null ? null : rooted(from);
    if (base === null) return null;
    place = { root: base.root, rest: `${base.rest}/${path}` };
  }
  if (place.root === HOME) place = { root: HOME_DRIVE, rest: `/users/${HOME}${place.rest}` };
  const segments = collapseSegments(place.rest.split("/"), false);
  // Back below `Users\<name>`: a home folder again, whoever's.
  if (place.root === HOME_DRIVE && segments[0] === "users" && segments.length >= 2) {
    return `${HOME}/${segments.slice(2).join("/")}`;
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

  /** Read one command: a `cd` / `Set-Location` / `popd` in it moves the folder. */
  step(command: string): void {
    const words = wordsOf(command);
    for (const [at, word] of words.entries()) {
      const glued = GLUED_CD.exec(word);
      if (glued !== null && at > 0) {
        this.dir = null;
        return;
      }
      if (glued !== null) {
        const rest = word.slice(glued[0].length);
        this.dir = rest === "/d" ? this.moveTo(words.slice(at + 1)) : resolveFolder(rest, this.dir);
        return;
      }
      if (POP.has(program(word))) {
        this.dir = null;
        return;
      }
      if (CD.has(program(word))) {
        this.dir = this.moveTo(words.slice(at + 1));
        return;
      }
    }
  }

  /** The folder a `cd` with `args` after it goes to; `null` when it cannot be followed. */
  private moveTo(args: readonly string[]): string | null {
    if (args.includes("-stackname")) return null;
    for (const word of args) {
      const named = NAMED_TARGET.exec(word);
      if (named !== null) return resolveFolder(named[1]!, this.dir);
      if (!CD_OPTION.test(word)) return resolveFolder(word, this.dir);
    }
    return null;
  }

  /**
   * How a relative credential path reads from the current folder; `null`
   * when a relative path here is not a home path.
   */
  relativeSecrets(): RegExp | null {
    const dir = this.dir;
    if (dir === null) return NESTED_SECRET_PATH;
    if (dir === `${HOME}/`) return RELATIVE_SECRET_PATH;
    if (USERS_FOLDER.test(dir)) return BELOW_USERS_SECRET_PATH;
    if (DRIVE_ROOT.test(dir)) return BELOW_ROOT_SECRET_PATH;
    return null;
  }
}
