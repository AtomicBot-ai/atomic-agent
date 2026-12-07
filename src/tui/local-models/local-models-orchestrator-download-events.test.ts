import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TerminalProductEvent } from "../../analytics/index.js";
import { getConfig, resetConfigCache } from "../../config/index.js";
import {
  downloadJobId,
  getLocalModelDef,
  initialDownloadJob,
  readDownloadJob,
  resolveBackendDir,
  resolveModelFilePath,
  resolvePartialPath,
  resolveServerBinPath,
  runDownloadWorker,
  writeDownloadJob,
  type DownloadJob,
  type SpawnDownloadWorkerInput,
  type SpawnDownloadWorkerResult,
  type StopDownloadWorkerResult,
} from "../../local-llm/index.js";
import { resolvePlatformAsset } from "../../local-llm/backend/platform-assets.js";
import { persistUserLocalModelsConfig } from "../persist-user-local-models-config.js";
import { LocalModelsOrchestrator } from "./local-models-orchestrator.js";

/**
 * ATO-4754: `pullModel` reports `model_download_started` and one
 * `model_download_finished` through `onModelDownloadEvent`. Same
 * in-process worker as local-models-orchestrator-downloads.test.ts.
 */

function stubBackendInstalled(dataDir: string): void {
  persistUserLocalModelsConfig({ managed: { engine: "llama-server" } });
  mkdirSync(resolveBackendDir(dataDir), { recursive: true });
  writeFileSync(resolveServerBinPath(dataDir, resolvePlatformAsset().binaryName), "");
}

function bodyOf(chunks: readonly string[]): ReadableStream {
  const queue = [...chunks];
  return new ReadableStream({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(Buffer.from(next));
    },
  });
}

function gatedBody(): { body: ReadableStream; release: () => void } {
  let release: (() => void) | null = null;
  let served = false;
  const body = new ReadableStream({
    async pull(controller) {
      if (served) return controller.close();
      served = true;
      controller.enqueue(Buffer.from("a"));
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      controller.enqueue(Buffer.from("b"));
      controller.close();
    },
  });
  return {
    body,
    release: () => {
      const tick = (): void => {
        if (release) release();
        else setTimeout(tick, 1);
      };
      tick();
    },
  };
}

function inProcessWorker(): {
  spawnDownload: (input: SpawnDownloadWorkerInput) => SpawnDownloadWorkerResult;
  stopDownload: (dataDir: string, job: DownloadJob) => Promise<StopDownloadWorkerResult>;
} {
  const controllers = new Map<string, AbortController>();
  return {
    spawnDownload: (input) => {
      const jobId = downloadJobId(input.kind, input.modelId);
      const controller = new AbortController();
      controllers.set(jobId, controller);
      const job = initialDownloadJob({ ...input, pid: process.pid });
      writeDownloadJob(input.dataDir, job);
      void runDownloadWorker({
        dataDir: input.dataDir,
        kind: input.kind,
        modelId: input.modelId,
        mode: input.mode,
        signal: controller.signal,
        writeIntervalMs: 0,
        heartbeatMs: 0,
        retryDelayMs: 20,
        log: () => undefined,
      });
      return { outcome: "spawned", job, logPath: "" };
    },
    stopDownload: async (dataDir, job) => {
      controllers.get(job.id)?.abort();
      for (let i = 0; i < 200; i += 1) {
        const now = readDownloadJob(dataDir, job.id);
        if (!now || now.status !== "running") return { outcome: "stopped", job: now ?? job };
        await new Promise((r) => setTimeout(r, 2));
      }
      return { outcome: "still-running", job };
    },
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error("timed out");
}

describe("LocalModelsOrchestrator — model_download_* events (ATO-4754)", () => {
  let stateDir: string;
  let previousFetch: typeof fetch;
  let events: TerminalProductEvent[];
  let actions: { type: string }[];
  let orchestrator: LocalModelsOrchestrator;

  let worker: ReturnType<typeof inProcessWorker>;

  /** A fresh orchestrator over the same state dir: the next launch. */
  function makeOrchestrator(sink: TerminalProductEvent[]): LocalModelsOrchestrator {
    const next = new LocalModelsOrchestrator(
      { emit: (action: unknown) => void actions.push(action as { type: string }), subscribe: () => () => {} },
      {
        spawnDownload: worker.spawnDownload,
        stopDownload: worker.stopDownload,
        downloadPollMs: 5,
        staleGraceMs: 10,
        isTurnRunning: () => false,
        heldLandingPollMs: 5,
        onModelDownloadEvent: (event) => void sink.push(event),
      },
    );
    vi.spyOn(next, "refresh").mockResolvedValue();
    vi.spyOn(next, "startDaemon").mockResolvedValue(true);
    vi.spyOn(next, "startEmbeddingPairing").mockResolvedValue();
    return next;
  }

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "local-models-dl-events-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    previousFetch = globalThis.fetch;
    events = [];
    actions = [];
    worker = inProcessWorker();
    orchestrator = makeOrchestrator(events);
    stubBackendInstalled(getConfig().paths.localModelsDataDir);
  });

  afterEach(() => {
    globalThis.fetch = previousFetch;
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    resetConfigCache();
    vi.restoreAllMocks();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("sends started and an ok finish for a landed model, with the caller's trigger", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } }),
    ) as typeof fetch;
    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "onboarding" });
    expect(events.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
    expect(events[0]).toMatchObject({ modelId: "qwen-3.5-4b", source: "curated", trigger: "onboarding", projectorOnly: false });
    expect(events[1]).toMatchObject({ result: "ok", percentReached: 100, projectorSkipped: false });
  });

  it("defaults the trigger to other", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } }),
    ) as typeof fetch;
    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only");
    expect(events[0]).toMatchObject({ trigger: "other" });
  });

  it("sends a cancelled finish when the operator cancels", async () => {
    const gate = gatedBody();
    globalThis.fetch = vi.fn(
      async () => new Response(gate.body, { status: 200, headers: { "content-length": "2" } }),
    ) as typeof fetch;
    const pull = orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "settings" });
    await waitFor(() => events.length === 1);
    const def = getLocalModelDef("qwen-3.5-4b");
    const dest = resolveModelFilePath(getConfig().paths.localModelsDataDir, def.id, def.filename);
    await waitFor(() => existsSync(resolvePartialPath(dest)));
    await orchestrator.cancelPull("chat");
    gate.release();
    await pull;
    expect(events.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
    expect(events[1]).toMatchObject({ result: "cancelled", trigger: "settings" });
  });

  it("sends a failed finish when the worker fails", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(null, { status: 404, statusText: "Not Found" }),
    ) as typeof fetch;
    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "settings" });
    expect(actions.some((a) => a.type === "local_models_pull_failed")).toBe(true);
    expect(events.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
    expect(events[1]).toMatchObject({ result: "failed", percentReached: 0 });
  });

  it("sends only the finish for a download adopted from an earlier launch", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } }),
    ) as typeof fetch;
    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { askNotify: false, unattended: true });
    expect(events.map((e) => e.name)).toEqual(["model_download_finished"]);
    expect(events[0]).toMatchObject({ result: "ok", trigger: "other", modelId: "qwen-3.5-4b" });
  });

  it("a detached download gets exactly one finish when the next launch adopts it done", async () => {
    const gate = gatedBody();
    let fetchCount = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? new Response(gate.body, { status: 200, headers: { "content-length": "2" } })
        : new Response(bodyOf(["zz"]), { status: 200, headers: { "content-length": "2" } });
    }) as typeof fetch;
    const first = orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "settings" });
    await waitFor(() => events.length === 1);
    // A second pull of the same kind detaches the first watch.
    const second = orchestrator.pullModel("qwen-3.5-9b", "gguf-only", { trigger: "settings" });
    await waitFor(() => events.length >= 2);
    gate.release();
    await Promise.all([first, second]);
    const dataDir = getConfig().paths.localModelsDataDir;
    await waitFor(() => readDownloadJob(dataDir, "chat-qwen-3.5-4b")?.status === "done");
    const forFirst = (list: TerminalProductEvent[]) =>
      list.filter((e) => "modelId" in e && e.modelId === "qwen-3.5-4b").map((e) => e.name);
    // This launch saw it start and never saw it end.
    expect(forFirst(events)).toEqual(["model_download_started"]);

    const nextLaunch: TerminalProductEvent[] = [];
    const next = makeOrchestrator(nextLaunch);
    next.adoptBackgroundDownloads();
    await waitFor(() => readDownloadJob(dataDir, "chat-qwen-3.5-4b") === null);
    expect(forFirst(nextLaunch)).toEqual(["model_download_finished"]);
    expect(nextLaunch[0]).toMatchObject({ result: "ok", trigger: "other" });
  });

  it("a pause sends no finish, and resuming the job sends no second started", async () => {
    const gate = gatedBody();
    let fetchCount = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? new Response(gate.body, { status: 200, headers: { "content-length": "2" } })
        : new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } });
    }) as typeof fetch;
    const pull = orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "settings" });
    await waitFor(() => events.length === 1);
    const def = getLocalModelDef("qwen-3.5-4b");
    const dataDir = getConfig().paths.localModelsDataDir;
    const dest = resolveModelFilePath(dataDir, def.id, def.filename);
    await waitFor(() => existsSync(resolvePartialPath(dest)));
    await orchestrator.pausePull("chat");
    gate.release();
    await pull;
    expect(events.map((e) => e.name)).toEqual(["model_download_started"]);

    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only", { trigger: "settings" });
    expect(events.map((e) => e.name)).toEqual(["model_download_started", "model_download_finished"]);
    expect(events[1]).toMatchObject({ result: "ok" });
  });

  it("a model added from Hugging Face is reported with trigger settings", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } }),
    ) as typeof fetch;
    await orchestrator.addHuggingFaceChoice(
      {
        repoId: "acme/tiny-GGUF",
        revision: "main",
        choices: [{ path: "tiny-Q4_K_M.gguf", filename: "tiny-Q4_K_M.gguf", sizeBytes: 4, fileSizeGb: 0, sizeLabel: "4 B" }],
        mmproj: null,
        hidden: null,
      },
      0,
    );
    await waitFor(() => events.length >= 1);
    expect(events[0]).toMatchObject({ name: "model_download_started", trigger: "settings" });
  });

  it("a model picked in the composer selector is reported with trigger selector", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(bodyOf(["gg", "uf"]), { status: 200, headers: { "content-length": "4" } }),
    ) as typeof fetch;
    await orchestrator.setActive("qwen-3.5-4b", { trigger: "selector" });
    await waitFor(() => events.length >= 1);
    expect(events[0]).toMatchObject({ name: "model_download_started", modelId: "qwen-3.5-4b", trigger: "selector" });
  });

  it("reports nothing when the files are already on disk", async () => {
    const dataDir = getConfig().paths.localModelsDataDir;
    const def = getLocalModelDef("qwen-3.5-4b");
    const dest = resolveModelFilePath(dataDir, def.id, def.filename);
    mkdirSync(join(dest, ".."), { recursive: true });
    writeFileSync(dest, "gguf");
    await orchestrator.pullModel("qwen-3.5-4b", "gguf-only");
    expect(events).toEqual([]);
  });
});
