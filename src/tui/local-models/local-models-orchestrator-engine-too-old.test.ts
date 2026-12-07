import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../local-llm/index.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../local-llm/index.js")
  >("../../local-llm/index.js");
  return {
    ...actual,
    getDaemonStatus: vi.fn(),
    // Never the real one: it would stop or move whatever holds this machine's port.
    reclaimManagedPort: vi.fn(async () => ({ kind: "free" })),
    getEmbeddingDaemonStatus: vi.fn(),
    startChatAndEmbeddingDaemons: vi.fn(),
    coreCpuFallbackApplies: vi.fn(() => false),
    isBackendDownloaded: vi.fn(() => true),
    resolveServerBinPath: vi.fn(() => "/core/llama-server"),
    managedDeviceSource: vi.fn(() => null),
    resolveManagedDevice: vi.fn(),
    listVulkanDevices: vi.fn(),
    probeNvidiaVramMiB: vi.fn(),
    maybeAutoUpdateBackend: vi.fn(),
    // The installed engine: the fork's last stable, upstream b10298.
    readBackendVersion: vi.fn(() => ({ tag: "Atomic Core 0.24.14 · b10298-2.1.0", downloadedAt: "x", asset: "macos-arm64" })),
  };
});

import { getConfig, resetConfigCache } from "../../config/index.js";
import * as localLlm from "../../local-llm/index.js";
import { ENGINE_TOO_OLD_SENTENCE, resolveLogFilePath, resolveModelFilePath } from "../../local-llm/index.js";
import { encodeSyntheticGguf } from "../../local-llm/catalog/gguf-metadata.fixtures.js";
import { CoreRequestError } from "../../local-llm/core/core-client.js";
import { persistUserLocalModelsConfig } from "../persist-user-local-models-config.js";
import { LocalModelsOrchestrator } from "./local-models-orchestrator.js";

type Emitted = { type: string; line?: string; message?: string; text?: string; variant?: string };

/**
 * ATO-4601, the TUI start: a model newer than the engine is named in words
 * when its start fails, and weights the engine runs wrong (Hadamard-rotated,
 * before b11556) are warned about in the chat before the load.
 */
describe("LocalModelsOrchestrator: models newer than the engine", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "local-models-too-old-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockReset();
    vi.mocked(localLlm.resolveManagedDevice).mockReset().mockResolvedValue(undefined);
    vi.mocked(localLlm.listVulkanDevices).mockReset().mockResolvedValue([]);
    vi.mocked(localLlm.probeNvidiaVramMiB).mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function writeLog(text: string): void {
    const log = resolveLogFilePath(getConfig().paths.localModelsDataDir);
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, text);
  }
  const QWEN4_RUN = "[atomic-agent] launch: model qwen-3.5-4b (qwen35, 32 layers, trained context 262144)\n"
    + "llama_model_load: error loading model: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\n";

  it("puts the update sentence in front of a failed start whose own log names an unknown pre-tokenizer", async () => {
    prepare(Buffer.from("stub"));
    // The start writes its run to the log, then Core answers without llama.cpp's line.
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockImplementation(async () => {
      writeLog(QWEN4_RUN);
      throw new CoreRequestError(500, "Could not load model qwen-3.5-4b.");
    });
    const { orchestrator, actions } = makeOrchestrator();

    await expect(orchestrator.startDaemon({ backendAlreadyChecked: true })).resolves.toBe(false);

    const err = actions.filter((a) => a.type === "local_models_daemon_error_set").at(-1);
    expect(err?.message).toBe(`${ENGINE_TOO_OLD_SENTENCE} Could not load model qwen-3.5-4b.`);
    expect(actions.some((a) => a.line?.startsWith(`local-llm: start failed — ${ENGINE_TOO_OLD_SENTENCE}`))).toBe(true);
  });

  // Review round 1: the log's last run is the earlier model's.
  it("leaves another model's pre-launch failure alone after a Qwen 4 failure", async () => {
    prepare(Buffer.from("stub"));
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockImplementation(async () => {
      writeLog(QWEN4_RUN);
      throw new CoreRequestError(500, "Could not load model qwen-3.5-4b.");
    });
    const { orchestrator, actions } = makeOrchestrator();
    await orchestrator.startDaemon({ backendAlreadyChecked: true });

    prepare(Buffer.from("stub"), "gemma-4-e4b");
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockReset().mockRejectedValue(new Error("model gemma-4-e4b not downloaded"));
    await expect(orchestrator.startDaemon({ backendAlreadyChecked: true })).resolves.toBe(false);

    const err = actions.filter((a) => a.type === "local_models_daemon_error_set").at(-1);
    expect(err?.message).toBe("model gemma-4-e4b not downloaded");
  });

  it("warns in the chat before loading Hadamard-rotated weights on an engine older than b11556, and still starts", async () => {
    prepare(encodeSyntheticGguf({ "general.architecture": "qwen35", "prism.hadamard.version": 1, "general.file_type": 41 }));
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockResolvedValue({ chat: { pid: 4242 }, embedding: { skipped: true } } as never);
    const { orchestrator, actions } = makeOrchestrator();

    await expect(orchestrator.startDaemon({ backendAlreadyChecked: true })).resolves.toBe(true);

    const note = actions.find((a) => a.type === "system_message");
    expect(note?.variant).toBe("warn");
    expect(note?.text).toContain("is quantized as Q2_0");
    expect(note?.text).toContain("b11556");
    expect(localLlm.startChatAndEmbeddingDaemons).toHaveBeenCalledTimes(1);
  });

  it("says nothing for plain Q2_0, a quant type the engine runs", async () => {
    prepare(encodeSyntheticGguf({ "general.architecture": "qwen35", "general.file_type": 41 }));
    vi.mocked(localLlm.startChatAndEmbeddingDaemons).mockResolvedValue({ chat: { pid: 4242 }, embedding: { skipped: true } } as never);
    const { orchestrator, actions } = makeOrchestrator();

    await expect(orchestrator.startDaemon({ backendAlreadyChecked: true })).resolves.toBe(true);
    expect(actions.some((a) => a.type === "system_message" && a.text?.includes("quantized as"))).toBe(false);
  });

  function makeOrchestrator(): { orchestrator: LocalModelsOrchestrator; actions: Emitted[] } {
    const actions: Emitted[] = [];
    const orchestrator = new LocalModelsOrchestrator({
      emit(a: unknown) { actions.push(a as Emitted); },
      subscribe: () => () => {},
    });
    vi.spyOn(orchestrator, "refresh").mockResolvedValue();
    return { orchestrator, actions };
  }

  /** Managed mode on the Atomic Core engine with a chat model file on disk. */
  function prepare(weights: Buffer, modelId: "qwen-3.5-4b" | "gemma-4-e4b" = "qwen-3.5-4b"): void {
    const dataDir = getConfig().paths.localModelsDataDir;
    const def = localLlm.getLocalModelDef(modelId);
    mkdirSync(join(dataDir, "models", def.id), { recursive: true });
    writeFileSync(resolveModelFilePath(dataDir, def.id, def.filename), weights);
    persistUserLocalModelsConfig({
      mode: "managed",
      managed: { engine: "atomic-core", modelId },
    });
    resetConfigCache();
  }
});
