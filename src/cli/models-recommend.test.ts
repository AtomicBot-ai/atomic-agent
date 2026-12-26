import { describe, expect, it } from "vitest";

import { decideModelUpgrade, recommendModelTiers } from "../local-llm/catalog/model-upgrade.js";
import { describeRecommendation, recommendJson, type RecommendSnapshot } from "./models-recommend.js";

function snapshot(activeModelId: string | null): RecommendSnapshot {
  const machine = { ramGb: 32, gpuBudgetGb: 24, freeDiskGb: 120, cpuOnly: false };
  return {
    machine,
    tiers: recommendModelTiers(machine),
    decision: decideModelUpgrade({
      machine,
      activeModelId,
      downloadedIds: ["qwen-3.5-2b"],
      managed: true,
      cloudActive: false,
    }),
    activeModelId,
  };
}

describe("models recommend --json", () => {
  it("keeps the shape the desktop reads", () => {
    const json = recommendJson(snapshot("qwen-3.5-2b"));
    expect(json).toMatchObject({
      version: 1,
      machine: { ramGb: 32, gpuBudgetGb: 24, freeDiskGb: 120, cpuOnly: false },
      activeModelId: "qwen-3.5-2b",
      upgrade: { action: "download", why: null, model: { id: "gemma-4-26b-a4b" } },
    });
    const tiers = json.tiers as Record<string, { id: string; downloadGb: number } | null>;
    expect(Object.keys(tiers)).toEqual(["fast", "balanced", "quality"]);
    expect(tiers.quality?.downloadGb).toBeGreaterThan(14);
    // ATO-1410, additive: the name and both memory figures the desktop shows.
    expect(json.tiers).toMatchObject({
      quality: { displayName: "Gemma 4 26B-A4B", minRamGb: 16, recommendedRamGb: 20 },
    });
  });

  it("says why there is nothing to do", () => {
    expect(recommendJson(snapshot("gemma-4-26b-a4b")).upgrade).toEqual({
      action: "none",
      why: "already_best",
      model: null,
    });
  });
});

describe("models recommend (text)", () => {
  it("names the machine, the three tiers and the next step", () => {
    const text = describeRecommendation(snapshot("qwen-3.5-2b"));
    expect(text).toContain("32 GB RAM");
    expect(text).toMatch(/fast\s+\S+/);
    // ATO-1410: the name and the need the desktop prints; the id stays for `models use`.
    expect(text).toMatch(/quality\s+Gemma 4 26B-A4B\s/);
    expect(text).toContain("needs 20 GB");
    expect(text).toContain("(gemma-4-26b-a4b)");
    expect(text).toContain("models upgrade");
  });
});

describe("models recommend with experts in RAM (ATO-2455)", () => {
  const machine = {
    ramGb: 32,
    gpuBudgetGb: 8,
    freeDiskGb: 500,
    cpuOnly: false,
    bandwidth: { gpuGbPerSec: 272, ramGbPerSec: 50, unified: false },
  };
  const snap: RecommendSnapshot = {
    machine,
    tiers: recommendModelTiers(machine, { expertsInRam: true }),
    decision: decideModelUpgrade({
      machine,
      activeModelId: null,
      downloadedIds: [],
      managed: true,
      cloudActive: false,
    }),
    activeModelId: null,
  };

  it("marks the tier that runs with experts in RAM and gives its speed estimate", () => {
    const tiers = recommendJson(snap).tiers as Record<
      string,
      { id: string; fitLabel: string; expertsInRam: boolean; speed: string | null } | null
    >;
    expect(tiers.quality).toMatchObject({
      id: "qwen-3.6-35b-a3b",
      fitLabel: "Fits, experts in RAM",
      expertsInRam: true,
    });
    expect(tiers.quality?.speed).toMatch(/tok\/s, estimate$/);
    expect(tiers.fast?.expertsInRam).toBe(false);
  });

  it("says so on the text row", () => {
    expect(describeRecommendation(snap)).toMatch(
      /quality\s+.*qwen-3\.6-35b-a3b.*\(experts partly in RAM, ~\d+ tok\/s, estimate\)/,
    );
  });
});

describe("models recommend --json lists the models that fit with experts in RAM (ATO-2455)", () => {
  const pc = {
    ramGb: 32,
    gpuBudgetGb: 8,
    freeDiskGb: 500,
    cpuOnly: false,
    bandwidth: { gpuGbPerSec: 272, ramGbPerSec: 50, unified: false },
  };
  const snapFor = (machine: typeof pc & { cpuMoe?: "off" }): RecommendSnapshot => ({
    machine,
    tiers: recommendModelTiers(machine, { expertsInRam: true }),
    decision: decideModelUpgrade({ machine, activeModelId: null, downloadedIds: [], managed: true, cloudActive: false }),
    activeModelId: null,
  });

  it("names the GPU as dedicated and lists the MoE rows, never a dense one", () => {
    const json = recommendJson(snapFor(pc));
    expect(json.machine).toMatchObject({ dedicatedGpu: true, cpuMoe: "auto" });
    const ids = (json.expertsInRam as { id: string }[]).map((e) => e.id);
    expect(ids).toContain("qwen-3.6-35b-a3b");
    expect(ids).not.toContain("qwen-3.6-27b");
    expect(ids).not.toContain("qwen-3.5-4b");
  });

  it("is empty with cpuMoe off and on a machine without a dedicated GPU", () => {
    expect(recommendJson(snapFor({ ...pc, cpuMoe: "off" })).expertsInRam).toEqual([]);
    const json = recommendJson(snapshot("qwen-3.5-2b"));
    expect(json.expertsInRam).toEqual([]);
    expect(json.machine).toMatchObject({ dedicatedGpu: false });
  });

  it("lists an MoE model past a Mac's GPU share that RAM holds, the GPU still not dedicated", () => {
    const mac = {
      ramGb: 68,
      gpuBudgetGb: 51.5,
      freeDiskGb: 500,
      cpuOnly: false,
      bandwidth: { gpuGbPerSec: 400, ramGbPerSec: 400, unified: true },
    };
    const json = recommendJson(snapFor(mac));
    expect(json.machine).toMatchObject({ dedicatedGpu: false });
    const next = (json.expertsInRam as { id: string; fitLabel: string; speed: string | null }[]).find(
      (e) => e.id === "qwen-3-next-80b-a3b",
    );
    expect(next).toMatchObject({ fitLabel: "Fits, experts in RAM" });
    expect(next!.speed).toMatch(/tok\/s, estimate$/);
  });
});
