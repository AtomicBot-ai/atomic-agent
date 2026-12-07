import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./models-handlers.js", async () => {
  const actual = await vi.importActual<typeof import("./models-handlers.js")>("./models-handlers.js");
  return {
    ...actual,
    // Atomic Core's answer to a failed load does not repeat llama.cpp's line.
    runLocalModelsStart: vi.fn(async () => { throw new Error("Could not load model qwen4-35b."); }),
  };
});

import { getConfig, resetConfigCache } from "../config/index.js";
import { ENGINE_TOO_OLD_SENTENCE, resolveLogFilePath } from "../local-llm/index.js";
import { modelsCommand } from "./models-command.js";

/** ATO-4601: `models start` names a model newer than the engine in words; the desktop shows the same. */
describe("models start: a model newer than the engine", () => {
  let stateDir: string;
  let stderr: string[];

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "atomic-models-too-old-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    stderr = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    });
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

  it("puts the update sentence in front when the log names an unknown pre-tokenizer", async () => {
    writeLog("[atomic-agent] launch: model qwen4-35b\n"
      + "llama_model_load: error loading model: error loading model vocabulary: unknown pre-tokenizer type: 'qwen4'\n");
    expect(await modelsCommand(["start"])).toBe(1);
    expect(stderr.join("")).toBe(`models start failed: ${ENGINE_TOO_OLD_SENTENCE} Could not load model qwen4-35b.\n`);
  });

  it("leaves any other failure as it was", async () => {
    writeLog("[atomic-agent] launch: model qwen4-35b\ncudaMalloc failed: out of memory\n");
    expect(await modelsCommand(["start"])).toBe(1);
    expect(stderr.join("")).toBe("models start failed: Could not load model qwen4-35b.\n");
  });
});
