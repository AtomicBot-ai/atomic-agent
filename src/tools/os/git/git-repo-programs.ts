import {
  ApprovalDeniedError,
  requireApproval,
  type DangerousToolOptions,
} from "../../../approval/dangerous-tool.js";
import type { CompressedToolResult } from "../../../compressor/result-compressor.js";
import { buildGitErrorResult } from "./git-error-result.js";
import {
  FILTER_CONFIG_ARGS,
  isStandardLfs,
  parseFilterConfig,
  repoScopeListing,
  type FilterEntry,
} from "./git-filter-off.js";
import { runGit } from "./git-runner.js";

/**
 * Programs a repository's own config makes an approved git write start
 * (review round 1 of ATO-3447, decision 03.12: ask). Hooks are off for
 * every approved call, but git still runs:
 *  - `filters`: `filter.<name>.clean` / `.smudge` / `.process` (and a
 *    git-lfs `lfs.extension.*` program) on add, commit, checkout, pull;
 *  - `transport`: `remote.*.uploadpack` / `.receivepack`,
 *    `core.sshCommand`, `core.gitProxy`, `credential[.<url>].helper`,
 *    `protocol[.ext].allow` on fetch and pull.
 *
 * Turning filters off silently would stage plaintext in a git-crypt
 * repository, so they are named in a second approval instead: yes runs
 * git as it is, no refuses the call. Only the repository's own scope
 * counts (`local`, `worktree` and the files they include, read with
 * `--show-scope` as git-filter-off.ts does); the user's global and system
 * config is theirs, and the standard Git LFS filter does not ask.
 */
export type RepoProgramKind = "filters" | "transport";

interface ConfigEntry {
  key: string;
  value: string;
}

function parseEntries(listing: string): ConfigEntry[] {
  return listing
    .split("\0")
    .filter((raw) => raw.length > 0)
    .map((raw) => {
      const newline = raw.indexOf("\n");
      return newline === -1
        ? { key: raw, value: "" }
        : { key: raw.slice(0, newline), value: raw.slice(newline + 1) };
    });
}

const FILTER_PROGRAMS: ReadonlySet<string> = new Set(["clean", "smudge", "process"]);

function filterPrograms(listing: string, entries: readonly ConfigEntry[]): string[] {
  const byName = new Map<string, FilterEntry[]>();
  for (const entry of parseFilterConfig(listing)) {
    byName.set(entry.name, [...(byName.get(entry.name) ?? []), entry]);
  }
  const extensions = entries.filter(({ key, value }) => /^lfs\.extension\..+\.(?:clean|smudge)$/i.test(key) && value.length > 0);
  const found: string[] = [];
  for (const [name, list] of byName) {
    if (name === "lfs" && extensions.length === 0 && isStandardLfs(list)) continue;
    for (const entry of list) {
      if (FILTER_PROGRAMS.has(entry.key) && entry.value !== null && entry.value.length > 0) {
        found.push(`filter.${name}.${entry.key}=${entry.value}`);
      }
    }
  }
  return [...found, ...extensions.map(({ key, value }) => `${key}=${value}`)];
}

const TRANSPORT_KEY = /^(?:remote\..+\.(?:uploadpack|receivepack)|core\.(?:sshcommand|gitproxy)|credential(?:\..+)?\.helper|protocol(?:\.ext)?\.allow)$/i;

function transportPrograms(entries: readonly ConfigEntry[]): string[] {
  return entries
    .filter(({ key, value }) => TRANSPORT_KEY.test(key) && value.length > 0)
    .filter(({ key, value }) => !/^protocol/i.test(key) || value.toLowerCase() !== "never")
    .map(({ key, value }) => `${key}=${value}`);
}

/** The repository's own programs of the given kinds, as `key=value` lines. */
export function repoProgramsFromListing(scoped: string, kinds: readonly RepoProgramKind[]): string[] {
  const listing = repoScopeListing(scoped);
  const entries = parseEntries(listing);
  return [
    ...(kinds.includes("filters") ? filterPrograms(listing, entries) : []),
    ...(kinds.includes("transport") ? transportPrograms(entries) : []),
  ];
}

/** The approval text that names them. */
export function describeRepoPrograms(programs: readonly string[], kinds: readonly RepoProgramKind[]): string {
  const what =
    kinds.length === 1 && kinds[0] === "filters"
      ? "its own git filter(s)"
      : kinds.length === 1
        ? "its own transport or credential program(s)"
        : "its own git filter(s) or transport/credential program(s)";
  return `this repository defines ${what} that will run: ${programs.join(", ")}`;
}

/**
 * The question about a repository's own programs asks on every approval
 * level, full trust included (`askEveryLevel`, as the shell guard does for
 * a credential read), whatever rung the git verb itself rides: a level,
 * a session grant or an allow rule for `git add` must not silently approve
 * running a program the repository chose (decision 04.12: always ask).
 */
export function askRepoPrograms(
  options: DangerousToolOptions,
  sessionId: string,
  tool: string,
  signal: AbortSignal,
): (reason: string, preview: string) => Promise<unknown> {
  return (reason, preview) =>
    requireApproval(
      options,
      { sessionId, tool, category: "other", reason, preview, askEveryLevel: true },
      signal,
    );
}

export interface RepoProgramsCheck {
  tool: string;
  probe: { repo: string | undefined; workingDir: string; signal: AbortSignal };
  kinds: readonly RepoProgramKind[];
  /** The tool's own approval funnel, asked again with this reason and preview. */
  ask: (reason: string, preview: string) => Promise<unknown>;
}

/**
 * `null` when git may run (nothing to name, or the operator said yes);
 * an error result when the config cannot be read or the operator said no.
 */
export async function confirmRepoPrograms(check: RepoProgramsCheck): Promise<CompressedToolResult | null> {
  const read = await runGit({ ...check.probe, args: [...FILTER_CONFIG_ARGS], timeoutMs: 5_000 });
  if (read.exitCode !== 0 || read.truncated === true || read.timedOut) {
    return buildGitErrorResult(check.tool, `${check.tool}: could not read the repository's config, so nothing was run: ${read.stderr.trim() || `exit ${String(read.exitCode)}`}`);
  }
  const programs = repoProgramsFromListing(read.stdout, check.kinds);
  if (programs.length === 0) return null;
  const description = describeRepoPrograms(programs, check.kinds);
  try {
    await check.ask(description, description);
    return null;
  } catch (err) {
    if (!(err instanceof ApprovalDeniedError)) throw err;
    return buildGitErrorResult(
      check.tool,
      `${check.tool}: refused, nothing was run. ${description[0]!.toUpperCase()}${description.slice(1)}, and that was not approved.`,
      { refused: true, repoPrograms: programs },
    );
  }
}
