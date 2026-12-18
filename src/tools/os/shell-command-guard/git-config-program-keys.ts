import type { ShellWord } from "./shell-line-lexer.js";

/**
 * `git config` keys whose value is a program git runs later, or a file
 * git reads more such keys from (review round 1 F2 of ATO-4120). Setting
 * one in a repository's own config plants code the next `git status`,
 * `git commit` or `git diff` runs outside any approval, exactly like a
 * write of `.git/config`, so it asks at every level, bypass included.
 * Ordinary keys (`user.name`, `pull.rebase`, `init.defaultBranch`) keep
 * the ordinary ladder. Same list as git's own documentation of the keys
 * that run commands (`git help config`: core.fsmonitor, core.hooksPath,
 * core.sshCommand, core.pager, core.editor, core.askPass, core.gitProxy,
 * filter.<driver>.clean|smudge|process, diff.<driver>.textconv|command,
 * merge.<driver>.driver, include.path, includeIf.<cond>.path,
 * credential[.<url>].helper, gpg[.<format>].program, sequence.editor),
 * plus a shell alias (`alias.x = !sh …`).
 *
 * A key or alias value only known when the line runs (`"$K"`) counts:
 * it may be any of these.
 */
const PROGRAM_KEY =
  /^(?:core\.(?:hookspath|fsmonitor|sshcommand|pager|editor|askpass|gitproxy)|filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|merge\..+\.driver|include\.path|includeif\..+\.path|credential\.(?:.+\.)?helper|gpg\.(?:.+\.)?program|sequence\.editor)$/;

export function isProgramConfigKey(key: ShellWord, value: ShellWord | undefined): boolean {
  if (key.dynamic) return true;
  const name = key.text.toLowerCase();
  if (PROGRAM_KEY.test(name)) return true;
  if (!/^alias\../.test(name) || value === undefined) return false;
  return value.dynamic || value.text.trimStart().startsWith("!");
}

/**
 * The section a `rename-section` gives a name to: renaming into a
 * section whose keys run programs (`filter.x`, `diff.x`, `alias`,
 * `include`) can plant them as well.
 */
export function isProgramConfigSection(section: ShellWord): boolean {
  if (section.dynamic) return true;
  return /^(?:core|include|sequence|credential|gpg|alias)$|^(?:filter|diff|merge|includeif|credential|gpg)\./.test(
    section.text.toLowerCase(),
  );
}
