import { describe, expect, it, vi } from "vitest";

import type { AnalyticsClient } from "./analytics-client.js";
import {
  ANALYTICS_EVENTS,
  captureAppInstalled,
  captureMessageSent,
  captureModelConfigured,
  captureOnboardingStep,
  captureUiAction,
  captureUpdateChecked,
} from "./analytics-events.js";
import type { AnalyticsStateStore } from "./analytics-state-store.js";

function fakeClient(delivered = true) {
  return {
    capture: vi.fn(),
    captureConfirmed: vi.fn(async () => delivered),
  } as unknown as AnalyticsClient & {
    capture: ReturnType<typeof vi.fn>;
    captureConfirmed: ReturnType<typeof vi.fn>;
  };
}

function fakeStore(overrides: Partial<Record<string, boolean>> = {}) {
  const state = {
    appInstalled: overrides.appInstalled ?? false,
    firstMessage: overrides.firstMessage ?? false,
    modelConfigured: overrides.modelConfigured ?? false,
  };
  return {
    isAppInstalledSent: () => state.appInstalled,
    isFirstMessageSent: () => state.firstMessage,
    isModelConfiguredSent: () => state.modelConfigured,
    markAppInstalledSent: vi.fn(() => {
      state.appInstalled = true;
    }),
    markFirstMessageSent: vi.fn(() => {
      state.firstMessage = true;
    }),
    markModelConfiguredSent: vi.fn(() => {
      state.modelConfigured = true;
    }),
  } as unknown as AnalyticsStateStore & {
    markAppInstalledSent: ReturnType<typeof vi.fn>;
    markFirstMessageSent: ReturnType<typeof vi.fn>;
    markModelConfiguredSent: ReturnType<typeof vi.fn>;
  };
}

describe("captureAppInstalled", () => {
  it("sends with confirmation and marks the flag once delivered", async () => {
    const client = fakeClient();
    const store = fakeStore();
    await captureAppInstalled(client, store);
    expect(client.captureConfirmed).toHaveBeenCalledWith(
      ANALYTICS_EVENTS.appInstalled,
      {},
    );
    expect(store.markAppInstalledSent).toHaveBeenCalledTimes(1);
  });

  // ATO-717: a first launch without network must not burn the event.
  it("leaves the flag unset when delivery fails, so the next launch retries", async () => {
    const store = fakeStore();
    await captureAppInstalled(fakeClient(false), store);
    expect(store.markAppInstalledSent).not.toHaveBeenCalled();

    const online = fakeClient(true);
    await captureAppInstalled(online, store);
    expect(online.captureConfirmed).toHaveBeenCalledTimes(1);
    expect(store.markAppInstalledSent).toHaveBeenCalledTimes(1);
  });

  it("does not mark the flag before delivery is confirmed", async () => {
    let confirm!: (ok: boolean) => void;
    const client = fakeClient();
    client.captureConfirmed.mockImplementation(
      () => new Promise<boolean>((resolve) => { confirm = resolve; }),
    );
    const store = fakeStore();
    const pending = captureAppInstalled(client, store);
    expect(store.markAppInstalledSent).not.toHaveBeenCalled();
    confirm(true);
    await pending;
    expect(store.markAppInstalledSent).toHaveBeenCalledTimes(1);
  });

  it("no-ops when already sent", async () => {
    const client = fakeClient();
    const store = fakeStore({ appInstalled: true });
    await captureAppInstalled(client, store);
    expect(client.captureConfirmed).not.toHaveBeenCalled();
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("no-ops when analytics is disabled (null client)", async () => {
    const store = fakeStore();
    await expect(captureAppInstalled(null, store)).resolves.toBeUndefined();
    expect(store.markAppInstalledSent).not.toHaveBeenCalled();
  });
});

describe("captureMessageSent", () => {
  const ctx = { provider: "openrouter", model: "gpt" };

  it("fires first_message_sent once, message_sent every time", () => {
    const client = fakeClient();
    const store = fakeStore();

    captureMessageSent(client, store, ctx);
    captureMessageSent(client, store, ctx);

    const events = client.capture.mock.calls.map((c) => c[0]);
    expect(events).toEqual([
      ANALYTICS_EVENTS.firstMessageSent,
      ANALYTICS_EVENTS.messageSent,
      ANALYTICS_EVENTS.messageSent,
    ]);
    expect(store.markFirstMessageSent).toHaveBeenCalledTimes(1);
  });

  it("attaches only provider + model when no shape metrics given", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, ctx);
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
    });
  });

  it("attaches latency_ms / step_count / outcome to message_sent when provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      latencyMs: 1234,
      stepCount: 5,
      outcome: "reply",
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      latency_ms: 1234,
      step_count: 5,
      outcome: "reply",
    });
  });

  it("attaches cancel_phase / cancel_by to message_sent when given (ATO-4565)", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      outcome: "cancelled",
      cancelPhase: "waiting_first",
      cancelBy: "window_closed",
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      outcome: "cancelled",
      cancel_phase: "waiting_first",
      cancel_by: "window_closed",
    });
  });

  it.each(["transport", "grammar", "model", "tool", "cancelled"])(
    "attaches error_category %s to a failed message_sent (ATO-4753)",
    (category) => {
      const client = fakeClient();
      const store = fakeStore({ firstMessage: true });
      captureMessageSent(client, store, { ...ctx, outcome: "failed", errorCategory: category });
      expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
        provider: "openrouter",
        model: "gpt",
        outcome: "failed",
        error_category: category,
      });
    },
  );

  it("leaves error_category off a successful turn and drops an unknown value (ATO-4753)", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, { ...ctx, outcome: "reply", errorCategory: "transport" });
    captureMessageSent(client, store, { ...ctx, outcome: "failed", errorCategory: "socket hang up" });
    expect(client.capture).toHaveBeenNthCalledWith(1, ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      outcome: "reply",
    });
    expect(client.capture).toHaveBeenNthCalledWith(2, ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      outcome: "failed",
    });
  });

  it("keeps shape metrics off first_message_sent (only provider + model)", () => {
    const client = fakeClient();
    const store = fakeStore(); // first message not yet sent
    captureMessageSent(client, store, {
      ...ctx,
      latencyMs: 1234,
      stepCount: 5,
      outcome: "reply",
    });
    // first call is first_message_sent — must carry base props only
    expect(client.capture).toHaveBeenNthCalledWith(
      1,
      ANALYTICS_EVENTS.firstMessageSent,
      { provider: "openrouter", model: "gpt" },
    );
  });

  it("attaches prompt_tokens / completion_tokens to message_sent when provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      promptTokens: 100,
      completionTokens: 50,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      prompt_tokens: 100,
      completion_tokens: 50,
    });
  });

  it("attaches prefill_ms / gen_ms / gen_tokens_per_s for a local turn (ATO-1026)", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      provider: "local-llama",
      model: "qwen",
      prefillMs: 1500,
      genMs: 5000,
      genTokensPerS: 20,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "local-llama",
      model: "qwen",
      prefill_ms: 1500,
      gen_ms: 5000,
      gen_tokens_per_s: 20,
    });
  });

  it("attaches cost_usd to message_sent when provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      costUsd: 0.0042,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      cost_usd: 0.0042,
    });
  });

  it("keeps prompt_tokens / completion_tokens / cost_usd off first_message_sent (only provider + model)", () => {
    const client = fakeClient();
    const store = fakeStore(); // first message not yet sent
    captureMessageSent(client, store, {
      ...ctx,
      promptTokens: 100,
      completionTokens: 50,
      costUsd: 0.0042,
    });
    // first call is first_message_sent — must carry base props only
    expect(client.capture).toHaveBeenNthCalledWith(
      1,
      ANALYTICS_EVENTS.firstMessageSent,
      { provider: "openrouter", model: "gpt" },
    );
  });

  it("omits prompt_tokens / completion_tokens / cost_usd keys entirely when not provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, ctx);
    const payload = client.capture.mock.calls[0][1];
    expect(payload).not.toHaveProperty("prompt_tokens");
    expect(payload).not.toHaveProperty("completion_tokens");
    expect(payload).not.toHaveProperty("cost_usd");
  });

  it("emits cost_usd: 0 when explicitly provided as zero", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      costUsd: 0,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      cost_usd: 0,
    });
    const payload = client.capture.mock.calls[0][1];
    expect(payload).toHaveProperty("cost_usd", 0);
  });

  // ATO-277: cached_tokens was counted by the meter but never sent.
  it("attaches cached_tokens and fallback_calls to message_sent when provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, {
      ...ctx,
      promptTokens: 100,
      completionTokens: 50,
      cachedTokens: 80,
      fallbackCalls: 1,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.messageSent, {
      provider: "openrouter",
      model: "gpt",
      prompt_tokens: 100,
      completion_tokens: 50,
      cached_tokens: 80,
      fallback_calls: 1,
    });
  });

  it("omits cached_tokens and fallback_calls when not provided", () => {
    const client = fakeClient();
    const store = fakeStore({ firstMessage: true });
    captureMessageSent(client, store, ctx);
    const payload = client.capture.mock.calls[0]?.[1];
    expect(payload).not.toHaveProperty("cached_tokens");
    expect(payload).not.toHaveProperty("fallback_calls");
  });

  it("no-ops when analytics is disabled (null client)", () => {
    const store = fakeStore();
    expect(() => captureMessageSent(null, store, ctx)).not.toThrow();
    expect(store.markFirstMessageSent).not.toHaveBeenCalled();
  });
});

describe("captureOnboardingStep", () => {
  it("sends the step name", () => {
    const client = fakeClient();
    captureOnboardingStep(client, "choose");
    expect(client.capture).toHaveBeenCalledWith(
      ANALYTICS_EVENTS.onboardingStep,
      { step: "choose" },
    );
  });

  it("attaches outcome when given", () => {
    const client = fakeClient();
    captureOnboardingStep(client, "finished", "cloud");
    expect(client.capture).toHaveBeenCalledWith(
      ANALYTICS_EVENTS.onboardingStep,
      { step: "finished", outcome: "cloud" },
    );
  });

  it("omits the outcome key entirely when not given", () => {
    const client = fakeClient();
    captureOnboardingStep(client, "intro");
    const payload = client.capture.mock.calls[0][1];
    expect(payload).not.toHaveProperty("outcome");
  });

  it("no-ops when analytics is disabled (null client)", () => {
    expect(() => captureOnboardingStep(null, "intro")).not.toThrow();
  });
});

describe("captureModelConfigured", () => {
  const ctx = { provider: "openrouter", kind: "cloud" } as const;

  it("fires once and marks the flag", () => {
    const client = fakeClient();
    const store = fakeStore();
    captureModelConfigured(client, store, ctx);
    expect(client.capture).toHaveBeenCalledWith(
      ANALYTICS_EVENTS.modelConfigured,
      { provider: "openrouter", kind: "cloud" },
    );
    expect(store.markModelConfiguredSent).toHaveBeenCalledTimes(1);
  });

  it("no-ops on a reconfiguration — it marks the transition, not a count", () => {
    const client = fakeClient();
    const store = fakeStore();
    captureModelConfigured(client, store, ctx);
    captureModelConfigured(client, store, {
      provider: "llama.cpp",
      kind: "local",
    });
    expect(client.capture).toHaveBeenCalledTimes(1);
  });

  it("no-ops when already sent", () => {
    const client = fakeClient();
    const store = fakeStore({ modelConfigured: true });
    captureModelConfigured(client, store, ctx);
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("carries no model id, key, or url — only provider and kind", () => {
    const client = fakeClient();
    const store = fakeStore();
    captureModelConfigured(client, store, {
      provider: "llama.cpp",
      kind: "local",
    });
    const payload = client.capture.mock.calls[0][1];
    expect(Object.keys(payload).sort()).toEqual(["kind", "provider"]);
  });

  it("no-ops when analytics is disabled (null client)", () => {
    const store = fakeStore();
    expect(() => captureModelConfigured(null, store, ctx)).not.toThrow();
    expect(store.markModelConfiguredSent).not.toHaveBeenCalled();
  });
});

describe("captureUiAction (ATO-1465)", () => {
  it("sends ui_action with the command name and the trigger only", () => {
    const client = fakeClient();
    captureUiAction(client, "/report", "slash");
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.uiAction, {
      action: "/report",
      via: "slash",
    });
    expect(ANALYTICS_EVENTS.uiAction).toBe("ui_action");
  });

  it("drops anything that is not a bare command name", () => {
    const client = fakeClient();
    captureUiAction(client, "/discord foo bar", "slash");
    captureUiAction(client, "report", "slash");
    captureUiAction(client, "/x/../etc", "menu");
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("no-ops when analytics is disabled (null client)", () => {
    expect(() => captureUiAction(null, "/report", "slash")).not.toThrow();
    expect(captureUiAction(null, "/report", "slash")).toBe(false);
  });

  it("sends a navigation act with its trigger (ATO-4756)", () => {
    const client = fakeClient();
    expect(captureUiAction(client, "tab:models", "shortcut")).toBe(true);
    captureUiAction(client, "menu:go.observe.llm-logs", "menu");
    captureUiAction(client, "backend:fusion", "click");
    expect(client.capture.mock.calls).toEqual([
      [ANALYTICS_EVENTS.uiAction, { action: "tab:models", via: "shortcut" }],
      [ANALYTICS_EVENTS.uiAction, { action: "menu:go.observe.llm-logs", via: "menu" }],
      [ANALYTICS_EVENTS.uiAction, { action: "backend:fusion", via: "click" }],
    ]);
  });

  it("sends an unknown trigger as other and drops a malformed act (ATO-4756)", () => {
    const client = fakeClient();
    captureUiAction(client, "tab:models", "keyboard" as never);
    expect(captureUiAction(client, "tab:/Users/me", "click")).toBe(false);
    expect(client.capture.mock.calls).toEqual([
      [ANALYTICS_EVENTS.uiAction, { action: "tab:models", via: "other" }],
    ]);
  });
});

describe("captureUpdateChecked (ATO-1007)", () => {
  it("an install on the latest release reports on_latest", () => {
    const client = fakeClient();
    captureUpdateChecked(client, { latestVersion: "0.8.0", updateAvailable: false, requiredReason: null });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.updateChecked, {
      latest_version: "0.8.0",
      on_latest: true,
      update_required: false,
    });
    expect(ANALYTICS_EVENTS.updateChecked).toBe("update_checked");
  });

  it("an install on a broken version says it must update and why", () => {
    const client = fakeClient();
    captureUpdateChecked(client, { latestVersion: "v0.8.0", updateAvailable: true, requiredReason: "broken" });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.updateChecked, {
      latest_version: "0.8.0",
      on_latest: false,
      update_required: true,
      required_reason: "broken",
    });
  });

  it("sends nothing for a tag that is not a plain version", () => {
    const client = fakeClient();
    captureUpdateChecked(client, { latestVersion: "nightly/../x", updateAvailable: true });
    captureUpdateChecked(client, { latestVersion: "", updateAvailable: false });
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("drops an unknown reason instead of sending free text", () => {
    const client = fakeClient();
    captureUpdateChecked(client, {
      latestVersion: "0.8.0",
      updateAvailable: true,
      requiredReason: "something else" as never,
    });
    expect(client.capture).toHaveBeenCalledWith(ANALYTICS_EVENTS.updateChecked, {
      latest_version: "0.8.0",
      on_latest: false,
      update_required: false,
    });
  });

  it("is a no-op while analytics is off", () => {
    expect(() =>
      captureUpdateChecked(null, { latestVersion: "0.8.0", updateAvailable: false }),
    ).not.toThrow();
  });
});
