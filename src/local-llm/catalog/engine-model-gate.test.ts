import { describe, expect, it } from "vitest";

import {
  engineRequirementNote,
  engineRunsModel,
  engineTooOldMessage,
  engineUpstreamBuild,
  isOfferedOnEngine,
} from "./engine-model-gate.js";
import { getLocalModelDef, LOCAL_MODELS_CATALOG } from "./models-catalog.js";

describe("engineUpstreamBuild (ATO-4069)", () => {
  it("reads the upstream build from a TurboQuant release tag", () => {
    expect(engineUpstreamBuild("b10298-2.1.0")).toBe(10298);
    expect(engineUpstreamBuild("b12969")).toBe(12969);
  });

  it("reads it from the tail of the Atomic Core engine record", () => {
    expect(engineUpstreamBuild("Atomic Core 0.4.0 · b12977-3.0.0")).toBe(12977);
  });

  it("knows no build for a tag that carries none, or no engine", () => {
    for (const tag of ["dev-latest", "turboquant-6df272c", "turboquant-win", "", null, undefined]) {
      expect(engineUpstreamBuild(tag), String(tag)).toBeUndefined();
    }
  });
});

describe("engineRunsModel / isOfferedOnEngine (ATO-4069)", () => {
  const qwen4 = getLocalModelDef("qwen-4-35b-a3b");

  it("holds Qwen 4 back on the engine we ship today and offers it from b12969", () => {
    expect(qwen4.minEngineBuild).toBe(12969);
    expect(engineRunsModel(qwen4, "b10298-2.1.0")).toBe(false);
    expect(engineRunsModel(qwen4, "b12968-2.2.0")).toBe(false);
    expect(engineRunsModel(qwen4, "b12969-2.2.0")).toBe(true);
    expect(engineRunsModel(qwen4, "Atomic Core 0.5.0 · b12977-3.0.0")).toBe(true);
  });

  it("treats an unknown engine as too old rather than guessing", () => {
    expect(engineRunsModel(qwen4, null)).toBe(false);
    expect(engineRunsModel(qwen4, "dev-latest")).toBe(false);
  });

  it("leaves every ungated catalog entry offered on any engine", () => {
    for (const def of LOCAL_MODELS_CATALOG) {
      if (def.minEngineBuild !== undefined) continue;
      expect(engineRunsModel(def, null), def.id).toBe(true);
    }
  });

  it("keeps a model that is already on disk listed on an old engine", () => {
    expect(isOfferedOnEngine(qwen4, "b10298-2.1.0", false)).toBe(false);
    expect(isOfferedOnEngine(qwen4, "b10298-2.1.0", true)).toBe(true);
  });

  it("names the build it needs and the engine it found", () => {
    const text = engineTooOldMessage(qwen4, "b10298-2.1.0");
    expect(text).toContain("b12969");
    expect(text).toContain("b10298-2.1.0");
    expect(engineTooOldMessage(qwen4, null)).toContain("no engine is installed yet");
  });
});

describe("engineRequirementNote (review round 1)", () => {
  it("names the build a gated model needs, and nothing for an ungated one", () => {
    expect(engineRequirementNote({ minEngineBuild: 12969 })).toBe(
      "needs an engine based on llama.cpp b12969 or newer",
    );
    expect(engineRequirementNote({})).toBeUndefined();
  });
});
