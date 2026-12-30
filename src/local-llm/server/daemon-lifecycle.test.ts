import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
const execSyncMock = vi.hoisted(() => vi.fn());
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  spawn: spawnMock,
  execSync: execSyncMock,
  execFile: execFileMock,
}));
/** Physical RAM as the launch reads it (`os.totalmem`); 16 GB unless a test says otherwise. */
const totalmemMock = vi.hoisted(() => vi.fn(() => 16 * 1024 ** 3));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, totalmem: totalmemMock };
});

const startCoreEmbeddingMock = vi.hoisted(() => vi.fn());
const stopCoreEmbeddingMock = vi.hoisted(() => vi.fn());
const coreEmbeddingStatusMock = vi.hoisted(() => vi.fn());
vi.mock("../core/core-embedding.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/core-embedding.js")>();
  // Spies over the real stop/status, so every other test keeps their behaviour.
  stopCoreEmbeddingMock.mockImplementation(actual.stopCoreEmbedding);
  coreEmbeddingStatusMock.mockImplementation(actual.coreEmbeddingStatus);
  return {
    ...actual,
    startCoreEmbedding: startCoreEmbeddingMock,
    stopCoreEmbedding: stopCoreEmbeddingMock,
    coreEmbeddingStatus: coreEmbeddingStatusMock,
  };
});
import { coreEmbeddingRecordPath, CORE_VERSION, readCoreEmbeddingRecord, writeCoreJson } from "../core/core-state.js";

import {
  resolveEmbeddingPidFilePath,
  resolveLogFilePath,
  resolveModelFilePath,
  resolvePidFilePath,
  resolveServerBinPath,
  resolveThroughputFilePath,
} from "../backend-paths.js";
import {
  buildEmbeddingServerArgs,
  buildLlamaServerArgs,
  DaemonHealthError,
  ForeignDaemonError,
  getDaemonStatus,
  getEmbeddingDaemonStatus,
  probeThroughput,
  readLaunchRecord,
  readReusableThroughput,
  readRunningPid,
  readThroughputRecord,
  slotsAllIdle,
  startDaemon,
  startEmbeddingDaemon,
  THROUGHPUT_PROBE_TOKENS,
  THROUGHPUT_REUSE_MAX_AGE_MS,
  throughputBasis,
  writeLaunchRecord,
  writeThroughputRecord,
  stopDaemon,
  stopEmbeddingDaemon,
  type DaemonStartOptions,
  type EmbeddingDaemonStartOptions,
} from "./daemon-lifecycle.js";
import { writeBackendVersion } from "../backend/backend-version.js";
import { getEmbeddingModelDef, getLocalModelDef } from "../catalog/models-catalog.js";
import { resetConfigCache } from "../../config/config-cache.js";
import {
  encodeSyntheticGguf,
  gemma4Pairs,
  qwen35Pairs,
} from "../catalog/gguf-metadata.fixtures.js";
import { EventEmitter } from "node:events";

/** A spawned llama-server that stays up until `exit` is emitted. */
function fakeChild(pid: number): EventEmitter & {
  pid: number;
  unref: () => void;
  exitCode: number | null;
  signalCode: string | null;
} {
  return Object.assign(new EventEmitter(), {
    pid,
    unref: () => {},
    exitCode: null as number | null,
    signalCode: null as string | null,
  });
}

/**
 * Nothing listens on the port until the daemon is spawned — the launch
 * refuses a port that already answers.
 */
function afterSpawn<A extends unknown[], R>(
  impl: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    if (spawnMock.mock.calls.length === 0) throw new Error("ECONNREFUSED");
    return impl(...args);
  };
}

const baseOpts: DaemonStartOptions = {
  dataDir: "/tmp/data",
  modelId: "qwen-3.5-4b",
  port: 19091,
};

describe("buildLlamaServerArgs", () => {
  it("emits the canonical text-only flag set in stable order", () => {
    const args = buildLlamaServerArgs(
      baseOpts,
      "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
      "qwen-3.5-4b",
    );
    expect(args).toEqual([
      "--no-webui",
      "--jinja",
      "-m",
      "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
      "--port",
      "19091",
      "--host",
      "127.0.0.1",
      "-ngl",
      "-1",
      "--flash-attn",
      "auto",
      "--cache-type-k",
      "turbo3",
      "--cache-type-v",
      "turbo3",
      "--parallel",
      "2",
      "-kvu",
      "-a",
      "qwen-3.5-4b",
    ]);
    expect(args).not.toContain("--mmproj");
    expect(args).not.toContain("--chat-template-file");
    // No effective context passed ⇒ no --ctx-size (llama.cpp default).
    expect(args).not.toContain("--ctx-size");
  });

  it("threads localModels.managed.parallel into --parallel, default 2", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, parallel: 4 },
      "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
      "qwen-3.5-4b",
    );
    const at = args.indexOf("--parallel");
    expect(at).toBeGreaterThan(0);
    expect(args[at + 1]).toBe("4");
    const defaults = buildLlamaServerArgs(
      baseOpts,
      "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
      "qwen-3.5-4b",
    );
    expect(defaults[defaults.indexOf("--parallel") + 1]).toBe("2");
  });

  it("counts auto slots in whole worker footprints of the reply cap", () => {
    // `-kvu` makes --ctx-size one pool every slot draws from, so a slot
    // is only worth launching if a whole worker fits in the pool.
    const slotsFor = (
      opts: Partial<DaemonStartOptions>,
      contextSize: number,
    ): string | undefined => {
      const args = buildLlamaServerArgs(
        { ...baseOpts, parallel: "auto", ...opts },
        "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
        "qwen-3.5-4b",
        contextSize,
      );
      return args[args.indexOf("--parallel") + 1];
    };
    expect(slotsFor({}, 32_768)).toBe("1");
    expect(slotsFor({ completionMaxTokens: 8_192 }, 65_536)).toBe("2");
    expect(slotsFor({ completionMaxTokens: 8_192 }, 131_072)).toBe("5");
    expect(slotsFor({ completionMaxTokens: 16_384 }, 131_072)).toBe("4");
  });

  it("gives an orchestrating local leg one slot, and leaves every other launch alone", () => {
    const slotsFor = (
      opts: Partial<DaemonStartOptions>,
      contextSize?: number,
    ): string | undefined => {
      const args = buildLlamaServerArgs(
        { ...baseOpts, ...opts },
        "/tmp/data/models/qwen-3.5-4b/Qwen3.5-4B-Q4_K_M.gguf",
        "qwen-3.5-4b",
        contextSize,
      );
      return args[args.indexOf("--parallel") + 1];
    };
    // Workers in the cloud: one local stream, one slot. A second slot is
    // not free — it halves the per-slot KV budget and lets llama.cpp's
    // longest-common-prefix selection bounce the single stream between
    // slots.
    expect(slotsFor({ parallel: "auto", localLegRole: "orchestrator" }, 131_072)).toBe("1");
    // Workers on this machine: the memory fit, unchanged — ~4.8 tok/s on
    // one active stream against ~9.5 tok/s aggregate across two on
    // gemma-4-26b-a4b, so slots are worth having.
    expect(slotsFor({ parallel: "auto", localLegRole: "workers" }, 131_072)).toBe("4");
    expect(slotsFor({ parallel: "auto" }, 131_072)).toBe("4");
    // A pinned number is the operator's, whichever way fusion points.
    expect(slotsFor({ parallel: 4, localLegRole: "orchestrator" }, 131_072)).toBe("4");
    // And an omitted `parallel` is still the embedder's historical 2,
    // role or no role.
    expect(slotsFor({ localLegRole: "orchestrator" })).toBe("2");
  });

  it("appends --ctx-size when an effective context size is provided", () => {
    const args = buildLlamaServerArgs(
      baseOpts,
      "/tmp/data/models/qwen-3.5-4b/weights.gguf",
      "qwen-3.5-4b",
      16384,
    );
    const idx = args.indexOf("--ctx-size");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("16384");
  });

  it("does NOT append --ctx-size when the effective size is 0", () => {
    const args = buildLlamaServerArgs(
      baseOpts,
      "/tmp/data/models/qwen-3.5-4b/weights.gguf",
      "qwen-3.5-4b",
      0,
    );
    expect(args).not.toContain("--ctx-size");
  });

  it("appends --chat-template-file when chatTemplateFile is set", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, chatTemplateFile: "/tmp/templates/qwen.jinja" },
      "/tmp/data/models/qwen-3.5-4b/weights.gguf",
      "qwen-3.5-4b",
    );
    const idx = args.indexOf("--chat-template-file");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("/tmp/templates/qwen.jinja");
  });

  it("appends --mmproj and vision-token / batch flags when mmprojFile is set", () => {
    const args = buildLlamaServerArgs(
      {
        ...baseOpts,
        mmprojFile: "/tmp/data/models/qwen-3.5-4b/mmproj-F16.gguf",
      },
      "/tmp/data/models/qwen-3.5-4b/weights.gguf",
      "qwen-3.5-4b",
    );
    const idx = args.indexOf("--mmproj");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("/tmp/data/models/qwen-3.5-4b/mmproj-F16.gguf");
    // Vision-token + ubatch flags ride along whenever --mmproj is present.
    // Without these defaults, Gemma-4 / Qwen-VL hallucinate image content.
    expect(args).toContain("--image-min-tokens");
    expect(args).toContain("--image-max-tokens");
    expect(args).toContain("--ubatch-size");
    expect(args).toContain("--batch-size");
    expect(args[args.indexOf("--image-min-tokens") + 1]).toBe("560");
    expect(args[args.indexOf("--image-max-tokens") + 1]).toBe("560");
    expect(args[args.indexOf("--ubatch-size") + 1]).toBe("1024");
    expect(args[args.indexOf("--batch-size") + 1]).toBe("2048");
  });

  it("does NOT emit vision flags when mmprojFile is absent", () => {
    const args = buildLlamaServerArgs(
      baseOpts,
      "/tmp/data/models/qwen-3.5-4b/weights.gguf",
      "qwen-3.5-4b",
    );
    expect(args).not.toContain("--image-min-tokens");
    expect(args).not.toContain("--image-max-tokens");
    expect(args).not.toContain("--ubatch-size");
    expect(args).not.toContain("--batch-size");
  });

  it("appends --device when a concrete device id is set, keeping -ngl -1", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, device: "Vulkan0" },
      "/m.gguf",
      "alias",
    );
    const idx = args.indexOf("--device");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("Vulkan0");
    expect(args[args.indexOf("-ngl") + 1]).toBe("-1");
  });

  it("forces -ngl 0 and emits no --device when device is 'cpu'", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, device: "cpu" },
      "/m.gguf",
      "alias",
    );
    expect(args[args.indexOf("-ngl") + 1]).toBe("0");
    expect(args).not.toContain("--device");
  });

  it("does NOT emit --device when device is undefined", () => {
    const args = buildLlamaServerArgs(baseOpts, "/m.gguf", "alias");
    expect(args).not.toContain("--device");
    expect(args[args.indexOf("-ngl") + 1]).toBe("-1");
  });

  it("appends --split-mode layer --tensor-split when tensorSplit is set", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, tensorSplit: [3, 1] },
      "/m.gguf",
      "alias",
    );
    const modeIdx = args.indexOf("--split-mode");
    expect(modeIdx).toBeGreaterThan(-1);
    expect(args[modeIdx + 1]).toBe("layer");
    const splitIdx = args.indexOf("--tensor-split");
    expect(splitIdx).toBeGreaterThan(-1);
    expect(args[splitIdx + 1]).toBe("3,1");
    // No pinned device: llama.cpp must keep every GPU visible to split.
    expect(args).not.toContain("--device");
    expect(args[args.indexOf("-ngl") + 1]).toBe("-1");
  });

  it("keeps --device alongside the split for an explicit device list", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, device: "Vulkan0,Vulkan1", tensorSplit: [0.6, 0.4] },
      "/m.gguf",
      "alias",
    );
    expect(args[args.indexOf("--device") + 1]).toBe("Vulkan0,Vulkan1");
    expect(args[args.indexOf("--tensor-split") + 1]).toBe("0.6,0.4");
  });

  it("does NOT emit split flags when device is 'cpu' (nothing to split)", () => {
    const args = buildLlamaServerArgs(
      { ...baseOpts, device: "cpu", tensorSplit: [1, 1] },
      "/m.gguf",
      "alias",
    );
    expect(args).not.toContain("--split-mode");
    expect(args).not.toContain("--tensor-split");
    expect(args[args.indexOf("-ngl") + 1]).toBe("0");
  });

  it("does NOT emit split flags for an empty or absent tensorSplit", () => {
    for (const opts of [baseOpts, { ...baseOpts, tensorSplit: [] }]) {
      const args = buildLlamaServerArgs(opts, "/m.gguf", "alias");
      expect(args).not.toContain("--split-mode");
      expect(args).not.toContain("--tensor-split");
    }
  });

  it("emits both --chat-template-file and --mmproj together", () => {
    const args = buildLlamaServerArgs(
      {
        ...baseOpts,
        chatTemplateFile: "/tpl.jinja",
        mmprojFile: "/proj.gguf",
      },
      "/m.gguf",
      "alias",
    );
    expect(args).toContain("--chat-template-file");
    expect(args).toContain("/tpl.jinja");
    expect(args).toContain("--mmproj");
    expect(args).toContain("/proj.gguf");
  });
});

describe("buildEmbeddingServerArgs (memory-v2 phase 1B)", () => {
  it("emits --embeddings + --pooling + the model alias", () => {
    const opts: EmbeddingDaemonStartOptions = {
      dataDir: "/tmp/data",
      modelId: "nomic-embed-text-v1.5",
      port: 19092,
    };
    const args = buildEmbeddingServerArgs(
      opts,
      "/tmp/data/models/nomic-embed-text-v1.5/nomic-embed-text-v1.5.Q4_K_M.gguf",
    );
    expect(args).toEqual([
      "--no-webui",
      "-m",
      "/tmp/data/models/nomic-embed-text-v1.5/nomic-embed-text-v1.5.Q4_K_M.gguf",
      "--port",
      "19092",
      "--host",
      "127.0.0.1",
      "-ngl",
      "-1",
      "--embeddings",
      "--pooling",
      "mean",
      "--ctx-size",
      "2048",
      "-a",
      "nomic-embed-text-v1.5",
    ]);
    // Critically: NO chat-only flags. `--embeddings` excludes the
    // chat-template / flash-attn / cache-type / parallel knobs.
    expect(args).not.toContain("--jinja");
    expect(args).not.toContain("--flash-attn");
    expect(args).not.toContain("--mmproj");
    expect(args).not.toContain("--parallel");
  });

  it("threads the pooling kind from the catalog (bge -> cls)", () => {
    const args = buildEmbeddingServerArgs(
      {
        dataDir: "/tmp",
        modelId: "bge-small-en-v1.5",
        port: 19092,
      },
      "/tmp/models/bge-small-en-v1.5/bge-small-en-v1.5-q8_0.gguf",
    );
    const idx = args.indexOf("--pooling");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("cls");
  });

  it("appends --device for a concrete device id", () => {
    const args = buildEmbeddingServerArgs(
      {
        dataDir: "/tmp",
        modelId: "nomic-embed-text-v1.5",
        port: 19092,
        device: "Vulkan0",
      },
      "/tmp/m.gguf",
    );
    const idx = args.indexOf("--device");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("Vulkan0");
  });

  it("forces -ngl 0 for device 'cpu'", () => {
    const args = buildEmbeddingServerArgs(
      {
        dataDir: "/tmp",
        modelId: "nomic-embed-text-v1.5",
        port: 19092,
        device: "cpu",
      },
      "/tmp/m.gguf",
    );
    expect(args[args.indexOf("-ngl") + 1]).toBe("0");
    expect(args).not.toContain("--device");
  });
});

describe("embedding models that run in Atomic Core's module", () => {
  const dirs: string[] = [];
  beforeEach(() => {
    spawnMock.mockReset();
    stopCoreEmbeddingMock.mockClear();
    coreEmbeddingStatusMock.mockClear();
  });
  afterEach(() => {
    startCoreEmbeddingMock.mockReset();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function dataDirWithGemma(): string {
    const dataDir = mkdtempSync(join(tmpdir(), "core-module-embed-"));
    dirs.push(dataDir);
    const modelPath = resolveModelFilePath(dataDir, "embeddinggemma-2", "embeddinggemma-2-Q8_0.gguf");
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, "gguf");
    return dataDir;
  }

  it.each(["llama-server", undefined] as const)("fails at once on engine %s, naming the switch", async (engine) => {
    const dataDir = dataDirWithGemma();
    await expect(
      startEmbeddingDaemon({ dataDir, modelId: "embeddinggemma-2", port: 19092, ...(engine ? { engine } : {}) }),
    ).rejects.toThrow("EmbeddingGemma 2 runs on the Atomic Core engine; switch with `atomic-agent models engine atomic-core`");
    expect(spawnMock).not.toHaveBeenCalled();
    expect(startCoreEmbeddingMock).not.toHaveBeenCalled();
  });

  it("starts in Core's module with no pid file and reports Core's process", async () => {
    const dataDir = dataDirWithGemma();
    startCoreEmbeddingMock.mockResolvedValue({ state: "ready", dims: 768, pid: 77, port: 39001 });
    await expect(
      startEmbeddingDaemon({ engine: "atomic-core", dataDir, modelId: "embeddinggemma-2", port: 19092 }),
    ).resolves.toEqual({ pid: 77, port: 39001 });
    expect(startCoreEmbeddingMock).toHaveBeenCalledWith(dataDir, expect.objectContaining({
      modelId: "embeddinggemma-2",
      modelPath: resolveModelFilePath(dataDir, "embeddinggemma-2", "embeddinggemma-2-Q8_0.gguf"),
    }));
    expect(existsSync(resolveEmbeddingPidFilePath(dataDir))).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  const gemmaRecord = (dataDir: string, change: object = {}) =>
    writeCoreJson(coreEmbeddingRecordPath(dataDir), { coreVersion: CORE_VERSION, modelId: "embeddinggemma-2", modelPath: "/m.gguf", ...change });

  it("a leftover module record of another model neither hides nor stands in for the configured model", async () => {
    const dataDir = dataDirWithGemma();
    gemmaRecord(dataDir);
    await expect(getEmbeddingDaemonStatus(dataDir, 19092, "nomic-embed-text-v1.5")).resolves.toMatchObject({ running: false, pid: null, port: 19092 });
    expect(coreEmbeddingStatusMock).not.toHaveBeenCalled();
  });

  it("reports Core's module for the model it was started for", async () => {
    const dataDir = dataDirWithGemma();
    gemmaRecord(dataDir);
    coreEmbeddingStatusMock.mockResolvedValueOnce({ state: "starting", enabled: true, pid: null, port: null });
    await expect(getEmbeddingDaemonStatus(dataDir, 19092, "embeddinggemma-2")).resolves.toEqual({ running: true, pid: null, port: 19092, healthy: false, loading: true });
  });

  it("does not ask Core about a module whose stop is still pending", async () => {
    const dataDir = dataDirWithGemma();
    gemmaRecord(dataDir, { disablePending: true });
    await expect(getEmbeddingDaemonStatus(dataDir, 19092, "embeddinggemma-2")).resolves.toMatchObject({ running: false });
    expect(coreEmbeddingStatusMock).not.toHaveBeenCalled();
  });

  it("turns a leftover module off before starting another embedding model", async () => {
    const dataDir = dataDirWithGemma();
    gemmaRecord(dataDir);
    // No backend here, so the start itself fails after the cleanup.
    await startEmbeddingDaemon({ engine: "llama-server", dataDir, modelId: "nomic-embed-text-v1.5", port: 19092 }).catch(() => {});
    expect(stopCoreEmbeddingMock).toHaveBeenCalledWith(dataDir, { retire: false });
    // Core is not running: never started for this, the disable waits for its next start.
    expect(readCoreEmbeddingRecord(dataDir)).toMatchObject({ disablePending: true });
  });

  it("refuses a module that answers another vector length", async () => {
    const dataDir = dataDirWithGemma();
    startCoreEmbeddingMock.mockResolvedValue({ state: "ready", dims: 1024, pid: 77, port: 39001 });
    await expect(
      startEmbeddingDaemon({ engine: "atomic-core", dataDir, modelId: "embeddinggemma-2", port: 19092 }),
    ).rejects.toThrow("1024-dim vectors, expected 768");
  });
});

describe("readRunningPid (cross-user ownership)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function withTempDataDir(fn: (dataDir: string) => void): void {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-pid-`);
    try {
      fn(dataDir);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }

  it("treats EPERM (process owned by another user) as alive and keeps the pid file", () => {
    withTempDataDir((dataDir) => {
      const pidPath = resolvePidFilePath(dataDir);
      writeFileSync(pidPath, "4242", "utf-8");
      vi.spyOn(process, "kill").mockImplementation(() => {
        const err = new Error(
          "operation not permitted",
        ) as NodeJS.ErrnoException;
        err.code = "EPERM";
        throw err;
      });

      expect(readRunningPid(dataDir, "chat")).toBe(4242);
      expect(existsSync(pidPath)).toBe(true);
    });
  });

  it("treats ESRCH (no such process) as dead and removes the pid file", () => {
    withTempDataDir((dataDir) => {
      const pidPath = resolvePidFilePath(dataDir);
      writeFileSync(pidPath, "4242", "utf-8");
      vi.spyOn(process, "kill").mockImplementation(() => {
        const err = new Error("no such process") as NodeJS.ErrnoException;
        err.code = "ESRCH";
        throw err;
      });

      expect(readRunningPid(dataDir, "chat")).toBeNull();
      expect(existsSync(pidPath)).toBe(false);
    });
  });

  it("applies the same EPERM handling to the embedding pid file", () => {
    withTempDataDir((dataDir) => {
      const pidPath = resolveEmbeddingPidFilePath(dataDir);
      writeFileSync(pidPath, "7777", "utf-8");
      vi.spyOn(process, "kill").mockImplementation(() => {
        const err = new Error(
          "operation not permitted",
        ) as NodeJS.ErrnoException;
        err.code = "EPERM";
        throw err;
      });

      expect(readRunningPid(dataDir, "embedding")).toBe(7777);
      expect(existsSync(pidPath)).toBe(true);
    });
  });
});

describe("stopDaemon / stopEmbeddingDaemon (cross-user ownership)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function withTempDataDir(
    fn: (dataDir: string) => Promise<void>,
  ): Promise<void> {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-stop-`);
    try {
      await fn(dataDir);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }

  function mockKillEperm(): void {
    vi.spyOn(process, "kill").mockImplementation(() => {
      const err = new Error("operation not permitted") as NodeJS.ErrnoException;
      err.code = "EPERM";
      throw err;
    });
  }

  it("throws ForeignDaemonError and keeps the pid file for a foreign chat daemon", async () => {
    await withTempDataDir(async (dataDir) => {
      const pidPath = resolvePidFilePath(dataDir);
      writeFileSync(pidPath, "4242", "utf-8");
      mockKillEperm();

      await expect(stopDaemon(dataDir)).rejects.toBeInstanceOf(
        ForeignDaemonError,
      );
      expect(existsSync(pidPath)).toBe(true);
    });
  });

  it("removes the pid file for a dead chat daemon (ESRCH)", async () => {
    await withTempDataDir(async (dataDir) => {
      const pidPath = resolvePidFilePath(dataDir);
      writeFileSync(pidPath, "4242", "utf-8");
      vi.spyOn(process, "kill").mockImplementation(() => {
        const err = new Error("no such process") as NodeJS.ErrnoException;
        err.code = "ESRCH";
        throw err;
      });

      await stopDaemon(dataDir);
      expect(existsSync(pidPath)).toBe(false);
    });
  });

  it("throws ForeignDaemonError and keeps the pid file for a foreign embedding daemon", async () => {
    await withTempDataDir(async (dataDir) => {
      const pidPath = resolveEmbeddingPidFilePath(dataDir);
      writeFileSync(pidPath, "7777", "utf-8");
      mockKillEperm();

      await expect(stopEmbeddingDaemon(dataDir)).rejects.toBeInstanceOf(
        ForeignDaemonError,
      );
      expect(existsSync(pidPath)).toBe(true);
    });
  });
});

describe("startDaemon health-wait failure", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    spawnMock.mockReset();
  });

  it("throws DaemonHealthError when the spawned server never becomes healthy", async () => {
    // The typed class is load-bearing: the Windows CPU-backend fallback
    // keys on `instanceof DaemonHealthError` to distinguish "the compute
    // backend cannot serve on this machine" from pre-spawn failures. A
    // revert to a bare `Error` would silently disable the fallback.
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-health-`);
    try {
      const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
      mkdirSync(dirname(binPath), { recursive: true });
      writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
      const model = getLocalModelDef("qwen-3.5-4b");
      const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
      mkdirSync(dirname(modelPath), { recursive: true });
      writeFileSync(modelPath, "gguf", "utf-8");

      spawnMock.mockReturnValue(fakeChild(4242));
      // Every health probe fails — the "server" crashed right after spawn.
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("ECONNREFUSED");
        }),
      );

      vi.useFakeTimers();
      const started = startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19099,
        // Pinned device skips the --list-devices / VRAM probes so the
        // whole wait runs on the mocked clock.
        device: "cpu",
      });
      const rejects = expect(started).rejects.toBeInstanceOf(DaemonHealthError);
      await vi.advanceTimersByTimeAsync(31_000);
      await rejects;
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("startDaemon on a port someone else holds", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    spawnMock.mockReset();
  });

  it("refuses before spawning, naming the model the holder serves", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-taken-`);
    try {
      const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
      mkdirSync(dirname(binPath), { recursive: true });
      writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
      const model = getLocalModelDef("qwen-3.5-4b");
      const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
      mkdirSync(dirname(modelPath), { recursive: true });
      writeFileSync(modelPath, "gguf", "utf-8");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          String(url).endsWith("/v1/models")
            ? new Response(JSON.stringify({ data: [{ id: "gemma-4-12b" }] }), { status: 200 })
            : new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
        ),
      );
      await expect(
        startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19093, device: "cpu" }),
      ).rejects.toThrow(/port 19093 is already served by another process \(model gemma-4-12b\)/);
      expect(spawnMock).not.toHaveBeenCalled();
      expect(existsSync(resolvePidFilePath(dataDir))).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("status is not healthy when the port answers but our daemon is not running", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-status-`);
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 })),
      );
      const status = await getDaemonStatus(dataDir, 19092);
      expect(status).toMatchObject({ running: false, healthy: false, loading: false });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("probeThroughput (F16)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  it("posts one short greedy completion on no slot and reads the decode speed", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return jsonResponse({
        content: "4\n5\n",
        timings: {
          predicted_n: 64,
          predicted_per_second: 6.43,
          prompt_per_second: 120.5,
        },
      });
    }) as unknown as typeof fetch;
    const sample = await probeThroughput({ port: 19091, fetchImpl });
    expect(sample).toEqual({
      tokensPerSecond: 6.43,
      predictedTokens: 64,
      promptTokensPerSecond: 120.5,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:19091/completion");
    expect(calls[0]!.body).toMatchObject({
      n_predict: THROUGHPUT_PROBE_TOKENS,
      temperature: 0,
      stream: false,
      // Neither pins nor pollutes a slot a session will be given.
      cache_prompt: false,
      id_slot: -1,
    });
  });

  it("answers null on a refusal, on missing timings, and on a transport failure", async () => {
    const refused = (async () => jsonResponse({ error: "loading" }, 503)) as unknown as typeof fetch;
    expect(await probeThroughput({ port: 1, fetchImpl: refused })).toBeNull();
    const noTimings = (async () => jsonResponse({ content: "x" })) as unknown as typeof fetch;
    expect(await probeThroughput({ port: 1, fetchImpl: noTimings })).toBeNull();
    const zero = (async () =>
      jsonResponse({ timings: { predicted_n: 0, predicted_per_second: 0 } })) as unknown as typeof fetch;
    expect(await probeThroughput({ port: 1, fetchImpl: zero })).toBeNull();
    const dead = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await probeThroughput({ port: 1, fetchImpl: dead })).toBeNull();
  });

  it("round-trips a record through the data dir and refuses one from another pid", () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-throughput-`);
    try {
      expect(readThroughputRecord(dataDir, 100)).toBeNull();
      writeThroughputRecord(dataDir, {
        pid: 100,
        modelId: "gemma-4-31b",
        tokensPerSecond: 6.4,
        predictedTokens: 64,
        promptTokensPerSecond: null,
        measuredAt: 1_700_000_000_000,
      });
      expect(readThroughputRecord(dataDir, 100)).toEqual({
        pid: 100,
        modelId: "gemma-4-31b",
        tokensPerSecond: 6.4,
        predictedTokens: 64,
        promptTokensPerSecond: null,
        measuredAt: 1_700_000_000_000,
      });
      // A previous daemon's figure never describes the live one.
      expect(readThroughputRecord(dataDir, 101)).toBeNull();
      expect(readThroughputRecord(dataDir, null)).toBeNull();
      writeFileSync(resolveThroughputFilePath(dataDir), "{not json", "utf-8");
      expect(readThroughputRecord(dataDir, 100)).toBeNull();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("startDaemon throughput probe (F16)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    spawnMock.mockReset();
  });

  function stageBackend(dataDir: string): void {
    const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
    const model = getLocalModelDef("qwen-3.5-4b");
    const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, "gguf", "utf-8");
  }

  it("probes once the server is healthy, returns the speed and records it next to the pid", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-probe-`);
    try {
      stageBackend(dataDir);
      spawnMock.mockReturnValue(fakeChild(4243));
      const posts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(afterSpawn(async (url: string, init?: RequestInit) => {
          if (String(url).endsWith("/health")) {
            return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
          }
          if (String(url).endsWith("/v1/models")) {
            return new Response(JSON.stringify({ data: [{ id: "qwen-3.5-4b" }] }), { status: 200 });
          }
          if (String(url).endsWith("/slots")) {
            return new Response(
              JSON.stringify([{ id: 0, is_processing: false }, { id: 1, is_processing: false }]),
              { status: 200 },
            );
          }
          posts.push(String(url));
          void init;
          return new Response(
            JSON.stringify({
              timings: { predicted_n: 64, predicted_per_second: 12.6 },
            }),
            { status: 200 },
          );
        })),
      );
      const result = await startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19098,
        device: "cpu",
      });
      expect(result.pid).toBe(4243);
      expect(result.tokensPerSecond).toBe(12.6);
      expect(posts).toEqual(["http://127.0.0.1:19098/completion"]);
      const record = readThroughputRecord(dataDir, 4243);
      expect(record?.tokensPerSecond).toBe(12.6);
      expect(record?.modelId).toBe("qwen-3.5-4b");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("skips the probe when asked and leaves no stale record behind", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-noprobe-`);
    try {
      stageBackend(dataDir);
      writeThroughputRecord(dataDir, {
        pid: 1,
        modelId: "old",
        tokensPerSecond: 1,
        predictedTokens: 1,
        promptTokensPerSecond: null,
        measuredAt: 0,
      });
      spawnMock.mockReturnValue(fakeChild(4244));
      const fetchMock = vi.fn(afterSpawn(async (_url: string) =>
        new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
      ));
      vi.stubGlobal("fetch", fetchMock);
      const result = await startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19097,
        device: "cpu",
        throughputProbe: false,
      });
      expect(result.tokensPerSecond).toBeNull();
      expect(existsSync(resolveThroughputFilePath(dataDir))).toBe(false);
      expect(
        fetchMock.mock.calls.every(([url]) => !String(url).endsWith("/completion")),
      ).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("--swa-full (F12)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    spawnMock.mockReset();
  });

  it("appends --swa-full only when the resolved flag is set", () => {
    const withFlag = buildLlamaServerArgs(
      { ...baseOpts, swaFullFlag: true },
      "/m.gguf",
      "alias",
      16_384,
    );
    expect(withFlag).toContain("--swa-full");
    const without = buildLlamaServerArgs(baseOpts, "/m.gguf", "alias", 16_384);
    expect(without).not.toContain("--swa-full");
    // A preference alone changes nothing at the arg layer — the decision
    // is `startDaemon`'s, from the header and the budget.
    expect(
      buildLlamaServerArgs({ ...baseOpts, swaFull: "on" }, "/m.gguf", "alias", 16_384),
    ).not.toContain("--swa-full");
  });

  function stageGemma(dataDir: string): void {
    const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
    const model = getLocalModelDef("gemma-4-31b");
    const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, encodeSyntheticGguf(gemma4Pairs()));
  }

  function healthyFetch(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(afterSpawn(async (url: string) =>
        String(url).endsWith("/health")
          ? new Response(JSON.stringify({ status: "ok" }), { status: 200 })
          : new Response(
              JSON.stringify({ timings: { predicted_n: 64, predicted_per_second: 5 } }),
              { status: 200 },
            ),
      )),
    );
  }

  it("reads the header at start: swaFull 'on' launches --swa-full and makes reuse partial", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-swa-on-`);
    try {
      stageGemma(dataDir);
      spawnMock.mockReturnValue(fakeChild(5001));
      healthyFetch();
      const result = await startDaemon({
        dataDir,
        modelId: "gemma-4-31b",
        port: 19096,
        device: "cpu",
        swaFull: "on",
        throughputProbe: false,
      });
      const args = spawnMock.mock.calls[0]![1] as string[];
      expect(args).toContain("--swa-full");
      expect(result.swaFull.enabled).toBe(true);
      expect(result.swaFull.slidingLayers).toBe(50);
      expect(result.prefixReuse).toBe("partial");
      const launch = readLaunchRecord(dataDir, 5001);
      expect(launch).toMatchObject({ swaFull: true, prefixReuse: "partial", modelId: "gemma-4-31b" });
      const log = readFileSync(resolveLogFilePath(dataDir), "utf-8");
      expect(log).toContain("[atomic-agent] launch: model gemma-4-31b (gemma4, 60 layers, trained context 262144)");
      expect(log).toContain("[atomic-agent] launch: swa-full: on (configured)");
      expect(log).toContain("[atomic-agent] launch: prefix reuse partial");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("auto with no memory budget (CPU) keeps the flag off and reports reuse none", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-swa-auto-`);
    try {
      stageGemma(dataDir);
      spawnMock.mockReturnValue(fakeChild(5002));
      healthyFetch();
      const result = await startDaemon({
        dataDir,
        modelId: "gemma-4-31b",
        port: 19095,
        device: "cpu",
        throughputProbe: false,
      });
      const args = spawnMock.mock.calls[0]![1] as string[];
      expect(args).not.toContain("--swa-full");
      expect(result.swaFull.enabled).toBe(false);
      expect(result.swaFull.reason).toContain("no memory budget");
      expect(result.prefixReuse).toBe("none");
      expect(readLaunchRecord(dataDir, 5002)).toMatchObject({ swaFull: false, prefixReuse: "none" });
      const log = readFileSync(resolveLogFilePath(dataDir), "utf-8");
      expect(log).toContain("prefix reuse none — 50 of 60 layers use a sliding window of 1024");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("starts on the file-size fallback when the model file is not GGUF", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-nogguf-`);
    try {
      const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
      mkdirSync(dirname(binPath), { recursive: true });
      writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
      const model = getLocalModelDef("qwen-3.5-4b");
      const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
      mkdirSync(dirname(modelPath), { recursive: true });
      writeFileSync(modelPath, "gguf", "utf-8");
      spawnMock.mockReturnValue(fakeChild(5003));
      healthyFetch();
      const result = await startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19094,
        device: "cpu",
        swaFull: "on",
        throughputProbe: false,
      });
      expect(result.swaFull.enabled).toBe(false);
      expect(result.swaFull.reason).toContain("header unreadable");
      expect(result.prefixReuse).toBeNull();
      expect(readFileSync(resolveLogFilePath(dataDir), "utf-8")).toContain("(header unreadable)");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("launch records belong to one pid", () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-launch-record-`);
    try {
      writeLaunchRecord(dataDir, {
        pid: 7,
        modelId: "gemma-4-31b",
        contextSize: 131_072,
        swaFull: true,
        prefixReuse: "partial",
        launchedAt: 1,
      });
      expect(readLaunchRecord(dataDir, 7)?.swaFull).toBe(true);
      expect(readLaunchRecord(dataDir, 7)?.promptCacheFingerprint).toBeNull();
      expect(readLaunchRecord(dataDir, 8)).toBeNull();
      expect(readLaunchRecord(dataDir, null)).toBeNull();
      // ATO-456: the prompt-cache fingerprint a stop stamps its saves with.
      writeLaunchRecord(dataDir, {
        pid: 7, modelId: "gemma-4-31b", contextSize: 131_072, swaFull: true,
        prefixReuse: "partial", launchedAt: 1, promptCacheFingerprint: "abc",
      });
      expect(readLaunchRecord(dataDir, 7)?.promptCacheFingerprint).toBe("abc");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("managed launch requires an api key (#582)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    spawnMock.mockReset();
    delete process.env.ATOMIC_AGENT_LLAMA_API_KEY;
    resetConfigCache();
  });

  function stageBackend(dataDir: string): void {
    const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
    const model = getLocalModelDef("qwen-3.5-4b");
    const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, "gguf", "utf-8");
    const emb = getEmbeddingModelDef("nomic-embed-text-v1.5");
    const embPath = resolveModelFilePath(dataDir, emb.id, emb.filename);
    mkdirSync(dirname(embPath), { recursive: true });
    writeFileSync(embPath, "gguf", "utf-8");
  }

  /** A healthy server that records the auth header of the probe POST. */
  function stubServer(probeAuth: Array<string | null>, alias = "qwen-3.5-4b"): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(afterSpawn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/health")) {
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        }
        if (String(url).endsWith("/v1/models")) {
          return new Response(JSON.stringify({ data: [{ id: alias }] }), { status: 200 });
        }
        // A build without the endpoint: the probe's figure is not carried
        // over, so each launch below probes and shows its key.
        if (String(url).endsWith("/slots")) {
          return new Response("Not Found", { status: 404 });
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
        probeAuth.push(headers.authorization ?? null);
        return new Response(
          JSON.stringify({ timings: { predicted_n: 64, predicted_per_second: 10 } }),
          { status: 200 },
        );
      })),
    );
  }

  function spawned(call: number): { args: string[]; env: NodeJS.ProcessEnv } {
    const [, args, options] = spawnMock.mock.calls[call]! as [
      string,
      string[],
      { env: NodeJS.ProcessEnv },
    ];
    return { args, env: options.env };
  }

  it("startDaemon hands the persisted key to the child as LLAMA_API_KEY, never argv, and reuses it", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-key-`);
    try {
      stageBackend(dataDir);
      const probeAuth: Array<string | null> = [];
      stubServer(probeAuth);
      spawnMock.mockReturnValue(fakeChild(4251));
      await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19095, device: "cpu" });

      const keyFile = join(dataDir, "llama-server.key");
      const key = readFileSync(keyFile, "utf-8").trim();
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      const first = spawned(0);
      expect(first.env.LLAMA_API_KEY).toBe(key);
      expect(first.args.join(" ")).not.toContain(key);
      expect(first.args).not.toContain("--api-key");
      expect(first.args).not.toContain("--api-key-file");
      // The variable is the child's alone.
      expect(process.env.LLAMA_API_KEY).toBeUndefined();
      expect(probeAuth).toEqual([`Bearer ${key}`]);
      // Nothing the daemon leaves on disk besides the key file names it.
      expect(readFileSync(resolveLogFilePath(dataDir), "utf-8")).not.toContain(key);
      expect(JSON.stringify(readLaunchRecord(dataDir, 4251))).not.toContain(key);

      // The daemon is gone; the next launch (another process, a restart)
      // must come up with the same key its clients already hold.
      rmSync(resolvePidFilePath(dataDir), { force: true });
      spawnMock.mockClear(); // the port is free again until the next spawn
      spawnMock.mockReturnValue(fakeChild(4252));
      await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19095, device: "cpu" });
      expect(readFileSync(keyFile, "utf-8").trim()).toBe(key);
      expect(spawned(0).env.LLAMA_API_KEY).toBe(key);
      expect(probeAuth).toEqual([`Bearer ${key}`, `Bearer ${key}`]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("startDaemon uses ATOMIC_AGENT_LLAMA_API_KEY as the server key when set", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-userkey-`);
    try {
      process.env.ATOMIC_AGENT_LLAMA_API_KEY = "operator-key";
      resetConfigCache();
      stageBackend(dataDir);
      const probeAuth: Array<string | null> = [];
      stubServer(probeAuth);
      spawnMock.mockReturnValue(fakeChild(4253));
      await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19094, device: "cpu" });
      const { args, env } = spawned(0);
      expect(env.LLAMA_API_KEY).toBe("operator-key");
      expect(args).not.toContain("operator-key");
      expect(probeAuth).toEqual(["Bearer operator-key"]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("startEmbeddingDaemon launches with the same persisted key", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-embed-key-`);
    try {
      stageBackend(dataDir);
      stubServer([], "nomic-embed-text-v1.5");
      spawnMock.mockReturnValue(fakeChild(4254));
      await startEmbeddingDaemon({
        dataDir,
        modelId: "nomic-embed-text-v1.5",
        port: 19093,
        device: "cpu",
      });
      const key = readFileSync(join(dataDir, "llama-server.key"), "utf-8").trim();
      const { args, env } = spawned(0);
      expect(env.LLAMA_API_KEY).toBe(key);
      expect(args.join(" ")).not.toContain(key);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/**
 * Backlog 39 and 42, on the managed start: one `--list-devices` per
 * launch, the auto context held to a unified-memory Mac's RAM, and the
 * decode speed carried over instead of measured on every start.
 */
describe("startDaemon on a 16 GB Mac (backlog 39, 42)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    spawnMock.mockReset();
    execFileMock.mockReset();
    totalmemMock.mockReset();
    totalmemMock.mockReturnValue(16 * 1024 ** 3);
  });

  const BUILD = {
    tag: "turboquant-6df272c",
    downloadedAt: "2026-10-01T21:39:24.093Z",
    asset: "llama-turboquant-macos-arm64.zip",
  };

  /** Backend, its version record and Qwen 3.5 4B's real header on disk. */
  function stageQwen35(dataDir: string): void {
    const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
    writeBackendVersion(dataDir, BUILD);
    const model = getLocalModelDef("qwen-3.5-4b");
    const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, encodeSyntheticGguf(qwen35Pairs()));
  }

  /** `llama-server --list-devices` answers with `rows`. */
  function listDevicesAnswers(...rows: string[]): void {
    execFileMock.mockImplementation(
      (
        _file: string,
        _args: string[],
        _opts: unknown,
        done: (err: Error | null, out: { stdout: string; stderr: string }) => void,
      ) => {
        done(null, { stdout: ["Available devices:", ...rows.map((r) => `  ${r}`)].join("\n"), stderr: "" });
      },
    );
  }

  /**
   * A healthy server; returns the probe POSTs. `busySlot`: a slot decoding
   * at every look at /slots; `busyAtFirstLook`: only at the first (a turn
   * that was running as the probe began, and ended during it).
   */
  function healthyServer(
    opts: { speed?: number; busySlot?: boolean; busyAtFirstLook?: boolean; alias?: string } = {},
  ): string[] {
    const posts: string[] = [];
    let looks = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(afterSpawn(async (url: string) => {
        const at = String(url);
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (at.endsWith("/health")) return json({ status: "ok" });
        if (at.endsWith("/v1/models")) return json({ data: [{ id: opts.alias ?? "qwen-3.5-4b" }] });
        if (at.endsWith("/slots")) {
          looks += 1;
          const busy = opts.busySlot === true || (opts.busyAtFirstLook === true && looks === 1);
          return json([
            { id: 0, is_processing: false },
            { id: 1, is_processing: busy },
          ]);
        }
        posts.push(at);
        return json({ timings: { predicted_n: 64, predicted_per_second: opts.speed ?? 19.45 } });
      })),
    );
    return posts;
  }

  /** What a `device: "cpu"` launch of Qwen 3.5 4B is: the no-VRAM 32,768, no free figure to fit against. */
  const CPU_LAUNCH = { contextSize: 32_768, fitsDevice: null };

  /** The server stopped (its pid file gone) and the port free again before the next start. */
  function stopped(dataDir: string): void {
    rmSync(resolvePidFilePath(dataDir), { force: true });
    spawnMock.mockClear();
  }

  function spawnedArg(flag: string): string | undefined {
    const args = spawnMock.mock.calls[0]![1] as string[];
    const at = args.indexOf(flag);
    return at < 0 ? undefined : args[at + 1];
  }

  it("asks --list-devices once, and holds Qwen 3.5 4B to the Mac's memory: 149,504 tokens, not 262,144", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-mac16-`);
    try {
      stageQwen35(dataDir);
      listDevicesAnswers("MTL0: Apple M4 (10922 MiB, 10922 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6001));
      healthyServer();
      const result = await startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19089,
        parallel: 1,
        throughputProbe: false,
      });
      // The device pick and the context fit read one table.
      expect(execFileMock).toHaveBeenCalledTimes(1);
      expect(execFileMock.mock.calls[0]![1]).toEqual(["--list-devices"]);
      expect(spawnedArg("--device")).toBe("MTL0");
      expect(result.contextSize).toBe(149_504);
      expect(spawnedArg("--ctx-size")).toBe("149504");
      const log = readFileSync(resolveLogFilePath(dataDir), "utf-8");
      expect(log).toContain(
        "[atomic-agent] launch: --ctx-size 149504 fitted from the model's KV layout, held to 16 GB of unified memory",
      );
      expect(log).toContain("(262144 would fit the GPU's free figure)");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("gives an 8 GB Mac 74,752 tokens and holds a card with memory of its own to 131,072", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-mac8-`);
    try {
      stageQwen35(dataDir);
      totalmemMock.mockReturnValue(8 * 1024 ** 3);
      listDevicesAnswers("MTL0: Apple M2 (5461 MiB, 5461 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6002));
      healthyServer();
      const mac = await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19088, parallel: 1, throughputProbe: false });
      expect(mac.contextSize).toBe(74_752);

      stopped(dataDir);
      totalmemMock.mockReturnValue(16 * 1024 ** 3);
      listDevicesAnswers("CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 10922 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6003));
      const card = await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19088, parallel: 1, throughputProbe: false });
      // ATO-848: the card's fit (262,144) is held to 131,072 for a launch
      // nobody grows; the Mac above keeps its own sizing.
      expect(mac.autoContextCeiling).toBeNull();
      expect(card.contextSize).toBe(131_072);
      expect(card.autoContextCeiling).toBeNull();
      expect(readLaunchRecord(dataDir, 6003)).toMatchObject({ contextSize: 131_072, autoContextCeiling: null });
      expect(readFileSync(resolveLogFilePath(dataDir), "utf-8")).toContain(
        "--ctx-size 131072 fitted from the model's KV layout, held to 131072 on a GPU with its own memory (262144 would fit)",
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps a contextSize the operator set, on the same Mac", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-mac-pinned-`);
    try {
      stageQwen35(dataDir);
      listDevicesAnswers("MTL0: Apple M4 (10922 MiB, 10922 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6004));
      healthyServer();
      const result = await startDaemon({
        dataDir,
        modelId: "qwen-3.5-4b",
        port: 19087,
        parallel: 1,
        contextSize: 262_144,
        throughputProbe: false,
      });
      expect(result.contextSize).toBe(262_144);
      expect(spawnedArg("--ctx-size")).toBe("262144");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("grows a card's auto window only when the launch opts in, never past 131,072; auto slots two growing, four otherwise", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-card-grow-`);
    try {
      stageQwen35(dataDir);
      listDevicesAnswers("CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 23000 MiB free)");
      healthyServer();
      type Extra = { growContext?: boolean; autoContextAtLeast?: number; contextSize?: number; parallel?: number | "auto" };
      const start = async (pid: number, extra: Extra) => {
        stopped(dataDir);
        spawnMock.mockReturnValue(fakeChild(pid));
        return startDaemon({
          dataDir,
          modelId: "qwen-3.5-4b",
          port: 19079,
          parallel: "auto",
          completionMaxTokens: 16_384,
          throughputProbe: false,
          ...extra,
        });
      };
      // Nobody grows it (desktop, CLI, Fusion): the capped fit, four slots.
      const fixed = await start(6010, { autoContextAtLeast: 32_768 });
      expect(fixed.contextSize).toBe(131_072);
      expect(fixed.autoContextCeiling).toBeNull();
      expect(spawnedArg("--parallel")).toBe("4");
      // The TUI's local chat route: small, with a ceiling.
      const first = await start(6011, { growContext: true });
      expect(first.contextSize).toBe(32_768);
      expect(first.autoContextCeiling).toBe(131_072);
      expect(readLaunchRecord(dataDir, 6011)).toMatchObject({ contextSize: 32_768, autoContextCeiling: 131_072 });
      expect(spawnedArg("--parallel")).toBe("1");
      const grown = await start(6012, { growContext: true, autoContextAtLeast: 131_072 });
      expect(grown.contextSize).toBe(131_072);
      // 131,072 holds four ~32k worker footprints; a growing launch keeps two.
      expect(spawnedArg("--parallel")).toBe("2");
      const capped = await start(6013, { growContext: true, autoContextAtLeast: 1_048_576 });
      expect(capped.contextSize).toBe(131_072);
      // A pinned context and a pinned parallel are the operator's, uncapped.
      const pinned = await start(6014, { growContext: true, contextSize: 262_144, parallel: 8 });
      expect(pinned.contextSize).toBe(262_144);
      expect(pinned.autoContextCeiling).toBeNull();
      expect(spawnedArg("--parallel")).toBe("8");
      const pinnedAuto = await start(6015, { contextSize: 262_144 });
      expect(pinnedAuto.autoContextCeiling).toBeNull();
      expect(spawnedArg("--parallel")).toBe("8");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("measures the speed once, then carries it over: the next start of the same model does not probe", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-speed-`);
    try {
      stageQwen35(dataDir);
      const posts = healthyServer({ speed: 19.45 });
      spawnMock.mockReturnValue(fakeChild(6101));
      const first = await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19086, device: "cpu", parallel: 1 });
      expect(first.tokensPerSecond).toBe(19.45);
      expect(posts).toEqual(["http://127.0.0.1:19086/completion"]);
      const measured = readThroughputRecord(dataDir, 6101);
      expect(measured).toMatchObject({
        tokensPerSecond: 19.45,
        alone: true,
        measuredOn: throughputBasis(dataDir, "qwen-3.5-4b", "cpu", CPU_LAUNCH),
      });

      stopped(dataDir);
      spawnMock.mockReturnValue(fakeChild(6102));
      const second = await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19086, device: "cpu", parallel: 1 });
      expect(second.tokensPerSecond).toBe(19.45);
      expect(posts).toHaveLength(1);
      // Stamped for the daemon now running, with the time it was measured.
      expect(readThroughputRecord(dataDir, 6102)).toMatchObject({
        tokensPerSecond: 19.45,
        measuredAt: measured!.measuredAt,
      });
      expect(readThroughputRecord(dataDir, 6101)).toBeNull();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("measures again after a llama.cpp update, on another device or context, and once the figure is a day old", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-speed-again-`);
    try {
      stageQwen35(dataDir);
      const posts = healthyServer();
      let pid = 6200;
      const start = async (device: string, contextSize?: number) => {
        stopped(dataDir);
        spawnMock.mockReturnValue(fakeChild(++pid));
        listDevicesAnswers("MTL0: Apple M4 (10922 MiB, 10922 MiB free)");
        return startDaemon({
          dataDir,
          modelId: "qwen-3.5-4b",
          port: 19085,
          device,
          parallel: 1,
          ...(contextSize ? { contextSize } : {}),
        });
      };
      await start("cpu");
      expect(posts).toHaveLength(1);
      writeBackendVersion(dataDir, { ...BUILD, tag: "turboquant-7a1c0de", downloadedAt: "2026-10-03T08:00:00.000Z" });
      await start("cpu");
      expect(posts).toHaveLength(2);
      await start("MTL0");
      expect(posts).toHaveLength(3);
      await start("MTL0");
      expect(posts).toHaveLength(3);
      // The same device with another context is another launch.
      await start("MTL0", 65_536);
      expect(posts).toHaveLength(4);
      await start("MTL0", 65_536);
      expect(posts).toHaveLength(4);
      // The same record, a day and a minute old.
      expect(THROUGHPUT_REUSE_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
      const record = readThroughputRecord(dataDir, pid)!;
      writeThroughputRecord(dataDir, {
        ...record,
        measuredAt: Date.now() - THROUGHPUT_REUSE_MAX_AGE_MS - 60_000,
      });
      await start("MTL0", 65_536);
      expect(posts).toHaveLength(5);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("measures a launch that does not fit the card whole apart from one that does", async () => {
    // Free VRAM on a 12 GB card: 3,600 MiB leaves nothing for the cache
    // after Qwen 3.5 4B's weights (the floor's 224 MiB spills layers to
    // the CPU); 3,881 MiB leaves 227 MiB, enough for the same 32,768.
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-speed-fit-`);
    try {
      stageQwen35(dataDir);
      const posts = healthyServer();
      let pid = 6250;
      const start = async (freeMiB: number) => {
        stopped(dataDir);
        spawnMock.mockReturnValue(fakeChild(++pid));
        listDevicesAnswers(`CUDA0: NVIDIA GeForce RTX 3060 (12288 MiB, ${freeMiB} MiB free)`);
        return startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19083, parallel: 1 });
      };
      const spills = await start(3_600);
      expect(spills.contextSize).toBe(32_768);
      expect(readThroughputRecord(dataDir, pid)?.measuredOn).toBe(
        throughputBasis(dataDir, "qwen-3.5-4b", "CUDA0", { contextSize: 32_768, fitsDevice: false }),
      );
      const fits = await start(3_881);
      expect(fits.contextSize).toBe(32_768);
      expect(posts).toHaveLength(2);
      expect(readThroughputRecord(dataDir, pid)?.measuredOn).toBe(
        throughputBasis(dataDir, "qwen-3.5-4b", "CUDA0", { contextSize: 32_768, fitsDevice: true }),
      );
      await start(3_881);
      expect(posts).toHaveLength(2);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("does not carry over a speed measured while another slot was decoding", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-speed-busy-`);
    try {
      stageQwen35(dataDir);
      let posts = healthyServer({ speed: 1.14, busySlot: true });
      spawnMock.mockReturnValue(fakeChild(6301));
      await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19084, device: "cpu", parallel: 8 });
      expect(posts).toHaveLength(1);
      expect(readThroughputRecord(dataDir, 6301)).toMatchObject({ tokensPerSecond: 1.14, alone: false });

      // Measured again — this time with every slot idle, which stands.
      stopped(dataDir);
      posts = healthyServer({ speed: 13.66 });
      spawnMock.mockReturnValue(fakeChild(6302));
      const again = await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19084, device: "cpu", parallel: 8 });
      expect(posts).toHaveLength(1);
      expect(again.tokensPerSecond).toBe(13.66);
      expect(
        readReusableThroughput(dataDir, throughputBasis(dataDir, "qwen-3.5-4b", "cpu", CPU_LAUNCH)),
      ).toMatchObject({ tokensPerSecond: 13.66 });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("does not carry over a speed measured while a turn was running as the probe began", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-speed-busy-before-`);
    try {
      stageQwen35(dataDir);
      // Busy at the look before the probe, idle by the look after it.
      const posts = healthyServer({ speed: 4.4, busyAtFirstLook: true });
      spawnMock.mockReturnValue(fakeChild(6311));
      await startDaemon({ dataDir, modelId: "qwen-3.5-4b", port: 19082, device: "cpu", parallel: 8 });
      expect(posts).toHaveLength(1);
      expect(readThroughputRecord(dataDir, 6311)).toMatchObject({ tokensPerSecond: 4.4, alone: false });
      expect(
        readReusableThroughput(dataDir, throughputBasis(dataDir, "qwen-3.5-4b", "cpu", CPU_LAUNCH)),
      ).toBeNull();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  /** Gemma 4 31B's header and the catalogue's gemma-4-31b on disk (no projector). */
  function stageGemma31(dataDir: string): void {
    const binPath = resolveServerBinPath(dataDir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    mkdirSync(dirname(binPath), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\n", "utf-8");
    writeBackendVersion(dataDir, BUILD);
    const model = getLocalModelDef("gemma-4-31b");
    const modelPath = resolveModelFilePath(dataDir, model.id, model.filename);
    mkdirSync(dirname(modelPath), { recursive: true });
    writeFileSync(modelPath, encodeSyntheticGguf(gemma4Pairs()));
  }

  it("gives Gemma 4 31B on a 32 GB Mac 109,568 tokens and three auto slots, where half of RAM floored it at one", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-gemma32-`);
    try {
      stageGemma31(dataDir);
      totalmemMock.mockReturnValue(32 * 1024 ** 3);
      listDevicesAnswers("MTL0: Apple M2 Max (21845 MiB, 21845 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6401));
      healthyServer({ alias: "gemma-4-31b" });
      const result = await startDaemon({
        dataDir,
        modelId: "gemma-4-31b",
        port: 19081,
        parallel: "auto",
        completionMaxTokens: 16_384,
        throughputProbe: false,
      });
      expect(result.contextSize).toBe(109_568);
      expect(spawnedArg("--parallel")).toBe("3");
      // Its full sliding-window cache (12.9 GB at this context) is far past the budget here.
      expect(result.swaFull.enabled).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("keeps --swa-full for Gemma 4 31B on a 128 GB Mac: weighed against the headroom, not the context's share", async () => {
    const dataDir = mkdtempSync(`${tmpdir()}/atomic-daemon-gemma128-`);
    try {
      stageGemma31(dataDir);
      totalmemMock.mockReturnValue(128 * 1024 ** 3);
      listDevicesAnswers("MTL0: Apple M4 Max (98304 MiB, 98304 MiB free)");
      spawnMock.mockReturnValue(fakeChild(6402));
      healthyServer({ alias: "gemma-4-31b" });
      const result = await startDaemon({
        dataDir,
        modelId: "gemma-4-31b",
        port: 19080,
        parallel: 1,
        throughputProbe: false,
      });
      expect(result.contextSize).toBe(262_144);
      expect(result.swaFull.enabled).toBe(true);
      expect(spawnMock.mock.calls[0]![1] as string[]).toContain("--swa-full");
      expect(result.prefixReuse).toBe("partial");
      expect(readFileSync(resolveLogFilePath(dataDir), "utf-8")).toContain(
        "[atomic-agent] launch: swa-full: on (auto)",
      );
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("slotsAllIdle", () => {
  const answering = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("is true only when /slots answers and no slot is processing", async () => {
    const idle = [{ id: 0, is_processing: false }, { id: 1, is_processing: false }];
    expect(await slotsAllIdle({ port: 1, fetchImpl: answering(200, idle) })).toBe(true);
    const busy = [{ id: 0, is_processing: false }, { id: 1, is_processing: true }];
    expect(await slotsAllIdle({ port: 1, fetchImpl: answering(200, busy) })).toBe(false);
    expect(await slotsAllIdle({ port: 1, fetchImpl: answering(200, []) })).toBe(false);
    expect(await slotsAllIdle({ port: 1, fetchImpl: answering(200, { slots: idle }) })).toBe(false);
    expect(await slotsAllIdle({ port: 1, fetchImpl: answering(404, "Not Found") })).toBe(false);
    const hung = (async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as unknown as typeof fetch;
    expect(await slotsAllIdle({ port: 1, fetchImpl: hung })).toBe(false);
  });

  it("sends the server's key", async () => {
    let auth: string | null = null;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      auth = ((init?.headers ?? {}) as Record<string, string>).authorization ?? null;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await slotsAllIdle({ port: 1, apiKey: "k", fetchImpl });
    expect(auth).toBe("Bearer k");
  });
});
