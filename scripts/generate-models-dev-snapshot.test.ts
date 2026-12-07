import { describe, expect, it } from "vitest";

import { renderSnapshot, toRow } from "./generate-models-dev-snapshot.js";

// A trimmed copy of the models.dev api.json shape (ATO-647).
const api = {
  moonshotai: {
    id: "moonshotai",
    models: {
      "kimi-k3.1-pro": {
        id: "kimi-k3.1-pro",
        modalities: { input: ["text", "image"], output: ["text"] },
        limit: { context: 1_048_576, output: 1_048_576 },
        cost: { input: 2, output: 10, cache_read: 0.2, cache_write: 2 },
        release_date: "2026-10-23",
      },
      "kimi-image": {
        modalities: { input: ["text"], output: ["image"] },
        limit: { context: 8000, output: 0 },
        cost: { input: 1, output: 1 },
      },
      "kimi-unlisted": { limit: { context: 32_000, output: 4000 }, cost: { input: 0, output: 0 } },
    },
  },
  "some-other-provider": {
    models: { x: { limit: { context: 1, output: 1 }, cost: { input: 1, output: 1 } } },
  },
};

describe("toRow", () => {
  it("keeps limits and prices only", () => {
    expect(toRow(api.moonshotai.models["kimi-k3.1-pro"])).toEqual({
      context: 1_048_576,
      output: 1_048_576,
      cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 },
    });
  });

  it("drops models that do not produce text or have no context limit", () => {
    expect(toRow(api.moonshotai.models["kimi-image"])).toBeUndefined();
    expect(toRow({ cost: { input: 1, output: 1 } })).toBeUndefined();
  });

  it("treats a zero price as unknown, not free", () => {
    expect(toRow(api.moonshotai.models["kimi-unlisted"])).toEqual({ context: 32_000, output: 4000 });
  });
});

describe("renderSnapshot", () => {
  const source = renderSnapshot(api, "2026-11-12");

  it("keeps only the services our presets reach", () => {
    expect(source).toContain('"moonshotai": {');
    expect(source).not.toContain("some-other-provider");
    expect(source).not.toContain("kimi-image");
  });

  it("writes one stable line per model", () => {
    expect(source).toContain(
      '    "kimi-k3.1-pro": {"context":1048576,"output":1048576,"cost":{"input":2,"output":10,"cacheRead":0.2,"cacheWrite":2}},',
    );
    expect(source).toContain('export const MODELS_DEV_SNAPSHOT_DATE = "2026-11-12";');
  });
});

describe("renderSnapshot keeps what models.dev stopped listing (ATO-4600)", () => {
  const previous = {
    moonshotai: {
      "kimi-k3.1-pro": { context: 1, cost: { input: 9, output: 9 } },
      "kimi-k2-old": { context: 32_768, output: 4096, cost: { input: 0.5, output: 1 } },
      "kimi-image": { context: 8000 },
    },
  };
  const source = renderSnapshot(api, "2026-12-07", previous);

  it("keeps an id only the old snapshot has, with its old values", () => {
    expect(source).toContain('    "kimi-k2-old": {"context":32768,"output":4096,"cost":{"input":0.5,"output":1}},');
  });

  it("lets models.dev win where both have the id", () => {
    expect(source).toContain('"kimi-k3.1-pro": {"context":1048576,');
    expect(source).not.toContain('"kimi-k3.1-pro": {"context":1,');
  });

  it("judges an id models.dev still lists on its new data alone", () => {
    expect(source).not.toContain("kimi-image");
  });

  it("drops nothing extra without a previous snapshot", () => {
    expect(renderSnapshot(api, "2026-12-07")).not.toContain("kimi-k2-old");
  });
});
