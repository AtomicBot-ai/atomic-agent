import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getUserConfigPath, writeUserConfigFileSync } from "../config/config-file.js";
import { USER_CONFIG_DEFAULTS } from "../config/config-schema.js";
import { getConfig, resetConfigCache } from "../config/index.js";
import { writeBackendVersion } from "../local-llm/backend/backend-version.js";

import { modelsCommand } from "./models-command.js";

/**
 * ATO-4069: `models list` and `models pull` against the engine on disk.
 * The desktop builds its model list from `models list`, so leaving a row
 * out here is what keeps it out of the desktop picker too.
 */
describe("models list / pull and the engine a model needs (ATO-4069)", () => {
  let stateDir: string;
  let out: string[];
  let err: string[];
  let prevFetch: typeof fetch;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "atomic-models-gate-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    writeUserConfigFileSync(getUserConfigPath(stateDir), {
      ...USER_CONFIG_DEFAULTS,
      localModels: {
        ...USER_CONFIG_DEFAULTS.localModels,
        // The gate applies to the managed engine; the default mode is external.
        mode: "managed",
        managed: { ...USER_CONFIG_DEFAULTS.localModels.managed, engine: "llama-server" },
      },
    });
    resetConfigCache();
    out = [];
    err = [];
    prevFetch = globalThis.fetch;
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      err.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    rmSync(stateDir, { recursive: true, force: true });
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    resetConfigCache();
    vi.restoreAllMocks();
  });

  function installEngine(tag: string): void {
    writeBackendVersion(getConfig().paths.localModelsDataDir, {
      tag,
      downloadedAt: "2026-12-04T00:00:00.000Z",
    });
  }

  it("leaves Qwen 4 out of the list on the engine we ship today", async () => {
    installEngine("b10298-2.1.0");
    expect(await modelsCommand(["list"])).toBe(0);
    expect(out.join("")).not.toContain("qwen-4-35b-a3b");
    expect(out.join("")).toContain("qwen-3.6-35b-a3b");
  });

  it("lists Qwen 4 once the engine is based on b12969 or newer", async () => {
    installEngine("b12977-3.0.0");
    expect(await modelsCommand(["list"])).toBe(0);
    expect(out.join("")).toContain("qwen-4-35b-a3b");
  });

  it("in external server mode lists Qwen 4 with what engine it needs instead of hiding it", async () => {
    writeUserConfigFileSync(getUserConfigPath(stateDir), {
      ...USER_CONFIG_DEFAULTS,
      localModels: { ...USER_CONFIG_DEFAULTS.localModels, mode: "external" },
    });
    resetConfigCache();
    expect(await modelsCommand(["list"])).toBe(0);
    const line = out.join("").split("\n").find((l) => l.startsWith("qwen-4-35b-a3b"));
    expect(line).toBeDefined();
    expect(line).toContain("(needs an engine based on llama.cpp b12969 or newer)");
  });

  it("refuses to download Qwen 4 on an engine too old to load it, before any request", async () => {
    installEngine("b10298-2.1.0");
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    expect(await modelsCommand(["pull", "qwen-4-35b-a3b"])).toBe(1);
    expect(err.join("")).toMatch(/needs an engine based on llama\.cpp b12969 or newer; the installed engine is b10298-2\.1\.0/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
