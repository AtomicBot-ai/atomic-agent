import {
  requireApproval,
  requireGuardOnShortcut,
  savedRuleOverridesScope,
  type DangerousToolOptions,
} from "../../../approval/dangerous-tool.js";
import type { ApprovalCategory } from "../../../approval/approval-level.js";
import { getProjectApprovalRulesPath } from "../../../approval/approval-rules-store.js";
import { getProjectGuardPath } from "../../../approval/guard-rules.js";
import {
  categorizeFsMutation,
  type FsMutationKind,
} from "./fs-approval-scope.js";
import type { DeclaredInputsRegistry } from "./fs-declared-inputs.js";
import { realSensitiveWriteTargets, sensitiveWriteReason } from "./sensitive-write-targets.js";
import type { FileRestoreStore } from "./fs-restore-store.js";
import type { LspDiagnostics } from "./lsp/index.js";

/**
 * `DangerousToolOptions` plus the injected trust-config surface every
 * filesystem-mutating tool needs. The bootstrap resolves the paths once
 * (`getTrustConfigPaths` in `src/config/config-file.ts`) and passes them
 * through `registerOsTools` into each fs tool factory; the tools never
 * read `getConfig()` themselves.
 */
export interface FsDangerousToolOptions extends DangerousToolOptions {
  /**
   * Absolute paths of the agent's trust config (`config.json`, `.env`).
   * Undefined / empty disables the trust-config guard. Injected — never
   * derived inside the tools layer.
   */
  trustConfigPaths?: readonly string[];
  /**
   * Where a replaced user file's previous content is kept — shared by
   * every session on the same working directory — and which files each
   * session created (`fs-replace-guard.ts`). Built by `registerOsTools`
   * from `stateDir`; omitted (embedders, tests) turns the replace guard
   * off and leaves `os.fs.restore` with nothing to restore.
   */
  restore?: FileRestoreStore;
  /**
   * The operator's request behind the turn now running on a session —
   * the record `executeTurn` keeps for the workers' briefs — read by
   * `os.fs.write` to tell an input the request names from any other
   * file (`fs-input-guard.ts`). Omitted (embedders, tests) turns that
   * refusal off; the F36 guard is unaffected.
   */
  resolveOriginalRequest?: (sessionId: string) => string | undefined;
  /**
   * The agent's reply just before the user's message that started the
   * turn now running on a session (a worker's: its parent's), read by
   * `os.fs.write` so a plain yes to "Replace sales.csv?" replaces that
   * file (ATO-860). Omitted: only the user's own words lift the refusal.
   */
  resolvePreviousReply?: (sessionId: string) => string | undefined;
  /**
   * The files a fan-out's contract declared as inputs for a worker
   * session (`fs-declared-inputs.ts`), which `os.fs.write` never
   * replaces. Omitted declares nothing.
   */
  declaredInputs?: Pick<DeclaredInputsRegistry, "inputsOf"> & Partial<Pick<DeclaredInputsRegistry, "outputsOf">>;
  /**
   * Language-server diagnostics after a write, edit or patch (ATO-503,
   * `lsp/`): the errors the change added, appended to the parse
   * warning. Built by `registerOsTools` only when `tools.lsp.enabled`;
   * omitted (the default, embedders, tests) says nothing.
   */
  lspDiagnostics?: Pick<LspDiagnostics, "diagnoseChange">;
}

/**
 * Everything a filesystem mutation needs to route itself through the
 * approval gate. Deliberately carries the scope inputs (`workingDir`,
 * `trustConfigPaths`) next to the prompt copy so a call site cannot
 * half-wire the ladder — categorisation and the gate call happen together
 * or not at all.
 */
export interface FsApprovalRequest {
  /**
   * Which mutation this is. Selects the categorisation branch:
   *  - `write` (os.fs.write / edit / patch) → workspace / home / other,
   *    or `trust_config` when a target is the agent's own config / `.env`.
   *  - `trash` (os.fs.trash) → `fs_trash` inside workspace or home,
   *    `trust_config` on a config / `.env` target, else `other`.
   *  - `extract` (os.fs.archive.extract) → `fs_write_home` inside
   *    workspace or home (extraction lands at level 3, not 2), else
   *    `other`; `trust_config` when `destDir` is inside a trusted
   *    directory or holds a trust path.
   */
  kind: FsMutationKind;
  /**
   * Absolute target path(s). For `extract` this is the single `destDir`;
   * for the others it is every file the call would touch. The weakest
   * scope wins, and a single trust-config match makes the whole call
   * `trust_config` (see `categorizeFsMutation`).
   */
  paths: readonly string[];
  sessionId: string;
  tool: string;
  reason: string;
  preview?: string;
  affectedResources?: string[];
  /** Session working directory — the workspace root for scope resolution. */
  workingDir: string;
  /**
   * Absolute paths of the agent's trust surface (`config.json`, `.env`),
   * injected from the bootstrap. Omitted / empty disables the guard.
   * Never re-derived inside the tools layer.
   */
  trustConfigPaths?: readonly string[];
  /**
   * Absolute path the operator may retarget from the prompt. Set only
   * by `os.fs.write`, whose destination is a free choice; an edit or a
   * patch acts on a file the model picked for a reason, so redirecting
   * those would be nonsense rather than a feature.
   */
  redirectablePath?: string;
  /**
   * Files the call would replace or remove as a whole, for the gate's
   * same-turn denial rule (`ApprovalRequest.targetPaths`): set by
   * `os.fs.write` replacing a file, `os.fs.trash` and `os.fs.restore`.
   * None by default — an edit or a patch changes part of a file (a no
   * to one hunk is not a no to the next), `extract` names a destination
   * directory and a git verb its repository.
   */
  targetPaths?: readonly string[];
}

/**
 * What the funnel reports back once a request survives the gate.
 */
export interface FsApprovalOutcome {
  /**
   * The category the operator actually approved. Callers that accept a
   * retarget compare it against the new path's category: an equal rung
   * needs no second prompt, a different one does.
   */
  category: ApprovalCategory;
  /** Raw retarget as typed, when the operator supplied one. */
  pathOverride?: string;
}

/**
 * Single funnel every fs-mutation tool routes its approval through. It
 * categorises the mutation (scope + trust-config guard) and hands the
 * result to the shared `requireApproval`, so the ladder wiring lives in
 * one place: a new mutate-tool calls this and cannot forget the
 * `trust_config` guard or classify against the wrong scope inputs.
 *
 * Categorisation reads the filesystem (realpath / lstat) and there is an
 * await before the tool's actual write, so a TOCTOU window exists in
 * principle (a symlink swapped in between here and the write could
 * redirect it). Not exploitable under the strictly-sequential agent loop
 * — nothing else in the session runs between the two — but a future with
 * intra-turn parallelism must re-categorise (or open with `O_NOFOLLOW` +
 * recheck) right before writing rather than trusting this verdict.
 */
export async function requireFsApproval(
  options: DangerousToolOptions,
  request: FsApprovalRequest,
  signal: AbortSignal,
): Promise<FsApprovalOutcome> {
  // The project's saved rules live in the workspace, but editing them
  // changes what the agent may do next. An extract never matches by file
  // (its one path is the destination), so the extract tool passes the
  // rules file itself when the archive contains it.
  const trustConfigPaths =
    request.kind === "extract"
      ? request.trustConfigPaths
      : [
          ...(request.trustConfigPaths ?? []),
          getProjectApprovalRulesPath(request.workingDir),
          // The project's security rules (ATO-2111): only additive, but
          // deleting them would drop what they add.
          getProjectGuardPath(request.workingDir),
        ];
  const category = await categorizeFsMutation(request.kind, request.paths, {
    workingDir: request.workingDir,
    ...(trustConfigPaths !== undefined ? { trustConfigPaths } : {}),
  });
  // A fan-out the operator authorised once covers every write its
  // workers make inside the directory that prompt named — except the
  // agent's own trust surface. `trust_config` is never grantable by any
  // other route either (`GRANTABLE_CATEGORY`), and a fan-out whose scope
  // happens to contain `config.json` or `.env` must not become the way
  // around that: the operator approved a directory of work, not a
  // change to what the agent is allowed to do next.
  //
  // Nor a file the user declined this turn: a worker writing it under
  // the fan-out's yes would be the way round their no, so that call goes
  // to the gate, which refuses it (`ApprovalGate.hasDeclinedTarget`).
  //
  // Nor a call a saved deny or ask rule covers: the scope speaks for a
  // directory, the rule for this action.
  const targetPaths = request.targetPaths ?? [];
  // A shell startup file, the SSH folder or a credential file in home
  // asks at every level, bypass and fan-out scopes included (ATO-2505).
  // Symlinks are followed, as the category does, and the home folder
  // itself counts (an extract or copy into it).
  const sensitive = await realSensitiveWriteTargets(request.paths, request.workingDir);
  if (
    sensitive.length === 0 &&
    category !== "trust_config" &&
    options.approvals.fanoutScopes.allows(request.sessionId, request.paths) &&
    !(
      options.approvals.hasDeclinedTarget?.({
        sessionId: request.sessionId,
        tool: request.tool,
        category,
        targetPaths: [...targetPaths],
      }) ?? false
    ) &&
    !savedRuleOverridesScope(options.approvals, {
      sessionId: request.sessionId,
      tool: request.tool,
      category,
      targetPaths: [...targetPaths],
      ...(request.affectedResources !== undefined
        ? { affectedResources: request.affectedResources }
        : {}),
      workdir: request.workingDir,
    })
  ) {
    // The fan-out's yes does not cover the person's security rules (ATO-2111).
    await requireGuardOnShortcut(
      options,
      {
        sessionId: request.sessionId,
        tool: request.tool,
        category,
        reason: request.reason,
        ...(request.preview !== undefined ? { preview: request.preview } : {}),
        ...(request.affectedResources !== undefined
          ? { affectedResources: request.affectedResources }
          : {}),
        workdir: request.workingDir,
        targetPaths,
      },
      signal,
    );
    return { category };
  }
  const outcome = await requireApproval(
    options,
    {
      sessionId: request.sessionId,
      tool: request.tool,
      category,
      reason:
        sensitive.length === 0
          ? request.reason
          : `${request.reason} (${sensitiveWriteReason(sensitive)})`,
      ...(sensitive.length > 0
        ? {
            askEveryLevel: true as const,
            securityFinding: {
              rule: "dangerous.write_startup_file",
              reason: sensitiveWriteReason(sensitive),
              confidence: 1,
            },
          }
        : {}),
      ...(request.preview !== undefined ? { preview: request.preview } : {}),
      ...(request.affectedResources !== undefined
        ? { affectedResources: request.affectedResources }
        : {}),
      ...(request.redirectablePath !== undefined
        ? { redirectablePath: request.redirectablePath }
        : {}),
      targetPaths,
    },
    signal,
  );
  return {
    category,
    ...(outcome.pathOverride !== undefined
      ? { pathOverride: outcome.pathOverride }
      : {}),
  };
}
