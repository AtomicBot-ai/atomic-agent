/**
 * ATO-2785 / ATO-3674: turning off a folder's own clean/smudge filters for
 * the desktop's git calls. The twin of the agent core's
 * src/tools/os/git/git-filter-off.ts (the desktop build cannot import the
 * core's sources); keep the two in step.
 *
 * git-safe-args.ts stops the fsmonitor, hooks, pager and signature checks.
 * One more way a repository runs its own program is left: `filter.<name>.
 * clean` / `.smudge` / `.process` in its `.git/config` plus `* filter=<name>`
 * in `.gitattributes`. git runs it whenever it compares working-tree files:
 * the file tree's `git status`, the worktree check before `worktree remove`.
 * No single git switch turns filters off, so the config is read first
 * (`git config -z --list --show-scope`: reading config runs nothing, and it
 * follows includes) and each filter the repository itself names gets an
 * empty program and `required=false`, so git takes the bytes as they are.
 *
 * Only the repository's own scope counts (ATO-3956): `local` (its
 * `.git/config`) and `worktree` (`config.worktree`), with every file they
 * pull in through `include.path` / `includeIf` (git reports an included
 * entry under the scope of the file that included it). The user's own
 * filters from `~/.gitconfig` or the system config (nbstripout, git-crypt)
 * stay on: the user chose them, and turning them off made every touched
 * notebook look changed. A repo that redefines one of those names gets it
 * turned off, since the program is then the repo's.
 *
 * The real Git LFS filter with its standard values stays on, or every LFS
 * repository would show every tracked file as changed. Any other `lfs`
 * value is a program the repo chose and is turned off. So is the standard
 * one when any `lfs.extension.*` key is set: git-lfs runs an extension's
 * `clean` program on every file it cleans, and `.git/config` can set one
 * (only `.lfsconfig` is refused them), so LFS stays on only when the
 * repository sets no extension (the user's own global ones are theirs).
 *
 * Passed as `-c` pairs: git hands them on to the child git it starts (the
 * `status` inside `worktree remove`). A filter name holding `=` cannot be
 * written as a `-c` pair (git splits at the first `=`), so such a config is
 * refused rather than skipped: skipping would leave that filter on.
 *
 * The file tree calls `status` often, so the answer is kept per folder for
 * a few seconds.
 */

/** Arguments (after gitSafeArgs()) that list every config key and value with its scope. */
export const FILTER_CONFIG_ARGS: readonly string[] = ["config", "-z", "--list", "--show-scope"];

/** The scopes that belong to the repository itself (includes inherit them). */
const REPO_SCOPES: ReadonlySet<string> = new Set(["local", "worktree"]);

/** How long one folder's answer is reused. */
export const FILTER_CACHE_MS = 5_000;

/** What `git lfs install` writes; only this exact set keeps `lfs` on. */
const STANDARD_LFS: Readonly<Record<string, string>> = {
  clean: "git-lfs clean -- %f",
  smudge: "git-lfs smudge -- %f",
  process: "git-lfs filter-process",
  required: "true",
};

export type FilterOffResult = { ok: true; args: string[]; names: string[] } | { ok: false; reason: string };

interface FilterEntry { name: string; key: string; value: string | null }

/**
 * The `filter.*` entries of `git config -z --list`: entries end in NUL, a
 * newline separates key from value. The name is everything between the
 * first and the last dot of `filter.<name>.<var>` and keeps its case.
 */
export function parseFilterConfig(listing: string): FilterEntry[] {
  const entries: FilterEntry[] = [];
  for (const raw of listing.split("\0")) {
    if (raw.length === 0) continue;
    const newline = raw.indexOf("\n");
    const fullKey = newline === -1 ? raw : raw.slice(0, newline);
    if (!fullKey.toLowerCase().startsWith("filter.")) continue;
    const first = fullKey.indexOf(".");
    const last = fullKey.lastIndexOf(".");
    if (last <= first) continue;
    entries.push({
      name: fullKey.slice(first + 1, last),
      key: fullKey.slice(last + 1).toLowerCase(),
      value: newline === -1 ? null : raw.slice(newline + 1),
    });
  }
  return entries;
}

/** Whether `listing` sets any `lfs.extension.<name>.<var>` key. */
export function hasLfsExtension(listing: string): boolean {
  for (const raw of listing.split("\0")) {
    const newline = raw.indexOf("\n");
    const fullKey = newline === -1 ? raw : raw.slice(0, newline);
    if (fullKey.toLowerCase().startsWith("lfs.extension.")) return true;
  }
  return false;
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
 * The `-c` pairs that turn off every filter `listing` (the repository's own
 * entries) names, real LFS excepted.
 */
export function filterOffFromConfig(listing: string): FilterOffResult {
  const lfsExtension = hasLfsExtension(listing);
  const byName = new Map<string, FilterEntry[]>();
  for (const entry of parseFilterConfig(listing)) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  // A repo-set extension runs from inside LFS even when LFS itself comes
  // from the user's global config, which this listing does not show.
  if (lfsExtension && !byName.has("lfs")) byName.set("lfs", []);
  const names: string[] = [];
  for (const [name, entries] of byName) {
    if (name === "lfs" && !lfsExtension && entries.every((e) => STANDARD_LFS[e.key] !== undefined && e.value === STANDARD_LFS[e.key])) continue;
    if (name.includes("=")) return { ok: false, reason: `filter "${name}" cannot be turned off` };
    names.push(name);
  }
  names.sort();
  const args = names.flatMap((name) => [
    "-c", `filter.${name}.clean=`,
    "-c", `filter.${name}.smudge=`,
    "-c", `filter.${name}.process=`,
    "-c", `filter.${name}.required=false`,
  ]);
  return { ok: true, args, names };
}

/** Reads `FILTER_CONFIG_ARGS` in `cwd` (scoped output); `null` when git could not run. */
export type ReadConfig = (cwd: string) => Promise<{ code: number; out: string } | null>;

const cache = new Map<string, { at: number; result: FilterOffResult }>();

/**
 * The pairs for `cwd`, from the cache when fresh. A read that fails is not
 * cached and is `ok: false`: the caller then does not run its git call.
 */
export async function filterOffArgs(cwd: string, read: ReadConfig, now: () => number = Date.now): Promise<FilterOffResult> {
  const hit = cache.get(cwd);
  if (hit && now() - hit.at < FILTER_CACHE_MS) return hit.result;
  const r = await read(cwd).catch(() => null);
  if (!r || r.code !== 0) return { ok: false, reason: "git could not read the folder's config" };
  const result = filterOffFromConfig(repoScopeListing(r.out));
  cache.set(cwd, { at: now(), result });
  if (cache.size > 64) cache.delete(cache.keys().next().value as string);
  return result;
}

/** Forget every cached answer (tests). */
export function clearFilterOffCache(): void {
  cache.clear();
}
