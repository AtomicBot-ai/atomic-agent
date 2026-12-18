import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentRuntime } from "./bootstrap.js";
import { resetConfigCache } from "../config/index.js";
import type { BrowserBackend } from "../tools/browser/browser-backend.js";

/**
 * ATO-3920 at the runtime level: `createAgentRuntime` hands the turn
 * service its `TurnPrimaryPins`, so a running turn holds the provider it
 * started on. A switch of the active provider inside the turn lands, but
 * the old instance is not closed under the turn; it closes once the turn
 * ends. The dependency is optional on the turn service, so this is the
 * test that fails when the bootstrap stops passing it.
 */
describe("createAgentRuntime: a running turn keeps its primary (ATO-3920)", () => {
  const LOCAL = "local-llama";
  const CLOUD = "cloud-b";
  let stateDir: string;
  let workingDir: string;
  const backend = {
    ensureReady: async () => {},
    shutdown: async () => {},
  } as unknown as BrowserBackend;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), "atomic-turn-primary-"));
    workingDir = mkdtempSync(join(tmpdir(), "atomic-turn-primary-cwd-"));
    mkdirSync(join(workingDir, ".atomic-agent", "skills"), { recursive: true });
    process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
    process.env.ATOMIC_AGENT_GRAMMARS_DIR = join(process.cwd(), "grammars");
    writeFileSync(
      join(stateDir, "config.json"),
      JSON.stringify({
        version: 52,
        llm: {
          activeTextProvider: LOCAL,
          activeEmbeddingProvider: LOCAL,
          toolTransport: "grammar",
          providers: [
            { id: LOCAL, kind: "llama-server", url: "http://127.0.0.1:8080" },
            {
              id: CLOUD,
              kind: "openai-compatible",
              baseUrl: "https://example.invalid",
              apiKey: "test-key",
              defaultChatModel: "model-b",
            },
          ],
        },
      }),
      "utf8",
    );
    resetConfigCache();
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(workingDir, { recursive: true, force: true });
    delete process.env.ATOMIC_AGENT_STATE_DIR;
    delete process.env.ATOMIC_AGENT_GRAMMARS_DIR;
    resetConfigCache();
  });

  it("does not close the turn's provider when the active one is switched mid-turn, and closes it after", async () => {
    let switched = false;
    let closedDuringTurn: boolean | null = null;
    let closeSpy: ReturnType<typeof vi.fn> | null = null;
    const runtime = await createAgentRuntime({
      workingDir,
      approvalLevel: 5,
      overrides: {
        browserBackend: backend,
        skipLlamaHealthCheck: true,
        llamaComplete: async () => {
          if (!switched) {
            switched = true;
            // The operator switches while the turn runs (HTTP route, `/model`).
            await runtime.providerRegistry.setActive(CLOUD);
            closedDuringTurn = (closeSpy?.mock.calls.length ?? 0) > 0;
          }
          return {
            content: JSON.stringify([{ tool: "reply", args: { text: "done" } }]),
            reasoningContent: "",
            stop: true,
            truncated: false,
            timing: { promptMs: 1, predictedMs: 1, promptTokens: 10, predictedTokens: 5 },
            cacheHitTokens: 0,
            slotId: 0,
            modelId: "mock",
          };
        },
      },
    });
    try {
      const local = runtime.providerRegistry.getProvider(LOCAL)!;
      const spy = vi.spyOn(local, "close");
      closeSpy = spy as unknown as ReturnType<typeof vi.fn>;

      const result = await runtime.runTurn(runtime.createSession(), "hi", { maxSteps: 3 });
      expect(result.reason).toBe("reply");
      expect(switched).toBe(true);
      expect(runtime.providerRegistry.activeTextProviderId).toBe(CLOUD);
      // Held by the running turn: the switch did not close it under the turn.
      expect(closedDuringTurn).toBe(false);
      // The turn let go of it when it ended.
      await Promise.resolve();
      expect(spy).toHaveBeenCalled();
    } finally {
      await runtime.shutdown();
    }
  });
});
