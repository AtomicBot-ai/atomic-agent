/**
 * May a plain `os.git.push` write this branch while PR autofix is on
 * for the repository (ATO-2516)? A pure decision; the tool wrapper in
 * `src/tools/github/autofix-push-guard.ts` gathers the facts.
 *
 * While autofix is enabled for any PR of a repository, the agent's
 * fixes go through `github.pr.autofix` "push", which only writes the
 * PR's own head branch. A direct push to the default branch (or to the
 * protected names autofix never writes) would step around that guard,
 * so it is refused. When the default branch cannot be learnt at all,
 * the push is refused too (fail closed), but only while autofix is on:
 * with autofix off nothing here applies. Precedent: GitHub's protected
 * default branch, and Qwen Code's `/autofix-pr` guarded push.
 */

import { AUTOFIX_PROTECTED_BRANCHES } from "./pr-autofix-guard.js";
import { parseAutofixKey } from "./pr-autofix-store.js";
import type { AutofixState } from "./pr-autofix-guard.js";

export interface DefaultBranchPushInput {
  /** `owner/name` of the remote the push writes to. */
  repoSlug: string;
  /** The remote branch the push writes. */
  branch: string;
  /** PR numbers of this repository with autofix enabled. */
  autofixPrs: readonly number[];
  /** The default branch, or null when neither GitHub nor `<remote>/HEAD` said. */
  defaultBranch: string | null;
}

export type DefaultBranchRefusal =
  | "default_branch"
  | "protected_branch"
  | "default_branch_unknown"
  | "unrecognised_remote";

export type DefaultBranchPushDecision =
  | { ok: true }
  | { ok: false; refused: DefaultBranchRefusal; reason: string };

/** The PRs of `slug` whose autofix is enabled (paused still counts), sorted. */
export function enabledAutofixPrs(
  all: Readonly<Record<string, AutofixState>>,
  slug: string,
): number[] {
  const want = slug.toLowerCase();
  const out: number[] = [];
  for (const [key, state] of Object.entries(all)) {
    const parsed = parseAutofixKey(key);
    if (parsed && parsed.slug.toLowerCase() === want && state?.enabled === true) {
      out.push(parsed.number);
    }
  }
  return out.sort((a, b) => a - b);
}

/**
 * The branch names one side of a push refspec writes, the way git
 * reads them (review round 1 of ATO-2516): `heads/main` and
 * `refs/heads/main` are `main`, a `+` force marker is dropped, and a
 * `src:dst` refspec yields both sides. An empty side (`:main` deletes
 * main) is skipped. `HEAD` / `@` are left as they are, for the caller
 * to resolve to the current branch.
 */
export function pushRefspecNames(raw: string): string[] {
  const out: string[] = [];
  for (const side of raw.trim().split(":")) {
    const name = side.trim().replace(/^\+/, "").replace(/^(refs\/)?(heads\/)+/, "");
    if (name.length > 0 && !out.includes(name)) out.push(name);
  }
  return out;
}

export interface UnrecognisedRemotePushInput {
  /** The push URL no GitHub slug could be read from, credentials already removed. */
  url: string;
  /** Every branch name the push writes. */
  branches: readonly string[];
  /** `owner/name` slugs with autofix enabled, any repository. */
  autofixSlugs: readonly string[];
  /** `refs/remotes/<remote>/HEAD`, or null when the last fetch recorded none. */
  remoteHead: string | null;
}

/**
 * Could this push URL reach github.com even though no GitHub slug
 * could be read from it (review round 2)? Only a host alias can: an
 * `~/.ssh/config` entry such as `git@gh-work:o/r.git` or
 * `ssh://gh-work/o/r.git` (a host with no dot), or a github.com host
 * whose path the slug parser did not accept. A URL naming any other
 * dotted host (`https://gitlab.com/...`, `git@git.example.com:o/r`) is
 * known not to be GitHub, since `git remote get-url` has already
 * applied `insteadOf`; a local path or `file://` URL is not a remote
 * host at all.
 */
export function couldBeGithubRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  let host: string | undefined;
  if (scheme) {
    if (scheme[1]!.toLowerCase() === "file") return false;
    const rest = trimmed.slice(scheme[0].length).replace(/^[^@/]*@/, "");
    // A bracketed IPv6 literal is an address, never an alias.
    if (rest.startsWith("[")) return false;
    host = /^[^/:]*/.exec(rest)?.[0];
  } else {
    // scp-like `[user@]host:path`; a Windows drive (`C:\x`) is a path.
    const scp = /^(?:[^@/:]+@)?([^/:\\]+):/.exec(trimmed);
    if (!scp || /^[a-z]$/i.test(scp[1]!)) return false;
    host = scp[1];
  }
  if (!host) return false;
  const name = host.toLowerCase();
  return name === "github.com" || name.endsWith(".github.com") || !name.includes(".");
}

/**
 * A push URL the guard cannot place (an `~/.ssh/config` host alias such
 * as `git@gh-work:o/r.git` reaches github.com just the same) while
 * autofix is on somewhere: fail closed for the names that could be the
 * repository's default branch (a protected name, or the remote's HEAD).
 * A URL of another host (`couldBeGithubRemoteUrl` false) is not
 * GitHub and goes through, and so does a feature branch. With no
 * recorded remote HEAD (usual right after `git remote add`) only the
 * protected names are refused, not every branch (review round 2).
 */
export function decideUnrecognisedRemotePush(
  input: UnrecognisedRemotePushInput,
): DefaultBranchPushDecision {
  if (input.autofixSlugs.length === 0) return { ok: true };
  if (!couldBeGithubRemoteUrl(input.url)) return { ok: true };
  const risky = input.branches.find(
    (b) => AUTOFIX_PROTECTED_BRANCHES.has(b) || (input.remoteHead !== null && b === input.remoteHead),
  );
  if (risky === undefined) return { ok: true };
  const why =
    risky === input.remoteHead
      ? `and ${risky} is the remote's HEAD`
      : `and ${risky} is a protected branch name`;
  return {
    ok: false,
    refused: "unrecognised_remote",
    reason: `refused: autofix is on (${input.autofixSlugs.join(", ")}) and the push URL ${input.url} looks like a host alias this guard cannot place (an SSH host alias from ~/.ssh/config, for one), ${why}, so it cannot be shown that this push does not write the default branch of a repository under autofix. Point the remote at its github.com URL (git@github.com:owner/repo.git or https://github.com/owner/repo.git), or ask the user to turn autofix off (github.pr.autofix "disable") before pushing here.`,
  };
}

/** Every `owner/name` with at least one PR whose autofix is enabled, sorted. */
export function autofixEnabledSlugs(all: Readonly<Record<string, AutofixState>>): string[] {
  const out = new Set<string>();
  for (const [key, state] of Object.entries(all)) {
    const parsed = parseAutofixKey(key);
    if (parsed && state?.enabled === true) out.add(parsed.slug);
  }
  return [...out].sort();
}

export function decideAutofixDefaultBranchPush(
  input: DefaultBranchPushInput,
): DefaultBranchPushDecision {
  if (input.autofixPrs.length === 0) return { ok: true };
  const { repoSlug: slug, branch } = input;
  const prs = input.autofixPrs.map((n) => `#${n}`).join(", ");
  const first = input.autofixPrs[0]!;
  const way = `Push the fix to the PR's own branch with github.pr.autofix {"action": "push", "number": ${first}}, or ask the user to turn autofix off (github.pr.autofix "disable") before pushing here.`;
  const lead = `refused: autofix is on for ${slug} (${prs})`;
  if (input.defaultBranch !== null && branch === input.defaultBranch) {
    return {
      ok: false,
      refused: "default_branch",
      reason: `${lead}, and ${branch} is the repository's default branch; os.git.push does not write it while autofix is on. ${way}`,
    };
  }
  if (AUTOFIX_PROTECTED_BRANCHES.has(branch)) {
    return {
      ok: false,
      refused: "protected_branch",
      reason: `${lead}, and ${branch} is a protected branch name; os.git.push does not write it while autofix is on. ${way}`,
    };
  }
  if (input.defaultBranch === null) {
    return {
      ok: false,
      refused: "default_branch_unknown",
      reason: `${lead}, and the repository's default branch could not be read (no answer from GitHub, no remote HEAD), so this push to ${branch} cannot be shown to be safe. ${way}`,
    };
  }
  return { ok: true };
}
