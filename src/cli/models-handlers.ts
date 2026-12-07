import { getConfig, resetConfigCache } from "../config/index.js";
import {
  ensureUserConfigFileSync,
  writeUserConfigFileSync,
} from "../config/config-file.js";
import { removeCustomModel } from "../config/custom-models-store.js";
import type { UserConfigFile } from "../config/config-schema.js";
import type { LocalModelDef, LocalModelId } from "../local-llm/catalog/models-catalog.js";
import { draftToPullAfter } from "./models-pull-draft.js";
import {
  checkForBackendUpdate,
  describeServerFault,
  downloadBackend,
  downloadEmbeddingModel,
  downloadJobId,
  downloadMmproj,
  DownloadGaveUpError,
  downloadModel,
  writeDownloadNotify,
  EMBEDDING_MODELS_CATALOG,
  fallBackToCpuBackend,
  formatGgufSize,
  readLogTail,
  resolveLogFilePath,
  getConfiguredBackendVariant,
  getDaemonStatus,
  getEmbeddingDaemonStatus,
  getEmbeddingModelDef,
  getLocalModelDef,
  isBackendDownloaded,
  isDownloadJobLive,
  isEmbeddingModelDownloaded,
  isKnownEmbeddingModelId,
  isKnownLocalModelId,
  isMmprojDownloaded,
  isModelDownloaded,
  isOfferedOnEngine,
  engineRunsModel,
  engineTooOldMessage,
  quantWarningForModelFile,
  resolveChatModelWeightsPath,
  engineRequirementNote,
  isWindowsArm64,
  listLocalModels,
  AUTO_UPDATE_RECHECK_MS,
  describeUnlistedDevices,
  managedDeviceSource,
  managedDeviceTable,
  maybeAutoUpdateBackend,
  probeManagedDevices,
  readBackendVersion,
  readDownloadJob,
  readLaunchRecord,
  loraAdapterForModel,
  DEFAULT_HF_ENDPOINT,
  huggingFaceEndpointHost,
  readPartialDownload,
  resolveDownloadConnections,
  resolveHuggingFaceEndpoint,
  removeModel,
  spawnDownloadWorker,
  resolveChatTemplatePath,
  resolveDownloadAsset,
  resolveManagedDevice,
  resolveMmprojFilePath,
  resolveModelFilePath,
  resolvePlatformAsset,
  resolveServerBinPath,
  shouldFallBackToCpuBackend,
  coreEmbeddingEngineRequired,
  CORE_CPU_FALLBACK_LINE,
  CORE_CPU_RECORDED_LINE,
  coreCpuFallbackApplies,
  fallBackToCoreCpuBuild,
  revertCoreCpuFallback,
  type CoreCpuSwap,
  holdEmbeddingForLowMemory,
  LOW_MEMORY_EMBEDDING_NOTE,
  startChatAndEmbeddingDaemons,
  startEmbeddingDaemon,
  withChatStartPending,
  stopChatAndEmbeddingDaemons,
  stopDaemon,
  WINDOWS_ARM64_NO_BACKEND_MESSAGE,
  wantedAssetForInstalled,
  type DownloadJobKind,
  type DownloadJobMode,
  type DownloadNotifyChannel,
  modelsDirUnreachableMessage,
  unreachableModelsDir,
} from "../local-llm/index.js";
import { CORE_FALLBACK_LINE, CoreUnavailableError, shouldFallBackFromCore, type CoreFailureInfo } from "../local-llm/core/core-errors.js";
import { retireIdleCore } from "../local-llm/core/core-sessions.js";
import { isCoreOperationBusy } from "../local-llm/core/core-operation.js";
import { activeCoreVersion, CORE_VERSION } from "../local-llm/core/core-state.js";
import { selectManagedEngine } from "../local-llm/engine-selection.js";
import { persistManagedEngine } from "./models-engine.js";
import { clearChatPortForStart, clearEmbeddingPortForStart } from "./models-start-port-clearance.js";
import { reportLocalEngineFailed } from "../analytics/index.js";
import { getAppVersion } from "../version.js";

/** What `start` and `start-embedding` print when the memory model is held back (ATO-379). */
const LOW_MEMORY_EMBEDDING_LINE = `embedding: skipped (low memory) — ${LOW_MEMORY_EMBEDDING_NOTE}\n`;

/**
 * Report an Atomic Core failure the command is about to print
 * (`local_engine_failed`): fixed words only, bounded, never throws. The
 * desktop drives local models through these commands, so this is where
 * its failures are counted too.
 */
async function reportCoreFailure(failure: CoreFailureInfo | null | undefined): Promise<void> {
  if (!failure) return;
  const cfg = getConfig();
  await reportLocalEngineFailed({
    stateDir: cfg.paths.stateDir,
    version: getAppVersion(),
    enabled: cfg.analytics.enabled,
    context: { engine: "atomic-core", stage: failure.stage, reasonCode: failure.reasonCode },
  });
}

function coreFailureOf(err: unknown): CoreFailureInfo | null {
  return err instanceof CoreUnavailableError ? err.info : null;
}

/**
 * This computer has no Atomic Core build (`no_backend`, `unsupported`):
 * switch it to the llama-server engine once, with one line, and install
 * llama.cpp when it is missing (the caller has already reported
 * `local_engine_failed`),
 * so the command can go on to start the model. False, changing nothing,
 * for any other failure (a retryable one keeps Core and its retry hint) or
 * when the switch is refused (a model still running).
 */
async function fallBackFromCore(
  dataDir: string,
  failure: CoreFailureInfo | null | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  const cfg = getConfig();
  if (cfg.localModels.managed.engine !== "atomic-core" || !shouldFallBackFromCore(failure)) return false;
  try {
    await selectManagedEngine(dataDir, cfg.localModels.managed.port, cfg.localModels.embeddings.port,
      () => persistManagedEngine(cfg.paths.userConfigFile, "llama-server"));
  } catch (e) {
    process.stderr.write(`note: could not switch to the llama.cpp engine — ${e instanceof Error ? e.message : String(e)}\n`);
    return false;
  }
  process.stderr.write(`${CORE_FALLBACK_LINE}\n`);
  // Core may have been started for the attempt; it serves nothing now.
  await retireIdleCore(dataDir);
  if (!isBackendDownloaded(dataDir, "llama-server")) {
    await downloadBackend(dataDir, {
      engine: "llama-server",
      signal,
      onProgress: (p: number, t: number, tot: number) => {
        const line = renderPullProgress("backend zip", p, t, tot);
        if (process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(79)}`);
        else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
      },
    });
    if (process.stderr.isTTY) process.stderr.write("\n");
  }
  return true;
}

function backendProgressLabel(): string {
  return getConfig().localModels.managed.engine === "atomic-core" ? "Atomic Chat engine" : "backend zip";
}

export function readCliOption(
  args: string[],
  name: string,
): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  return args[i + 1];
}

export {
  formatGb,
  renderPullProgress,
  renderPullRetry,
} from "./pull-progress.js";
import { renderPullProgress, renderPullRetry } from "./pull-progress.js";
import { formatStatusContextLine } from "./models-status-context.js";
import { roundTokensPerSecond } from "../prompt/fusion-machine-facts.js";
import { resolveLocalLegRole, resolveRunMode } from "../llm/run-mode/index.js";
import { resolveLlmConfig } from "../llm/provider/registry/provider-types.js";
import {
  describeProjectorSkipped,
  followDownloadJob,
} from "./models-downloads.js";

export async function runLocalModelsList(): Promise<number> {
  const cfg = getConfig();
  const dataDir = cfg.paths.localModelsDataDir;
  // ATO-2503: models on an unplugged disk are not "not downloaded".
  const offDisk = unreachableModelsDir();
  if (offDisk !== null) process.stderr.write(`note: ${modelsDirUnreachableMessage(offDisk)}\n`);
  process.stdout.write(
    "ID                   | FAMILY   | SIZE   | CONTEXT | DL  | ACTIVE\n",
  );
  // Curated catalog plus the operator's own Hugging Face additions —
  // a model added on first run must show up (and be markable active)
  // in the same list as the curated ones.
  const engineTag = readBackendVersion(dataDir, cfg.localModels.managed.engine)?.tag;
  for (const m of listLocalModels()) {
    const downloaded = isModelDownloaded(dataDir, m);
    const dl = downloaded ? "yes" : offDisk !== null && !m.localPath ? "?" : "no";
    const active =
      cfg.localModels.managed.modelId === m.id &&
      cfg.localModels.mode === "managed"
        ? "*"
        : " ";
    // ATO-4069: a model this engine cannot load is left out until it can.
    // External mode runs the person's own server, whose build is unknown:
    // the model is listed with what engine it needs.
    const external = cfg.localModels.mode === "external";
    if (!external && !isOfferedOnEngine(m, engineTag, downloaded || active === "*")) continue;
    const note = external ? engineRequirementNote(m) : undefined;
    process.stdout.write(
      `${m.id.padEnd(20)} | ${m.family.padEnd(8)} | ${m.sizeLabel.padEnd(6)} | ${m.contextLabel.padEnd(7)} | ${dl.padEnd(3)} | ${active}${note ? ` (${note})` : ""}\n`,
    );
  }
  return 0;
}

/**
 * `models pull <id> [--background] [--mmproj]`. A live background
 * worker for the same model is followed rather than raced; an
 * interrupted one is resumed in the foreground (or re-spawned with
 * `--background`) from its partial file.
 */
export async function runLocalModelsPull(args: string[]): Promise<number> {
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const idArg = positionalArgs(args)[0];
  if (!idArg || !isKnownLocalModelId(idArg)) {
    process.stderr.write(
      `unknown model id. Valid: ${listLocalModels()
        .map((m) => m.id)
        .join(", ")}\n`,
    );
    return 1;
  }
  const m = getLocalModelDef(idArg);
  const dataDir = getConfig().paths.localModelsDataDir;
  if (m.localPath) {
    // Added from disk: there is nothing to fetch, only a file to find.
    if (isModelDownloaded(dataDir, m)) {
      process.stderr.write(`${m.id} is a local file: ${m.localPath}\n`);
      return 0;
    }
    process.stderr.write(`${m.id}: local file not found: ${m.localPath}\n`);
    return 1;
  }
  // ATO-4069: no download of a model the installed engine cannot load.
  const engineTag = readBackendVersion(dataDir, getConfig().localModels.managed.engine)?.tag;
  if (!engineRunsModel(m, engineTag) && !isModelDownloaded(dataDir, m)) {
    // External mode: the person's own server decides; say what it needs.
    if (getConfig().localModels.mode === "external") {
      process.stderr.write(`note: ${m.name} ${engineRequirementNote(m)}; check your server's build\n`);
    } else {
      process.stderr.write(`${engineTooOldMessage(m, engineTag)}\n`);
      return 1;
    }
  }
  const mode: DownloadJobMode =
    flags.has("--mmproj") && m.supportsVision ? "with-mmproj" : "gguf-only";
  if (flags.has("--mmproj") && !m.supportsVision) {
    process.stderr.write(
      `note: ${m.id} is not vision-capable — no mmproj to fetch\n`,
    );
  }

  const notify = parseNotifyFlag(args);
  if (notify !== undefined && !flags.has("--background")) {
    process.stderr.write(
      "--notify only applies to a background pull (add --background)\n",
    );
    return 2;
  }
  const live = readDownloadJob(dataDir, downloadJobId("chat", m.id));
  if (isDownloadJobLive(live)) {
    if (notify !== undefined) armLiveJob(dataDir, live.id, notify);
    process.stderr.write(
      `${m.id} is already downloading in the background (pid ${live.pid}) — following it; Ctrl+C detaches\n`,
    );
    return followDownloadJob(dataDir, live.id);
  }
  if (flags.has("--background")) {
    const draftId = pullDraftFor(m, flags, dataDir);
    if (draftId) {
      process.stderr.write(`its draft model downloads separately: atomic-agent models pull ${draftId} --background\n`);
    }
    return startBackgroundPull({ kind: "chat", modelId: m.id, mode, notify });
  }

  const estTotal = Math.round(m.fileSizeGb * (1024 * 1024 * 1024));
  const tty = process.stderr.isTTY;
  let lastLine = "";
  const progressFor =
    (label: string, est: number) =>
    (percent: number, transferred: number, total: number): void => {
      const line = renderPullProgress(
        label,
        percent,
        transferred,
        total > 0 ? total : est,
      );
      if (tty) {
        process.stderr.write(`\r${line.padEnd(79)}`);
      } else if (percent % 5 === 0 || percent === 100) {
        process.stderr.write(`${line}\n`);
      }
      lastLine = line;
    };
  const onRetry = (info: Parameters<typeof renderPullRetry>[0]): void => {
    process.stderr.write(`${tty ? "\n" : ""}${renderPullRetry(info)}\n`);
  };
  try {
    const partial = readPartialDownload(
      resolveModelFilePath(dataDir, m.id, m.filename),
    );
    const streams = resolveDownloadConnections();
    const mirror =
      resolveHuggingFaceEndpoint() === DEFAULT_HF_ENDPOINT
        ? ""
        : ` via ${huggingFaceEndpointHost()}`;
    const via = `${streams > 1 ? `, ${streams} connections` : ""}${mirror}`;
    process.stderr.write(
      partial
        ? `resuming ${m.id} (${m.filename}, ${m.sizeLabel}${via}) — ${formatGgufSize(partial.transferred)} already on disk\n`
        : `downloading ${m.id} (${m.filename}, ${m.sizeLabel}${via})\n`,
    );
    await downloadModel(dataDir, m, {
      onProgress: progressFor(`${m.filename} (${m.sizeLabel})`, estTotal),
      onRetry,
    });
    if (tty) process.stderr.write(`\n`);
    else if (lastLine) process.stderr.write(`done: ${lastLine}\n`);
    const savedPath = resolveModelFilePath(dataDir, m.id, m.filename);
    process.stdout.write(`done. model saved to ${savedPath}\n`);
    if (
      mode === "with-mmproj" &&
      m.mmprojFilename &&
      !isMmprojDownloaded(dataDir, m)
    ) {
      process.stderr.write(`downloading mmproj ${m.mmprojFilename}\n`);
      try {
        await downloadMmproj(dataDir, m, {
          onProgress: progressFor(
            m.mmprojFilename,
            Math.round((m.mmprojFileSizeGb ?? 1) * (1024 * 1024 * 1024)),
          ),
          onRetry,
        });
        if (tty) process.stderr.write(`\n`);
        process.stdout.write(
          `done. mmproj saved to ${resolveMmprojFilePath(dataDir, m.id, m.mmprojFilename)}\n`,
        );
      } catch (e) {
        // The weights are already saved; a projector the repo stopped
        // serving must not read as a failed pull (same rule as the worker).
        if (tty) process.stderr.write(`\n`);
        process.stderr.write(
          describeProjectorSkipped(
            m.id,
            e instanceof Error ? e.message : String(e),
          ),
        );
      }
    }
    // ATO-2424: the draft model speculative decoding uses, next to it.
    const draftId = pullDraftFor(m, flags, dataDir);
    if (draftId) {
      process.stderr.write(`downloading draft model ${draftId} for speculative decoding (localModels.managed.draftModel)\n`);
      return await runLocalModelsPull([draftId]);
    }
    return 0;
  } catch (e) {
    if (tty) process.stderr.write(`\n`);
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    if (e instanceof DownloadGaveUpError) {
      process.stderr.write(
        `the partial file is kept — 'models pull --background ${m.id}' waits out an outage for days and resumes by itself\n`,
      );
    }
    return 1;
  }
}

/** `draftToPullAfter` for one pull, from the config's `draftModel`. */
function pullDraftFor(m: LocalModelDef, flags: ReadonlySet<string>, dataDir: string): LocalModelId | null {
  return draftToPullAfter(m, {
    draftFlag: flags.has("--draft"),
    preference: getConfig().localModels.managed.draftModel ?? "off",
    isDownloaded: (id) => isModelDownloaded(dataDir, getLocalModelDef(id)),
  });
}

/**
 * Launch the detached worker and hand the terminal back. The record it
 * seeds is what `models downloads` shows a moment later.
 */
/** The arguments that are not flags — nor the value of a flag that takes one. */
export function positionalArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    if (a === "--notify") {
      i += 1;
      continue;
    }
    if (!a.startsWith("--")) out.push(a);
  }
  return out;
}

/**
 * `--notify telegram|discord|email|push` (or `--notify=…`): where the worker
 * reports when the job ends. Absent leaves whatever is already armed.
 */
function parseNotifyFlag(
  args: readonly string[],
): DownloadNotifyChannel | null | undefined {
  const joined = args.find((a) => a.startsWith("--notify="));
  const i = args.indexOf("--notify");
  if (!joined && i < 0) return undefined;
  const raw = joined ? joined.slice("--notify=".length) : args[i + 1];
  if (raw === "off" || raw === "none") return null;
  if (
    raw === "telegram" ||
    raw === "discord" ||
    raw === "email" ||
    raw === "push"
  ) {
    return raw;
  }
  throw new Error(
    `--notify expects telegram, discord, email, push or off; got ${raw === undefined ? "nothing" : JSON.stringify(raw)}`,
  );
}

/** `--notify` on a pull that is already running: re-arm the live job. */
function armLiveJob(
  dataDir: string,
  jobId: string,
  notify: DownloadNotifyChannel | null,
): void {
  writeDownloadNotify(dataDir, jobId, notify);
  process.stderr.write(
    notify ? `ping: ${notify} when it lands\n` : "ping disarmed\n",
  );
}

function startBackgroundPull(input: {
  kind: DownloadJobKind;
  modelId: string;
  mode: DownloadJobMode;
  notify?: DownloadNotifyChannel | null;
}): number {
  const result = spawnDownloadWorker({
    ...input,
    dataDir: getConfig().paths.localModelsDataDir,
  });
  if (result.outcome === "already-running") {
    process.stdout.write(
      `${input.modelId} is already downloading in the background (pid ${result.job.pid})\n`,
    );
    return 0;
  }
  const { job, logPath } = result;
  const ping = input.notify
    ? `  ping:     ${input.notify} when it lands\n`
    : "";
  process.stdout.write(
    `${job.transferredBytes > 0 ? "resuming" : "downloading"} ${job.label} in the background (pid ${job.pid})\n` +
      ping +
      `  progress: atomic-agent models downloads\n` +
      `  follow:   atomic-agent models pull${input.kind === "embedding" ? "-embedding" : ""} ${input.modelId}\n` +
      `  pause:    atomic-agent models downloads pause ${input.modelId}\n` +
      `  cancel:   atomic-agent models downloads cancel ${input.modelId}\n` +
      `  log:      ${logPath}\n` +
      `the download keeps running after this terminal closes.\n`,
  );
  return 0;
}

export async function runLocalModelsUse(
  idArg: string | undefined,
): Promise<number> {
  if (!idArg || !isKnownLocalModelId(idArg)) {
    process.stderr.write(
      `unknown model id. Valid: ${listLocalModels()
        .map((m) => m.id)
        .join(", ")}\n`,
    );
    return 1;
  }
  const cfg = getConfig();
  const path = cfg.paths.userConfigFile;
  const user = ensureUserConfigFileSync(path);
  const st0 = await getDaemonStatus(
    cfg.paths.localModelsDataDir,
    cfg.localModels.managed.port,
  );
  const prevModel = user.localModels.managed.modelId;
  const next: UserConfigFile = {
    ...user,
    localModels: {
      ...user.localModels,
      mode: "managed",
      managed: { ...user.localModels.managed, modelId: idArg },
    },
  };
  writeUserConfigFileSync(path, next);
  resetConfigCache();
  const fresh = getConfig();
  if (st0.running && prevModel !== idArg) {
    process.stderr.write(
      "note: daemon is running with old model. Run `atomic-agent models stop && atomic-agent models start` to apply.\n",
    );
  }
  process.stdout.write(
    `mode: managed\nactive model: ${fresh.localModels.managed.modelId}\nurl: ${fresh.localModels.url}\n`,
  );
  return 0;
}

/**
 * Describe the installed compute backend and flag it when this machine
 * warrants a different one. Every Windows zip ships the same
 * `llama-server.exe`, so without the recorded asset name there is no way
 * to tell a Vulkan install from a CUDA one — which is exactly the state
 * that silently leaves an NVIDIA box enumerating (and offloading to) its
 * integrated GPU.
 */
function describeComputeBackend(installed: string | undefined): string {
  if (installed === undefined) {
    return "unknown (installed before variant tracking) — run 'models update' to refresh";
  }
  let want: string;
  try {
    want = wantedAssetForInstalled(resolveDownloadAsset(), installed);
  } catch {
    return installed;
  }
  if (installed === want) return installed;
  return `${installed} — this machine warrants ${want}; run 'models update'`;
}

export async function runLocalModelsStatus(): Promise<number> {
  const cfg = getConfig();
  if (cfg.localModels.mode === "external") {
    process.stdout.write(
      `mode:           external\nurl:            ${cfg.localModels.url}\n`,
    );
    return 0;
  }
  const dataDir = cfg.paths.localModelsDataDir;
  const ver = readBackendVersion(dataDir, getConfig().localModels.managed.engine);
  const binOk = isBackendDownloaded(dataDir, getConfig().localModels.managed.engine);
  const mid = cfg.localModels.managed.modelId;
  let modelLine = "none";
  if (mid && isKnownLocalModelId(mid)) {
    const m = getLocalModelDef(mid);
    const ok = isModelDownloaded(dataDir, m);
    const offDisk = ok || m.localPath ? null : unreachableModelsDir();
    modelLine = `${mid}  ${ok ? "✓ downloaded" : offDisk !== null ? "✗ models folder not connected" : "✗ not downloaded"}`;
  }
  const st = await getDaemonStatus(dataDir, cfg.localModels.managed.port);
  const health = st.healthy ? "ok" : st.authMismatch ? "key rejected" : st.loading ? "loading" : "down";
  process.stdout.write(`mode:           managed\n`);
  process.stdout.write(`data dir:       ${dataDir}\n`);
  process.stdout.write(
    `backend:        ${ver?.tag ?? "(none)"} (installed ${ver?.downloadedAt ?? "n/a"}), binary ${binOk ? "ok" : "missing"}\n`,
  );
  process.stdout.write(
    `compute:        ${cfg.localModels.managed.engine === "atomic-core" ? (ver?.asset ?? "not installed") + " (selected by Atomic Core)" : describeComputeBackend(ver?.asset)}\n`,
  );
  process.stdout.write(`active model:   ${modelLine}\n`);
  process.stdout.write(
    `daemon:         ${st.running ? `running (pid ${st.pid})` : "stopped"}  ${cfg.localModels.url}\n`,
  );
  process.stdout.write(`health:         ${health}\n`);
  const contextLine = formatStatusContextLine(
    st.running ? readLaunchRecord(dataDir, st.pid) : null,
  );
  if (contextLine) process.stdout.write(contextLine);
  if (st.authMismatch) {
    process.stdout.write(
      "note:           a model server answers on this port but rejects the running model's key, so every request would fail. Run 'atomic-agent models stop', then 'models start'.\n",
    );
  }
  if (st.coreOrphaned) {
    process.stdout.write(
      "note:           Atomic Chat's engine stopped unexpectedly; this model is still running without it. 'atomic-agent models stop' or 'models start' restarts the engine and cleans it up.\n",
    );
  }
  // `health: ok` is a socket answering, not a model working. A server
  // that cannot allocate keeps its socket and fails every decode, so
  // the one place that knows is its own log.
  // No log is the normal state before the server has ever started (a fresh
  // install), not a failure: the status above is complete and nothing has
  // faulted. An unreadable log is no reason to fail a status read either.
  let logText = "";
  try {
    logText = readLogTail(resolveLogFilePath(dataDir), 256 * 1024).text;
  } catch {
    logText = "";
  }
  const fault = describeServerFault(logText);
  if (fault) {
    process.stdout.write(`fault:          ${fault.summary}\n`);
  }
  return 0;
}

/**
 * `models start`, the desktop's start and restart. Its backend check and
 * the probes before the load run before the daemon start inside it, so the
 * marker is held from here (ATO-421): a turn waiting on the refused port
 * reads the start as on its way for the command's whole length.
 */
export async function runLocalModelsStart(
  opts: Parameters<typeof runLocalModelsStartNow>[0] = {},
): Promise<number> {
  const cfg = getConfig();
  if (cfg.localModels.mode !== "managed") return runLocalModelsStartNow(opts);
  return withChatStartPending(cfg.paths.localModelsDataDir, () => runLocalModelsStartNow(opts));
}

async function runLocalModelsStartNow(
  opts: {
    interactive?: boolean;
    signal?: AbortSignal;
    /**
     * `--grow-context`: opt in to the growing auto window
     * (`DaemonStartOptions.growContext`) — only for a client that grows
     * it between turns.
     */
    growContext?: boolean;
    /**
     * `--context-at-least`: with `growContext`, start the window at least
     * this large (`DaemonStartOptions.autoContextAtLeast`).
     */
    contextAtLeast?: number;
    /**
     * `--ctx-size` for this start only, in place of
     * `localModels.managed.contextSize`; the config is not written. The
     * desktop's restart after the model ran out of memory (ATO-334).
     */
    contextSize?: number;
  } = {},
): Promise<number> {
  const { signal } = opts;
  // Re-read after a fallback from Atomic Core switches the engine.
  let cfg = getConfig();
  if (cfg.localModels.mode !== "managed") {
    process.stderr.write("external mode — nothing to start\n");
    return 1;
  }
  const mid = cfg.localModels.managed.modelId;
  if (!mid || !isKnownLocalModelId(mid)) {
    process.stderr.write(
      "pick a model first: atomic-agent models pull <id> && atomic-agent models use <id>\n",
    );
    return 1;
  }
  const dataDir = cfg.paths.localModelsDataDir;
  try {
    const auto = await maybeAutoUpdateBackend(dataDir, {
        engine: getConfig().localModels.managed.engine,
      enabled: cfg.localModels.managed.autoUpdate,
      // Unlike the TUI, `models start` is an explicit one-shot command:
      // updating before the daemon comes up is what the operator asked
      // for. It still needs a deadline — a stalled-open connection would
      // otherwise pin the command forever with a progress bar at 12%.
      signal: AbortSignal.timeout(BACKEND_DOWNLOAD_TIMEOUT_MS),
      // Each `models start` is a fresh process (the desktop runs one on
      // every switch to the local model), so the release cache never
      // survives from one to the next: a check from the last few hours,
      // recorded in the data dir, stands instead of a GitHub round trip.
      recheckAfterMs: AUTO_UPDATE_RECHECK_MS,
      onProgress: (p: number, t: number, tot: number) => {
        const line = renderPullProgress(backendProgressLabel(), p, t, tot);
        if (process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(79)}`);
        else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
      },
    });
    if (auto.action === "updated") {
      if (process.stderr.isTTY) process.stderr.write("\n");
      process.stdout.write(
        `backend:        updated ${auto.from ?? "none"} → ${auto.to}\n`,
      );
    } else if (auto.action === "check_failed") {
      process.stderr.write(
        `note: backend update check failed — starting current binary (${auto.error})\n`,
      );
    } else if (auto.action === "deferred") {
      process.stderr.write(
        "note: backend update deferred — another session is using the current binary\n",
      );
    } else if (auto.action === "update_failed") {
      if (process.stderr.isTTY) process.stderr.write("\n");
      if (!auto.backendUsable && auto.coreFailure) {
        await reportCoreFailure(auto.coreFailure);
        // No Core build for this computer: continue on llama.cpp.
        if (await fallBackFromCore(dataDir, auto.coreFailure, AbortSignal.timeout(BACKEND_DOWNLOAD_TIMEOUT_MS))) {
          cfg = getConfig();
        } else {
          // First run of the default engine could not install it. The message
          // already says what happened and, when a retry can help, how.
          process.stderr.write(`${auto.error}\n`);
          await retireIdleCore(dataDir);
          return 1;
        }
      } else if (!auto.backendUsable) {
        // The daemon was stopped for the update and there is no binary
        // left to fall back to — nothing can be started.
        process.stderr.write(
          `backend auto-update failed and no usable backend remains: ${auto.error}\n` +
            `run 'atomic-agent models update' once connectivity is back.\n`,
        );
        return 1;
      } else {
        process.stderr.write(
          `note: backend update failed — starting current binary (${auto.error})\n`,
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`backend auto-update failed: ${msg}\n`);
    return 1;
  }

  // ATO-2458: our own stale or wedged server on the port is adopted or stopped; the port is never moved.
  // A one-start `--ctx-size` (the desktop's restart after running out of memory) must launch, never adopt.
  const adoptedChatPid = opts.contextSize === undefined ? await clearChatPortForStart(cfg, mid) : null;
  if (adoptedChatPid !== null) {
    // Same shape as a fresh start: the desktop reads its ready line from it (backend-switch readyLine).
    process.stdout.write(
      `chat: started pid ${adoptedChatPid}, healthy on port ${cfg.localModels.managed.port} (our server was already running)\n`,
    );
    await runLocalModelsStartEmbedding(signal);
    return 0;
  }

  const m = getLocalModelDef(mid);
  // ATO-4601: weights this engine runs wrong (or a quant type it does not know) are said
  // before the load; the start still goes ahead. The desktop reads this line.
  const quantNote = quantWarningForModelFile(
    m.name,
    resolveChatModelWeightsPath(dataDir, m),
    readBackendVersion(dataDir, cfg.localModels.managed.engine)?.tag,
  );
  if (quantNote) process.stderr.write(`warning: ${quantNote}\n`);
  const tpl = resolveChatTemplatePath(m) ?? undefined;
  const mmprojFile =
    cfg.vision.enabled &&
    m.supportsVision &&
    m.mmprojFilename &&
    isMmprojDownloaded(dataDir, m)
      ? resolveMmprojFilePath(dataDir, m.id, m.mmprojFilename)
      : undefined;

  // Memory-v2 phase 1B. Decide whether to also bring the embedding
  // daemon up. Atomicity contract: chat daemon is primary; embedding
  // failure is non-fatal and surfaced as a warning so the runtime
  // gracefully falls back to FTS5-only recall.
  const embCfg = cfg.localModels.embeddings;
  const embRequested =
    embCfg.enabled &&
    embCfg.modelId !== null &&
    isKnownEmbeddingModelId(embCfg.modelId);
  let embReady = false;
  // Already up (`models start-embedding` ran it alone): left as it is, not a failed start.
  let embRunningPid: number | null = null;
  if (embRequested) {
    const embModel = getEmbeddingModelDef(embCfg.modelId as never);
    embReady = isEmbeddingModelDownloaded(dataDir, embModel);
    if (!embReady) {
      process.stderr.write(
        `note: embedding model ${embCfg.modelId} not downloaded — skipping embedding daemon\n` +
          `      run 'atomic-agent models pull-embedding ${embCfg.modelId}' to enable hybrid recall.\n`,
      );
    } else {
      const emb = await getEmbeddingDaemonStatus(dataDir, embCfg.port);
      if (emb.running) embRunningPid = emb.pid;
      else embRunningPid = await clearEmbeddingPortForStart(cfg, embCfg.modelId as string);
    }
  }

  // Resolve the GPU preference once so both daemons land on the same
  // device and we can name the chosen device in the start output. A
  // configured tensor split keeps `auto` from pinning one device — the
  // chat daemon needs every GPU visible to spread layers across them.
  const tensorSplit = cfg.localModels.managed.tensorSplit;
  const multiGpu = tensorSplit.length > 0;
  const { binaryName } = resolvePlatformAsset();
  const engine = getConfig().localModels.managed.engine;
  // One `--list-devices` for the launch, run only when something asks:
  // an `auto` pick here, the context fit in startDaemon (`deviceTableOnce`).
  // The engine is installed by now (the auto-update above installs Atomic
  // Core and its backend on a first start), so under Core this asks the
  // llama-server Core will load the model with, as Core runs it — the
  // device pick and the context fit see the GPU the model will use.
  const listDevices = managedDeviceTable(dataDir, engine);
  const device = await resolveManagedDevice(
    managedDeviceSource(dataDir, engine)?.binPath ?? resolveServerBinPath(dataDir, binaryName),
    cfg.localModels.managed.device,
    {
      multiGpu,
      listDevices,
    },
  );
  const unlisted = device === undefined && !multiGpu ? listDevices.failure() : null;
  process.stdout.write(
    `device:         ${describeDeviceChoice(cfg.localModels.managed.device, device, multiGpu, unlisted)}\n`,
  );
  if (unlisted !== null) {
    // Not "no GPU": the binary could not be asked. The context below is
    // fitted without a device table, as on a machine without one.
    process.stderr.write(
      `note: could not list compute devices (${unlisted}) — starting without a device pick; the context is not fitted to GPU memory\n`,
    );
  }

  // Which direction fusion is pointing decides what `parallel: "auto"`
  // means for this launch (see `resolveLocalLegRole`). Resolved here
  // because the run mode is a layer `src/local-llm/**` may not import,
  // and from the config this command already read, so it is the state
  // the daemon is actually being started in.
  const resolvedLlm = resolveLlmConfig(cfg);
  const localLegRole = resolveLocalLegRole(
    resolvedLlm,
    resolveRunMode(resolvedLlm, {
      managedModelId: cfg.localModels.managed.modelId,
    }),
  );

  const startWithDevice = (dev: string | undefined) =>
    startChatAndEmbeddingDaemons({
      chat: {
        engine: cfg.localModels.managed.engine,
        signal,
        ...(opts.interactive ? { throughputProbe: false, healthTimeoutMs: 120_000 } : {}),
        dataDir,
        modelId: mid,
        port: cfg.localModels.managed.port,
        contextSize: opts.contextSize ?? cfg.localModels.managed.contextSize,
        // A one-run window (out-of-memory restart) is a fixed size: no growth.
        ...(opts.growContext && opts.contextSize === undefined ? { growContext: true } : {}),
        ...(opts.contextAtLeast && opts.contextSize === undefined ? { autoContextAtLeast: opts.contextAtLeast } : {}),
        parallel: cfg.localModels.managed.parallel,
        localLegRole,
        swaFull: cfg.localModels.managed.swaFull,
        ...(cfg.localModels.managed.cpuMoe === undefined ? {} : { cpuMoe: cfg.localModels.managed.cpuMoe }),
        ...(cfg.localModels.managed.rpcServers?.length ? { rpcServers: cfg.localModels.managed.rpcServers } : {}),
        ...(loraAdapterForModel(cfg.localModels.managed.loraAdapters, mid)
          ? { loraAdapter: loraAdapterForModel(cfg.localModels.managed.loraAdapters, mid) }
          : {}),
        ...(tpl ? { chatTemplateFile: tpl } : {}),
        ...(mmprojFile ? { mmprojFile } : {}),
        ...(dev ? { device: dev } : {}),
        // The launch's device table: startDaemon reads the free memory the
        // context is fitted into from it, so the binary is not asked again
        // when an `auto` pick above already asked it. A `cpu` launch —
        // configured, or the CPU rescue below on its swapped-in binary —
        // offloads nothing and reads no device memory.
        ...(dev !== "cpu" ? { listDevices } : {}),
        // A configured tensor split only applies while a GPU build
        // serves — the forced-CPU rescue retry (`startWithDevice("cpu")`)
        // must not hand multi-GPU split args to the CPU backend.
        ...(multiGpu && dev !== "cpu" ? { tensorSplit } : {}),
      },
      ...(embRequested && embReady && embRunningPid === null
        ? {
            embedding: {
              engine: cfg.localModels.managed.engine,
              signal,
              dataDir,
              modelId: embCfg.modelId as never,
              port: embCfg.port,
              ...(dev ? { device: dev } : {}),
            },
          }
        : {}),
    });

  try {
    let result: Awaited<ReturnType<typeof startWithDevice>>;
    try {
      result = await startWithDevice(device);
    } catch (e) {
      // The same rescue on the Atomic Core engine (ATO-344/372): Core's
      // GPU build crashed while loading the model, so install Core's CPU
      // build and retry once on device cpu. The choice is recorded only
      // once the CPU build served the model; otherwise it is undone and
      // the original failure is the one reported.
      if (
        getConfig().localModels.managed.engine === "atomic-core" &&
        coreCpuFallbackApplies(dataDir, e)
      ) {
        process.stderr.write(`${CORE_CPU_FALLBACK_LINE}\n`);
        let swap: CoreCpuSwap;
        try {
          swap = await fallBackToCoreCpuBuild(dataDir, {
            signal: AbortSignal.timeout(BACKEND_DOWNLOAD_TIMEOUT_MS),
            onProgress: (p: number, t: number, tot: number) => {
              const line = renderPullProgress("Atomic Core CPU build", p, t, tot);
              if (process.stderr.isTTY)
                process.stderr.write(`\r${line.padEnd(79)}`);
              else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
            },
          });
        } catch (installErr) {
          if (process.stderr.isTTY) process.stderr.write("\n");
          process.stderr.write(
            `could not install the CPU build (${installErr instanceof Error ? installErr.message : String(installErr)}); the GPU build stays\n`,
          );
          throw e;
        }
        if (process.stderr.isTTY) process.stderr.write("\n");
        // The rescue stopped the embedding model with the rest: start it again.
        embRunningPid = null;
        process.stderr.write("retrying start on the CPU build…\n");
        try {
          result = await startWithDevice("cpu");
        } catch (retryErr) {
          revertCoreCpuFallback(dataDir, swap);
          process.stderr.write(
            `the CPU build failed too (${retryErr instanceof Error ? retryErr.message : String(retryErr)}), so the GPU build was not the cause and stays selected\n`,
          );
          throw e;
        }
        persistCoreBackendVariantCpu(cfg.paths.userConfigFile);
      } else {
        // Windows iGPU-only rescue: the installed GPU build spawned but
        // never became healthy (its compute backend cannot load a model
        // on this machine — e.g. Vulkan on an AMD APU), so swap in the
        // CPU build the nightly also publishes and retry once.
        if (
          getConfig().localModels.managed.engine === "atomic-core" ||
          !shouldFallBackToCpuBackend({
            installedAsset: readBackendVersion(dataDir, getConfig().localModels.managed.engine)?.asset,
            configuredVariant: getConfiguredBackendVariant(),
            error: e,
          })
        ) {
          throw e;
        }
        process.stderr.write(
          "the GPU llama.cpp build failed to serve on this machine — falling back to the CPU build…\n",
        );
        persistBackendVariantCpu(cfg.paths.userConfigFile);
        await fallBackToCpuBackend(dataDir, {
          signal: AbortSignal.timeout(BACKEND_DOWNLOAD_TIMEOUT_MS),
          onProgress: (p: number, t: number, tot: number) => {
            const line = renderPullProgress("cpu backend zip", p, t, tot);
            if (process.stderr.isTTY)
              process.stderr.write(`\r${line.padEnd(79)}`);
            else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
          },
        });
        if (process.stderr.isTTY) process.stderr.write("\n");
        // The GPU device picked against the old binary is meaningless to
        // the CPU build (it would reject `--device Vulkan0`).
        process.stderr.write("retrying start on the CPU build…\n");
        result = await startWithDevice("cpu");
      }
    }
    const visionLine = mmprojFile && result.chat.projectorDropped
      ? `, vision disabled (Atomic Chat could not load ${m.mmprojFilename}; the model runs text-only)`
      : mmprojFile
      ? `, vision enabled (${m.mmprojFilename})`
      : m.supportsVision
        ? `, vision disabled (mmproj missing — download via TUI 'Local Models' panel)`
        : "";
    const speedLine =
      result.chat.tokensPerSecond === null
        ? ""
        : `, ~${roundTokensPerSecond(result.chat.tokensPerSecond)} tok/s single stream`;
    const moeLine = result.chat.cpuMoeLayers
      ? `, experts of ${result.chat.cpuMoeLayers} layers in system RAM (localModels.managed.cpuMoe)`
      : "";
    const draftLine = result.chat.draftModel
      ? `, drafting with ${result.chat.draftModel} (localModels.managed.draftModel)`
      : "";
    process.stdout.write(
      `chat: started pid ${result.chat.pid}, healthy on port ${cfg.localModels.managed.port}${visionLine}${moeLine}${draftLine}${speedLine}\n`,
    );
    if (embRunningPid !== null) {
      process.stdout.write(
        `embedding: already running pid ${embRunningPid} on port ${embCfg.port} (${embCfg.modelId})\n`,
      );
    } else if ("pid" in result.embedding) {
      process.stdout.write(
        `embedding: started pid ${result.embedding.pid}, healthy on port ${result.embedding.port ?? embCfg.port} (${embCfg.modelId})\n`,
      );
    } else if ("error" in result.embedding) {
      process.stderr.write(
        `embedding: failed to start (${result.embedding.error}) — hybrid recall disabled, FTS5 still works\n`,
      );
    } else if ("lowMemory" in result.embedding) {
      process.stdout.write(LOW_MEMORY_EMBEDDING_LINE);
    } else {
      // skipped — either feature disabled or model missing
      if (!embCfg.enabled) {
        process.stdout.write(
          "embedding: disabled (set localModels.embeddings.enabled = true in config.json to opt in)\n",
        );
      }
    }
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    await reportCoreFailure(coreFailureOf(e));
    // A Core started for this attempt and left serving nothing exits.
    await retireIdleCore(dataDir);
    return 1;
  }
}

/**
 * `models start-embedding` — the embedding daemon alone, beside a chat
 * daemon that is already up. `start` brings both up together, and refuses
 * as a whole once the chat daemon runs ("already running"), so a host that
 * keeps the chat model running (the desktop app: a model found up at
 * launch, a pick of the model already serving, an embedding model enabled
 * or downloaded later) had no way to add the embedding side. The TUI does
 * it in-process (LocalModelsOrchestrator.ensureEmbeddingPaired); this is
 * the same pairing for a host that drives the CLI.
 *
 * Exit 0 when the daemon is up after it (started now, or already running)
 * or the config does not ask for one (disabled, no model, not downloaded),
 * each said in one `embedding:` line on stdout; exit 1 when the start
 * failed. Never touches the chat daemon or the config.
 */
export async function runLocalModelsStartEmbedding(signal?: AbortSignal): Promise<number> {
  const cfg = getConfig();
  if (cfg.localModels.mode !== "managed") {
    process.stderr.write("external mode — nothing to start\n");
    return 1;
  }
  const emb = cfg.localModels.embeddings;
  if (!emb.enabled) {
    process.stdout.write("embedding: disabled\n");
    return 0;
  }
  const modelId = emb.modelId;
  if (!modelId || !isKnownEmbeddingModelId(modelId)) {
    process.stdout.write("embedding: no model selected\n");
    return 0;
  }
  const dataDir = cfg.paths.localModelsDataDir;
  if (!isEmbeddingModelDownloaded(dataDir, getEmbeddingModelDef(modelId))) {
    process.stdout.write(`embedding: ${modelId} not downloaded\n`);
    return 0;
  }
  const now = await getEmbeddingDaemonStatus(dataDir, emb.port);
  if (now.running) {
    // Core's module may be starting or restarting, with no process yet.
    const what = now.pid !== null ? `running pid ${now.pid}` : now.loading ? "starting" : "running";
    process.stdout.write(`embedding: already ${what} on port ${now.port} (${modelId})\n`);
    return 0;
  }
  const adoptedPid = await clearEmbeddingPortForStart(cfg, modelId);
  if (adoptedPid !== null) {
    process.stdout.write(`embedding: already running pid ${adoptedPid} on port ${emb.port} (${modelId})\n`);
    return 0;
  }
  // ATO-379: the desktop reaches this on its own, so it is an automatic start too.
  // With no local chat model up (a cloud chat route) only the lower floor applies.
  const localChatRunning = await getDaemonStatus(dataDir, cfg.localModels.managed.port)
    .then(st => st.running, () => true);
  if (!(await holdEmbeddingForLowMemory(dataDir, { localChatRunning })).ok) {
    process.stdout.write(LOW_MEMORY_EMBEDDING_LINE);
    return 0;
  }
  const embDef = getEmbeddingModelDef(modelId);
  if (embDef.requiresCoreEmbeddingModule && cfg.localModels.managed.engine !== "atomic-core") {
    process.stderr.write(`embedding: failed to start (${coreEmbeddingEngineRequired(embDef.name)})\n`);
    return 1;
  }
  // The default engine may not be installed yet (the desktop can start the
  // embedding side on its own): install it first, as `start` does.
  if (cfg.localModels.managed.engine === "atomic-core" && !isBackendDownloaded(dataDir, "atomic-core")) {
    try {
      await downloadBackend(dataDir, { engine: "atomic-core", signal, onProgress: (p, t, tot) => {
        const line = renderPullProgress(backendProgressLabel(), p, t, tot);
        if (process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(79)}`);
        else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
      } });
      if (process.stderr.isTTY) process.stderr.write("\n");
    } catch (e) {
      const failure = coreFailureOf(e);
      await reportCoreFailure(failure);
      let switched = false;
      try { switched = await fallBackFromCore(dataDir, failure, signal); }
      catch (fallbackErr) { e = fallbackErr; }
      if (!switched) {
        process.stderr.write(`embedding: failed to start (${e instanceof Error ? e.message : String(e)})\n`);
        await retireIdleCore(dataDir);
        return 1;
      }
    }
  }
  // The chat daemon's device, as `start` resolves it, so both land on the same one.
  const engine = getConfig().localModels.managed.engine;
  const { binaryName } = resolvePlatformAsset();
  const device = await resolveManagedDevice(
    managedDeviceSource(dataDir, engine)?.binPath ?? resolveServerBinPath(dataDir, binaryName),
    cfg.localModels.managed.device,
    { multiGpu: cfg.localModels.managed.tensorSplit.length > 0, listDevices: managedDeviceTable(dataDir, engine) },
  );
  try {
    const { pid, port } = await startEmbeddingDaemon({
      engine,
      signal,
      dataDir,
      modelId,
      port: emb.port,
      ...(device ? { device } : {}),
      onEngineInstall: () => process.stderr.write(`embedding: installing a llama.cpp build for ${embDef.name}…\n`),
      onEngineProgress: (p, t, tot) => {
        const line = renderPullProgress("llama.cpp for embeddings", p, t, tot);
        if (process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(79)}`);
        else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
      },
    });
    process.stdout.write(`embedding: started pid ${pid}, healthy on port ${port ?? emb.port} (${modelId})\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`embedding: failed to start (${e instanceof Error ? e.message : String(e)})\n`);
    await reportCoreFailure(coreFailureOf(e));
    // A Core started for this attempt and left serving nothing exits.
    await retireIdleCore(dataDir);
    return 1;
  }
}

/**
 * Record the CPU fallback as `localModels.managed.backendVariant = "cpu"`.
 * Without this the next auto-update's variant-staleness check would
 * resolve the GPU zip again and reinstall the build that just failed.
 * Best-effort: a config write failure downgrades to a session-only
 * fallback (`fallBackToCpuBackend` flips the in-process preference
 * regardless) with a note.
 */
function persistBackendVariantCpu(path: string): void {
  try {
    const user = ensureUserConfigFileSync(path);
    const next: UserConfigFile = {
      ...user,
      localModels: {
        ...user.localModels,
        managed: { ...user.localModels.managed, backendVariant: "cpu" },
      },
    };
    writeUserConfigFileSync(path, next, { chosen: ["localModels.managed.backendVariant"] });
    resetConfigCache();
    process.stderr.write(
      'recorded backendVariant "cpu" in config.json — set it to "auto" or "vulkan" to try the GPU build again (e.g. after a driver update)\n',
    );
  } catch (e) {
    process.stderr.write(
      `note: could not persist backendVariant — ${e instanceof Error ? e.message : String(e)}; the CPU build is used for this session only\n`,
    );
  }
}

/**
 * Record Atomic Core's CPU fallback as `localModels.managed.coreBackendVariant
 * = "cpu"`, after the CPU build served the model, so a Core update or
 * "Download again" does not reinstall the GPU build that crashed.
 * Best-effort, like `persistBackendVariantCpu`: a failed write keeps the
 * CPU build for this session only, with a note.
 */
function persistCoreBackendVariantCpu(path: string): void {
  try {
    const user = ensureUserConfigFileSync(path);
    const next: UserConfigFile = {
      ...user,
      localModels: {
        ...user.localModels,
        managed: { ...user.localModels.managed, coreBackendVariant: "cpu" },
      },
    };
    writeUserConfigFileSync(path, next);
    resetConfigCache();
    process.stderr.write(`${CORE_CPU_RECORDED_LINE}\n`);
  } catch (e) {
    process.stderr.write(
      `note: could not persist coreBackendVariant — ${e instanceof Error ? e.message : String(e)}; the CPU build is used for this session only\n`,
    );
  }
}

/**
 * Whether a chat-only stop keeps the embedding model up: the operator
 * turned embeddings on, picked a catalog model and its GGUF is on disk.
 * Anything else has no memory search worth keeping, so the stop takes
 * the embedding side down too, as a plain `stop` does.
 */
function embeddingModelWanted(cfg: ReturnType<typeof getConfig>): boolean {
  const emb = cfg.localModels.embeddings;
  if (!emb.enabled || !emb.modelId || !isKnownEmbeddingModelId(emb.modelId)) return false;
  return isEmbeddingModelDownloaded(cfg.paths.localModelsDataDir, getEmbeddingModelDef(emb.modelId));
}

/**
 * `models stop` stops both daemons. `--chat-only` (ATO-376) is what a
 * switch to a cloud chat model uses: it stops the chat daemon and keeps
 * the embedding one, so memory search keeps its meaning-based half on
 * the cloud route. Neither form touches `memory.embeddings.enabled`.
 */
export async function runLocalModelsStop(opts?: { chatOnly?: boolean }): Promise<number> {
  const cfg = getConfig();
  const dataDir = cfg.paths.localModelsDataDir;
  if (opts?.chatOnly && embeddingModelWanted(cfg)) {
    try {
      await stopDaemon(dataDir);
    } catch (e) {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      return 1;
    }
    // Core stays: the embedding model is still one of its sessions.
    process.stdout.write("stopped chat model; embedding model kept for memory search\n");
    return 0;
  }
  try {
    await stopChatAndEmbeddingDaemons(dataDir);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  // With no model left, the CLI-scoped Atomic Core daemon exits too (the
  // desktop quits through this command). Bounded and best-effort: Core
  // refuses while another client or session remains; no PID is signalled.
  await retireIdleCore(dataDir);
  process.stdout.write("stopped\n");
  return 0;
}

/**
 * Human-readable summary of how the configured device preference
 * resolved at start. `configured` is the raw config value (`auto` /
 * `cpu` / a device id); `resolved` is what `resolveManagedDevice`
 * returned (`undefined` means no GPU was picked → llama.cpp default /
 * CPU fallback). `multiGpu` (a configured tensor split) relabels the
 * unresolved-`auto` case: there it means "all GPUs, split", not "no
 * GPU detected"; so does `unlisted`, why `--list-devices` could not be
 * run at all — the machine may well have a GPU nobody could ask about.
 */
function describeDeviceChoice(
  configured: string,
  resolved: string | undefined,
  multiGpu = false,
  unlisted: string | null = null,
): string {
  if (configured === "cpu") return "cpu (forced, -ngl 0)";
  if (configured === "auto") {
    if (resolved) return `auto → ${resolved}`;
    if (multiGpu) return "auto → all GPUs (tensor split)";
    return unlisted !== null ? describeUnlistedDevices(unlisted) : "auto → CPU (no GPU detected)";
  }
  return resolved ?? configured;
}

/**
 * Deadline for the backend asset download. The zip is 27-39 MB, so this
 * is generous for any working link; it exists because a stalled-but-open
 * TCP connection never resolves on its own.
 */
const BACKEND_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/**
 * One backend device id, or a comma-separated list of them (llama-server
 * accepts `--device Vulkan0,Vulkan1` — the multi-GPU restriction that
 * pairs with `localModels.managed.tensorSplit`).
 */
const DEVICE_ID_RE = /^[A-Za-z]+\d+(,[A-Za-z]+\d+)*$/;

/**
 * List compute devices reported by `llama-server --list-devices`. The
 * device the current config would offload to is marked with `*`.
 */
export async function runLocalModelsDevices(): Promise<number> {
  const cfg = getConfig();
  const dataDir = cfg.paths.localModelsDataDir;
  if (!isBackendDownloaded(dataDir, getConfig().localModels.managed.engine)) {
    process.stderr.write(
      "backend not downloaded; run 'atomic-agent models update' first\n",
    );
    return 1;
  }
  const engine = getConfig().localModels.managed.engine;
  const { binaryName } = resolvePlatformAsset();
  const binPath = managedDeviceSource(dataDir, engine)?.binPath ?? resolveServerBinPath(dataDir, binaryName);
  const configured = cfg.localModels.managed.device;
  const multiGpu = cfg.localModels.managed.tensorSplit.length > 0;
  // Under Atomic Core: Core's own llama-server, run as Core runs it.
  const probe = await probeManagedDevices(dataDir, engine);
  const devices = probe.devices;
  const resolved = await resolveManagedDevice(binPath, configured, {
    multiGpu,
    listDevices: async () => devices,
  });

  process.stdout.write(`configured device: ${configured}\n`);
  process.stdout.write(
    `effective device:  ${describeDeviceChoice(configured, resolved, multiGpu, probe.error)}\n\n`,
  );
  if (devices.length === 0 && probe.error !== null) {
    // The binary could not be asked: say so, not "no GPU". Exit 0 as the
    // empty list does — the desktop reads this as a device list.
    process.stdout.write(`could not list devices with ${binPath}: ${probe.error}\n`);
    return 0;
  }
  if (devices.length === 0) {
    process.stdout.write(
      "no GPU devices reported (will run on CPU). Install a Vulkan driver for GPU acceleration.\n",
    );
    return 0;
  }
  process.stdout.write("ID         | VRAM        | DEVICE\n");
  for (const d of devices) {
    const active = d.id === resolved ? "*" : " ";
    const vram = d.totalMemMiB > 0 ? `${d.totalMemMiB} MiB` : "n/a";
    process.stdout.write(
      `${active} ${d.id.padEnd(8)} | ${vram.padEnd(11)} | ${d.description}\n`,
    );
  }
  return 0;
}

/**
 * Set the managed daemon's device preference (`auto` / `cpu` / a device
 * id like `Vulkan0`). Persists to `config.json`; the operator restarts
 * the daemon to apply.
 */
export async function runLocalModelsUseDevice(
  arg: string | undefined,
): Promise<number> {
  const value = arg?.trim();
  if (!value) {
    process.stderr.write(
      "usage: atomic-agent models use-device <auto|cpu|Vulkan0>\n",
    );
    return 1;
  }
  if (value !== "auto" && value !== "cpu" && !DEVICE_ID_RE.test(value)) {
    process.stderr.write(
      `invalid device ${JSON.stringify(value)}. Expected 'auto', 'cpu', or a device id ` +
        "(e.g. Vulkan0, or a comma-separated list like Vulkan0,Vulkan1 — " +
        "see 'atomic-agent models devices').\n",
    );
    return 1;
  }
  const cfg = getConfig();
  const path = cfg.paths.userConfigFile;
  const user = ensureUserConfigFileSync(path);
  const next: UserConfigFile = {
    ...user,
    localModels: {
      ...user.localModels,
      managed: { ...user.localModels.managed, device: value },
    },
  };
  writeUserConfigFileSync(path, next);
  resetConfigCache();
  process.stdout.write(
    `device set to ${value}. run 'atomic-agent models start' (or restart) to apply.\n`,
  );
  return 0;
}

/**
 * Memory-v2 phase 1B. Download an embedding GGUF from
 * `EMBEDDING_MODELS_CATALOG`. Mirrors `runLocalModelsPull` but bound
 * to the typed `EmbeddingModelId` union so the wrong catalog can't
 * be hit by accident.
 */
export async function runLocalModelsPullEmbedding(
  args: string[],
): Promise<number> {
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const idArg = positionalArgs(args)[0];
  if (!idArg || !isKnownEmbeddingModelId(idArg)) {
    process.stderr.write(
      `unknown embedding model id. Valid: ${EMBEDDING_MODELS_CATALOG.map((m) => m.id).join(", ")}\n`,
    );
    return 1;
  }
  const m = getEmbeddingModelDef(idArg);
  const dataDir = getConfig().paths.localModelsDataDir;

  const live = readDownloadJob(dataDir, downloadJobId("embedding", m.id));
  if (isDownloadJobLive(live)) {
    process.stderr.write(
      `${m.id} is already downloading in the background (pid ${live.pid}) — following it; Ctrl+C detaches\n`,
    );
    return followDownloadJob(dataDir, live.id);
  }
  const notify = parseNotifyFlag(args);
  if (notify !== undefined && !flags.has("--background")) {
    process.stderr.write(
      "--notify only applies to a background pull (add --background)\n",
    );
    return 2;
  }
  if (flags.has("--background")) {
    return startBackgroundPull({
      kind: "embedding",
      modelId: m.id,
      mode: "gguf-only",
      notify,
    });
  }

  const estTotal = Math.round(m.fileSizeGb * (1024 * 1024 * 1024));
  const tty = process.stderr.isTTY;
  let lastLine = "";
  const onProgress = (
    percent: number,
    transferred: number,
    total: number,
  ): void => {
    const line = renderPullProgress(
      `${m.filename} (${m.sizeLabel})`,
      percent,
      transferred,
      total > 0 ? total : estTotal,
    );
    if (tty) process.stderr.write(`\r${line.padEnd(79)}`);
    else if (percent % 5 === 0 || percent === 100)
      process.stderr.write(`${line}\n`);
    lastLine = line;
  };
  const onRetry = (info: Parameters<typeof renderPullRetry>[0]): void => {
    process.stderr.write(`${tty ? "\n" : ""}${renderPullRetry(info)}\n`);
  };
  try {
    const partial = readPartialDownload(
      resolveModelFilePath(dataDir, m.id, m.filename),
    );
    process.stderr.write(
      partial
        ? `resuming embedding model ${m.id} (${m.filename}, ${m.sizeLabel}) — ${formatGgufSize(partial.transferred)} already on disk\n`
        : `downloading embedding model ${m.id} (${m.filename}, ${m.sizeLabel})\n`,
    );
    await downloadEmbeddingModel(dataDir, m, { onProgress, onRetry });
    if (tty) process.stderr.write(`\n`);
    else if (lastLine) process.stderr.write(`done: ${lastLine}\n`);
    const savedPath = resolveModelFilePath(dataDir, m.id, m.filename);
    process.stdout.write(`done. embedding model saved to ${savedPath}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

/**
 * Memory-v2 phase 1B. Enable/disable the embedding daemon and select
 * its model. Writes through to `<stateDir>/config.json` so the choice
 * survives restarts. Does not start/stop the daemon — operator runs
 * `atomic-agent models start` afterwards.
 *
 * Usage:
 *   atomic-agent models use-embedding <id>      # enable + select
 *   atomic-agent models use-embedding --disable # turn off
 */
export async function runLocalModelsUseEmbedding(
  arg: string | undefined,
): Promise<number> {
  const cfg = getConfig();
  const existing = ensureUserConfigFileSync(
    cfg.paths.userConfigFile,
  ) as UserConfigFile;
  if (arg === "--disable" || arg === "off") {
    const next: UserConfigFile = {
      ...existing,
      localModels: {
        ...existing.localModels,
        embeddings: {
          ...existing.localModels.embeddings,
          enabled: false,
        },
      },
    };
    writeUserConfigFileSync(cfg.paths.userConfigFile, next);
    resetConfigCache();
    process.stdout.write(
      "embedding daemon disabled. run 'atomic-agent models start' to apply.\n",
    );
    return 0;
  }
  if (!arg || !isKnownEmbeddingModelId(arg)) {
    process.stderr.write(
      `unknown embedding model id. Valid: ${EMBEDDING_MODELS_CATALOG.map(
        (m) => m.id,
      ).join(", ")}\n` +
        `       (or pass --disable to turn the embedding daemon off)\n`,
    );
    return 1;
  }
  const next: UserConfigFile = {
    ...existing,
    localModels: {
      ...existing.localModels,
      embeddings: {
        ...existing.localModels.embeddings,
        enabled: true,
        modelId: arg,
      },
    },
  };
  writeUserConfigFileSync(cfg.paths.userConfigFile, next);
  resetConfigCache();
  process.stdout.write(
    `embedding model set to ${arg}. run 'atomic-agent models start' to apply.\n`,
  );
  return 0;
}

/**
 * Memory-v2 phase 1B. List embedding models in the catalog with
 * download / enabled / active status. Mirrors `runLocalModelsList`
 * with the embedding-specific columns.
 */
export async function runLocalModelsListEmbeddings(): Promise<number> {
  const cfg = getConfig();
  const dataDir = cfg.paths.localModelsDataDir;
  process.stdout.write(
    "ID                       | SIZE   | DIM | POOLING | DL  | ACTIVE\n",
  );
  for (const m of EMBEDDING_MODELS_CATALOG) {
    const dl = isEmbeddingModelDownloaded(dataDir, m) ? "yes" : "no";
    const active =
      cfg.localModels.embeddings.modelId === m.id &&
      cfg.localModels.embeddings.enabled
        ? "*"
        : " ";
    process.stdout.write(
      `${m.id.padEnd(24)} | ${m.sizeLabel.padEnd(6)} | ${String(m.dim).padEnd(3)} | ${m.pooling.padEnd(7)} | ${dl.padEnd(3)} | ${active}\n`,
    );
  }
  // Surface daemon status too — operators expect a single command to
  // confirm "is the embedding daemon up?" without an extra round-trip.
  const embPort = cfg.localModels.embeddings.port;
  const st = await getEmbeddingDaemonStatus(dataDir, embPort);
  process.stdout.write(
    `\nembedding daemon: ${st.running ? `running (pid ${st.pid})` : "stopped"} on port ${st.port}, health: ${
      st.healthy ? "ok" : st.authMismatch ? "key rejected" : st.loading ? "loading" : "down"
    }\n`,
  );
  return 0;
}

export async function runLocalModelsUpdate(signal?: AbortSignal): Promise<number> {
  const cfg = getConfig();
  if (cfg.localModels.mode !== "managed") {
    process.stderr.write(
      "switch to managed mode first (atomic-agent models use <id>)\n",
    );
    return 1;
  }
  const dataDir = cfg.paths.localModelsDataDir;
  try {
    const engine = getConfig().localModels.managed.engine;
    // `models update` is the retry for Atomic Core: a release check that
    // cannot reach GitHub must not stand between the operator and the
    // install, which fetches the pinned version directly.
    const { updateAvailable, latestTag, currentTag } = engine === "atomic-core"
      ? await checkForBackendUpdate(dataDir, engine).catch(() => ({ updateAvailable: true, latestTag: "Atomic Core (pinned)", currentTag: null }))
      : await checkForBackendUpdate(dataDir, engine);
    if (!updateAvailable && cfg.localModels.managed.engine !== "atomic-core") {
      // ATO-252: on Windows on ARM "no release for this platform" with
      // nothing installed is not "unchanged": there is no engine to run
      // local models at all yet. Fail with the sentence the desktop shows
      // (it reads this stderr line), instead of a 0 it would take as done.
      if (
        latestTag === null &&
        isWindowsArm64() &&
        !isBackendDownloaded(dataDir, getConfig().localModels.managed.engine)
      ) {
        process.stderr.write(`${WINDOWS_ARM64_NO_BACKEND_MESSAGE}\n`);
        return 1;
      }
      // `latestTag` is null when no scanned release ships this
      // platform's asset — nothing to compare against, so the install
      // on disk stands.
      process.stdout.write(
        latestTag === null
          ? `backend unchanged (no published release for this platform)\n`
          : `backend up to date (${latestTag})\n`,
      );
      return 0;
    }
    process.stdout.write(
      `current: ${currentTag ?? "none"} → latest: ${latestTag}\n`,
    );
    const st = await getDaemonStatus(dataDir, cfg.localModels.managed.port);
    // A newer Core pin installs beside the running one (its own version
    // folder) and is switched to once models stop; the same version cannot
    // be reinstalled under running models.
    if (st.running && cfg.localModels.managed.engine === "atomic-core" && activeCoreVersion(dataDir) === CORE_VERSION) {
      throw new Error("Stop local models before updating the engine. Your running models are unchanged.");
    }
    if (st.running && cfg.localModels.managed.engine !== "atomic-core") await stopChatAndEmbeddingDaemons(dataDir);
    const tty = process.stderr.isTTY;
    const installed = await downloadBackend(dataDir, {
      engine: cfg.localModels.managed.engine,
      signal,
      onProgress: (p, t, tot) => {
        const line = renderPullProgress(backendProgressLabel(), p, t, tot);
        if (tty) process.stderr.write(`\r${line.padEnd(79)}`);
        else if (p % 5 === 0 || p === 100) process.stderr.write(`${line}\n`);
      },
    });
    if (tty) process.stderr.write("\n");
    if (installed.activated === false) {
      process.stdout.write(
        "installed. Atomic Chat switches to it at the next start once local models are stopped.\n",
      );
      return 0;
    }
    process.stdout.write(
      "done. run 'atomic-agent models start' to use the new backend.\n",
    );
    return 0;
  } catch (e) {
    /* ATO-1348: refused because another process holds the engine lock.
       Nothing was installed or started here, and the holder (Studio putting
       Core in place, a model load) may have just started a Core it is about
       to use: retiring an "idle" Core now would pull it out from under that
       caller. Say so and leave Core alone. */
    if (isCoreOperationBusy(e)) {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      return 1;
    }
    const failure = coreFailureOf(e);
    await reportCoreFailure(failure);
    // No Core build for this computer: install llama.cpp instead, so the
    // desktop's install step leaves a working engine.
    try {
      if (await fallBackFromCore(dataDir, failure, signal)) {
        process.stdout.write("done. run 'atomic-agent models start' to use the new backend.\n");
        return 0;
      }
    } catch (fallbackErr) {
      process.stderr.write(`${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}\n`);
      return 1;
    }
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    // A Core started for the install and left serving nothing exits.
    await retireIdleCore(dataDir);
    return 1;
  }
}

export async function runLocalModelsRemove(
  idArg: string | undefined,
): Promise<number> {
  if (!idArg || !isKnownLocalModelId(idArg)) {
    process.stderr.write(
      `unknown model id. Valid: ${listLocalModels()
        .map((m) => m.id)
        .join(", ")}\n`,
    );
    return 1;
  }
  const cfg = getConfig();
  const dataDir = cfg.paths.localModelsDataDir;
  if (
    cfg.localModels.mode === "managed" &&
    cfg.localModels.managed.modelId === idArg
  ) {
    const st = await getDaemonStatus(dataDir, cfg.localModels.managed.port);
    if (st.running) {
      process.stderr.write(
        "cannot remove active model while daemon is running. Run 'atomic-agent models stop' first\n",
      );
      return 1;
    }
  }
  const removedDef = getLocalModelDef(idArg);
  const wasCustom = removedDef.family === "custom";
  // A model added from disk keeps its file: `removeModel` deletes nothing
  // for it, and only the catalog entry goes.
  await removeModel(dataDir, idArg);
  // A curated row survives its files' deletion — the catalog is the
  // product. A custom row exists only because the operator added it, so
  // removing the model undoes the add too; otherwise the row would
  // linger in `models list` with no other way to drop it.
  if (wasCustom) removeCustomModel(idArg);
  process.stdout.write(
    removedDef.localPath
      ? `removed ${idArg} (file kept at ${removedDef.localPath})\n`
      : `removed ${idArg}\n`,
  );
  return 0;
}
