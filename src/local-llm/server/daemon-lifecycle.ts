import { loadCoreSession, recoverOrphanedCoreSessions, stopCoreSession, coreSessionStatus } from "../core/core-sessions.js";
import { coreSessionPath, orphanedCoreSession, type ManagedEngine } from "../core/core-state.js";
import {
  coreEmbeddingRunning,
  coreEmbeddingStatus,
  readCoreEmbeddingRecord,
  startCoreEmbedding,
  stopCoreEmbedding,
} from "../core/core-embedding.js";
import type { DownloadFileOptions } from "../downloads/download-file.js";
import { verifyGuardedEndpoint } from "../../llm/llama-server-auth-probe.js";
import { getConfig } from "../../config/index.js";
import { withChatStartPending } from "./chat-start-pending.js";
import type { LocalLegRole } from "./worker-slots.js";
import { holdEmbeddingForLowMemory, type EmbeddingMemoryVerdict } from "./embedding-memory-gate.js";
import { MAX_AUTO_SLOTS, resolveConfiguredSlots } from "./worker-slots.js";
import { currentRunLog } from "./server-fault.js";
import { readLogTail } from "./log-tail.js";
import {
  promptCacheFingerprint,
  promptCacheLaunchArgs,
  restorePromptCaches,
  savePromptCaches,
  statModelFile,
} from "./prompt-disk-cache.js";
import {
  decidePartialOffloadShrink,
  parseGpuOffload,
  type GpuOffload,
  type PartialOffloadShrink,
} from "./partial-offload.js";
import { execSync, spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { totalmem } from "node:os";

import { readBackendVersion } from "../backend/backend-version.js";
import {
  resolveChatModelWeightsPath,
  resolveEmbeddingLogFilePath,
  resolveEmbeddingPidFilePath,
  resolveLogFilePath,
  resolveModelFilePath,
  resolvePidFilePath,
  resolveServerBinPath,
  resolveLaunchFilePath,
  resolveThroughputFilePath,
} from "../backend-paths.js";
import {
  buildKvLayout,
  DEFAULT_UBATCH_SIZE,
  estimateComputeReserveMiB,
  estimateContextSize,
  estimateLaunchKvBytes,
  fitContextForSlots,
  MANAGED_KV_CACHE_TYPE,
  MIN_AUTO_CONTEXT,
  VISION_UBATCH_SIZE,
  resolveDeviceFreeVramMiB,
  resolveKvBudgetMiB,
  resolveUnifiedMemoryHeadroomMiB,
  resolveUnifiedMemoryKvRoomMiB,
  UNIFIED_MEMORY_KV_SHARE,
  type KvLayoutSource,
} from "./context-size.js";
import {
  GPU_AUTO_MAX_CONTEXT,
  GPU_AUTO_MAX_SLOTS,
  GPU_GROWING_MAX_SLOTS,
  resolveDedicatedGpuAutoContext,
} from "./context-growth.js";
import {
  classifyPrefixReuse,
  kvLayoutSourceFromMetadata,
  readGgufMetadataSync,
  recurrentStateBytesPerSequence,
  vocabSizeFromMetadata,
  type GgufMetadata,
} from "../catalog/gguf-metadata.js";
import {
  isAppleSiliconGpu,
  resolveManagedDevice,
  sharesSystemMemory,
  type ListDevices,
} from "../backend/gpu-devices.js";
import { managedDeviceSource, managedDeviceTable } from "../backend/managed-devices.js";
import {
  resolveSwaFullDecision,
  type SwaFullDecision,
  type SwaFullPreference,
} from "./swa-full.js";
import {
  CPU_MOE_RETRY_NOTE,
  cpuMoeRetryOptions,
  decideCpuMoeLayers,
  moeShapeFromMetadata,
  type CpuMoePreference,
} from "./cpu-moe.js";
import { cpuMoeContextRefit } from "./cpu-moe-context.js";
import { assertRpcLaunchable, rpcServerArgs } from "./rpc-peers.js";
import { DRAFT_RETRY_NOTE, draftRetryOptions, type DraftModelPreference } from "./draft-model.js";
import { resolveDraftLaunch } from "./draft-model-launch.js";
import {
  getEmbeddingModelDef,
  getLocalModelDef,
  type EmbeddingModelId,
  type LocalModelId,
} from "../catalog/models-catalog.js";
import { resolvePlatformAsset } from "../backend/platform-assets.js";
import { assertBackendRunsOnThisMac } from "../backend/macos-min-version.js";
import { assertPortFree, waitForOwnDaemon } from "./daemon-launch-guard.js";
import { assertNoModelsDirMove } from "../models-dir-move-lock.js";
import { missingModelError } from "../models-dir-guard.js";
import {
  loraAdapterArgs,
  loraAdapterFileProblem,
  loraAdapterKey,
  loraAdapterShapeProblem,
  type LoraAdapter,
} from "./lora-adapter.js";
import { noteReleaseTimeout, waitForProcessRelease } from "./process-release.js";
import { dropNonEnginePid } from "./engine-pid-identity.js";
import {
  buildDaemonEnv,
  resolveManagedServerApiKey,
} from "./managed-api-key.js";

export interface DaemonStartOptions {
  engine?: ManagedEngine;
  /** Interactive callers allow cold GPU compilation while keeping selection available. */
  healthTimeoutMs?: number;
  /** Cancel an owned launch while its model is loading. */
  signal?: AbortSignal;
  dataDir: string;
  modelId: LocalModelId;
  port: number;
  chatTemplateFile?: string;
  /**
   * Absolute path to the model's mmproj projector GGUF. When set,
   * `--mmproj <path>` is appended to the llama-server invocation so
   * the server boots with multimodal support. The caller is
   * responsible for verifying the projector file exists on disk —
   * `startDaemon` does not re-check, only forwards the flag. Leave
   * undefined for text-only operation.
   */
  mmprojFile?: string;
  /**
   * LoRA adapter for this model (`localModels.managed.loraAdapters`,
   * ATO-1106): appended as `--lora <path>` or `--lora-scaled
   * <path>:<scale>`. `startDaemon` refuses to launch when the file is
   * missing or the shape is one llama.cpp would misread. Undefined keeps
   * the launch byte-identical.
   */
  loraAdapter?: LoraAdapter;
  /**
   * Resolved compute device for offloading. A concrete backend device
   * id (e.g. `Vulkan0`) appends `--device <id>`; the literal `"cpu"`
   * forces CPU-only by overriding `-ngl` to `0`; `undefined` leaves the
   * llama.cpp default device selection in place (legacy behavior).
   * `startDaemon` resolves the configured preference (`auto` / id /
   * `cpu`) through `resolveManagedDevice` before building args, so a
   * value passed here is treated as an explicit override.
   */
  device?: string;
  /**
   * The launch's `--list-devices` table (`deviceTableOnce`) when the
   * caller already asked it to pick `device`: the context fit reads the
   * free memory from the same answer instead of starting the backend a
   * second time. Absent: `startDaemon` enumerates, at most once.
   */
  listDevices?: ListDevices;
  /**
   * Operator override for the llama-server context window
   * (`localModels.managed.contextSize`). `0` / `undefined` means
   * auto-size: `startDaemon` fits the context to the target device's
   * free VRAM (see `estimateContextSize`). A positive value pins
   * `--ctx-size` exactly (clamped to the model's trained ceiling).
   */
  contextSize?: number;
  /**
   * Opt in to the growing auto window (`context-growth.ts`): with
   * `contextSize` auto on a GPU with memory of its own, start at
   * `GPU_AUTO_START_CONTEXT` and record a ceiling the owner may grow it
   * to. Only a caller that grows it between turns passes this (the TUI on
   * a plain local chat route); every other auto launch on such a card
   * gets the fit, at most `GPU_AUTO_MAX_CONTEXT`. Ignored for a pinned
   * `contextSize`, unified memory and CPU-only launches.
   */
  growContext?: boolean;
  /**
   * With `growContext`: start at least this large instead of
   * `GPU_AUTO_START_CONTEXT` — how the owner restarts the daemon one step
   * bigger once the conversation has filled the window
   * (`decideContextGrowth`). Still held to the ceiling.
   */
  autoContextAtLeast?: number;
  /**
   * Internal: a lower ceiling for `parallel: "auto"` slots
   * (`WorkerSlotsInput.maxSlots`), set by `startDaemon` for an auto
   * window on a GPU with its own memory. A pinned `parallel` ignores it.
   */
  autoSlotsCap?: number;
  /**
   * Internal: the one restart `startDaemon` makes when the model server
   * left part of the model on the CPU under an auto window
   * (`decidePartialOffloadShrink`, ATO-868). The auto window is held to
   * `to`; the record also marks the retry, so it is never made twice.
   */
  offloadShrink?: PartialOffloadShrink;
  /**
   * Multi-GPU ratios (`localModels.managed.tensorSplit`). A non-empty
   * list appends `--split-mode layer --tensor-split <r0,r1,…>` so the
   * model's layers spread across GPUs proportionally, and switches the
   * `auto` device resolution from "pin the best single GPU" to "leave
   * every GPU visible" (see `resolveManagedDevice`). Ignored when the
   * device resolves to `"cpu"` — nothing is offloaded, so there is
   * nothing to split. Empty / undefined keeps the single-device launch
   * byte-identical.
   */
  tensorSplit?: readonly number[];
  /**
   * Request slots (`localModels.managed.parallel`): a pinned number, or
   * `"auto"` to derive it from the context this launch actually gets
   * (see `worker-slots.ts`). Undefined keeps the historical
   * `--parallel 2` so an embedder's launch stays byte-identical.
   */
  parallel?: number | "auto";
  /**
   * What the local leg does in the run mode this launch belongs to —
   * serve fusion's workers, or run the single orchestrating stream while
   * the workers are in the cloud (see `worker-slots.ts`). Only `"auto"`
   * slots read it; a pinned `parallel` still wins. Resolved by the
   * caller, per launch, because the run mode lives a layer above this
   * one (`src/llm/**` imports `src/local-llm/**`, never the reverse) and
   * because an operator can switch direction between a stop and a start.
   * Undefined means `"workers"`, the historical behaviour.
   */
  localLegRole?: LocalLegRole;
  /**
   * `localModels.completionMaxTokens` — the reply part of the worker
   * footprint `"auto"` slots are counted in (see `worker-slots.ts`).
   * `startDaemon` reads it from config when omitted, so the slot count a
   * daemon launches with is the one the `### fusion` prompt block states.
   */
  completionMaxTokens?: number;
  /**
   * `localModels.managed.swaFull`: whether a sliding-window model gets
   * `--swa-full` (see `swa-full.ts`). Undefined keeps the flag off, so a
   * launch that passes nothing stays byte-identical.
   */
  swaFull?: SwaFullPreference;
  /**
   * Resolved by `startDaemon` from the model header and the memory
   * budget; a caller passing it directly forces the flag. Internal —
   * `buildLlamaServerArgs` appends `--swa-full` when `true`.
   */
  swaFullFlag?: boolean;
  /**
   * `localModels.managed.cpuMoe` (ATO-2380, see `cpu-moe.ts`). Undefined
   * means `"auto"`, which adds no flag unless the model overflows a GPU
   * with memory of its own.
   */
  cpuMoe?: CpuMoePreference;
  /**
   * Resolved by `startDaemon` from `cpuMoe`, the header and the device
   * budget; internal. A positive value appends `--n-cpu-moe <n>`.
   */
  cpuMoeLayers?: number;
  /**
   * `localModels.managed.rpcServers` (ATO-2338, `rpc-peers.ts`): peers
   * appended as `--rpc a,b`. `startDaemon` refuses them on an engine
   * build without RPC. Empty / undefined keeps the launch byte-identical.
   */
  rpcServers?: readonly string[];
  /**
   * `localModels.managed.draftModel` (ATO-2424, `draft-model.ts`):
   * `--model-draft` speculative decoding, only in what the fitted window
   * leaves. `startDaemon` reads it from config when omitted; `"off"` (the
   * default) keeps the launch byte-identical.
   */
  draftModel?: DraftModelPreference;
  /**
   * Run the throughput probe once the server is healthy (default
   * `true`): one 64-token completion whose `timings.predicted_per_second`
   * is written next to the pid file and shown to the fusion orchestrator
   * as "~N tok/s single stream". Costs a few seconds of readiness — a
   * 31B model at 3 tok/s spends ~20 s on it, a 4B one 3-5 s on a 16 GB
   * Mac — so a speed an earlier start measured on the same launch (model,
   * build, device, context, whole fit) in the last day is carried over
   * instead (`readReusableThroughput`). `false` skips both and leaves the
   * speed unknown.
   */
  throughputProbe?: boolean;
  /**
   * The key the server requires (issue #582), handed to the child as
   * `LLAMA_API_KEY` — never argv. `startDaemon` resolves it from
   * `localModels.apiKey`, falling back to the key persisted in `dataDir`,
   * so a caller passes it only to force one.
   */
  apiKey?: string;
}

/** What `probeThroughput` measured on one short completion. */
export interface ThroughputSample {
  /** `timings.predicted_per_second` — single-stream decode speed. */
  tokensPerSecond: number;
  /** Tokens the probe generated (`timings.predicted_n`). */
  predictedTokens: number;
  /** Prompt-evaluation speed, when the server reported it. */
  promptTokensPerSecond: number | null;
}

/** The record `startDaemon` leaves at `resolveThroughputFilePath`. */
export interface ThroughputRecord extends ThroughputSample {
  /** Pid of the daemon instance the sample belongs to. */
  pid: number;
  modelId: string;
  /** Epoch ms of the measurement (kept when a later start carries it over). */
  measuredAt: number;
  /**
   * What the speed was measured on (`throughputBasis`: model, llama.cpp
   * build and install, device, context, whether the model fit the device
   * whole). Absent on records written before speeds were carried over;
   * those are never reused.
   */
  measuredOn?: string;
  /**
   * Whether the probe had the server to itself: it ran on the only slot,
   * or no slot was busy as it began and as it ended (`slotsAllIdle`). Only
   * such a figure is carried over. On eight slots, requests that came in
   * during the probe decoded beside it and it measured 1.1 tok/s, against
   * 13-22 alone, for the same model on the same Mac.
   */
  alone?: boolean;
}

/**
 * How long a measured speed is carried over to later starts of the same
 * launch before it is measured again. Speed is a property of the model,
 * the machine and how the model sits on it, not of one server process;
 * re-measuring it on every start kept the model from answering for
 * another 3-5 s after it had loaded, on every switch back to the local
 * model. A day, so a figure taken on a bad afternoon (thermal limits,
 * another app on the GPU) does not outlive it by much.
 */
export const THROUGHPUT_REUSE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * What a speed measurement describes: the model, the llama.cpp build on
 * disk (its tag and when it was installed, so an update or a reinstall
 * measures again), the device, the launch's context, and whether the
 * weights and that context's cache fit the device whole (`fitsDevice`) —
 * when they do not, llama.cpp's `-fit` leaves layers on the CPU and the
 * model decodes at another speed; `null` when there was no free figure
 * to tell.
 */
export function throughputBasis(
  dataDir: string,
  modelId: string,
  device: string | undefined,
  launch: { contextSize: number; fitsDevice: boolean | null },
  engine?: ManagedEngine,
): string {
  // Under Atomic Core the build is the backend Core installed (its tag and
  // install time), not the agent's own llama.cpp: a speed measured on one
  // is never carried over to the other.
  const backend = readBackendVersion(dataDir, engine);
  return JSON.stringify([
    modelId,
    backend?.tag ?? null,
    backend?.downloadedAt ?? null,
    device ?? null,
    launch.contextSize,
    launch.fitsDevice,
  ]);
}

/** Tokens the probe asks for: enough to average out the first-token cost. */
export const THROUGHPUT_PROBE_TOKENS = 64;

/** A prompt long enough to decode from, short enough to evaluate in ms. */
const THROUGHPUT_PROBE_PROMPT =
  "Count upward from one, one number per line, and keep going:\n1\n2\n3\n";

export interface ProbeThroughputOptions {
  port: number;
  host?: string;
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
  /** Whole-probe deadline. Default 120 s — 64 tokens at 0.6 tok/s. */
  timeoutMs?: number;
  nPredict?: number;
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * One short greedy completion against a healthy server, read for the
 * decode speed llama-server itself reports. Sent with `id_slot: -1` and
 * `cache_prompt: false`, so it neither pins nor pollutes a slot a session
 * will later be given. Never throws: a server that refuses or times out
 * simply leaves the speed unknown.
 */
export async function probeThroughput(
  opts: ProbeThroughputOptions,
): Promise<ThroughputSample | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `http://${opts.host ?? "127.0.0.1"}:${opts.port}/completion`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000);
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: THROUGHPUT_PROBE_PROMPT,
        n_predict: opts.nPredict ?? THROUGHPUT_PROBE_TOKENS,
        temperature: 0,
        stream: false,
        cache_prompt: false,
        id_slot: -1,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown>;
    const timings = (body.timings ?? {}) as Record<string, unknown>;
    const tokensPerSecond = toFiniteNumber(timings.predicted_per_second);
    const predictedTokens =
      toFiniteNumber(timings.predicted_n) ??
      toFiniteNumber(body.tokens_predicted) ??
      0;
    if (tokensPerSecond === null || tokensPerSecond <= 0 || predictedTokens <= 0) {
      return null;
    }
    return {
      tokensPerSecond,
      predictedTokens,
      promptTokensPerSecond: toFiniteNumber(timings.prompt_per_second),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The launch decisions of the running chat daemon, next to its pid file.
 * A runtime that did not start the daemon (the TUI after `models start`)
 * reads `swaFull` from here to know whether the model's cache is
 * partially reusable.
 */
export interface LaunchRecord {
  pid: number;
  modelId: string;
  contextSize: number;
  swaFull: boolean;
  prefixReuse: "partial" | "none" | null;
  launchedAt: number;
  /**
   * How far the auto window may grow before the next turn
   * (`decideContextGrowth`); `null` / absent for a launch that does not
   * grow. Read by whoever owns the daemon to decide a growth restart.
   */
  autoContextCeiling?: number | null;
  /**
   * `loraAdapterKey` of the adapter this server was launched with;
   * `null` / absent for none. Port reclaim compares it with the adapter
   * the next launch wants, so changing the adapter restarts the server.
   */
  loraAdapter?: string | null;
  /**
   * The launch's prompt-cache fingerprint (`prompt-disk-cache.ts`) when
   * it runs with `localModels.managed.promptDiskCache`; what a stop
   * stamps its saves with.
   */
  promptCacheFingerprint?: string | null;
}

export function writeLaunchRecord(dataDir: string, record: LaunchRecord): void {
  try {
    writeFileSync(resolveLaunchFilePath(dataDir), JSON.stringify(record), "utf-8");
  } catch {
    // Best-effort, like the throughput record.
  }
}

/** The launch record for the live daemon, or `null` (none, unreadable, other pid). */
export function readLaunchRecord(
  dataDir: string,
  livePid: number | null,
): LaunchRecord | null {
  if (livePid === null) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(resolveLaunchFilePath(dataDir), "utf-8"),
    ) as Partial<LaunchRecord>;
    if (parsed.pid !== livePid || typeof parsed.modelId !== "string") return null;
    return {
      pid: livePid,
      modelId: parsed.modelId,
      contextSize: toFiniteNumber(parsed.contextSize) ?? 0,
      swaFull: parsed.swaFull === true,
      prefixReuse:
        parsed.prefixReuse === "partial" || parsed.prefixReuse === "none"
          ? parsed.prefixReuse
          : null,
      launchedAt: toFiniteNumber(parsed.launchedAt) ?? 0,
      autoContextCeiling: toFiniteNumber(parsed.autoContextCeiling) ?? null,
      loraAdapter: typeof parsed.loraAdapter === "string" ? parsed.loraAdapter : null,
      promptCacheFingerprint:
        typeof parsed.promptCacheFingerprint === "string" ? parsed.promptCacheFingerprint : null,
    };
  } catch {
    return null;
  }
}

export function writeThroughputRecord(
  dataDir: string,
  record: ThroughputRecord,
): void {
  try {
    writeFileSync(
      resolveThroughputFilePath(dataDir),
      JSON.stringify(record),
      "utf-8",
    );
  } catch {
    // Best-effort: a record that cannot be written leaves the speed
    // unknown, which is where it was.
  }
}

/**
 * The throughput measured for the daemon instance now running — `null`
 * when nothing was recorded, the record is unreadable, or it belongs to
 * another pid (a previous daemon, possibly another model). Pass the pid
 * from `readRunningPid` so a stale record never describes a live server.
 */
export function readThroughputRecord(
  dataDir: string,
  livePid: number | null,
): ThroughputRecord | null {
  if (livePid === null) return null;
  let raw: string;
  try {
    raw = readFileSync(resolveThroughputFilePath(dataDir), "utf-8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ThroughputRecord>;
    const tokensPerSecond = toFiniteNumber(parsed.tokensPerSecond);
    if (
      parsed.pid !== livePid ||
      tokensPerSecond === null ||
      tokensPerSecond <= 0 ||
      typeof parsed.modelId !== "string"
    ) {
      return null;
    }
    return {
      pid: livePid,
      modelId: parsed.modelId,
      tokensPerSecond,
      predictedTokens: toFiniteNumber(parsed.predictedTokens) ?? 0,
      promptTokensPerSecond: toFiniteNumber(parsed.promptTokensPerSecond),
      measuredAt: toFiniteNumber(parsed.measuredAt) ?? 0,
      ...(typeof parsed.measuredOn === "string" ? { measuredOn: parsed.measuredOn } : {}),
      ...(typeof parsed.alone === "boolean" ? { alone: parsed.alone } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The speed an earlier start measured on this same `basis`
 * (`throughputBasis`), whichever daemon it was stamped for — `null` when
 * there is none, it describes another model, build or device, the probe
 * did not have the server to itself (`alone`), or it is older than
 * `THROUGHPUT_REUSE_MAX_AGE_MS`. Read before a launch clears the record.
 */
export function readReusableThroughput(
  dataDir: string,
  basis: string,
  now: number = Date.now(),
): ThroughputRecord | null {
  let parsed: Partial<ThroughputRecord>;
  try {
    parsed = JSON.parse(
      readFileSync(resolveThroughputFilePath(dataDir), "utf-8"),
    ) as Partial<ThroughputRecord>;
  } catch {
    return null;
  }
  const tokensPerSecond = toFiniteNumber(parsed.tokensPerSecond);
  const measuredAt = toFiniteNumber(parsed.measuredAt);
  if (
    parsed.measuredOn !== basis ||
    parsed.alone !== true ||
    typeof parsed.modelId !== "string" ||
    typeof parsed.pid !== "number" ||
    tokensPerSecond === null ||
    tokensPerSecond <= 0 ||
    measuredAt === null ||
    now < measuredAt ||
    now - measuredAt > THROUGHPUT_REUSE_MAX_AGE_MS
  ) {
    return null;
  }
  return {
    pid: parsed.pid,
    modelId: parsed.modelId,
    tokensPerSecond,
    predictedTokens: toFiniteNumber(parsed.predictedTokens) ?? 0,
    promptTokensPerSecond: toFiniteNumber(parsed.promptTokensPerSecond),
    measuredAt,
    measuredOn: basis,
    alone: true,
  };
}

/**
 * Whether no slot of the server on `port` is busy: `GET /slots` answered
 * in time and every slot says `is_processing: false`. A busy slot, a
 * `/slots` that does not answer in time (it hangs while a slot evaluates
 * a long prompt), a refusal, or a build without the endpoint all answer
 * `false`. Never throws.
 */
export async function slotsAllIdle(opts: {
  port: number;
  apiKey?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<boolean> {
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
    const res = await (opts.fetchImpl ?? fetch)(
      `http://127.0.0.1:${opts.port}/slots`,
      { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 1_500) },
    );
    if (!res.ok) return false;
    const slots = (await res.json()) as unknown;
    return (
      Array.isArray(slots) &&
      slots.length > 0 &&
      slots.every(
        (slot) =>
          typeof slot === "object" &&
          slot !== null &&
          (slot as { is_processing?: unknown }).is_processing === false,
      )
    );
  } catch {
    return false;
  }
}

/**
 * Build the full llama-server CLI argv for a managed-mode launch.
 * Pure function — no IO, no spawn, no path validation. Extracted from
 * `startDaemon` so the flag set is unit-testable without touching
 * `child_process`. Order is load-bearing for grep-ability of historical
 * log lines: do not reshuffle existing flags when adding new ones.
 */
export function buildLlamaServerArgs(
  opts: DaemonStartOptions,
  modelPath: string,
  modelAlias: string,
  effectiveContextSize?: number,
): string[] {
  const args = [
    "--no-webui",
    "--jinja",
    "-m",
    modelPath,
    "--port",
    String(opts.port),
    "--host",
    "127.0.0.1",
    "-ngl",
    opts.device === "cpu" ? "0" : "-1",
    "--flash-attn",
    "auto",
    "--cache-type-k",
    "turbo3",
    "--cache-type-v",
    "turbo3",
    "--parallel",
    // Resolved here rather than at the call sites because this is where
    // the *effective* context is known — the number of slots is how many
    // usable shares that context divides into, and the callers pass the
    // configured `0` (auto-size) straight through.
    String(
      opts.parallel === undefined
        ? 2
        : resolveConfiguredSlots(opts.parallel, {
            contextSize:
              effectiveContextSize && effectiveContextSize > 0
                ? effectiveContextSize
                : null,
            cpuOnly: opts.device === "cpu",
            ...(opts.completionMaxTokens === undefined
              ? {}
              : { completionMaxTokens: opts.completionMaxTokens }),
            ...(opts.localLegRole === undefined
              ? {}
              : { localLegRole: opts.localLegRole }),
            ...(opts.autoSlotsCap === undefined
              ? {}
              : { maxSlots: opts.autoSlotsCap }),
          }),
    ),
    "-kvu",
    "-a",
    modelAlias,
  ];
  if (effectiveContextSize && effectiveContextSize > 0) {
    args.push("--ctx-size", String(effectiveContextSize));
  }
  // With RPC peers a `--device` list would have to name them as well, or
  // llama.cpp offloads only to the listed local device: leave it out so
  // every local GPU and every peer is used (ATO-2338).
  if (opts.device && opts.device !== "cpu" && (opts.rpcServers?.length ?? 0) === 0) {
    args.push("--device", opts.device);
  }
  if (
    opts.device !== "cpu" &&
    opts.tensorSplit &&
    opts.tensorSplit.length > 0
  ) {
    args.push(
      "--split-mode",
      "layer",
      "--tensor-split",
      opts.tensorSplit.join(","),
    );
  }
  if (opts.chatTemplateFile) {
    args.push("--chat-template-file", opts.chatTemplateFile);
  }
  if (opts.swaFullFlag === true) {
    args.push("--swa-full");
  }
  if (opts.device !== "cpu" && opts.cpuMoeLayers !== undefined && opts.cpuMoeLayers > 0) {
    args.push("--n-cpu-moe", String(opts.cpuMoeLayers));
  }
  args.push(...rpcServerArgs(opts.rpcServers, opts.device));
  if (opts.mmprojFile) {
    args.push("--mmproj", opts.mmprojFile);
    // Vision-capable models (notably Gemma-4 with `gemma4v` projector and
    // Qwen3-VL with `qwen3vl_merger`) hallucinate image content when the
    // image-token budget defaults to ~70 tokens — clip produces a near-noise
    // embedding and the LLM confabulates. The minimum useful budget for
    // general-purpose multimodal chat is 560 tokens (Unsloth's published
    // Gemma-4 budget tiers: 70/140/280/560/1120). Gemma-4's vision encoder
    // also uses non-causal attention, which requires every image_tokens
    // batch to fit in a single ubatch — bumping `--ubatch-size` to 1024
    // and `--batch-size` to 2048 keeps that constraint satisfied without
    // crashing on the GGML_ASSERT in llama-context.cpp.
    args.push(
      "--image-min-tokens",
      "560",
      "--image-max-tokens",
      "560",
      "--ubatch-size",
      "1024",
      "--batch-size",
      "2048",
    );
  }
  args.push(...loraAdapterArgs(opts.loraAdapter));
  return args;
}

/**
 * Resolve the effective `--ctx-size` for a chat daemon launch. Impure
 * glue around the pure `estimateContextSize`: when auto-sizing on a GPU
 * device it reads the target device's free VRAM from the launch's
 * `--list-devices` table, and on a device that shares the system's RAM
 * (Apple silicon, an integrated GPU) the machine's physical memory too.
 * Best-effort — any enumeration failure degrades to the no-VRAM default.
 * Skips the probe entirely when the operator pinned a value or offload
 * is CPU-only.
 *
 * - `kvBudgetBytes`: what the cache may take, within the system's
 *   headroom on unified memory — the budget `--swa-full` is weighed
 *   against (not the context's 1/16 share).
 * - `deviceBudgetBytes`: what is left of the device's own free figure
 *   after weights, projector and compute buffers (negative when the
 *   weights alone overflow it), against which a launch's cache says
 *   whether the model fits the device whole.
 * - `note`: why a unified-memory machine got less than its free figure
 *   would fit, for the daemon log.
 *
 * Exported for tests only (`context-24gb.test.ts` drives it with a mocked
 * device table); `startDaemon` is the one caller.
 */
export async function resolveEffectiveContextSize(
  device: string | undefined,
  model: {
    fileSizeGb: number;
    maxContextLength: number;
    mmprojFileSizeGb?: number;
  },
  opts: {
    configured: number;
    hasMmproj: boolean;
    /** The model's attention layout from its header, when readable. */
    kvLayout?: KvLayoutSource | null;
    listDevices: ListDevices;
    /** `DaemonStartOptions.growContext` / `.autoContextAtLeast`. */
    growContext?: boolean;
    autoContextAtLeast?: number;
    /**
     * What the compute reserve needs from the header
     * (`estimateComputeReserveMiB`): the vocabulary (`null`: unknown, the
     * largest is assumed) and the recurrent state one slot keeps.
     */
    reserve?: { vocabSize: number | null; recurrentStateBytesPerSlot: number };
    /** How the launch's `--parallel` is resolved (`buildLlamaServerArgs`). */
    slots?: {
      parallel?: number | "auto";
      localLegRole?: LocalLegRole;
      completionMaxTokens?: number;
    };
    /** `DaemonStartOptions.offloadShrink.to`: the auto window's ceiling. */
    autoContextAtMost?: number;
    /**
     * ATO-2455: weights still in system RAM on a unified-memory device
     * when `model.fileSizeGb` counts experts moved to the CPU as gone.
     */
    systemModelSizeGb?: number;
  },
): Promise<{
  contextSize: number;
  autoContextCeiling: number | null;
  autoSlotsCap: number | null;
  kvBudgetBytes: number | null;
  deviceBudgetBytes: number | null;
  /** The device shares the system's RAM (Apple silicon, integrated GPU). */
  sharesSystemMemory: boolean;
  /**
   * On Apple silicon: RAM left for the cache after the system's headroom,
   * the weights and the compute reserve (`resolveUnifiedMemoryKvRoomMiB`,
   * bytes); `null` on every other device, other unified-memory GPUs
   * included. `decideCpuMoeLayers` reads it (ATO-2455).
   */
  unifiedRoomBytes: number | null;
  note: string | null;
  /** What was set aside beside weights and cache, for the daemon log. */
  reserveNote: string | null;
}> {
  let freeVramMiB: number | null = null;
  let systemMemoryMiB: number | null = null;
  let appleSiliconGpu = false;
  if (opts.configured <= 0 && device && device !== "cpu") {
    const devices = await opts.listDevices();
    freeVramMiB = resolveDeviceFreeVramMiB(devices, device);
    const target = devices.find((d) => d.id === device);
    if (freeVramMiB !== null && target && sharesSystemMemory(target)) {
      systemMemoryMiB = totalmem() / (1024 * 1024);
      appleSiliconGpu = isAppleSiliconGpu(target);
    }
  }
  const mmprojSizeGb = opts.hasMmproj ? (model.mmprojFileSizeGb ?? 0) : 0;
  const input = {
    freeVramMiB,
    modelSizeGb: model.fileSizeGb,
    mmprojSizeGb,
    maxContextLength: model.maxContextLength,
    configuredContextSize: opts.configured,
    kvLayout: opts.kvLayout ? buildKvLayout(opts.kvLayout) : null,
    cacheType: MANAGED_KV_CACHE_TYPE,
    ...(opts.systemModelSizeGb === undefined ? {} : { systemModelSizeGb: opts.systemModelSizeGb }),
  };
  // What the server holds besides weights and cache grows with the
  // micro-batch, the vocabulary, a projector and, on a hybrid model, the
  // slot count (ATO-333). The slots are derived from the context on
  // `parallel: "auto"`, so the two are fitted together: the reserve
  // always covers the slots the launch is given.
  const ubatchSize = opts.hasMmproj ? VISION_UBATCH_SIZE : DEFAULT_UBATCH_SIZE;
  const vocabSize = opts.reserve?.vocabSize ?? null;
  const recurrentStateBytesPerSlot = opts.reserve?.recurrentStateBytesPerSlot ?? 0;
  const reserveFor = (slots: number): number =>
    estimateComputeReserveMiB({
      ubatchSize,
      vocabSize,
      hasVision: opts.hasMmproj,
      slots,
      recurrentStateBytesPerSlot,
    });
  const dedicatedGpu =
    opts.configured <= 0 && freeVramMiB !== null && freeVramMiB > 0 && systemMemoryMiB === null;
  const slotCap = dedicatedGpu
    ? opts.growContext === true
      ? GPU_GROWING_MAX_SLOTS
      : GPU_AUTO_MAX_SLOTS
    : MAX_AUTO_SLOTS;
  const parallel = opts.slots?.parallel;
  const slotsFor = (contextSize: number): number =>
    parallel === undefined
      ? 2
      : resolveConfiguredSlots(parallel, {
          contextSize: contextSize > 0 ? contextSize : null,
          cpuOnly: device === "cpu",
          ...(opts.slots?.completionMaxTokens === undefined
            ? {}
            : { completionMaxTokens: opts.slots.completionMaxTokens }),
          ...(opts.slots?.localLegRole === undefined
            ? {}
            : { localLegRole: opts.slots.localLegRole }),
          ...(dedicatedGpu ? { maxSlots: slotCap } : {}),
        });
  const fitWith = (computeReserveMiB: number, withSystemMemory: boolean): number =>
    estimateContextSize({
      ...input,
      systemMemoryMiB: withSystemMemory ? systemMemoryMiB : null,
      computeReserveMiB,
    });
  const sized =
    parallel === "auto"
      ? fitContextForSlots({
          maxSlots: slotCap,
          reserveFor,
          fit: (reserveMiB) => fitWith(reserveMiB, true),
          slotsFor,
        })
      : (() => {
          const slots = parallel === undefined ? 2 : Math.max(1, Math.floor(parallel));
          const computeReserveMiB = reserveFor(slots);
          return { contextSize: fitWith(computeReserveMiB, true), slots, computeReserveMiB };
        })();
  const computeReserveMiB = sized.computeReserveMiB;
  // ATO-868: a restart after the server left layers on the CPU holds the
  // auto window (and with it the ceiling a growing window may reach) to
  // half of what it had.
  const fitContext =
    opts.configured <= 0 && typeof opts.autoContextAtMost === "number" && opts.autoContextAtMost > 0
      ? Math.min(sized.contextSize, opts.autoContextAtMost)
      : sized.contextSize;
  // A GPU with memory of its own, auto-sized: held to
  // `GPU_AUTO_MAX_CONTEXT`, and started small when the owner grows it
  // with the conversation (`context-growth.ts`).
  const gpu =
    opts.configured <= 0 && freeVramMiB !== null && freeVramMiB > 0 && systemMemoryMiB === null
      ? resolveDedicatedGpuAutoContext({
          fitContext,
          growable: opts.growContext === true,
          atLeast: opts.autoContextAtLeast ?? null,
        })
      : null;
  const contextSize = gpu ? gpu.contextSize : fitContext;
  let note: string | null = null;
  if (gpu && gpu.ceiling !== null) {
    note = `started small to grow with the conversation, up to ${gpu.ceiling}`;
  } else if (gpu && fitContext > contextSize) {
    note = `held to ${GPU_AUTO_MAX_CONTEXT} on a GPU with its own memory (${fitContext} would fit)`;
  }
  if (systemMemoryMiB !== null) {
    const fits = fitWith(computeReserveMiB, false);
    if (fits > contextSize) {
      note =
        `held to ${Math.round(systemMemoryMiB / 1024)} GB of unified memory: ` +
        `at most 1/${Math.round(1 / UNIFIED_MEMORY_KV_SHARE)} of it for the KV cache, ` +
        `${Math.round(resolveUnifiedMemoryHeadroomMiB(systemMemoryMiB) / 1024)} GB left to the system ` +
        `(${fits} would fit the GPU's free figure)`;
    }
  }
  const budgetBytes = (withSystemMemory: boolean): number | null =>
    freeVramMiB !== null && freeVramMiB > 0
      ? resolveKvBudgetMiB({
          freeVramMiB,
          modelSizeGb: model.fileSizeGb,
          mmprojSizeGb,
          systemMemoryMiB: withSystemMemory ? systemMemoryMiB : null,
          ...(opts.systemModelSizeGb === undefined ? {} : { systemModelSizeGb: opts.systemModelSizeGb }),
          computeReserveMiB,
        }) *
        1024 *
        1024
      : null;
  const kvBudgetBytes = budgetBytes(true);
  const reserveNote =
    freeVramMiB !== null && freeVramMiB > 0 && opts.configured <= 0
      ? `reserved ${computeReserveMiB} MiB beside weights and KV cache for ${sized.slots} slot(s)` +
        ` (ubatch ${ubatchSize}, vocab ${vocabSize ?? "unknown"}` +
        (opts.hasMmproj ? ", vision encoder" : "") +
        (recurrentStateBytesPerSlot > 0
          ? `, ${Math.ceil(recurrentStateBytesPerSlot / (1024 * 1024))} MiB recurrent state per slot`
          : "") +
        ")"
      : null;
  return {
    contextSize,
    autoContextCeiling: gpu ? gpu.ceiling : null,
    autoSlotsCap: gpu ? gpu.maxSlots : null,
    kvBudgetBytes: kvBudgetBytes === null ? null : Math.max(0, kvBudgetBytes),
    deviceBudgetBytes: budgetBytes(false),
    sharesSystemMemory: systemMemoryMiB !== null,
    // Apple silicon only (review round 1): other unified-memory GPUs keep
    // no flag, as the catalogue's split does not apply to them either.
    unifiedRoomBytes:
      systemMemoryMiB === null || !appleSiliconGpu
        ? null
        : resolveUnifiedMemoryKvRoomMiB({
            systemMemoryMiB,
            modelSizeGb: opts.systemModelSizeGb ?? model.fileSizeGb,
            mmprojSizeGb,
            computeReserveMiB,
          }) *
          1024 *
          1024,
    note,
    reserveNote,
  };
}

/**
 * `decidePartialOffloadShrink` for the launch that just came up, reading
 * this run's part of the chat log. Best-effort: an unreadable log means
 * no restart.
 */
function partialOffloadShrinkAfterStart(
  opts: DaemonStartOptions,
  launch: { contextSize: number; device: string | undefined },
): PartialOffloadShrink | null {
  if (opts.signal?.aborted) return null;
  let offload: GpuOffload | null = null;
  try {
    const path = resolveLogFilePath(opts.dataDir);
    if (existsSync(path)) {
      offload = parseGpuOffload(currentRunLog(readLogTail(path, 256 * 1024).text));
    }
  } catch {
    return null;
  }
  return decidePartialOffloadShrink({
    configuredContextSize: opts.contextSize ?? 0,
    device: launch.device,
    contextSize: launch.contextSize,
    offload,
    alreadyRetried: opts.offloadShrink !== undefined,
  });
}

/**
 * The model's header, read before launch. Best-effort: a file that is
 * not GGUF, or one whose header cannot be read, leaves the layout unknown
 * and the launch on the file-size fallback — never a failed start.
 * Synchronous on purpose: the health wait that follows is timer-driven,
 * and a start must reach it without yielding to real I/O in between.
 */
function readModelHeader(modelPath: string): GgufMetadata | null {
  try {
    return readGgufMetadataSync(modelPath);
  } catch {
    return null;
  }
}

/**
 * `localModels.completionMaxTokens` for a launch whose caller passed
 * none. Best-effort: a config that cannot be read leaves the slot math on
 * its default reply allowance rather than failing the launch.
 */
function readConfiguredCompletionMaxTokens(): number | undefined {
  try {
    return getConfig().localModels.completionMaxTokens;
  } catch {
    return undefined;
  }
}

/** `localModels.managed.draftModel`; `"off"` when config cannot be read. */
function readConfiguredDraftModel(): DraftModelPreference {
  try {
    return getConfig().localModels.managed.draftModel ?? "off";
  } catch {
    return "off";
  }
}

/** `localModels.managed.promptDiskCache`; off when config cannot be read. */
function readConfiguredPromptDiskCache(): boolean {
  try {
    return getConfig().localModels.managed.promptDiskCache === true;
  } catch {
    return false;
  }
}

/** The `--parallel` a launch's argv carries; 1 when absent. */
function launchSlotCount(args: readonly string[]): number {
  const at = args.indexOf("--parallel");
  const n = at >= 0 ? Number(args[at + 1]) : 1;
  return Number.isInteger(n) && n > 0 ? n : 1;
}

export interface DaemonStatus {
  running: boolean;
  pid: number | null;
  port: number;
  healthy: boolean;
  loading: boolean;
  /**
   * Atomic Core stopped unexpectedly and this model server outlived it.
   * It still serves; the next start or stop restarts Core to reap it.
   */
  coreOrphaned?: boolean;
  /**
   * A server answers `/health` on the session's port but rejects the
   * session's key (401/403 on the key-guarded `/props`): a stale or
   * another llama-server holds the port. Never `healthy`; real requests
   * would fail with 401. Only checked for Atomic Core sessions.
   */
  authMismatch?: boolean;
}

export async function probeLlamaHealth(
  port: number,
  signal?: AbortSignal,
): Promise<"ok" | "loading" | "down"> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: signal ?? AbortSignal.timeout(2000),
    });
    const body = (await res.json().catch(() => null)) as {
      status?: string;
    } | null;
    if (res.ok && body?.status === "ok") return "ok";
    if (body?.status === "loading model") return "loading";
    return res.ok ? "ok" : "down";
  } catch {
    return "down";
  }
}

/**
 * `/health` answers without a key, so a stale or foreign llama-server on
 * an Atomic Core session's port used to read healthy while every real
 * request failed with 401. After a passing `/health`, ask the key-guarded
 * `/props` with the session's own key (llama.cpp exempts `/v1/models`
 * from `--api-key`, so that would prove nothing). Only an explicit
 * 401/403 turns the verdict; any other answer keeps `/health`'s.
 */
async function probeCoreSessionHealth(
  port: number,
  apiKey: string,
): Promise<Pick<DaemonStatus, "healthy" | "loading" | "authMismatch">> {
  const health = await probeLlamaHealth(port);
  if (health !== "ok") return { healthy: false, loading: health === "loading" };
  const verdict = await verifyGuardedEndpoint(
    { reachable: true, status: 200, kind: "llama-server", error: null, latencyMs: 0 },
    `http://127.0.0.1:${port}`,
    2000,
    apiKey,
  );
  return verdict.kind === "llama-auth"
    ? { healthy: false, loading: false, authMismatch: true }
    : { healthy: true, loading: false };
}

/**
 * Thrown by `stopDaemon` / `stopEmbeddingDaemon` when the recorded pid
 * belongs to a live process owned by another user (e.g. the daemon was
 * started via sudo/root and the stop call now runs as a regular user).
 * We cannot signal such a process, and silently dropping its pid file
 * would orphan a live GPU process while making the status indicator
 * report it as stopped — so the stop path surfaces this instead.
 */
export class ForeignDaemonError extends Error {
  constructor(public readonly pid: number) {
    super(
      `cannot stop llama-server pid ${pid}: process is owned by another user — ` +
        `re-run as that user (or with sudo), or stop it manually`,
    );
    this.name = "ForeignDaemonError";
  }
}

/**
 * Classify a recorded pid via signal 0. `process.kill(pid, 0)` throws
 * ESRCH when the process is gone and EPERM when it is alive but owned
 * by another user, so the two failure modes must not be conflated:
 *   - `alive`   — the process exists and we can signal it.
 *   - `foreign` — the process exists but is owned by another user.
 *   - `dead`    — no such process (or any other probe failure).
 */
export function classifyPidLiveness(pid: number): "alive" | "foreign" | "dead" {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === "EPERM"
      ? "foreign"
      : "dead";
  }
}

export function readRunningPid(
  dataDir: string,
  role: "chat" | "embedding" = "chat",
): number | null {
  const pidPath =
    role === "embedding"
      ? resolveEmbeddingPidFilePath(dataDir)
      : resolvePidFilePath(dataDir);
  let raw: string;
  try {
    raw = readFileSync(pidPath, "utf-8").trim();
  } catch {
    return null;
  }
  const pid = Number(raw);
  if (!Number.isFinite(pid) || pid <= 0) {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return null;
  }
  // Only ESRCH ("dead") drops the pid file. A `foreign` process (alive,
  // owned by another user) is still running, so its tracking must stay —
  // otherwise the status indicator would report a healthy daemon as
  // stopped (we also have no right to unlink its pid file).
  if (classifyPidLiveness(pid) === "dead") {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return null;
  }
  return pid;
}

/** Liveness of the managed chat engine's recorded process. */
export type ChatDaemonPidState = "alive" | "dead" | "no_pid";

/**
 * Whether the managed chat engine's recorded process is alive, for
 * diagnostics: the Core session record's pid when there is one, else the
 * pid file. A live process owned by another user counts as `alive`. Unlike
 * `readRunningPid` this never deletes a stale record, so a failure report
 * reading it cannot change engine state.
 */
export function readChatDaemonPidState(dataDir: string): ChatDaemonPidState {
  const pid = readRecordedChatPid(dataDir);
  if (pid === null) return "no_pid";
  return classifyPidLiveness(pid) === "dead" ? "dead" : "alive";
}

function readRecordedChatPid(dataDir: string): number | null {
  try {
    const record = JSON.parse(readFileSync(coreSessionPath(dataDir, "chat"), "utf-8")) as { pid?: unknown };
    if (Number.isInteger(record.pid) && (record.pid as number) > 0) return record.pid as number;
  } catch {
    /* no Core session record: fall back to the pid file */
  }
  try {
    const pid = Number(readFileSync(resolvePidFilePath(dataDir), "utf-8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Thrown when a spawned llama-server never reached a healthy `/health`
 * within the deadline — the process crashed on startup or could not
 * load the model. Typed (rather than a bare `Error`) so the Windows
 * CPU-backend fallback can distinguish "the installed compute backend
 * cannot serve on this machine" from pre-spawn failures like a missing
 * model file, which no backend swap would fix.
 */
export class DaemonHealthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DaemonHealthError";
  }
}

export interface DaemonStartResult {
  pid: number;
  /**
   * Single-stream decode speed from the start-time probe, or `null` when
   * the probe was skipped or did not answer. Also written next to the
   * pid file (`readThroughputRecord`) for a runtime that connects later.
   */
  tokensPerSecond: number | null;
  /** The `--ctx-size` the daemon launched with (`0`: left to llama.cpp). */
  contextSize: number;
  /** The `--swa-full` decision and its reason (also in the daemon log). */
  swaFull: SwaFullDecision;
  /** Whether the model's prompt cache is reusable partially or only whole. */
  prefixReuse: "partial" | "none" | null;
  /**
   * How far the auto window may grow (`context-growth.ts`): the memory
   * fit on a GPU with memory of its own; `null` / absent when the window
   * does not grow (pinned, unified memory, CPU-only).
   */
  autoContextCeiling?: number | null;
  /**
   * Atomic Core only: a projector was requested but Core had to load the
   * model without it (its session reports no mmproj), so vision is off.
   */
  projectorDropped?: boolean;
  /** `--n-cpu-moe` the launch used (`cpu-moe.ts`); 0 / absent: none. */
  cpuMoeLayers?: number;
  /** The draft model the launch decodes with (`draft-model.ts`); absent: none. */
  draftModel?: string;
}

/**
 * The throughput half of a start, once the server answers: the speed an
 * earlier start measured on the same launch (`knownSpeed`) is stamped for
 * this daemon, otherwise one probe measures it (`probe`), and its record
 * is written next to the pid file. Shared by both engines: an Atomic Core
 * session is a llama-server on the managed port behind the session's key.
 * Returns the speed, or `null` when it stays unknown.
 */
async function recordStartThroughput(opts: {
  dataDir: string;
  port: number;
  apiKey: string | null;
  pid: number;
  modelId: string;
  args: readonly string[];
  knownSpeed: ThroughputRecord | null;
  speedBasis: string;
  probe: boolean;
}): Promise<number | null> {
  // A stale record must never outlive the daemon it described: drop
  // it before the probe so a skipped or failed probe leaves nothing
  // behind that `readThroughputRecord` could mistake (it also checks
  // the pid, but the file is cheap to clear). A speed carried over was
  // read above, and is stamped for this daemon instead of measured.
  try {
    unlinkSync(resolveThroughputFilePath(opts.dataDir));
  } catch {
    /* none recorded */
  }
  if (opts.knownSpeed) {
    writeThroughputRecord(opts.dataDir, { ...opts.knownSpeed, pid: opts.pid });
    return opts.knownSpeed.tokensPerSecond;
  }
  if (!opts.probe) return null;
  // On the only slot nothing can decode beside the probe. With more, a
  // turn already running when it starts, or still running when it
  // ends, shared the GPU with it: such a figure is not carried over.
  const apiKey = opts.apiKey;
  const oneSlot = opts.args[opts.args.indexOf("--parallel") + 1] === "1";
  const idleBefore =
    oneSlot || (await slotsAllIdle({ port: opts.port, apiKey }));
  const sample = await probeThroughput({
    port: opts.port,
    apiKey,
  });
  if (!sample) return null;
  const alone =
    oneSlot ||
    (idleBefore && (await slotsAllIdle({ port: opts.port, apiKey })));
  writeThroughputRecord(opts.dataDir, {
    ...sample,
    pid: opts.pid,
    modelId: opts.modelId,
    measuredAt: Date.now(),
    measuredOn: opts.speedBasis,
    alone,
  });
  return sample.tokensPerSecond;
}

export async function startDaemon(
  opts: DaemonStartOptions,
): Promise<DaemonStartResult> {
  // ATO-421: a turn that meets the refused port meanwhile reads this start
  // as on its way, not as a dead engine, until it ends either way.
  return withChatStartPending(opts.dataDir, () => startDaemonNow(opts));
}

async function startDaemonNow(
  opts: DaemonStartOptions,
): Promise<DaemonStartResult> {
  // ATO-2503: never while another process moves the models folder.
  assertNoModelsDirMove(opts.dataDir);
  // A crashed Core may have left its model running on our pid mirror and
  // port: a new Core reaps it before this start reads either.
  await recoverOrphanedCoreSessions(opts.dataDir);
  const pidPath = resolvePidFilePath(opts.dataDir);
  const existing = readRunningPid(opts.dataDir);
  if (existing !== null) {
    throw new Error(`already running at pid ${existing}`);
  }
  await assertPortFree(opts.port);

  const { binaryName } = resolvePlatformAsset();
  const binPath = resolveServerBinPath(opts.dataDir, binaryName, opts.engine);
  if (!existsSync(binPath)) {
    throw new Error("backend not downloaded; run 'atomic-agent models update'");
  }
  // ATO-116: a build stamped for a newer macOS than this Mac's is refused
  // by dyld before it prints a line; say so instead of a crash or timeout.
  assertBackendRunsOnThisMac(binPath);
  await assertRpcLaunchable(opts.rpcServers, () => managedDeviceSource(opts.dataDir, opts.engine));

  const model = getLocalModelDef(opts.modelId);
  // A model registered from disk launches straight from the operator's
  // own file; everything else from the managed per-model directory.
  const modelPath = resolveChatModelWeightsPath(opts.dataDir, model);
  if (!existsSync(modelPath)) {
    if (model.localPath) throw new Error(`model ${opts.modelId} file not found: ${model.localPath}`);
    // ATO-2503: a models folder on an unplugged disk says so.
    throw missingModelError(`model ${opts.modelId} not downloaded; run 'atomic-agent models pull ${opts.modelId}'`);
  }
  if (opts.loraAdapter) {
    const problem =
      loraAdapterShapeProblem(opts.loraAdapter) ?? loraAdapterFileProblem(opts.loraAdapter);
    if (problem) {
      throw new Error(`${problem} (localModels.managed.loraAdapters["${opts.modelId}"])`);
    }
  }

  // A configured tensor split flips `auto` device resolution to "leave
  // every GPU visible" — pinning one `--device` would defeat the split.
  // With no pinned device the context auto-sizer has no single VRAM
  // figure to probe and degrades to its conservative no-VRAM default;
  // operators splitting across GPUs can pin `contextSize` explicitly.
  // One `--list-devices` for the whole launch: the device pick and the
  // context fit below read the same table (`deviceTableOnce`). Under
  // Atomic Core it is Core's own llama-server, run as Core runs it.
  const listDevices = opts.listDevices ?? managedDeviceTable(opts.dataDir, opts.engine);
  const device = await resolveManagedDevice(binPath, opts.device, {
    // RPC peers are devices too: an auto pick of one local GPU would emit
    // `--device <id>`, which leaves them out (review M3, ATO-2338).
    multiGpu: (opts.tensorSplit?.length ?? 0) > 0 || (opts.rpcServers?.length ?? 0) > 0,
    listDevices,
  });
  // The header says what the KV cache really costs and whether the
  // model's cache can be reused partially — both decide flags below.
  const header = readModelHeader(modelPath);
  const kvLayout = header ? kvLayoutSourceFromMetadata(header) : null;
  const prefixReuse = header ? classifyPrefixReuse(header) : null;
  const completionMaxTokens =
    opts.completionMaxTokens ?? readConfiguredCompletionMaxTokens();
  const contextFitOpts = {
    configured: opts.contextSize ?? 0,
    hasMmproj: Boolean(opts.mmprojFile),
    kvLayout,
    listDevices,
    ...(opts.growContext === true ? { growContext: true } : {}),
    ...(opts.autoContextAtLeast === undefined ? {} : { autoContextAtLeast: opts.autoContextAtLeast }),
    reserve: {
      vocabSize: header ? vocabSizeFromMetadata(header) : null,
      recurrentStateBytesPerSlot: header ? recurrentStateBytesPerSequence(header) : 0,
    },
    slots: {
      ...(opts.parallel === undefined ? {} : { parallel: opts.parallel }),
      ...(opts.localLegRole === undefined ? {} : { localLegRole: opts.localLegRole }),
      ...(completionMaxTokens === undefined ? {} : { completionMaxTokens }),
    },
    ...(opts.offloadShrink ? { autoContextAtMost: opts.offloadShrink.to } : {}),
  };
  const firstFit = await resolveEffectiveContextSize(device, model, contextFitOpts);
  // ATO-2455: experts that `"auto"` moves to RAM free GPU memory for the
  // window, so it is fitted again with them off the GPU
  // (`cpu-moe-context.ts`). The free figures, the swa-full budget and the
  // experts decision below keep the first fit's whole-model view.
  const moeShape = header ? moeShapeFromMetadata(header, model.fileSizeGb * 1e9) : null;
  const cpuMoeRefit = cpuMoeContextRefit({
    preference: opts.cpuMoe ?? "auto",
    shape: moeShape,
    firstPassLayers: decideCpuMoeLayers({
      preference: opts.cpuMoe ?? "auto",
      rpcPeers: (opts.rpcServers?.length ?? 0) > 0,
      shape: moeShape,
      device,
      sharesSystemMemory: firstFit.sharesSystemMemory,
      unifiedRoomBytes: firstFit.unifiedRoomBytes,
      deviceBudgetBytes: firstFit.deviceBudgetBytes,
      kvBytes: estimateLaunchKvBytes({
        kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
        modelSizeGb: model.fileSizeGb,
        contextSize: firstFit.contextSize,
        swaFull: false,
      }),
      floorKvBytes: estimateLaunchKvBytes({
        kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
        modelSizeGb: model.fileSizeGb,
        contextSize: Math.min(firstFit.contextSize, MIN_AUTO_CONTEXT),
        swaFull: false,
      }),
    }).layers,
    configuredContext: opts.contextSize ?? 0,
    contextSize: firstFit.contextSize,
  });
  const refit = cpuMoeRefit
    ? await resolveEffectiveContextSize(
        device,
        { ...model, fileSizeGb: Math.max(0, model.fileSizeGb - cpuMoeRefit.offDeviceGb) },
        {
          ...contextFitOpts,
          autoContextAtMost: Math.min(cpuMoeRefit.atMost, opts.offloadShrink?.to ?? cpuMoeRefit.atMost),
          // Unified memory: the experts leave the GPU's share, not the RAM.
          systemModelSizeGb: model.fileSizeGb,
        },
      )
    : null;
  const { kvBudgetBytes, deviceBudgetBytes, sharesSystemMemory, unifiedRoomBytes } = firstFit;
  const { contextSize, autoContextCeiling, autoSlotsCap, reserveNote } = refit ?? firstFit;
  const contextNote =
    refit && cpuMoeRefit
      ? `fitted with experts in RAM (cpu-moe), at most ${cpuMoeRefit.atMost}` + (refit.note ? `, ${refit.note}` : "")
      : firstFit.note;
  const swaFull =
    opts.swaFullFlag !== undefined
      ? {
          enabled: opts.swaFullFlag,
          reason: `swa-full: ${opts.swaFullFlag ? "on" : "off"} (forced by caller)`,
          estimate: null,
          slidingLayers: prefixReuse?.slidingWindowLayers ?? 0,
        }
      : resolveSwaFullDecision({
          preference: opts.swaFull ?? "auto",
          layout: kvLayout,
          contextSize,
          kvBudgetBytes,
          cacheType: MANAGED_KV_CACHE_TYPE,
        });
  // `--swa-full` makes the sliding layers' cache whole-context, so the
  // prefix becomes partially reusable again; a hybrid stays reusable
  // only whole either way.
  const effectivePrefixReuse: "partial" | "none" | null =
    prefixReuse === null
      ? null
      : swaFull.enabled && !prefixReuse.hybrid
        ? "partial"
        : prefixReuse.prefixReuse;
  // Whether the weights and this context's cache fit the device whole, or
  // llama.cpp's `-fit` will leave layers on the CPU — another speed.
  // Unknown (`null`) with no free figure to weigh them against.
  const fitsDevice =
    deviceBudgetBytes === null
      ? null
      : estimateLaunchKvBytes({
          kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
          modelSizeGb: model.fileSizeGb,
          contextSize,
          swaFull: swaFull.enabled,
        }) <= deviceBudgetBytes;
  // ATO-2380: a mixture-of-experts model that overflows the GPU keeps
  // some layers' experts in system RAM instead of whole layers.
  const cpuMoe = decideCpuMoeLayers({
    preference: opts.cpuMoe ?? "auto",
    rpcPeers: (opts.rpcServers?.length ?? 0) > 0,
    shape: moeShape,
    device,
    sharesSystemMemory,
    unifiedRoomBytes,
    deviceBudgetBytes,
    kvBytes: estimateLaunchKvBytes({
      kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
      modelSizeGb: model.fileSizeGb,
      contextSize,
      swaFull: swaFull.enabled,
    }),
    floorKvBytes: estimateLaunchKvBytes({
      kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
      modelSizeGb: model.fileSizeGb,
      contextSize: Math.min(firstFit.contextSize, MIN_AUTO_CONTEXT),
      swaFull: swaFull.enabled,
    }),
  });
  // ATO-2424: a draft model only takes what the fitted window left; under
  // Atomic Core, on the CPU or with no room it stays off and says why.
  const draft = resolveDraftLaunch({
    dataDir: opts.dataDir,
    preference: opts.draftModel ?? readConfiguredDraftModel(),
    model,
    engine: opts.engine ?? "llama-server",
    device,
    binPath,
    targetHeader: header,
    contextSize,
    swaFull: swaFull.enabled,
    kvBudgetBytes,
    mainKvBytes: estimateLaunchKvBytes({
      kvLayout: kvLayout ? buildKvLayout(kvLayout) : null,
      modelSizeGb: model.fileSizeGb,
      contextSize,
      swaFull: swaFull.enabled,
    }),
    // The same rule `buildLlamaServerArgs` pins `--device` by.
    pinnedDevice:
      device && device !== "cpu" && (opts.rpcServers?.length ?? 0) === 0 ? device : null,
  });
  const draftArgs = draft?.args ?? [];
  // The speed an earlier start measured on this same launch, read before
  // this one clears the record: carried over, it spares the probe
  // (`readReusableThroughput`). A draft decodes at another speed.
  const speedBasis = throughputBasis(
    opts.dataDir,
    draft?.draft ? `${model.id}+draft:${draft.draft}` : model.id,
    device,
    { contextSize, fitsDevice },
    opts.engine,
  );
  const knownSpeed =
    opts.throughputProbe === false
      ? null
      : readReusableThroughput(opts.dataDir, speedBasis);
  const apiKey =
    opts.apiKey ??
    resolveManagedServerApiKey(opts.dataDir, readConfiguredApiKey());
  const args = buildLlamaServerArgs(
    {
      ...opts,
      device,
      swaFullFlag: swaFull.enabled,
      cpuMoeLayers: cpuMoe.layers,
      ...(completionMaxTokens === undefined ? {} : { completionMaxTokens }),
      ...(autoSlotsCap === null ? {} : { autoSlotsCap }),
    },
    modelPath,
    model.id,
    contextSize,
  );
  // Before the fingerprint: a cache saved without the draft is not
  // restored into a launch with one, nor the other way round.
  args.push(...draftArgs);
  // ATO-456: off by default. The fingerprint is taken before the save
  // path is added, which is not part of what a saved cache depends on.
  const promptCacheFp = readConfiguredPromptDiskCache()
    ? promptCacheFingerprint({
        args,
        engineBuild: (() => {
          const v = readBackendVersion(opts.dataDir, opts.engine);
          return `${opts.engine ?? "llama-server"}|${v?.tag ?? "?"}|${v?.asset ?? "?"}`;
        })(),
        modelFile: statModelFile(modelPath),
      })
    : null;
  if (promptCacheFp) args.push(...promptCacheLaunchArgs(opts.dataDir));

  // The launch decisions, in the daemon's own log where a reader looking
  // at the flags will look for them. Their first line is also the marker
  // `currentRunLog` scopes faults by, so an error of an earlier run is not
  // reported against this one.
  const reuseWhy =
    prefixReuse && prefixReuse.reasons.length > 0
      ? ` — ${prefixReuse.reasons.join("; ")}` +
        (effectivePrefixReuse === "partial" && prefixReuse.prefixReuse === "none"
          ? " (--swa-full restores partial reuse)"
          : "")
      : "";
  const launchNotes = [
    `[atomic-agent] launch: model ${model.id}` +
      (header
        ? ` (${header.architecture}, ${header.blockCount ?? "?"} layers, trained context ${header.contextLength ?? "?"})`
        : " (header unreadable)"),
    `[atomic-agent] launch: --ctx-size ${contextSize || "(llama.cpp default)"}` +
      (kvLayout ? " fitted from the model's KV layout" : " fitted from the file-size fallback") +
      (contextNote ? `, ${contextNote}` : ""),
    ...(reserveNote ? [`[atomic-agent] launch: ${reserveNote}`] : []),
    ...(opts.offloadShrink
      ? [
          `[atomic-agent] launch: shrunk --ctx-size ${opts.offloadShrink.from} to ${opts.offloadShrink.to}` +
            ` because ${opts.offloadShrink.offloaded}/${opts.offloadShrink.total} layers on GPU`,
        ]
      : []),
    `[atomic-agent] launch: ${swaFull.reason}`,
    `[atomic-agent] launch: ${cpuMoe.reason}`,
    ...(draft ? [`[atomic-agent] launch: ${draft.reason}`] : []),
    `[atomic-agent] launch: prefix reuse ${effectivePrefixReuse ?? "unknown"}${reuseWhy}`,
    "",
  ].join("\n");

  if (opts.engine === "atomic-core") {
    // Core appends its llama-server's output to the `logPath` the load
    // names, which is this same log (`loadCoreSession`), so `models status`
    // and the supervisor read Core's out-of-memory errors where they read
    // the managed server's. Without this marker they would scope by the
    // last llama-server-engine launch and report its stale faults. Best
    // effort: a log that cannot be written must not fail the start.
    try {
      appendFileSync(resolveLogFilePath(opts.dataDir), launchNotes);
    } catch {
      /* no marker: faults stay unscoped, as before */
    }
    let session: Awaited<ReturnType<typeof loadCoreSession>>;
    try {
      session = await loadCoreSession(opts.dataDir, {
        role: "chat", modelId: model.id, modelPath, port: opts.port, args,
        ...(opts.mmprojFile ? { mmprojPath: opts.mmprojFile } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (err) {
      const retry = cpuMoeRetryOptions(opts, cpuMoe.layers, err);
      if (!retry) throw err;
      appendCpuMoeRetryNote(opts.dataDir);
      return startDaemon(retry);
    }
    writeFileSync(pidPath, String(session.pid), "utf8");
    const coreShrink = partialOffloadShrinkAfterStart(opts, { contextSize, device });
    if (coreShrink) {
      await stopDaemon(opts.dataDir, { port: opts.port, savePromptCache: false });
      return startDaemon({ ...opts, offloadShrink: coreShrink });
    }
    // Core's session is a llama-server on this port that takes the
    // session's key: its speed is measured, or carried over, as ours is.
    const tokensPerSecond = await recordStartThroughput({
      dataDir: opts.dataDir,
      port: opts.port,
      apiKey: session.api_key,
      pid: session.pid,
      modelId: model.id,
      args,
      knownSpeed,
      speedBasis,
      probe: opts.throughputProbe !== false,
    });
    writeLaunchRecord(opts.dataDir, { pid: session.pid, modelId: model.id, contextSize,
      swaFull: swaFull.enabled, prefixReuse: effectivePrefixReuse, launchedAt: Date.now(), autoContextCeiling,
      loraAdapter: loraAdapterKey(opts.loraAdapter), promptCacheFingerprint: promptCacheFp });
    if (promptCacheFp) {
      await restorePromptCaches({ dataDir: opts.dataDir, port: opts.port, apiKey: session.api_key,
        fingerprint: promptCacheFp, slots: launchSlotCount(args) });
    }
    // Core retries a load that fails with the projector once without it and
    // reports `mmproj_path: null`; an older Core omits the field.
    const projectorDropped = Boolean(opts.mmprojFile) && (session.mmproj_path === null || session.mmproj_path === "");
    return { pid: session.pid, contextSize, swaFull, prefixReuse: effectivePrefixReuse, tokensPerSecond,
      autoContextCeiling, cpuMoeLayers: cpuMoe.layers, ...(projectorDropped ? { projectorDropped } : {}) };
  }

  const logFd = openSync(resolveLogFilePath(opts.dataDir), "a");
  try {
    writeSync(logFd, launchNotes);
    opts.signal?.throwIfAborted();
    const child = spawn(binPath, args, {
      stdio: ["ignore", logFd, logFd],
      detached: true,
      ...(process.platform === "win32" ? { windowsHide: true } : {}),
      env: buildDaemonEnv(apiKey),
    });
    // A spawn that fails (EACCES, ENOENT) still emits `error` on a later tick;
    // unheard, that is an uncaught exception that takes the agent down instead
    // of the "spawn failed" below, which the caller reports in words.
    child.once("error", () => {});
    child.unref();
    if (child.pid == null) {
      throw new Error("spawn failed: no pid");
    }
    writeFileSync(pidPath, String(child.pid), "utf-8");
    try {
      await waitForOwnDaemon({
        signal: opts.signal,
        child,
        port: opts.port,
        alias: model.id,
        timeoutMs: opts.healthTimeoutMs ?? 30_000,
        label: "llama-server",
        probeHealth: probeLlamaHealth,
        readLog: () => readFileSync(resolveLogFilePath(opts.dataDir), "utf-8"),
        makeHealthError: (m) => new DaemonHealthError(m),
      });
    } catch (err) {
      abandonChild(child.pid, pidPath);
      const moeRetry = cpuMoeRetryOptions(opts, cpuMoe.layers, err);
      const retry = moeRetry ?? draftRetryOptions(opts, draftArgs, err);
      if (!retry) throw err;
      writeSync(logFd, moeRetry ? CPU_MOE_RETRY_NOTE : DRAFT_RETRY_NOTE);
      return await startDaemon(retry);
    }
    // ATO-868: llama.cpp's fit left part of the model on the CPU under an
    // auto window. Restart once with half the window rather than serve at
    // a fraction of the speed with no sign of why.
    const shrink = partialOffloadShrinkAfterStart(opts, { contextSize, device });
    if (shrink) {
      await stopDaemon(opts.dataDir, { port: opts.port, savePromptCache: false });
      return await startDaemon({ ...opts, offloadShrink: shrink });
    }
    const tokensPerSecond = await recordStartThroughput({
      dataDir: opts.dataDir,
      port: opts.port,
      apiKey,
      pid: child.pid,
      modelId: model.id,
      args,
      knownSpeed,
      speedBasis,
      probe: opts.throughputProbe !== false,
    });
    writeLaunchRecord(opts.dataDir, {
      pid: child.pid,
      modelId: model.id,
      contextSize,
      swaFull: swaFull.enabled,
      prefixReuse: effectivePrefixReuse,
      launchedAt: Date.now(),
      autoContextCeiling,
      loraAdapter: loraAdapterKey(opts.loraAdapter),
      promptCacheFingerprint: promptCacheFp,
    });
    if (promptCacheFp) {
      await restorePromptCaches({ dataDir: opts.dataDir, port: opts.port, apiKey,
        fingerprint: promptCacheFp, slots: launchSlotCount(args) });
    }
    return {
      pid: child.pid,
      tokensPerSecond,
      contextSize,
      swaFull,
      prefixReuse: effectivePrefixReuse,
      autoContextCeiling,
      cpuMoeLayers: cpuMoe.layers,
      ...(draft?.draft ? { draftModel: draft.draft } : {}),
    };
  } finally {
    closeSync(logFd);
  }
}

function appendCpuMoeRetryNote(dataDir: string): void {
  try {
    appendFileSync(resolveLogFilePath(dataDir), CPU_MOE_RETRY_NOTE);
  } catch {
    /* best effort, like the launch notes */
  }
}

export interface StopDaemonOptions {
  /** POSIX: SIGTERM grace before SIGKILL. Windows: bound on the wait after `taskkill`. */
  timeoutMs?: number;
  /** The port the daemon listens on; the configured one when omitted. */
  port?: number;
  /**
   * Save the slots' prompt caches first when
   * `localModels.managed.promptDiskCache` is on (default `true`). A
   * restart whose new launch cannot load them passes `false`.
   */
  savePromptCache?: boolean;
}

/**
 * Before a managed stop: save the chat server's prompt caches when the
 * launch ran with the disk cache (ATO-456). Best effort, bounded by
 * `PROMPT_CACHE_SAVE_BUDGET_MS`; never throws.
 */
async function savePromptCachesBeforeStop(dataDir: string, opts?: StopDaemonOptions): Promise<void> {
  if (opts?.savePromptCache === false || !readConfiguredPromptDiskCache()) return;
  try {
    let target: { pid: number; port: number; apiKey: string | null } | null = null;
    const core = (() => {
      try {
        return JSON.parse(readFileSync(coreSessionPath(dataDir, "chat"), "utf-8")) as
          { pid?: unknown; port?: unknown; api_key?: unknown; awaitingExit?: unknown };
      } catch {
        return null;
      }
    })();
    // Core already unloaded that session; its server is only on its way out (ATO-1748).
    if (core?.awaitingExit === true) return;
    if (core && typeof core.pid === "number" && typeof core.port === "number") {
      target = { pid: core.pid, port: core.port, apiKey: typeof core.api_key === "string" ? core.api_key : null };
    } else {
      const pid = Number(readFileSync(resolvePidFilePath(dataDir), "utf-8").trim());
      const port = opts?.port ?? configuredPort("chat");
      if (Number.isInteger(pid) && pid > 0 && port !== null) {
        target = { pid, port, apiKey: resolveManagedServerApiKey(dataDir, readConfiguredApiKey()) };
      }
    }
    const fingerprint = target ? readLaunchRecord(dataDir, target.pid)?.promptCacheFingerprint : null;
    if (!target || !fingerprint) return;
    await savePromptCaches({ dataDir, port: target.port, apiKey: target.apiKey, fingerprint });
  } catch {
    /* no save: the next start reads the conversation again, as before */
  }
}

/** The configured port of a managed daemon, `null` when config cannot be read. */
function configuredPort(role: "chat" | "embedding"): number | null {
  try {
    const lm = getConfig().localModels;
    return role === "chat" ? lm.managed.port : lm.embeddings.port;
  } catch {
    return null;
  }
}

/**
 * `localModels.apiKey` — the key the agent's clients send. A config that
 * cannot be read yields none, and the launch falls back to the key
 * persisted in the data dir.
 */
function readConfiguredApiKey(): string | null {
  try {
    return getConfig().localModels.apiKey ?? null;
  } catch {
    return null;
  }
}

export async function stopDaemon(
  dataDir: string,
  opts?: StopDaemonOptions,
): Promise<void> {
  await savePromptCachesBeforeStop(dataDir, opts);
  if (await stopCoreSession(dataDir, "chat", { releaseWaitMs: opts?.timeoutMs })) return;
  const pidPath = resolvePidFilePath(dataDir);
  let raw: string;
  try {
    raw = readFileSync(pidPath, "utf-8").trim();
  } catch {
    return;
  }
  const pid = Number(raw);
  if (!Number.isFinite(pid) || pid <= 0) {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return;
  }

  const liveness = classifyPidLiveness(pid);
  if (liveness === "dead") {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return;
  }
  if (liveness === "foreign") {
    throw new ForeignDaemonError(pid);
  }

  // A reused pid is not ours to signal (ATO-2766).
  if (await dropNonEnginePid(pid, pidPath, resolveLogFilePath(dataDir))) return;
  const timeoutMs = opts?.timeoutMs ?? 3000;
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /PID ${pid} /T /F`, {
        timeout: 5000,
        stdio: "ignore",
      });
    } catch {
      /* ignore */
    }
    // taskkill returns before the process has exited and freed its port:
    // a model switch started the next server into "address in use" (ATO-304).
    const port = opts?.port ?? configuredPort("chat");
    noteReleaseTimeout(
      resolveLogFilePath(dataDir),
      pid,
      port,
      await waitForProcessRelease(pid, port, { timeoutMs }),
    );
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* ignore */
    }
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch {
      /* already dead */
    }
  }

  try {
    unlinkSync(pidPath);
  } catch {
    /* ignore */
  }
}

export async function getDaemonStatus(
  dataDir: string,
  port: number,
): Promise<DaemonStatus> {
  if (existsSync(coreSessionPath(dataDir, "chat"))) {
    const orphan = orphanedCoreSession(dataDir, "chat");
    if (orphan) {
      return { running: true, pid: orphan.pid, port: orphan.port, ...(await probeCoreSessionHealth(orphan.port, orphan.api_key)), coreOrphaned: true };
    }
    const session = await coreSessionStatus(dataDir, "chat");
    if (!session) return { running: false, pid: null, port, healthy: false, loading: false };
    return { running: true, pid: session.pid, port: session.port, ...(await probeCoreSessionHealth(session.port, session.api_key)) };
  }
  const pid = readRunningPid(dataDir);
  const h = await probeLlamaHealth(port);
  return {
    running: pid !== null,
    pid,
    port,
    // Health on the port is ours only while our pid is alive: another
    // server answering there is not this daemon being up.
    healthy: pid !== null && h === "ok",
    loading: pid !== null && h === "loading",
  };
}

// ---------------------------------------------------------------------
// Memory-v2 phase 1B. Second daemon dedicated to `/embedding`.
//
// We deliberately keep this as a parallel pair of functions rather
// than parameterising `startDaemon` over a `DaemonRole` enum. The
// flag set, model resolution, and pid/log file names diverge enough
// that an `if (role === "embedding") ...` ladder inside `startDaemon`
// would be more confusing than two narrow functions sharing the few
// genuinely common helpers (`waitForOwnDaemon`, `probeLlamaHealth`).
// ---------------------------------------------------------------------

export interface EmbeddingDaemonStartOptions {
  engine?: ManagedEngine;
  signal?: AbortSignal;
  dataDir: string;
  modelId: EmbeddingModelId;
  port: number;
  /**
   * Resolved compute device for the embedding daemon. Same semantics as
   * `DaemonStartOptions.device` — a concrete id appends `--device`,
   * `"cpu"` forces `-ngl 0`, `undefined` keeps the llama.cpp default.
   * `startEmbeddingDaemon` resolves the configured preference so both
   * daemons land on the same chosen GPU.
   */
  device?: string;
  /** Same as `DaemonStartOptions.apiKey`; both daemons share one key. */
  apiKey?: string;
  /**
   * A model that runs in Atomic Core's embedding module may need a stock
   * llama.cpp build installed first: called when that download starts,
   * then with its progress.
   */
  onEngineInstall?: () => void;
  onEngineProgress?: DownloadFileOptions["onProgress"];
}

/** Why a Core-module embedding model cannot start on the llama-server engine. */
export function coreEmbeddingEngineRequired(modelName: string): string {
  return `${modelName} runs on the Atomic Core engine; switch with \`atomic-agent models engine atomic-core\``;
}

/**
 * Build the argv for an embedding-only `llama-server`. The `--embeddings`
 * flag plus `--pooling <kind>` are load-bearing — without `--pooling`
 * llama.cpp returns per-token embeddings, which is not what callers of
 * `/embedding` expect. `--ctx-size 2048` is plenty for the kind of
 * short memory snippets the writer feeds in; raising it inflates
 * RAM-per-slot without any quality win for sub-document inputs.
 */
export function buildEmbeddingServerArgs(
  opts: EmbeddingDaemonStartOptions,
  modelPath: string,
): string[] {
  const model = getEmbeddingModelDef(opts.modelId);
  const args = [
    "--no-webui",
    "-m",
    modelPath,
    "--port",
    String(opts.port),
    "--host",
    "127.0.0.1",
    "-ngl",
    opts.device === "cpu" ? "0" : "-1",
    "--embeddings",
    "--pooling",
    model.pooling,
    "--ctx-size",
    "2048",
    "-a",
    model.id,
  ];
  if (opts.device && opts.device !== "cpu") {
    args.push("--device", opts.device);
  }
  return args;
}

export async function startEmbeddingDaemon(
  opts: EmbeddingDaemonStartOptions,
): Promise<{ pid: number; port?: number }> {
  assertNoModelsDirMove(opts.dataDir); // ATO-2503
  if (getEmbeddingModelDef(opts.modelId).requiresCoreEmbeddingModule) {
    return startCoreModuleEmbedding(opts);
  }
  // A module model left on in Core (a switch away from it) would keep
  // running beside this one: turn it off first, keeping Core up for the load.
  await stopCoreEmbedding(opts.dataDir, { retire: false });
  await recoverOrphanedCoreSessions(opts.dataDir);
  const pidPath = resolveEmbeddingPidFilePath(opts.dataDir);
  const existing = readRunningPid(opts.dataDir, "embedding");
  if (existing !== null) {
    throw new Error(`embedding daemon already running at pid ${existing}`);
  }
  await assertPortFree(opts.port);

  const { binaryName } = resolvePlatformAsset();
  const binPath = resolveServerBinPath(opts.dataDir, binaryName, opts.engine);
  if (!existsSync(binPath)) {
    throw new Error("backend not downloaded; run 'atomic-agent models update'");
  }
  // ATO-116: a build stamped for a newer macOS than this Mac's is refused
  // by dyld before it prints a line; say so instead of a crash or timeout.
  assertBackendRunsOnThisMac(binPath);

  const model = getEmbeddingModelDef(opts.modelId);
  const modelPath = resolveModelFilePath(
    opts.dataDir,
    model.id,
    model.filename,
  );
  if (!existsSync(modelPath)) {
    throw missingModelError(
      `embedding model ${opts.modelId} not downloaded; run 'atomic-agent models pull-embedding ${opts.modelId}'`,
    );
  }

  const device = await resolveManagedDevice(binPath, opts.device, {
    listDevices: managedDeviceTable(opts.dataDir, opts.engine),
  });
  const apiKey =
    opts.apiKey ??
    resolveManagedServerApiKey(opts.dataDir, readConfiguredApiKey());
  const args = buildEmbeddingServerArgs({ ...opts, device }, modelPath);

  if (opts.engine === "atomic-core") {
    const session = await loadCoreSession(opts.dataDir, {
      role: "embedding", modelId: model.id, modelPath, port: opts.port, args,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    writeFileSync(pidPath, String(session.pid), "utf8");
    return { pid: session.pid };
  }

  const logFd = openSync(resolveEmbeddingLogFilePath(opts.dataDir), "a");
  try {
    opts.signal?.throwIfAborted();
    const child = spawn(binPath, args, {
      stdio: ["ignore", logFd, logFd],
      detached: true,
      ...(process.platform === "win32" ? { windowsHide: true } : {}),
      env: buildDaemonEnv(apiKey),
    });
    // A spawn that fails (EACCES, ENOENT) still emits `error` on a later tick;
    // unheard, that is an uncaught exception that takes the agent down instead
    // of the "spawn failed" below, which the caller reports in words.
    child.once("error", () => {});
    child.unref();
    if (child.pid == null) {
      throw new Error("spawn failed: no pid");
    }
    writeFileSync(pidPath, String(child.pid), "utf-8");
    try {
      await waitForOwnDaemon({
        signal: opts.signal,
        child,
        port: opts.port,
        alias: model.id,
        timeoutMs: 30_000,
        label: "embedding llama-server",
        probeHealth: probeLlamaHealth,
        readLog: () =>
          readFileSync(resolveEmbeddingLogFilePath(opts.dataDir), "utf-8"),
        makeHealthError: (m) => new Error(m),
      });
    } catch (err) {
      abandonChild(child.pid, pidPath);
      throw err;
    }
    return { pid: child.pid };
  } finally {
    closeSync(logFd);
  }
}

/**
 * A model that only Atomic Core's embedding module runs: Core spawns and
 * owns its llama-server on a port of its choosing, so no pid file, port
 * or device applies. Fails at once on the llama-server engine.
 */
async function startCoreModuleEmbedding(
  opts: EmbeddingDaemonStartOptions,
): Promise<{ pid: number; port?: number }> {
  const model = getEmbeddingModelDef(opts.modelId);
  if (opts.engine !== "atomic-core") {
    throw new Error(coreEmbeddingEngineRequired(model.name));
  }
  const modelPath = resolveModelFilePath(opts.dataDir, model.id, model.filename);
  if (!existsSync(modelPath)) {
    throw missingModelError(
      `embedding model ${opts.modelId} not downloaded; run 'atomic-agent models pull-embedding ${opts.modelId}'`,
    );
  }
  const status = await startCoreEmbedding(opts.dataDir, {
    modelId: model.id,
    modelPath,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onEngineInstall ? { onEngineInstall: opts.onEngineInstall } : {}),
    ...(opts.onEngineProgress ? { onEngineProgress: opts.onEngineProgress } : {}),
  });
  if (status.dims !== model.dim) {
    // Never mix dimensions in one memory store: refuse rather than serve.
    await stopCoreEmbedding(opts.dataDir).catch(() => {});
    throw new Error(
      `${model.name} answered ${status.dims}-dim vectors, expected ${model.dim}; embedding stays off`,
    );
  }
  return { pid: status.pid ?? 0, ...(status.port !== null ? { port: status.port } : {}) };
}

/**
 * A launch that failed after the spawn must not leave its child behind
 * or a pid file naming it: kill it if it is still up (a child that
 * loaded but serves the wrong thing) and forget it either way.
 */
function abandonChild(pid: number, pidPath: string): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  try {
    unlinkSync(pidPath);
  } catch {
    /* never written or already dropped */
  }
}

export async function stopEmbeddingDaemon(
  dataDir: string,
  opts?: StopDaemonOptions,
): Promise<void> {
  // Core's embedding module first: a model switch may leave either kind.
  await stopCoreEmbedding(dataDir, opts?.timeoutMs === undefined ? {} : { waitMs: opts.timeoutMs });
  if (await stopCoreSession(dataDir, "embedding", { releaseWaitMs: opts?.timeoutMs })) return;
  const pidPath = resolveEmbeddingPidFilePath(dataDir);
  let raw: string;
  try {
    raw = readFileSync(pidPath, "utf-8").trim();
  } catch {
    return;
  }
  const pid = Number(raw);
  if (!Number.isFinite(pid) || pid <= 0) {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return;
  }

  const liveness = classifyPidLiveness(pid);
  if (liveness === "dead") {
    try {
      unlinkSync(pidPath);
    } catch {
      /* ignore */
    }
    return;
  }
  if (liveness === "foreign") {
    throw new ForeignDaemonError(pid);
  }

  if (await dropNonEnginePid(pid, pidPath, resolveEmbeddingLogFilePath(dataDir))) return;
  const timeoutMs = opts?.timeoutMs ?? 3000;
  if (process.platform === "win32") {
    try {
      execSync(`taskkill /PID ${pid} /T /F`, {
        timeout: 5000,
        stdio: "ignore",
      });
    } catch {
      /* ignore */
    }
    // As in `stopDaemon`: wait for the process and its port (ATO-304).
    const port = opts?.port ?? configuredPort("embedding");
    noteReleaseTimeout(
      resolveEmbeddingLogFilePath(dataDir),
      pid,
      port,
      await waitForProcessRelease(pid, port, { timeoutMs }),
    );
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* ignore */
    }
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch {
      /* already dead */
    }
  }

  try {
    unlinkSync(pidPath);
  } catch {
    /* ignore */
  }
}

export async function getEmbeddingDaemonStatus(
  dataDir: string,
  port: number,
  /** The configured embedding model; default: read from the config. */
  configuredModelId?: string | null,
): Promise<DaemonStatus> {
  const moduleRecord = readCoreEmbeddingRecord(dataDir);
  // Core's module answers only for the model it was started for; a leftover
  // record of another model (or a stop still pending) must not hide or
  // stand in for the configured model's own daemon.
  if (
    moduleRecord &&
    !moduleRecord.disablePending &&
    moduleRecord.modelId ===
      (configuredModelId === undefined
        ? getConfig().localModels.embeddings.modelId
        : configuredModelId)
  ) {
    // Core's module: no pid file or configured port, Core owns both.
    const st = await coreEmbeddingStatus(dataDir);
    if (!st || !st.enabled || !coreEmbeddingRunning(st)) {
      return { running: false, pid: null, port, healthy: false, loading: false };
    }
    return {
      running: true,
      pid: st.pid,
      port: st.port ?? port,
      healthy: st.state === "ready",
      loading: st.state !== "ready",
    };
  }
  if (existsSync(coreSessionPath(dataDir, "embedding"))) {
    const orphan = orphanedCoreSession(dataDir, "embedding");
    if (orphan) {
      return { running: true, pid: orphan.pid, port: orphan.port, ...(await probeCoreSessionHealth(orphan.port, orphan.api_key)), coreOrphaned: true };
    }
    const session = await coreSessionStatus(dataDir, "embedding");
    if (!session) return { running: false, pid: null, port, healthy: false, loading: false };
    return { running: true, pid: session.pid, port: session.port, ...(await probeCoreSessionHealth(session.port, session.api_key)) };
  }
  const pid = readRunningPid(dataDir, "embedding");
  const h = await probeLlamaHealth(port);
  return {
    running: pid !== null,
    pid,
    port,
    // Health on the port is ours only while our pid is alive: another
    // server answering there is not this daemon being up.
    healthy: pid !== null && h === "ok",
    loading: pid !== null && h === "loading",
  };
}

/**
 * Memory-v2 phase 1B. Orchestrated start for both daemons.
 *
 * Atomicity contract (user requirement):
 *   - Chat daemon is the **primary**. If it fails to start, the
 *     embedding daemon is **not** attempted and the function rejects.
 *   - Embedding daemon is the **optional secondary**. If it fails to
 *     start (e.g. model missing on disk, port collision), the chat
 *     daemon stays up and the function returns
 *     `{ chat: { pid }, embedding: { error } }` so the CLI can warn
 *     the operator. The runtime then falls back to FTS5-only recall
 *     for the duration of the session.
 *   - On a machine with little memory (ATO-379, `embedding-memory-gate`)
 *     the embedding daemon is not started: `{ skipped: true, lowMemory:
 *     true }`, and recall runs on FTS5 as above.
 *   - If `embedding` options are omitted, only the chat daemon is
 *     started — observably identical to the legacy `startDaemon`
 *     code path.
 *
 * Lifecycle pairing: `stopBoth` always tries to kill both pid files,
 * regardless of which one is actually alive, so a half-broken state
 * is recoverable with a single `atomic-agent models stop`.
 */
export interface StartBothResult {
  chat: DaemonStartResult;
  /** `lowMemory`: held back on a machine with little memory (ATO-379); recall runs on keywords. */
  embedding: { pid: number; port?: number } | { error: string } | { skipped: true; lowMemory?: true };
}

/** Seams for tests; production passes none. */
export interface StartBothDeps {
  startChat?: (opts: DaemonStartOptions) => Promise<DaemonStartResult>;
  startEmbedding?: (opts: EmbeddingDaemonStartOptions) => Promise<{ pid: number; port?: number }>;
  holdForLowMemory?: (dataDir: string) => Promise<EmbeddingMemoryVerdict>;
  embeddingRunning?: (opts: EmbeddingDaemonStartOptions) => Promise<boolean>;
}

export async function startChatAndEmbeddingDaemons(opts: {
  chat: DaemonStartOptions;
  embedding?: EmbeddingDaemonStartOptions;
}, deps: StartBothDeps = {}): Promise<StartBothResult> {
  const chatResult = await (deps.startChat ?? startDaemon)(opts.chat);
  opts.chat.signal?.throwIfAborted();
  if (!opts.embedding) {
    return {
      chat: chatResult,
      embedding: { skipped: true },
    };
  }
  // Decided after the chat model loaded, so free memory is read as it now
  // stands. Not asked when the memory model already runs (Core's module
  // reaches here running): its own memory would count against it. A status
  // that cannot be read leaves the start as it was before the gate.
  const embOpts = opts.embedding;
  const running = await (deps.embeddingRunning ?? ((o: EmbeddingDaemonStartOptions) =>
    getEmbeddingDaemonStatus(o.dataDir, o.port, o.modelId).then(s => s.running, () => true)))(embOpts);
  if (!running) {
    const memory = await (deps.holdForLowMemory ?? holdEmbeddingForLowMemory)(embOpts.dataDir);
    if (!memory.ok) {
      return { chat: chatResult, embedding: { skipped: true, lowMemory: true } };
    }
  }
  try {
    const embResult = await (deps.startEmbedding ?? startEmbeddingDaemon)({ ...opts.embedding, signal: opts.chat.signal ?? opts.embedding.signal });
    return {
      chat: chatResult,
      embedding: embResult,
    };
  } catch (e) {
    opts.chat.signal?.throwIfAborted();
    return {
      chat: chatResult,
      embedding: { error: e instanceof Error ? e.message : String(e) },
    };
  }
}

/**
 * Stop both daemons. Always tries the embedding pid file first so a
 * fast `models stop && models start` cycle doesn't leave the
 * embedding pid stale.
 */
export async function stopChatAndEmbeddingDaemons(
  dataDir: string,
  opts?: { timeoutMs?: number },
): Promise<void> {
  // Stop both sides independently: a failure on one (e.g. a foreign,
  // cross-user daemon raising `ForeignDaemonError`) must not prevent the
  // other from being stopped. Collected errors are re-thrown afterwards so
  // callers still learn that the stop was not fully successful.
  const errors: unknown[] = [];
  try {
    await stopEmbeddingDaemon(dataDir, opts);
  } catch (e) {
    errors.push(e);
  }
  try {
    await stopDaemon(dataDir, opts);
  } catch (e) {
    errors.push(e);
  }
  if (errors.length > 0) {
    throw new Error(
      errors
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .join("; "),
    );
  }
}
