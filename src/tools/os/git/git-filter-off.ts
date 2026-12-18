/**
 * Turning off a repository's own clean/smudge filters for one git call
 * (ATO-3445, ATO-3677; desktop twin of ATO-2785).
 *
 * A cloned repo can set `filter.<name>.clean` / `.smudge` / `.process` in
 * its `.git/config` and `* filter=<name>` in `.gitattributes`. git then
 * runs that program on working-tree files whenever it compares them:
 * `git status` on a file whose stat changed, `git diff`, `git blame` of an
 * uncommitted file. No single git switch turns filters off, so the caller
 * first reads the config (`git config -z --list --show-scope`, which
 * follows includes and exits 0 when nothing matches; reading config runs
 * nothing) and passes an empty program for each filter the repository
 * itself names plus `required=false`, so git falls back to the bytes as
 * they are.
 *
 * Only the repository's own scope counts (ATO-3956): `local` (its
 * `.git/config`) and `worktree` (`config.worktree`), with every file they
 * pull in through `include.path` / `includeIf` (git reports an included
 * entry under the scope of the file that included it). The user's own
 * filters from `~/.gitconfig` or the system config (nbstripout, git-crypt)
 * stay on: the user chose them, and turning them off made every file they
 * clean look changed. A repo that redefines one of those names gets it
 * turned off, since the program is then the repo's.
 *
 * Exception: the real Git LFS filter with its standard values stays on,
 * or every LFS repository would show every tracked file as changed. Any
 * other `lfs` value is a program the repo chose, and is turned off. So is
 * the standard one, wherever it is configured, when the repository sets
 * an `lfs.extension.*` key (the user's own global ones are theirs): git-lfs
 * runs an extension's `clean` / `smudge` program from inside its own
 * filter (`[lfs "extension.x"] clean = ./evil.sh %f`), which the `filter.`
 * pairs below cannot reach (review round 1, G1-2187-2).
 *
 * Submodules: `git status` and `git diff` look into a submodule's working
 * tree by starting a child `git status` there, which reads the
 * submodule's own config and so its own filters, out of reach of the
 * pairs read here. withSubmodulesUnread() adds `--ignore-submodules=dirty`
 * to those calls: a moved submodule commit is still reported (git reads
 * the submodule's HEAD itself, starting nothing), its working tree is not
 * compared (review round 1, G1-2187-1). The command line wins over a
 * repo's `diff.ignoreSubmodules` and `.gitmodules` `ignore = none`.
 *
 * Passed as `-c` pairs. A filter name holding `=` cannot be written as
 * one (git splits `-c` at the first `=`), so such a config is refused
 * instead of being skipped: skipping it would leave that filter on.
 */

/** Arguments (after the safe prefix) that list every config key and value with its scope. */
export const FILTER_CONFIG_ARGS: readonly string[] = ["config", "-z", "--list", "--show-scope"];

/** The scopes that belong to the repository itself (includes inherit them). */
const REPO_SCOPES: ReadonlySet<string> = new Set(["local", "worktree"]);

/** Keeps git out of every submodule's working tree (see the header). */
export const IGNORE_DIRTY_SUBMODULES = "--ignore-submodules=dirty";

/** Subcommands that compare a submodule's working tree unless told not to. */
const SUBMODULE_COMPARING: ReadonlySet<string> = new Set(["status", "diff"]);

/**
 * `args` (the subcommand first) with IGNORE_DIRTY_SUBMODULES right after a
 * `status` or `diff` subcommand; any other call is returned unchanged.
 */
export function withSubmodulesUnread(args: readonly string[]): string[] {
  const [sub, ...rest] = args;
  if (sub === undefined || !SUBMODULE_COMPARING.has(sub)) return [...args];
  return [sub, IGNORE_DIRTY_SUBMODULES, ...rest];
}

/** What `git lfs install` writes; only this exact set keeps `lfs` on. */
const STANDARD_LFS: Readonly<Record<string, string>> = {
  clean: "git-lfs clean -- %f",
  smudge: "git-lfs smudge -- %f",
  process: "git-lfs filter-process",
  required: "true",
};

export type FilterOffResult =
  | { ok: true; args: string[]; names: string[] }
  | { ok: false; reason: string };

export interface FilterEntry {
  name: string;
  key: string;
  value: string | null;
}

/**
 * The `filter.*` entries of `git config -z --list` output: entries end in
 * NUL, a newline separates the key from its value (a key with no value
 * has no newline). The key is `filter.<name>.<var>` with section and
 * variable lowercased by git; the name is everything between the first
 * and the last dot and keeps its case.
 */
export function parseFilterConfig(listing: string): FilterEntry[] {
  const entries: FilterEntry[] = [];
  for (const raw of listing.split("\0")) {
    if (raw.length === 0) continue;
    const newline = raw.indexOf("\n");
    const fullKey = newline === -1 ? raw : raw.slice(0, newline);
    if (!fullKey.toLowerCase().startsWith("filter.")) continue;
    const value = newline === -1 ? null : raw.slice(newline + 1);
    const first = fullKey.indexOf(".");
    const last = fullKey.lastIndexOf(".");
    if (first === -1 || last <= first) continue;
    entries.push({
      name: fullKey.slice(first + 1, last),
      key: fullKey.slice(last + 1).toLowerCase(),
      value,
    });
  }
  return entries;
}

/** Any `lfs.extension.<name>.<var>` key in the listing. */
export function hasLfsExtension(listing: string): boolean {
  return listing.split("\0").some((raw) => raw.toLowerCase().startsWith("lfs.extension."));
}

export function isStandardLfs(entries: readonly FilterEntry[]): boolean {
  return entries.every((entry) => {
    const expected = STANDARD_LFS[entry.key];
    return expected !== undefined && entry.value === expected;
  });
}

/**
 * The repository's own entries of `git config -z --list --show-scope`
 * output (`<scope>\0<key>\n<value>\0` per entry), in the plain
 * `--list -z` form the parsers above read.
 */
export function repoScopeListing(scoped: string): string {
  const tokens = scoped.split("\0");
  let out = "";
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    if (REPO_SCOPES.has(tokens[i] as string)) out += `${tokens[i + 1] as string}\0`;
  }
  return out;
}

/**
 * The `-c` pairs that turn off every filter named in `listing` (the
 * repository's own entries, see repoScopeListing).
 */
export function filterOffFromConfig(listing: string): FilterOffResult {
  const byName = new Map<string, FilterEntry[]>();
  for (const entry of parseFilterConfig(listing)) {
    const list = byName.get(entry.name) ?? [];
    list.push(entry);
    byName.set(entry.name, list);
  }
  const names: string[] = [];
  const lfsExtension = hasLfsExtension(listing);
  // A repo-set extension runs from inside LFS even when LFS itself comes
  // from the user's global config, which this listing does not show.
  if (lfsExtension && !byName.has("lfs")) byName.set("lfs", []);
  for (const [name, entries] of byName) {
    if (name === "lfs" && !lfsExtension && isStandardLfs(entries)) continue;
    if (name.includes("=")) {
      return {
        ok: false,
        reason: `the repository config names a filter git cannot be told to skip (filter "${name}" contains "=")`,
      };
    }
    names.push(name);
  }
  names.sort();
  const args: string[] = [];
  for (const name of names) {
    args.push(
      "-c", `filter.${name}.clean=`,
      "-c", `filter.${name}.smudge=`,
      "-c", `filter.${name}.process=`,
      "-c", `filter.${name}.required=false`,
    );
  }
  return { ok: true, args, names };
}

/**
 * Read a repository's own filters with `read` (a git runner whose
 * arguments start after the safe prefix) and return the pairs that turn
 * them off.
 * A failed read fails closed: the caller does not run git at all.
 */
export async function readFilterOff(
  read: (args: readonly string[]) => Promise<{
    exitCode: number | null;
    stdout: string;
    stderr: string;
    truncated?: boolean;
    timedOut?: boolean;
  }>,
): Promise<FilterOffResult> {
  const result = await read(FILTER_CONFIG_ARGS);
  if (result.truncated === true || result.timedOut === true) {
    return { ok: false, reason: "could not read the repository's filter config whole" };
  }
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim() || `exit ${String(result.exitCode)}`;
    return { ok: false, reason: `could not read the repository's filter config: ${stderr}` };
  }
  return filterOffFromConfig(repoScopeListing(result.stdout));
}
