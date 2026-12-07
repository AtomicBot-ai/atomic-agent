import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./models-handlers.js", async () => {
  const actual = await vi.importActual<typeof import("./models-handlers.js")>("./models-handlers.js");
  return { ...actual, runLocalModelsStart: vi.fn() };
});

import { getConfig, resetConfigCache } from "../config/index.js";
import { ENGINE_TOO_OLD_SENTENCE, resolveLogFilePath } from "../local-llm/index.js";
import { persistUserLocalModelsConfig } from "../tui/persist-user-local-models-config.js";
import { runLocalModelsStart } from "./models-handlers.js";
import { modelsCommand } from "./models-command.js";

/** ATO-4601: `models start` names a model newer than the engine in words; the desktop shows the same. */
describe("models start: a model newer than the engine", () => {
  let stateDir: string;
  let stderr: string[];

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "atomic-models-too-old-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    useModel("qwen-3.5-4b");
    stderr = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  /** The failure line only: a first run may print "[atomic-agent] created default config…" ahead of it. */
  const failureLine = () => stderr.join("").split("\n").find((l) => l.startsWith("models start failed: "));

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(runLocalModelsStart).mockReset();
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    resetConfigCache();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function useModel(modelId: "qwen-3.5-4b" | "gemma-4-e4b"): void {
    persistUserLocalModelsConfig({ mode: "managed", managed: { modelId } });
    resetConfigCache();
  }

  function writeLog(text: string): void {
    const log = resolveLogFilePath(getConfig().paths.localModelsDataDir);
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, text);
  }

  const RUN = "[atomic-agent] launch: model qwen-3.5-4b (qwen35, 32 layers, trained context 262144)\n";
  const QWEN4 = "llama_model_load: error loading model: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\n";

  /** The start writes its run to the log, then fails with Core's words, which do not repeat llama.cpp's line. */
  function failingStart(log: string): void {
    vi.mocked(runLocalModelsStart).mockImplementation(async () => {
      writeLog(log);
      throw new Error("Could not load model qwen-3.5-4b.");
    });
  }

  it("puts the update sentence in front when this start's log names an unknown pre-tokenizer", async () => {
    failingStart(RUN + QWEN4);
    expect(await modelsCommand(["start"])).toBe(1);
    expect(failureLine()).toBe(`models start failed: ${ENGINE_TOO_OLD_SENTENCE} Could not load model qwen-3.5-4b.`);
  });

  it("leaves any other failure as it was", async () => {
    failingStart(RUN + "cudaMalloc failed: out of memory\n");
    expect(await modelsCommand(["start"])).toBe(1);
    expect(failureLine()).toBe("models start failed: Could not load model qwen-3.5-4b.");
  });

  // Review round 1: model B fails before it launches; the log's last run is Qwen 4's.
  it("leaves another model's pre-launch failure alone after a Qwen 4 failure", async () => {
    failingStart(RUN + QWEN4);
    await modelsCommand(["start"]);
    stderr.length = 0;
    useModel("gemma-4-e4b");
    vi.mocked(runLocalModelsStart).mockReset().mockRejectedValue(new Error("model gemma-4-e4b not downloaded"));
    expect(await modelsCommand(["start"])).toBe(1);
    expect(failureLine()).toBe("models start failed: model gemma-4-e4b not downloaded");
  });
});
