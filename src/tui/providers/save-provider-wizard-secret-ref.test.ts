import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { resetConfigCache } from "../../config/index.js";
import { resetSecretRefCache, type SecretSpawner } from "../../config/secret-ref-resolver.js";
import { EMPTY_SECRET_SOURCES, SECRET_KEY_ENV } from "../../config/secret-refs.js";
import { createProvidersWizardState } from "./providers-wizard-state.js";
import { networkComputerKeyEnvVar, saveProviderWizardToConfig } from "./save-provider-wizard.js";
import { verifyWizardBeforeSave } from "./verify-wizard-before-save.js";

describe("key gate and save agree on a reference's variable", () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "provider-wizard-ref-"));
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    delete process.env.OPENAI_COMPAT_API_KEY;
    resetConfigCache();
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    delete process.env.OPENAI_COMPAT_API_KEY;
    resetConfigCache();
  });

  function lanWizard(apiKey: string) {
    return {
      ...createProvidersWizardState("add"),
      kind: "openai-compatible" as const,
      phase: "chat_model_line" as const,
      apiKeyBuffer: apiKey,
      baseUrlLine: "http://192.168.1.20:8080",
      chatModelLine: "qwen3.6-27b",
    };
  }

  // G3-2172-1: a bare `cmd://` asks the helper for the variable's own name.
  // The key gate reads it before the save, so it must ask under the name the
  // save writes; under the shared compat name this session would hold a
  // different key than the next start reads.
  it("reads a bare cmd:// for another computer under the variable the save writes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    resetSecretRefCache();
    onTestFinished(() => {
      vi.unstubAllGlobals();
      resetSecretRefCache();
    });
    const helper: SecretSpawner = async (_argv, options) => ({
      stdout: `key-for-${options.env[SECRET_KEY_ENV] ?? "nothing"}\n`,
      stderr: "",
      exitCode: 0,
      failure: null,
    });
    const wizard = lanWizard("cmd://");

    const gate = await verifyWizardBeforeSave(wizard, {
      secretRefs: { sources: { ...EMPTY_SECRET_SOURCES, command: ["helper"] }, spawn: helper },
    });
    if (!gate.proceed) throw new Error(gate.error);
    const built = saveProviderWizardToConfig(
      wizard,
      gate.resolvedKey === undefined ? {} : { resolvedKey: gate.resolvedKey },
    );
    const envVar = networkComputerKeyEnvVar(built.entry.id);
    onTestFinished(() => {
      delete process.env[envVar];
    });

    expect(built.entry.apiKeyEnvVar).toBe(envVar);
    expect(gate.resolvedKey).toBe(`key-for-${envVar}`);
    expect(process.env[envVar]).toBe(`key-for-${envVar}`);
  });
});
