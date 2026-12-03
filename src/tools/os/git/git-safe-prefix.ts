/**
 * The one list of git options that keeps a repository's own config from
 * running a program (ATO-2532 on the desktop, ATO-2472 for mentions,
 * ATO-2806 for every `os.git.*` tool). A cloned repo controls its
 * `.git/config`; git reads it on every call and some keys name programs
 * git starts on its own:
 *  - `--no-pager`: git never starts `core.pager`;
 *  - `--no-optional-locks`: a read does not rewrite the index (and so
 *    fires no `post-index-change` hook);
 *  - `core.fsmonitor=false`: `git status` and friends never start the
 *    configured fsmonitor program; `core.untrackedCache=false` with it;
 *  - `core.hooksPath=<null>`: `/dev/null`, or `NUL` on Windows, so no hook
 *    is found. Left out only for an approved clone (`allowRepoHooks`);
 *  - `log.showSignature=false`: no signature check, so no `gpg.program`
 *    (callers also name their format, so a `format.pretty` with `%G?`
 *    cannot ask for one);
 *  - `protocol.ext.allow=never`: no `ext::` remote helper command;
 *  - `diff.submodule=short`: no child diff inside a submodule, whose own
 *    config the options above do not reach.
 * Precedent: git's own `safe.directory` and `-c core.fsmonitor=false`
 * advice for untrusted checkouts, VS Code workspace trust.
 */

/** The "no folder" path for `core.hooksPath` on this platform. */
export function gitNullPath(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "NUL" : "/dev/null";
}

export interface GitSafePrefixOptions {
  /**
   * Keep the repository's hooks. Only for an approved clone (the
   * operator's own template hooks). Commit, checkout, pull, fetch, add and
   * push run without the repository's hooks (ATO-3447); push uploads Git
   * LFS objects itself first (git-push-lfs.ts).
   */
  allowRepoHooks?: boolean | undefined;
}

/** Global options in front of every git call (they go before the subcommand). */
export function gitSafePrefix(
  platform: NodeJS.Platform = process.platform,
  options: GitSafePrefixOptions = {},
): string[] {
  const hooks = options.allowRepoHooks === true
    ? []
    : ["-c", `core.hooksPath=${gitNullPath(platform)}`];
  return [
    "--no-pager",
    "--no-optional-locks",
    "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false",
    ...hooks,
    "-c", "log.showSignature=false",
    "-c", "protocol.ext.allow=never",
    "-c", "diff.submodule=short",
  ];
}

/**
 * Flags for every diff-producing call (`diff`, `show` with a patch or
 * `--numstat`, `log -p`): no `diff.external` / `diff.<driver>.command`,
 * no `textconv` from `.gitattributes`, and no diff inside a submodule.
 */
export const SAFE_DIFF_FLAGS: readonly string[] = [
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
];
