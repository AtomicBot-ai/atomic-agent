/**
 * The `os.git.push` side of PR autofix (ATO-2516): while autofix is on
 * for a PR in a repository, a plain push to that repository's default
 * branch (or to main / master / trunk / develop) is refused, before the
 * remote-sync check and the approval prompt.
 *
 * Installed by wrapping the registered `os.git.push` on the registry
 * (as `read-scope/confine-reads.ts` wraps the read tools), so the git
 * tool itself stays as it is. The decision is the pure
 * `decideAutofixDefaultBranchPush`; this file only gathers the facts:
 * the remote's GitHub slug, the target branch, the autofix state and
 * the default branch (GitHub when a token exists, else
 * `refs/remotes/<remote>/HEAD`). Nothing here throws past the tool: a
 * fact that cannot be read lets the push through to the tool's own
 * checks, except the default branch while autofix is on, which refuses,
 * and a push URL that could reach github.com through a host alias
 * (`git@gh-work:o/r.git`) while autofix is on anywhere, which refuses
 * for a protected name or the remote's HEAD. A URL of another host
 * (gitlab.com, a self-hosted server) is not GitHub and goes through.
 */

import { compressToolResult, type CompressedToolResult } from "../../compressor/result-compressor.js";
import { isOfflineNetwork } from "../../llm/offline-network.js";
import {
  AutofixStore,
  GithubApi,
  autofixEnabledSlugs,
  decideAutofixDefaultBranchPush,
  decideUnrecognisedRemotePush,
  enabledAutofixPrs,
  formatRepoSlug,
  parseGithubRemote,
  pushRefspecNames,
  resolveGithubToken,
  type GithubRepoRef,
} from "../../github/index.js";
import type { ToolContext, ToolDefinition, ToolRegistry } from "../tool-registry.js";
import { runGit } from "../os/git/git-runner.js";

const TOOL = "os.git.push";

/** One short git read; `exitCode` 0 and `stdout` on success. */
export type GitProbe = (input: {
  repo: string | undefined;
  ctx: ToolContext;
  args: string[];
}) => Promise<{ exitCode: number | null; stdout: string }>;

export interface AutofixPushGuardOptions {
  /** Where autofix state lives. */
  stateDir: () => string;
  /** Test seam; production reads `GITHUB_TOKEN` at call time. */
  resolveToken?: () => string | null;
  /** Test seam; production builds a real client. */
  apiFactory?: (token: string) => Pick<GithubApi, "getRepo">;
  /** Test seam; production reads the network kill switch. */
  isOffline?: () => boolean;
  /** Test seam; production runs git. */
  git?: GitProbe;
  /**
   * `git.remoteSync`, read per call. When it says off the guard steps
   * aside and the tool refuses with its own remote-sync message, so no
   * GitHub lookup is made for a repository that must stay local.
   */
  isRemoteSyncEnabled?: () => boolean;
}

const defaultGit: GitProbe = async ({ repo, ctx, args }) =>
  runGit({ repo, workingDir: ctx.workingDir, args, signal: ctx.signal, timeoutMs: 5_000, guest: ctx.guest });

/** Definitions this module produced, so a second install does not wrap twice. */
const GUARDED = new WeakSet<ToolDefinition>();

/** Wrap the registered `os.git.push`. Returns whether it was there to wrap. */
export function guardAutofixDefaultBranchPush(
  registry: Pick<ToolRegistry, "has" | "get" | "register">,
  options: AutofixPushGuardOptions,
): boolean {
  if (!registry.has(TOOL)) return false;
  const inner = registry.get(TOOL);
  if (GUARDED.has(inner)) return true;
  const wrapped: ToolDefinition = {
    ...inner,
    async run(args, ctx) {
      let refusal: CompressedToolResult | null = null;
      try {
        refusal = await checkAutofixPush(args, ctx, options);
      } catch {
        refusal = null;
      }
      return refusal ?? inner.run(args, ctx);
    },
  };
  GUARDED.add(wrapped);
  registry.register(wrapped);
  return true;
}

/** The remote argument as the tool reads it; null for a name the tool rejects itself. */
function remoteName(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return "origin";
  const name = raw.trim();
  return name.startsWith("-") ? null : name;
}

/**
 * Every branch the push writes (review round 1): `heads/main`,
 * `refs/heads/main`, `main:main` and `HEAD:main` all write main, so
 * all of them are normalised the way git reads them, and `HEAD` / `@`
 * become the current branch. Null when nothing can be named (a
 * detached HEAD with no explicit target, a malformed name), which the
 * tool refuses itself.
 */
async function pushTargets(
  raw: unknown,
  git: GitProbe,
  repo: string | undefined,
  ctx: ToolContext,
): Promise<string[] | null> {
  const current = () => readLine(git, repo, ctx, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (raw === undefined || raw === null) {
    const head = await current();
    return head === null ? null : [head];
  }
  if (typeof raw !== "string" || raw.trim().startsWith("-")) return null;
  const out: string[] = [];
  for (const name of pushRefspecNames(raw)) {
    const resolved = name === "HEAD" || name === "@" ? await current() : name;
    if (resolved !== null && !out.includes(resolved)) out.push(resolved);
  }
  return out.length > 0 ? out : null;
}

/** A URL fit to quote in a refusal: any `user:secret@` part removed. */
function quotableUrl(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

async function readLines(git: GitProbe, repo: string | undefined, ctx: ToolContext, args: string[]): Promise<string[]> {
  try {
    const res = await git({ repo, ctx, args });
    if (res.exitCode !== 0) return [];
    return res.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  } catch {
    return [];
  }
}

async function readLine(git: GitProbe, repo: string | undefined, ctx: ToolContext, args: string[]): Promise<string | null> {
  try {
    const res = await git({ repo, ctx, args });
    const out = res.stdout.trim();
    return res.exitCode === 0 && out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

async function readDefaultBranch(
  ref: GithubRepoRef,
  remote: string,
  repo: string | undefined,
  ctx: ToolContext,
  options: AutofixPushGuardOptions,
  git: GitProbe,
): Promise<string | null> {
  const offline = (options.isOffline ?? (() => isOfflineNetwork()))();
  const token = offline ? null : (options.resolveToken ?? (() => resolveGithubToken()))();
  if (token) {
    try {
      const api = (options.apiFactory ?? ((t: string) => new GithubApi({ token: t })))(token);
      const name = (await api.getRepo(ref.owner, ref.repo)).defaultBranch;
      if (name.length > 0) return name;
    } catch {
      // Fall back to what the last fetch recorded.
    }
  }
  return readRemoteHead(git, repo, ctx, remote);
}

/** The branch `refs/remotes/<remote>/HEAD` names, as the last fetch recorded it. */
async function readRemoteHead(git: GitProbe, repo: string | undefined, ctx: ToolContext, remote: string): Promise<string | null> {
  const head = await readLine(git, repo, ctx, ["symbolic-ref", "--short", "-q", `refs/remotes/${remote}/HEAD`]);
  if (head === null) return null;
  return head.startsWith(`${remote}/`) ? head.slice(remote.length + 1) : head;
}

/** The refusal result, or null to let the push go on to the tool. */
export async function checkAutofixPush(
  args: Record<string, unknown>,
  ctx: ToolContext,
  options: AutofixPushGuardOptions,
): Promise<CompressedToolResult | null> {
  // With Remote sync off the tool refuses on its own and nothing about
  // the repository may travel, the GitHub default-branch lookup
  // included (review round 1), so the guard steps aside.
  if (options.isRemoteSyncEnabled !== undefined && !options.isRemoteSyncEnabled()) return null;
  const git = options.git ?? defaultGit;
  const repo = typeof args.repo === "string" && args.repo.trim() ? args.repo : undefined;
  const remote = remoteName(args.remote);
  // A malformed name is the tool's to reject, with its own message.
  if (remote === null) return null;
  let all: Awaited<ReturnType<AutofixStore["all"]>>;
  try {
    all = await new AutofixStore(options.stateDir()).all();
  } catch {
    return null;
  }
  const slugsOn = autofixEnabledSlugs(all);
  if (slugsOn.length === 0) return null;
  // `git push <remote>` writes to every push URL, so every one is checked
  // (review round 1): a guarded repository behind the second URL counts.
  const urls = await readLines(git, repo, ctx, ["remote", "get-url", "--push", "--all", remote]);
  if (urls.length === 0) return null;
  const branches = await pushTargets(args.branch, git, repo, ctx);
  if (branches === null) return null;
  for (const url of urls) {
    const ref = parseGithubRemote(url);
    if (ref === null) {
      const remoteHead = await readRemoteHead(git, repo, ctx, remote);
      const decision = decideUnrecognisedRemotePush({ url: quotableUrl(url), branches, autofixSlugs: slugsOn, remoteHead });
      if (!decision.ok) return refusal(decision, { url: quotableUrl(url), remote, branches, remoteHead, autofixRepos: slugsOn });
      continue;
    }
    const slug = formatRepoSlug(ref);
    const autofixPrs = enabledAutofixPrs(all, slug);
    if (autofixPrs.length === 0) continue;
    const defaultBranch = await readDefaultBranch(ref, remote, repo, ctx, options, git);
    for (const branch of branches) {
      const decision = decideAutofixDefaultBranchPush({ repoSlug: slug, branch, autofixPrs, defaultBranch });
      if (!decision.ok) return refusal(decision, { repo: slug, remote, branch, defaultBranch, autofixPrs });
    }
  }
  return null;
}

function refusal(
  decision: { refused: string; reason: string },
  facts: Record<string, unknown>,
): CompressedToolResult {
  return compressToolResult({
    tool: TOOL,
    status: "error",
    output: decision.reason,
    details: { refused: decision.refused, ...facts },
  });
}
