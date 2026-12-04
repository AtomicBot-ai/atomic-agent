/**
 * A write inside a repository's `.git` folder, or of a `.git` file
 * (ATO-4120). `.git/hooks/*` and `.git/config` (`core.hooksPath`,
 * `core.fsmonitor`, `core.sshCommand`, filters) run a program the next
 * time the person runs git there, outside any approval; a `.git` file
 * points git at another git folder. Like a shell startup file in home
 * (ATO-2505), the write asks at every approval level, bypass included.
 *
 * Precedent: Antigravity CLI 1.5.24 made its protection of `.git` hold
 * in its permissive modes too; Codex keeps `.git` read-only under
 * `workspace-write`; our own Linux sandbox does the same. git itself
 * never writes through these checks: the `os.git.*` verbs run git, not
 * a file write.
 *
 * Any path part named `.git` counts (case-folded: macOS and Windows home
 * volumes ignore case, and `\` is read as `/`), so a repository anywhere
 * is covered, not only the working directory. The Windows spellings
 * that open the same folder count too, as git's own `core.protectNTFS`
 * reads them: trailing dots and spaces (`.git.`), a stream suffix
 * (`.git::$INDEX_ALLOCATION`) and the short name `git~1`. `.gitignore`,
 * `.gitattributes`, `.github/` are ordinary project files.
 */
export function isGitDirWrite(absolutePath: string): boolean {
  return absolutePath
    .replace(/\\/g, "/")
    .toLowerCase()
    .split("/")
    .some((part) => {
      const name = part.split(":")[0]!.replace(/[. ]+$/, "");
      return name === ".git" || name === "git~1";
    });
}
