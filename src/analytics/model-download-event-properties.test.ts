import { describe, expect, it } from "vitest";
import { modelDownloadEventProperties } from "./model-download-event-properties.js";
import { terminalProductEventProperties } from "./terminal-product-events.js";

const started = {
  name: "model_download_started" as const,
  modelId: "qwen-3.5-4b",
  source: "curated" as const,
  sizeGb: 2.74,
  hasProjector: true,
  trigger: "settings" as const,
  projectorOnly: false,
};

describe("model_download_* properties (ATO-4754)", () => {
  it("sends the desktop's started properties, size to one decimal", () => {
    expect(modelDownloadEventProperties(started)).toEqual({
      model_id: "qwen-3.5-4b",
      source: "curated",
      size_gb: 2.7,
      has_projector: true,
      trigger: "settings",
      projector_only: false,
    });
  });

  it("adds result, ms, percent_reached and projector_skipped on the finish", () => {
    expect(
      modelDownloadEventProperties({
        ...started,
        name: "model_download_finished",
        result: "failed",
        ms: 1234.6,
        percentReached: 41.4,
        projectorSkipped: false,
      }),
    ).toEqual({
      model_id: "qwen-3.5-4b",
      source: "curated",
      size_gb: 2.7,
      has_projector: true,
      trigger: "settings",
      projector_only: false,
      result: "failed",
      ms: 1235,
      percent_reached: 41,
      projector_skipped: false,
    });
  });

  it("reports 100% on an ok finish and caps a stray percentage", () => {
    const finish = { ...started, name: "model_download_finished" as const, ms: 10, projectorSkipped: true };
    expect(modelDownloadEventProperties({ ...finish, result: "ok", percentReached: 3 })?.percent_reached).toBe(100);
    expect(modelDownloadEventProperties({ ...finish, result: "cancelled", percentReached: 250 })?.percent_reached).toBe(100);
    expect(modelDownloadEventProperties({ ...finish, result: "cancelled", percentReached: Number.NaN })?.percent_reached).toBe(0);
  });

  it("keeps the stand-ins and refuses a user-added id or a path", () => {
    expect(modelDownloadEventProperties({ ...started, modelId: "hf_custom", source: "hf" })?.model_id).toBe("hf_custom");
    expect(modelDownloadEventProperties({ ...started, modelId: "custom" })?.model_id).toBe("custom");
    expect(modelDownloadEventProperties({ ...started, modelId: "custom-unsloth-qwen" })).toBeNull();
    expect(modelDownloadEventProperties({ ...started, modelId: "/Users/me/model.gguf" })).toBeNull();
    expect(modelDownloadEventProperties({ ...started, modelId: "Org/Repo" })).toBeNull();
  });

  it("drops an event whose trigger, source or result is outside its list", () => {
    expect(modelDownloadEventProperties({ ...started, trigger: "menu" as never })).toBeNull();
    expect(modelDownloadEventProperties({ ...started, source: "disk" as never })).toBeNull();
    expect(
      modelDownloadEventProperties({
        ...started,
        name: "model_download_finished",
        result: "paused" as never,
        ms: 1,
        percentReached: 1,
        projectorSkipped: false,
      }),
    ).toBeNull();
  });

  it("leaves ms out of a finish that does not know it (an adopted download)", () => {
    const props = modelDownloadEventProperties({
      ...started,
      name: "model_download_finished",
      result: "ok",
      percentReached: 100,
      projectorSkipped: false,
    });
    expect(props).not.toBeNull();
    expect(props).not.toHaveProperty("ms");
  });

  it("leaves size_gb out when it is not a real size", () => {
    expect(modelDownloadEventProperties({ ...started, sizeGb: undefined })).not.toHaveProperty("size_gb");
    expect(modelDownloadEventProperties({ ...started, sizeGb: -1 })).not.toHaveProperty("size_gb");
  });

  it("goes through the terminal product event path", () => {
    expect(terminalProductEventProperties(started)).toEqual(modelDownloadEventProperties(started));
  });
});
