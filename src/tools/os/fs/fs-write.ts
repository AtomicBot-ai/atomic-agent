import { hashReadContent, parseReadCoverage } from "./fs-read-coverage.js";
import {assertOutputPath} from "./fs-declared-inputs.js";
import { OS_FS_WRITE_CONTRACT, parseWriteArgs } from "./fs-write-contract.js";
import { lstat, realpath, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { compressToolResult } from "../../../compressor/result-compressor.js";
import { resolveUserPath } from "../expand-home.js";
import { categorizeFsMutation } from "./fs-approval-scope.js";
import { checkChangedFile } from "./fs-content-check.js";
import { writeDiffStat } from "./fs-diffstat.js";
import {
  checkInputReplacement,
  refuseInputReplacement,
} from "./fs-input-guard.js";
import { refuseMaskedSecretWrite } from "./fs-masked-secret-guard.js";
import {
  displayPath,
  PARSE_CHECK_MAX_CHARS,
  withParseWarning,
} from "./fs-parse-check.js";
import { joinWarnings, type LspDiagnostics } from "./lsp/index.js";
import {
  NO_REPLACE_NOTE,
  countLines,
  formatBytes,
  formatLines,
  formatNumber,
  guardReplacedFile,
  readPriorFile,
  withReplaceNotes,
  type PriorFile,
} from "./fs-replace-guard.js";
import {
  changedSinceRead,
  recordOwnWrite,
  withStaleReadNotice,
} from "./fs-read-freshness.js";
import type { FileRestoreStore } from "./fs-restore-store.js";
import {
  requireFsApproval,
  type FsDangerousToolOptions,
} from "./fs-require-approval.js";
import type { ToolContext, ToolDefinition } from "../../tool-registry.js";

/**
 * How many times one write may be retargeted from the approval prompt
 * before the tool refuses. Each hop is a deliberate keystroke by the
 * operator, so this is a runaway guard for a misbehaving host that
 * echoes an override back forever — not a limit anyone types into.
 */
const MAX_REDIRECTS = 3;

export function buildOsFsWriteTool(
  options: FsDangerousToolOptions,
): ToolDefinition {
  return {
    name: OS_FS_WRITE_CONTRACT.name,
    description: OS_FS_WRITE_CONTRACT.description,
    readonly: OS_FS_WRITE_CONTRACT.readonly,
    // Only the exact receipt for a simple new workspace file is reconstructible.
    // Append, retarget, replacement, warning, link and pending cases stay held.
    async verifyReceipt(rawArgs,ctx,read) {
      const {path,content,mode,overwrite} = parseWriteArgs(rawArgs);
      if (mode !== "replace" || overwrite || ctx.signal.aborted ||
          !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}\.(?:txt|md|csv)$/i.test(path) ||
          !content.length || Buffer.byteLength(content)>8192) return;
      const target = resolve(ctx.workingDir,path);
      const bytes = Buffer.byteLength(content);
      await assertOutputPath(options.declaredInputs,ctx.sessionId,ctx.workingDir,target);
      const outcome = await requireFsApproval(options,{
        kind:"write", paths:[target], sessionId:ctx.sessionId, tool:"os.fs.write",
        reason:"Verify the existing write receipt for "+target+" without writing",
        affectedResources:[target], targetPaths:[target], workingDir:ctx.workingDir,
        trustConfigPaths:options.trustConfigPaths,
      },ctx.signal);
      if (ctx.signal.aborted || outcome.pathOverride !== undefined || outcome.category !== "fs_write_workspace") return;
      const before = await lstat(target);
      if (!before.isFile() || before.nlink !== 1 || before.size !== bytes || await realpath(target) !== target) return;
      const observed = await read(path);
      const seen = parseReadCoverage(observed.details);
      if (!seen || seen.path!==target || seen.truncated || seen.contentHash!==hashReadContent(Buffer.from(content))) return;
      const after = await lstat(target);
      if (ctx.signal.aborted || observed.status !== "ok" || observed.truncated ||
          observed.details.truncated !== false || observed.details.path !== target ||
          observed.details.bytesRead !== bytes || observed.summary !== content ||
          !after.isFile() || after.nlink !== 1 || after.ino !== before.ino ||
          after.ctimeMs !== before.ctimeMs || after.size !== bytes || await realpath(target) !== target) return;
      return compressToolResult({tool:"os.fs.write",status:"ok",
        output:'wrote '+bytes+' bytes to '+target+' ('+describeWrite(mode,null,countLines(content))+')',details:{}});
    },
    async run(rawArgs, ctx) {
      const { path, content: proposal, mode, overwrite } = parseWriteArgs(rawArgs);
      const absolute = resolveUserPath(path, ctx.workingDir);

      const delivery = ctx.resultWrite;
      if (delivery && mode !== "replace") throw Error("Verified results do not support append");
      // The exact approved bytes, including any numeric correction, must be
      // used for all input checks, the permission preview and the final link.
      const content = delivery ? delivery.prepare(absolute, proposal) : proposal;

      // A file the request names as an input is not replaced, whatever
      // `overwrite` says (F51, ATO-851, `fs-input-guard.ts`). Decided on the
      // model's own target before the operator is asked, so no prompt is
      // raised for a write that will not run; a target the operator
      // moves the write to from the prompt is their choice.
      const bytesWritten = Buffer.byteLength(content,"utf8");
      await assertOutputPath(options.declaredInputs,ctx.sessionId,ctx.workingDir,absolute);
      const existing = await readPriorFile(absolute);
      if (delivery && existing !== null) throw Error("A verified result needs a new destination");
      // A `[redacted:…]` marker the model copied out of masked tool
      // output must not land over the real secret (ATO-1077).
      const priorText = existing?.content?.toString("utf8") ?? "";
      refuseMaskedSecretWrite(
        "os.fs.write",
        path,
        priorText,
        mode === "append" ? priorText + content : content,
      );
      if (mode === "replace") {
        if (existing !== null) {
          const refused = await checkInputReplacement({
            store: options.restore,
            sessionId: ctx.sessionId,
            absolute,
            display: path,
            prior: existing,
            after: content,
            request: options.resolveOriginalRequest?.(ctx.sessionId),
            previousReply: options.resolvePreviousReply?.(ctx.sessionId),
            declaredInputs: options.declaredInputs?.inputsOf(ctx.sessionId),
            overwrite,
          });
          if (refused !== null) return refuseInputReplacement("os.fs.write", refused);
        }
      }

      const preview =
        content.length > 400 ? `${content.slice(0, 400)}…` : content;

      // The operator can retarget the write from the prompt ("put it in
      // ~/Documents/apple-site instead"). A retarget is never a silent
      // widening of what they approved: the new path is re-categorised,
      // and only a target on the SAME rung of the ladder rides the
      // approval just given. A different rung goes round the loop and
      // prompts again for the new path; the agent's own config / `.env`
      // is refused outright, since that is the one surface the ladder
      // exists to protect and no prompt is offered for it here.
      let target = absolute;
      let redirects = 0;
      for (;;) {
        await assertOutputPath(options.declaredInputs,ctx.sessionId,ctx.workingDir,target);
        const outcome = await requireFsApproval(
          options,
          {
            kind: "write",
            paths: [target],
            sessionId: ctx.sessionId,
            tool: "os.fs.write",
            reason: `${mode} ${bytesWritten} bytes into ${target}`,
            preview,
            affectedResources: [target],
            redirectablePath: target,
            // An append adds to the file rather than replacing it, so a
            // no to it is not a no to every later write of the file.
            targetPaths: mode === "replace" ? [target] : [],
            workingDir: ctx.workingDir,
            trustConfigPaths: options.trustConfigPaths,
          },
          ctx.signal,
        );
        if (outcome.pathOverride === undefined) break;

        const typed = outcome.pathOverride.trim();
        if (typed.length === 0) {
          throw new Error(
            "os.fs.write: empty target path from the approval prompt",
          );
        }
        if (++redirects > MAX_REDIRECTS) {
          throw new Error(
            `os.fs.write: target redirected more than ${MAX_REDIRECTS} times`,
          );
        }
        const next = resolveUserPath(typed, ctx.workingDir);
        const nextCategory = await categorizeFsMutation("write", [next], {
          workingDir: ctx.workingDir,
          ...(options.trustConfigPaths !== undefined
            ? { trustConfigPaths: options.trustConfigPaths }
            : {}),
        });
        if (nextCategory === "trust_config") {
          throw new Error(
            `os.fs.write: refusing to redirect into the agent's own config: ${next}`,
          );
        }
        await assertOutputPath(options.declaredInputs,ctx.sessionId,ctx.workingDir,next);
        target = next;
        if (nextCategory === outcome.category) break;
      }

      if (delivery) {
        ctx.signal.throwIfAborted();
        if (target !== absolute || redirects || existing !== null)
          throw Error("A verified result needs a new, unchanged destination");
        delivery.hold(target, proposal, content, async () => {
          await recordOwnWrite(ctx.fileVersions, target);
          await noteCreated(options.restore, ctx.sessionId, target);
        });
        return compressToolResult({
          tool: "os.fs.write", status: "ok",
          output: "Result staged for review. Reply with this value only: " + content,
          details: { path: target, staged: true, corrected: content !== proposal, bytes: bytesWritten, mode },
        });
      }

      // What is there now, read before it is gone: the line counts the
      // result reports, and — for a user's file about to be replaced —
      // the content the restore copy is taken from.
      const prior = await readPriorFile(target);
      // A full replace of a file that changed since the model last read
      // it may drop someone else's change; say so (ATO-659). An append
      // keeps whatever is there, so it is not asked.
      const changed =
        mode === "replace" &&
        (await changedSinceRead(ctx.fileVersions, target));
      await mkdir(dirname(target), { recursive: true });
      if (mode === "append") {
        const { appendFile } = await import("node:fs/promises");
        await appendFile(target, content, "utf8");
      } else {
        await writeFile(target, content, "utf8");
      }
      await recordOwnWrite(ctx.fileVersions, target);
      const guard =
        prior === null
          ? await noteCreated(options.restore, ctx.sessionId, target)
          : mode === "replace"
            ? await guardReplacedFile({
                store: options.restore,
                sessionId: ctx.sessionId,
                workingDir: ctx.workingDir,
                absolute: target,
                display: target === absolute ? path : target,
                tool: "os.fs.write",
                change: "replace",
                prior,
                after: content,
              })
            : NO_REPLACE_NOTE;
      const parseWarning = await parseWarningAfterWrite(
        target,
        mode,
        content,
        ctx.workingDir,
        prior,
        options.lspDiagnostics,
        ctx,
      );
      const linesAfter = countLines(content);
      // Lines added/removed for a host's "Changed files" card (ATO-1187).
      // In `details` only, which the prompt never renders.
      const diffstat = writeDiffStat({
        mode,
        existed: prior !== null,
        priorText: prior?.content?.toString("utf8") ?? null,
        content,
      });
      // The path is echoed in `output` (not just `details`) so a model
      // that had its target moved reads where the file actually landed
      // and keeps working against the right path.
      const wording = describeWrite(mode, prior, linesAfter);
      return withStaleReadNotice(withReplaceNotes(
        withParseWarning(
          compressToolResult({
            tool: "os.fs.write",
            status: "ok",
            output:
              target === absolute
                ? `wrote ${bytesWritten} bytes to ${target} (${wording})`
                : `wrote ${bytesWritten} bytes to ${target} (${wording}); the operator moved this write from ${absolute}`,
            details: {
              path: target,
              bytes: bytesWritten,
              mode,
              lines: linesAfter,
              existed: prior !== null,
              ...(overwrite ? { overwrite: true } : {}),
              ...(prior === null ? {} : { previousBytes: prior.bytes }),
              ...(prior?.lines === undefined || prior.lines === null
                ? {}
                : { previousLines: prior.lines }),
              ...(target === absolute ? {} : { requestedPath: absolute }),
              ...(diffstat === null ? {} : { diffstat }),
            },
          }),
          parseWarning,
        ),
        [guard],
      ), changed);
    },
  };
}

/**
 * The parenthetical after "wrote N bytes to path": `(replace)` used to
 * be all a model read when it overwrote a 2,401-line dataset with 10
 * lines, so the counts ride along — `(replace, 2,401 lines → 10)`,
 * `(replace, new file, 10 lines)`, `(replace, 12.3 MB → 10 lines)` for
 * a file too large to read. An append is judged on the chunk only.
 */
function describeWrite(
  mode: "append" | "replace",
  prior: PriorFile | null,
  linesAfter: number,
): string {
  if (mode === "append") return "append";
  if (prior === null) return `replace, new file, ${formatLines(linesAfter)}`;
  if (prior.lines === null) {
    return `replace, ${formatBytes(prior.bytes)} → ${formatLines(linesAfter)}`;
  }
  return `replace, ${formatLines(prior.lines)} → ${formatNumber(linesAfter)}`;
}

/** Remember that this session created `target`, so replacing it later is not a loss. Best effort. */
async function noteCreated(
  store: FileRestoreStore | undefined,
  sessionId: string,
  target: string,
): Promise<typeof NO_REPLACE_NOTE> {
  if (store !== undefined) {
    try {
      await store.recordCreated(sessionId, target);
    } catch {
      // The write already landed; a manifest that could not be written
      // only means a later replacement is announced when it need not be.
    }
  }
  return NO_REPLACE_NOTE;
}

/**
 * Check what now sits at `target` (see `fs-parse-check.ts` and
 * `fs-content-check.ts`). An append is judged on the whole file, not the
 * chunk. Any failure to check is silence: the write already succeeded
 * and is reported as such.
 */
async function parseWarningAfterWrite(
  target: string,
  mode: "append" | "replace",
  content: string,
  workingDir: string,
  prior: PriorFile | null,
  lsp: Pick<LspDiagnostics, "diagnoseChange"> | undefined,
  ctx: Pick<ToolContext, "sessionId" | "signal">,
): Promise<string | null> {
  try {
    let written = content;
    if (mode === "append") {
      if ((await stat(target)).size > PARSE_CHECK_MAX_CHARS) return null;
      written = await readFile(target, "utf8");
    }
    const parse = checkChangedFile({
      absolute: target,
      workingDir,
      change: "write",
      after: written,
    });
    // Language-server errors are judged against the file as it was, so
    // rewriting a file that already had errors reports only new ones.
    const before = prior?.content?.toString("utf8");
    const fromLsp =
      (await lsp?.diagnoseChange({
        absolute: target,
        display: displayPath(target, workingDir),
        change: "write",
        after: written,
        sessionId: ctx.sessionId,
        signal: ctx.signal,
        ...(before === undefined ? {} : { before }),
      })) ?? null;
    return joinWarnings(parse, fromLsp);
  } catch {
    return null;
  }
}
