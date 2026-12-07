import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLocalModelDef, type LocalModelDef } from "../catalog/models-catalog.js";
import { downloadModel, isModelDownloaded } from "./model-installer.js";
import { modelPartTargets, wholeModelProgress } from "./model-parts.js";

/** A two-part model small enough to fetch from a fake server. */
const SPLIT: LocalModelDef = {
  ...getLocalModelDef("qwen-4-35b-a3b"),
  fileSizeGb: 3e-6,
};

describe("modelPartTargets (ATO-4069)", () => {
  it("lists the other parts first and the first part last, all in the model's folder", () => {
    const targets = modelPartTargets("/data", SPLIT);
    expect(targets.map((t) => t.dest)).toEqual([
      join("/data", "models", SPLIT.id, "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf"),
      join("/data", "models", SPLIT.id, SPLIT.filename),
    ]);
    expect(targets.at(-1)?.url).toBe(SPLIT.huggingFaceUrl);
  });

  it("is just the file for a one-part model", () => {
    const one = getLocalModelDef("qwen-3.5-4b");
    expect(modelPartTargets("/data", one)).toEqual([
      { url: one.huggingFaceUrl, dest: join("/data", "models", one.id, one.filename) },
    ]);
  });
});

describe("wholeModelProgress (ATO-4069)", () => {
  it("counts the parts already on disk and the whole model's size", () => {
    const seen: Array<[number, number, number]> = [];
    const fn = wholeModelProgress((p, t, a) => seen.push([p, t, a]), 600, 1000);
    fn?.(50, 200, 400);
    expect(seen).toEqual([[80, 800, 1000]]);
  });

  it("passes no callback when the caller gave none", () => {
    expect(wholeModelProgress(undefined, 0, 1000)).toBeUndefined();
  });
});

describe("downloadModel on a split GGUF (ATO-4069)", () => {
  let dir: string;
  let prevFetch: typeof fetch;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "local_model-parts-"));
    prevFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = prevFetch;
    rmSync(dir, { recursive: true, force: true });
  });

  it("fetches every part, the first part last, and only then reads as downloaded", async () => {
    const order: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith(".gguf")) return new Response("not found", { status: 404 });
      order.push(url.slice(url.lastIndexOf("/") + 1));
      const body = Buffer.alloc(1000, order.length);
      return new Response(body, { status: 200, headers: { "content-length": "1000" } });
    }) as typeof fetch;

    await downloadModel(dir, SPLIT);

    expect(order).toEqual([
      "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf",
      SPLIT.filename,
    ]);
    for (const target of modelPartTargets(dir, SPLIT)) {
      expect(existsSync(target.dest), target.dest).toBe(true);
      expect(readFileSync(target.dest).length).toBe(1000);
    }
    expect(isModelDownloaded(dir, SPLIT)).toBe(true);
  });

  it("does not read as downloaded while the first part is missing", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith(SPLIT.filename)) return new Response("gone", { status: 404 });
      if (!url.endsWith(".gguf")) return new Response("not found", { status: 404 });
      return new Response(Buffer.alloc(1000, 1), { status: 200, headers: { "content-length": "1000" } });
    }) as typeof fetch;

    await expect(downloadModel(dir, SPLIT)).rejects.toThrow();
    expect(existsSync(modelPartTargets(dir, SPLIT)[0]!.dest)).toBe(true);
    expect(isModelDownloaded(dir, SPLIT)).toBe(false);
  });
});
