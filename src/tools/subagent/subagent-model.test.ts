import { describe, expect, it } from "vitest";

import {
  CONNECT_MODEL_HINT,
  resolveSubagentModels,
  type ConnectedModel,
  type SubagentModelPick,
} from "./subagent-model.js";

const SESSION = { providerId: "openrouter", model: "x-ai/grok-4-6" };

const CONNECTED: ConnectedModel[] = [
  { providerId: "openrouter", model: "x-ai/grok-4-6", models: ["anthropic/claude-opus-5.5"], local: false },
  { providerId: "anthropic", model: "claude-opus-5.5", models: ["claude-haiku-5"], local: false },
  { providerId: "local-llama", model: "qwen-3.5-4b", local: true },
];

function picks(entries: Array<[string, SubagentModelPick]>): Map<string, SubagentModelPick> {
  return new Map(entries);
}

describe("resolveSubagentModels (ATO-4179)", () => {
  it("leaves a call with no picks to the usual resolution", () => {
    const out = resolveSubagentModels(new Map(), SESSION, CONNECTED);
    expect(out).toEqual({ ok: true, legs: new Map() });
  });

  it("puts a task on a connected provider named by id, with its chat model", () => {
    const out = resolveSubagentModels(picks([["a", { model: "anthropic" }]]), SESSION, CONNECTED);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.legs.get("a")).toEqual({
      providerId: "anthropic",
      model: "claude-opus-5.5",
      isWorkerLeg: false,
    });
  });

  it("finds a model by its name on the entry that serves it", () => {
    const out = resolveSubagentModels(picks([["a", { model: "claude-opus-5.5" }]]), SESSION, CONNECTED);
    expect(out.ok && out.legs.get("a")).toMatchObject({ providerId: "anthropic", model: "claude-opus-5.5" });
  });

  it("prefers the caller's own provider for a model it also serves, asking for that model", () => {
    const out = resolveSubagentModels(
      picks([["a", { model: "anthropic/claude-opus-5.5" }]]),
      SESSION,
      CONNECTED,
    );
    expect(out.ok && out.legs.get("a")).toEqual({
      providerId: "openrouter",
      model: "anthropic/claude-opus-5.5",
      turnModel: "anthropic/claude-opus-5.5",
      isWorkerLeg: false,
    });
  });

  it("asks a named provider for the named model", () => {
    const out = resolveSubagentModels(
      picks([["a", { provider: "anthropic", model: "claude-haiku-5" }]]),
      SESSION,
      CONNECTED,
    );
    expect(out.ok && out.legs.get("a")).toEqual({
      providerId: "anthropic",
      model: "claude-haiku-5",
      turnModel: "claude-haiku-5",
      isWorkerLeg: false,
    });
  });

  it("refuses a model the named provider is not configured with, listing the allowed ones", () => {
    const out = resolveSubagentModels(
      picks([["t", { provider: "openrouter", model: "nope-9" }]]),
      SESSION,
      CONNECTED,
    );
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason).toBe("unknown-model");
    expect(out.error).toContain(`model "nope-9" is not one of provider "openrouter"'s configured models`);
    expect(out.error).toContain("`x-ai/grok-4-6`, `anthropic/claude-opus-5.5`");
  });

  it("in Local mode refuses a pick that would run in the cloud, and keeps local picks", () => {
    const local = { providerId: "local-llama", model: "qwen-3.5-4b" };
    const out = resolveSubagentModels(picks([["a", { model: "claude-opus-5.5" }]]), local, CONNECTED, {
      localOnly: true,
    });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason).toBe("local-mode");
    expect(out.error).toContain(
      "Local mode keeps work on this computer; switch to Cloud or Fusion to use claude-opus-5.5",
    );
    const own = resolveSubagentModels(picks([["a", { model: "qwen-3.5-4b" }]]), local, CONNECTED, {
      localOnly: true,
    });
    expect(own.ok).toBe(true);
  });

  it("reads the caller's own model as the usual leg", () => {
    const out = resolveSubagentModels(picks([["a", { model: "x-ai/grok-4-6" }]]), SESSION, CONNECTED);
    expect(out.ok && out.legs.get("a")).toMatchObject({ providerId: "openrouter", isWorkerLeg: true });
  });

  it("refuses a model nothing connected answers to, listing what is connected and where to connect", () => {
    const out = resolveSubagentModels(
      picks([
        ["a", { model: "gemini-4-pro" }],
        ["b", { provider: "groq" }],
      ]),
      SESSION,
      CONNECTED,
    );
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toContain('task "a": model "gemini-4-pro" is not connected');
    expect(out.error).toContain('task "b": provider "groq" is not connected');
    expect(out.error).toContain("`claude-opus-5.5` (anthropic)");
    expect(out.error).toContain(CONNECT_MODEL_HINT);
  });

  it("refuses a model two providers serve without a provider to pick one", () => {
    const connected: ConnectedModel[] = [
      ...CONNECTED,
      { providerId: "vertex", model: "claude-opus-5.5", local: false },
    ];
    const out = resolveSubagentModels(picks([["a", { model: "claude-opus-5.5" }]]), SESSION, connected);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toContain("name one as `provider`");
  });

  it("keeps a second local model off a local caller unless the machine holds two", () => {
    const local = { providerId: "local-llama", model: "qwen-3.5-4b" };
    const connected: ConnectedModel[] = [
      ...CONNECTED,
      { providerId: "local-big", model: "gemma-4-31b", local: true },
    ];
    const guarded = resolveSubagentModels(picks([["a", { model: "local-big" }]]), local, connected);
    expect(guarded.ok && guarded.legs.get("a")).toMatchObject({
      providerId: "local-llama",
      isWorkerLeg: true,
    });
    if (guarded.ok) expect(guarded.legs.get("a")!.note).toContain("second local model");
    const allowed = resolveSubagentModels(picks([["a", { model: "local-big" }]]), local, connected, {
      mixLocalModels: true,
    });
    expect(allowed.ok && allowed.legs.get("a")).toMatchObject({ providerId: "local-big", isWorkerLeg: false });
  });
});
