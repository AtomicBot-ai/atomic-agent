import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../../config/index.js";
import {
  resetSecretRefCache,
  type SecretSpawner,
} from "../../config/secret-ref-resolver.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import { resetResolvedSecretValues } from "../../sandbox/resolved-secret-values.js";

import { IntegrationsOrchestrator } from "./integrations-orchestrator.js";
import { readSavedSecretRef, savedSecretRefSource } from "./integrations-secret-ref.js";

/**
 * ATO-3131 / ATO-3135: a key saved on the Integrations tab as a reference
 * is read in the background and the panel says what it waits on. No real
 * `op` runs here: the spawner is a fake, and the orchestrator case uses a
 * `cmd://` reference with no helper configured, which fails without
 * spawning anything.
 */

const OP_REF = "op://Private/Exa/credential";

function makeBus() {
  const actions: Array<{ type: string } & Record<string, unknown>> = [];
  return {
    emit(action: unknown) {
      actions.push(action as { type: string } & Record<string, unknown>);
    },
    subscribe() {
      return () => {};
    },
    actions,
  };
}

let stateDir: string;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "integrations-secret-ref-"));
  process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
  delete process.env.EXA_API_KEY;
  resetConfigCache();
  resetSecretRefCache();
});

afterEach(() => {
  delete process.env.ATOMIC_AGENT_STATE_DIR;
  delete process.env.EXA_API_KEY;
  resetConfigCache();
  resetSecretRefCache();
  resetResolvedSecretValues();
  rmSync(stateDir, { recursive: true, force: true });
});

describe("savedSecretRefSource", () => {
  it("names the secret manager only for a reference saved into .env", () => {
    expect(savedSecretRefSource("exa", "apiKey", OP_REF)).toBe("1password");
    expect(savedSecretRefSource("exa", "apiKey", " bw://Exa/password ")).toBe("bitwarden");
    expect(savedSecretRefSource("exa", "apiKey", "plain-key")).toBeUndefined();
    expect(savedSecretRefSource("exa", "apiKey", null)).toBeUndefined();
    expect(savedSecretRefSource("exa", "nope", OP_REF)).toBeUndefined();
  });
});

describe("readSavedSecretRef", () => {
  it("does not block the event loop while op waits on Touch ID", async () => {
    let finishOp: () => void = () => undefined;
    const slowOp: SecretSpawner = () =>
      new Promise((resolve) => {
        finishOp = () => resolve({ stdout: "exa-real\n", stderr: "", exitCode: 0, failure: null });
      });
    const env: NodeJS.ProcessEnv = {};
    const reading = readSavedSecretRef(stateDir, { envVar: "EXA_API_KEY", value: OP_REF }, {
      env,
      spawn: slowOp,
    });
    // A timer still fires while the read is pending: the loop is free.
    const tick = await new Promise<string>((resolve) => setTimeout(() => resolve("tick"), 0));
    expect(tick).toBe("tick");
    expect(env.EXA_API_KEY).toBeUndefined();
    finishOp();
    expect(await reading).toBeNull();
    expect(env.EXA_API_KEY).toBe("exa-real");
  });

  it("returns the same plain sentence as /providers when the key cannot be read", async () => {
    const env: NodeJS.ProcessEnv = { EXA_API_KEY: "old" };
    const lockedOp: SecretSpawner = async () => ({
      stdout: "",
      stderr: "you are not currently signed in",
      exitCode: 1,
      failure: null,
    });
    const error = await readSavedSecretRef(stateDir, { envVar: "EXA_API_KEY", value: OP_REF }, {
      env,
      spawn: lockedOp,
    });
    expect(error?.split("\n")[0]).toBe(
      "Could not read this key from 1Password. Open 1Password and sign in (or check the op:// reference), then save again.",
    );
    expect(error).toMatch(/\nDetails: EXA_API_KEY: /);
    // Unset, never the reference.
    expect(env.EXA_API_KEY).toBeUndefined();
  });
});

describe("IntegrationsOrchestrator saving a reference", () => {
  it("says what it waits on, then reports an unreadable key instead of 'saved'", async () => {
    const bus = makeBus();
    const runtime = {
      telegramChannel: null,
      discordChannel: null,
      mcpManager: { listStatuses: () => [] },
      refreshMcp: vi.fn(async () => undefined),
    } as unknown as AgentRuntime;
    const hub = new IntegrationsOrchestrator(runtime, bus);

    await hub.saveField("exa", "apiKey", "cmd://exa");

    const started = bus.actions.find((a) => a.type === "integrations_action_started");
    expect(started?.waitingOn).toBe("command");
    const settled = bus.actions.filter((a) => a.type === "integrations_action_settled").at(-1);
    expect(settled?.message).toBeUndefined();
    expect(String(settled?.error)).toMatch(/^The command for this key did not give a key\./);
    expect(process.env.EXA_API_KEY).toBeUndefined();
    // The reference itself is saved, as before: the next start reads it again.
    expect(readFileSync(join(stateDir, ".env"), "utf8")).toContain("EXA_API_KEY=cmd://exa");
  });

  it("saves a plain key as before, with the short busy marker", async () => {
    const bus = makeBus();
    const runtime = {
      telegramChannel: null,
      discordChannel: null,
      mcpManager: { listStatuses: () => [] },
      refreshMcp: vi.fn(async () => undefined),
    } as unknown as AgentRuntime;
    const hub = new IntegrationsOrchestrator(runtime, bus);

    await hub.saveField("exa", "apiKey", "exa-plain-key");

    const started = bus.actions.find((a) => a.type === "integrations_action_started");
    expect(started?.waitingOn).toBeUndefined();
    expect(process.env.EXA_API_KEY).toBe("exa-plain-key");
  });
});
