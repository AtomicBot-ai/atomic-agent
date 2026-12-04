/**
 * A write into the parts of a repository's `.git` folder that make git
 * run a program or look somewhere else later (ATO-4120): `hooks/`,
 * `config` (`core.hooksPath`, `core.fsmonitor`, `core.sshCommand`,
 * filters), a worktree's `config.worktree`, `info/attributes` (names the
 * filter and diff drivers that config runs), and the same files of a
 * submodule under `modules/`. Writing one plants code that runs the next
 * time the person uses git there, outside any approval, so like a shell
 * startup file in home (ATO-2505) the write asks at every approval
 * level, bypass included.
 *
 * Everything else in `.git` is git's own housekeeping (`index.lock`,
 * `COMMIT_EDITMSG`, `ORIG_HEAD`, `refs/`, `objects/`, `logs/`): a write
 * there cannot run anything, so it keeps the ordinary ladder and bypass
 * stays quiet (review: no needless questions in bypass).
 *
 * The folder itself, and the folders above a protected entry
 * (`.git/info`, `.git/modules/<name>`, `.git/worktrees/<name>`), count
 * as well: moving, unpacking or copying a tree onto one replaces the
 * entry inside it. A `.git` file is one of those paths too, and it
 * points git at another git folder.
 *
 * Precedent: Antigravity CLI 1.5.24 keeps hook and config protection in
 * its permissive modes; Codex keeps `.git` read-only under
 * `workspace-write`. git itself never writes through these checks: the
 * `os.git.*` verbs run git, not a file write.
 *
 * Any path part named `.git` counts (case-folded: macOS and Windows home
 * volumes ignore case, and `\` is read as `/`), so a repository anywhere
 * is covered, not only the working directory. The Windows spellings
 * that open the same entry count too, as git's own `core.protectNTFS`
 * reads them: trailing dots and spaces (`.git.`, `config.`), a stream
 * suffix (`.git::$INDEX_ALLOCATION`, `config::$DATA`) and short names
 * (`git~1`, `attrib~1`, `worktr~1`, `config~1.wor`). `.gitignore`,
 * `.gitattributes`, `.github/` are ordinary project files.
 */
export function isGitDirWrite(absolutePath: string): boolean {
  const parts = absolutePath
    .replace(/\\/g, "/")
    .toLowerCase()
    .split("/")
    .map(canonicalPart);
  return parts.some((part, at) => part === ".git" && isControlEntry(parts.slice(at + 1)));
}

/** A path part as NTFS opens it: no stream suffix, no trailing dots or spaces, short names expanded. */
function canonicalPart(part: string): string {
  const name = part.split(":")[0]!.replace(/[. ]+$/, "");
  if (/^git~\d+$/.test(name)) return ".git";
  if (/^attrib~\d+$/.test(name)) return "attributes";
  if (/^worktr~\d+$/.test(name)) return "worktrees";
  if (/^config~\d+\.wor$/.test(name)) return "config.worktree";
  return name;
}

const CONFIG_FILES: ReadonlySet<string> = new Set(["config", "config.worktree"]);

/** Whether `rest` (the parts below a git folder) is a protected entry, inside one, or above one. */
function isControlEntry(rest: readonly string[]): boolean {
  const [first, second] = rest;
  if (first === undefined || first === "") return true;
  if (first === "hooks") return true;
  if (rest.length === 1 && CONFIG_FILES.has(first)) return true;
  if (first === "info") return second === undefined || second === "" || second === "attributes";
  if (first === "worktrees") return rest.length <= 2 || (rest.length === 3 && CONFIG_FILES.has(rest[2]!));
  if (first === "modules") return isModuleControlEntry(rest.slice(1).filter((part) => part !== ""));
  return false;
}

/**
 * Below `modules/`: a submodule's own git folder, whose name may span
 * several parts (`modules/libs/ui/hooks`) and nest (`modules/a/modules/b`).
 * Its hooks, config and attributes count, as does the folder of a
 * one-part name (`modules/x`) and `modules/` itself.
 */
function isModuleControlEntry(rest: readonly string[]): boolean {
  if (rest.length <= 1) return true;
  if (rest.includes("hooks")) return true;
  if (CONFIG_FILES.has(rest[rest.length - 1]!)) return true;
  const info = rest.lastIndexOf("info");
  return info !== -1 && (info === rest.length - 1 || rest[info + 1] === "attributes");
}

/**
 * Whether a command line names one of those entries, for a line whose
 * write targets the shell cannot read (`$(…)`, a variable, a glob): then
 * the check fails closed. A bare `.git` word counts (a move or copy onto
 * the folder); `.git/index.lock`, `.git/refs/…` and `repo.git` do not.
 */
export function mentionsGitControlEntry(line: string): boolean {
  return GIT_CONTROL_NAME_RE.test(line.toLowerCase().replace(/\\/g, "/"));
}

const GIT_DIR_NAME = String.raw`(?:\.git[. ]*(?:::\$[a-z_]+)?|git~\d+)`;
const GIT_CONTROL_NAME_RE = new RegExp(
  String.raw`(?:^|[^a-z0-9_.-])${GIT_DIR_NAME}(?:(?=$|[\s'"` +
    "`" +
    String.raw`;|&)<>])|/(?:[^\s'"` +
    "`" +
    String.raw`;|&]*/)?(?:hooks|config(?:\.worktree)?|info/attributes|attrib~\d+)(?![a-z0-9_-]))`,
);
