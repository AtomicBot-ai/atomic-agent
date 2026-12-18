import { describe, expect, it, vi } from "vitest";
import type { TerminalProductEvent } from "../../analytics/index.js";
import { getLocalModelDef, type LocalModelDef } from "../../local-llm/index.js";
import { beginModelDownloadReport, describeDownloadModel } from "./model-download-report.js";

function clock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => void (t += ms) };
}

describe("model download report (ATO-4754)", () => {
  const def = getLocalModelDef("qwen-3.5-4b");

  it("names a curated model by its catalogue id", () => {
    expect(describeDownloadModel(def, "onboarding", false)).toMatchObject({
      modelId: "qwen-3.5-4b",
      source: "curated",
      trigger: "onboarding",
      projectorOnly: false,
    });
  });

  it("never names a user-added model", () => {
    const hf = { ...def, id: "custom-org-repo-q4", family: "custom" } as LocalModelDef;
    const disk = { ...hf, localPath: "/Users/me/models/x.gguf" } as LocalModelDef;
    expect(describeDownloadModel(hf, "settings", false)).toMatchObject({ modelId: "hf_custom", source: "hf" });
    expect(describeDownloadModel(disk, "settings", false)).toMatchObject({ modelId: "custom", source: "hf" });
  });

  it("sends started at once and an ok finish with the time it took", () => {
    const sent: TerminalProductEvent[] = [];
    const c = clock();
    const report = beginModelDownloadReport(def, { trigger: "settings", projectorOnly: false, send: (e) => sent.push(e), now: c.now });
    expect(sent.map((e) => e.name)).toEqual(["model_download_started"]);
    c.advance(5_000);
    report.finish("ok", { percent: 100, mmprojError: null });
    expect(sent[1]).toMatchObject({
      name: "model_download_finished",
      modelId: "qwen-3.5-4b",
      result: "ok",
      ms: 5_000,
      percentReached: 100,
      projectorSkipped: false,
    });
  });

  it("reports how far a cancelled download got", () => {
    const sent: TerminalProductEvent[] = [];
    const report = beginModelDownloadReport(def, { trigger: "settings", projectorOnly: false, send: (e) => sent.push(e) });
    report.finish("cancelled", { percent: 37, mmprojError: null });
    expect(sent[1]).toMatchObject({ result: "cancelled", percentReached: 37, projectorSkipped: false });
  });

  it("reports a failure, with 0% when no record is left", () => {
    const sent: TerminalProductEvent[] = [];
    const report = beginModelDownloadReport(def, { trigger: "first_run", projectorOnly: false, send: (e) => sent.push(e) });
    report.finish("failed", null);
    expect(sent[1]).toMatchObject({ result: "failed", percentReached: 0, trigger: "first_run" });
  });

  it("marks a skipped projector on an ok finish", () => {
    const sent: TerminalProductEvent[] = [];
    const report = beginModelDownloadReport(def, { trigger: "settings", projectorOnly: false, send: (e) => sent.push(e) });
    report.finish("ok", { percent: 100, mmprojError: "HTTP 404" });
    expect(sent[1]).toMatchObject({ projectorSkipped: true });
  });

  it("finishes once", () => {
    const send = vi.fn();
    const report = beginModelDownloadReport(def, { trigger: "settings", projectorOnly: false, send });
    report.finish("ok");
    report.finish("failed");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never lets a throwing sender break the download", () => {
    const report = beginModelDownloadReport(def, {
      trigger: "settings",
      projectorOnly: false,
      send: () => {
        throw new Error("analytics down");
      },
    });
    expect(() => report.finish("ok")).not.toThrow();
  });
});
