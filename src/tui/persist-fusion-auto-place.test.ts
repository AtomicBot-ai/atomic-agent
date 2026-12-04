import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resetConfigCache } from "../config/config-cache.js";
import { getUserConfigPath, writeUserConfigFileSync } from "../config/config-file.js";
import { USER_CONFIG_DEFAULTS } from "../config/config-schema.js";
import { setFusionAutoPlaceInConfig } from "./persist-fusion-auto-place.js";
import { RunModePersistError } from "./persist-run-mode.js";

describe("setFusionAutoPlaceInConfig (ATO-2817)", () => {
  let stateDir: string;
  const fusionOf = () =>
    (JSON.parse(readFileSync(getUserConfigPath(stateDir), "utf8")) as {
      llm: { runMode?: { mode?: string; fusion?: Record<string, unknown> } };
    }).llm.runMode;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "atomic-auto-place-persist-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    resetConfigCache();
    writeUserConfigFileSync(getUserConfigPath(stateDir), {
      ...USER_CONFIG_DEFAULTS,
      llm: {
        activeTextProvider: "openrouter",
        activeEmbeddingProvider: "local-llama",
        toolTransport: "auto",
        providers: [
          { id: "local-llama", kind: "llama-server", url: "http://127.0.0.1:19091" },
          { id: "openrouter", kind: "openrouter", defaultChatModel: "gpt" },
        ],
        runMode: { mode: "fusion", fusion: { workers: 2 } },
      },
    });
    resetConfigCache();
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    resetConfigCache();
  });

  it("on writes autoPlace: true and keeps the mode and the other Fusion settings", () => {
    setFusionAutoPlaceInConfig(true);
    expect(fusionOf()).toEqual({ mode: "fusion", fusion: { workers: 2, autoPlace: true } });
  });

  it("on with a provider also writes the target", () => {
    setFusionAutoPlaceInConfig(true, "openrouter");
    expect(fusionOf()?.fusion).toMatchObject({ autoPlace: true, autoPlaceProvider: "openrouter" });
  });

  it("off removes the key and keeps the target for next time", () => {
    setFusionAutoPlaceInConfig(true, "openrouter");
    setFusionAutoPlaceInConfig(false);
    expect(fusionOf()?.fusion).toEqual({ workers: 2, autoPlaceProvider: "openrouter" });
  });

  it("refuses a provider that is not configured and writes nothing", () => {
    expect(() => setFusionAutoPlaceInConfig(true, "nope")).toThrow(RunModePersistError);
    expect(fusionOf()?.fusion).toEqual({ workers: 2 });
  });
});
