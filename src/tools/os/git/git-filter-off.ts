/**
 * Turning off a repository's own clean/smudge filters for one git call
 * (ATO-3445, ATO-3677; desktop twin of ATO-2785).
 *
 * A cloned repo can set `filter.<name>.clean` / `.smudge` / `.process` in
 * its `.git/config` and `* filter=<name>` in `.gitattributes`. git then
 * runs that program on working-tree files whenever it compares them:
 * `git status` on a file whose stat changed, `git diff`, `git blame` of an
 * uncommitted file. No single git switch turns filters off, so the caller
 * first reads the config (`git config -z --list`, which follows includes
 * and exits 0 when nothing matches; reading config runs nothing) and
 * passes an empty program for each filter it names plus `required=false`,
 * so git falls back to the bytes as they are.
 *
 * Exception: the real Git LFS filter with its standard values stays on,
 * or every LFS repository would show every tracked file as changed. Any
 * other `lfs` value is a program the repo chose, and is turned off.
 *
 * Passed as `-c` pairs. A filter name holding `=` cannot be written as
 * one (git splits `-c` at the first `=`), so such a config is refused
 * instead of being skipped: skipping it would leave that filter on.
 */

/** Arguments (after the safe prefix) that list every config key and value. */
export const FILTER_CONFIG_ARGS: readonly string[] = ["config", "-z", "--list"];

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

interface FilterEntry {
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

function isStandardLfs(entries: readonly FilterEntry[]): boolean {
  return entries.every((entry) => {
    const expected = STANDARD_LFS[entry.key];
    return expected !== undefined && entry.value === expected;
  });
}

/** The `-c` pairs that turn off every filter named in `listing`. */
export function filterOffFromConfig(listing: string): FilterOffResult {
  const byName = new Map<string, FilterEntry[]>();
  for (const entry of parseFilterConfig(listing)) {
    const list = byName.get(entry.name) ?? [];
    list.push(entry);
    byName.set(entry.name, list);
  }
  const names: string[] = [];
  for (const [name, entries] of byName) {
    if (name === "lfs" && isStandardLfs(entries)) continue;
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
 * Read a repository's filters with `read` (a git runner whose arguments
 * start after the safe prefix) and return the pairs that turn them off.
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
  return filterOffFromConfig(result.stdout);
}
