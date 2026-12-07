import type { AnalyticsClient } from "./analytics-client.js";
import type { AnalyticsStateStore } from "./analytics-state-store.js";
import type { AnalyticsSurface } from "./resolve-surface.js";
import { messageErrorCategoryProps } from "./message-error-category.js";

/** Canonical PostHog event names emitted by the runtime. */
export const ANALYTICS_EVENTS = {
  appInstalled: "app_installed",
  appOpened: "app_opened",
  onboardingStep: "onboarding_step",
  modelConfigured: "model_configured",
  messageSent: "message_sent",
  firstMessageSent: "first_message_sent",
  analyticsDisabled: "analytics_disabled",
  localEngineFailed: "local_engine_failed",
  imageGenerated: "image_generated",
  videoGenerated: "video_generated",
  uiAction: "ui_action",
  updateChecked: "update_checked",
} as const;

/**
 * Which engine served a local turn: Atomic Core, our own managed
 * llama-server, or a server the operator runs (external mode or a custom
 * llama-server provider). A fixed word, never a URL or a path.
 */
export type LocalEngine = "atomic-core" | "llama-server" | "external";

/** Where an analytics opt-out was made. */
export type AnalyticsDisabledVia = "settings" | "slash" | "config";

/** Fixed context attached to the one-time `app_installed` event. */
export interface AppInstalledContext {
  /** Install channel enum (also stamped globally). */
  installChannel?: string;
  /**
   * The atomicagent.io article the install came from, already validated by
   * `parseInstallPage` (`/blog/<slug>/` or `/compare/<slug>/`). Sent as
   * `install_page` on this event only; omitted when undefined.
   */
  installPage?: string;
  /**
   * Which surface is installing. The desktop has its own "sent" flag in
   * the shared state file, so terminal and desktop each report once
   * (ATO-1227); `tui`, `cli` and no value share the terminal's flag.
   */
  surface?: AnalyticsSurface;
  /**
   * Whether the other surface (desktop / terminal) ran on this machine,
   * from a source outside the state file (a legacy separate state dir).
   * With `surface` set, `other_surface_installed` is also `true` when the
   * other surface's "sent" flag is set in the shared file.
   */
  otherSurfaceInstalled?: boolean;
}

/**
 * Non-sensitive context attached to message events. Only the active LLM
 * provider name and model identifier — never message content, file
 * paths, tool arguments, or any user data.
 *
 * The optional shape metrics below describe the *cost/shape* of the turn,
 * never its content. All are attached to `message_sent` only, never to
 * `first_message_sent`, and each is omitted when the caller cannot
 * measure it:
 *  - `latencyMs`   — wall-clock duration of the turn (submit -> final
 *                    assistant response) in milliseconds.
 *  - `stepCount`   — number of agent steps taken (0..N tool steps + reply).
 *                    A proxy for "how much work the turn required".
 *  - `outcome`     — how the turn ended: `reply` / `finish` / `max_steps`
 *                    / `cancelled` / `failed`. `max_steps` means the reply
 *                    was cut off by the step budget.
 *  - `promptTokens` / `completionTokens`
 *                  — tokens the turn consumed, summed across every LLM
 *                    call it made. Reported by the provider's `usage`
 *                    block; a local llama-server, which sends none,
 *                    counts by its timings (never priced). Omitted when
 *                    no call reported any.
 *  - `cachedTokens` — of those prompt tokens, how many the services
 *                    served from a prompt cache. Omitted when no call
 *                    reported the figure.
 *  - `costUsd`     — estimated spend for the turn, from the same token
 *                    counts times per-model pricing. Omitted when the
 *                    model carries no pricing, which is the normal case
 *                    for local runners — a free turn reports no cost
 *                    rather than a zero one.
 *  - `localEngine` — for a local turn only, which engine served it
 *                    (`LocalEngine`). Omitted for cloud turns.
 *  - `fallbackCalls` — how many of the turn's completions were served
 *                    by a fallback link rather than the provider the
 *                    turn was meant for. Omitted when unknown.
 *  - `prefillMs` / `genMs` / `genTokensPerS` (ATO-1026)
 *                  — for a local llama-server turn: milliseconds spent
 *                    reading the prompt and generating, summed over the
 *                    turn's completions, and tokens generated per second
 *                    of generation. From llama.cpp's own `timings`.
 *                    Omitted for cloud turns, which report no timings.
 *  - `toolCalls`   — tool calls the turn made (ATO-4571), sent as
 *                    `tool_calls`, the desktop's name on `chat_turn_ui`.
 *                    A count only, never a tool name or argument.
 *  - `cancelPhase` / `cancelBy` (ATO-4565)
 *                  — on a cancelled turn only: what the turn was doing
 *                    when it was stopped (`waiting_first` is "before the
 *                    first token") and who stopped it (`user`, `app`,
 *                    `window_closed`, `signal`). Same property names as
 *                    the desktop's `chat_turn_ui`. Enum words only.
 *  - `errorCategory` (ATO-4753)
 *                  — on a failed turn only: the failure class
 *                    (`transport` / `grammar` / `model` / `tool` /
 *                    `cancelled`), sent as `error_category`, the
 *                    desktop's name on `chat_turn_ui`. A value outside
 *                    that list is dropped; never the error's text.
 *
 * `provider` and `model` name the link that actually served the turn
 * (its last completion), so after a fallover they are the fallback's.
 */
export interface MessageEventContext {
  provider: string;
  model: string;
  latencyMs?: number;
  stepCount?: number;
  outcome?: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  localEngine?: LocalEngine;
  fallbackCalls?: number;
  prefillMs?: number;
  genMs?: number;
  genTokensPerS?: number;
  toolCalls?: number;
  cancelPhase?: string;
  cancelBy?: string;
  errorCategory?: string;
}

/**
 * Emit the one-time `app_installed` event. No-ops when analytics is
 * disabled (`client` is null) or the event was already sent for this
 * install.
 *
 * The "sent" flag is set only after PostHog confirmed delivery
 * (`captureConfirmed`). Setting it right after queueing lost the install
 * for good on a first launch without network: posthog-node keeps its
 * queue in memory only, so the event died with the process while the
 * flag said it had gone (ATO-717). An undelivered event is now simply
 * tried again on the next launch. Never rejects; callers need not await
 * it.
 */
export async function captureAppInstalled(
  client: AnalyticsClient | null,
  store: AnalyticsStateStore,
  context: AppInstalledContext = {},
): Promise<void> {
  if (!client) return;
  const { surface } = context;
  if (store.isAppInstalledSent(surface)) return;
  const otherSurfaceInstalled =
    surface !== undefined
      ? context.otherSurfaceInstalled === true ||
        store.isOtherSurfaceAppInstalledSent(surface)
      : context.otherSurfaceInstalled;
  const delivered = await client.captureConfirmed(ANALYTICS_EVENTS.appInstalled, {
    ...(context.installChannel !== undefined
      ? { install_channel: context.installChannel }
      : {}),
    ...(context.installPage !== undefined
      ? { install_page: context.installPage }
      : {}),
    ...(otherSurfaceInstalled !== undefined
      ? { other_surface_installed: otherSurfaceInstalled }
      : {}),
  });
  if (delivered) store.markAppInstalledSent(surface);
}

/**
 * Emit `analytics_disabled` — the last event this install sends before
 * the operator's opt-out takes effect. Callers fire it right BEFORE
 * tearing the client down so the shutdown flush delivers it. Carries
 * `via` (where the switch was flipped) and `days_since_install` (omitted
 * for installs that predate the stored install timestamp).
 */
export function captureAnalyticsDisabled(
  client: AnalyticsClient | null,
  store: AnalyticsStateStore,
  via: AnalyticsDisabledVia,
): void {
  if (!client) return;
  const days = store.getDaysSinceInstall();
  client.capture(ANALYTICS_EVENTS.analyticsDisabled, {
    via,
    ...(days !== undefined ? { days_since_install: days } : {}),
  });
}

/**
 * Emit `app_opened` — once per process start, on every launch.
 *
 * The counterpart to `app_installed`, which fires once per install and
 * never again. Without this event an install that was downloaded and
 * never launched is indistinguishable from one that launched and got
 * stuck, so the two failure modes collapse into a single "never sent a
 * message" number that no dashboard can take apart.
 *
 * Deliberately carries no properties of its own — the client already
 * stamps `platform` and `app_version` on every event, which is the
 * whole dimension set this event needs.
 */
export function captureAppOpened(client: AnalyticsClient | null): void {
  if (!client) return;
  client.capture(ANALYTICS_EVENTS.appOpened);
}

/**
 * Emit `onboarding_step` when the first-run flow arrives at `step`.
 *
 * `step` is the `OnboardingStep` union from the TUI onboarding state
 * (`intro` / `choose` / `local_pick` / `cloud` / `finished` / …) — a
 * closed vocabulary of screen names, never free text and never
 * anything the operator typed. `outcome` is set only on the terminal
 * step and reports how the flow ended (`local` / `cloud` / `custom` /
 * `skipped`).
 *
 * This is what turns "55% never activated" into a funnel with a named
 * step where people leave.
 */
export function captureOnboardingStep(
  client: AnalyticsClient | null,
  step: string,
  outcome?: string,
): void {
  if (!client) return;
  client.capture(ANALYTICS_EVENTS.onboardingStep, {
    step,
    ...(outcome !== undefined ? { outcome } : {}),
  });
}

/**
 * Emit the one-time `model_configured` event: this install has a
 * working LLM backend for the first time.
 *
 * Fires on the first *verified* provider setup — the point where a
 * backend answered a probe, not where a key was merely typed in. Guarded
 * by the state store so it marks the transition rather than counting
 * reconfigurations; a user who later swaps providers does not re-fire it.
 *
 * Carries `{ provider, kind }` only: the provider id (`openrouter`,
 * `llama.cpp`, …) and whether the backend is `local` or `cloud`. Never
 * the key, the base URL, or a host — a self-hosted endpoint is part of
 * the operator's private infrastructure, so only the shape of the
 * choice leaves the machine.
 */
export function captureModelConfigured(
  client: AnalyticsClient | null,
  store: AnalyticsStateStore,
  context: { provider: string; kind: "local" | "cloud" },
): void {
  if (!client) return;
  if (store.isModelConfiguredSent()) return;
  client.capture(ANALYTICS_EVENTS.modelConfigured, {
    provider: context.provider,
    kind: context.kind,
  });
  store.markModelConfiguredSent();
}

/**
 * Emit `message_sent` for every human-originated turn, plus the
 * one-time `first_message_sent` on the very first message this install
 * ever sends. Both carry `{ provider, model }`; `message_sent` also
 * carries `latency_ms` when the caller measured the turn duration, plus
 * token counts and estimated spend when the provider reported usage.
 * No-ops when analytics is disabled.
 */
export function captureMessageSent(
  client: AnalyticsClient | null,
  store: AnalyticsStateStore,
  context: MessageEventContext,
): void {
  if (!client) return;
  const base = { provider: context.provider, model: context.model };
  if (!store.isFirstMessageSent()) {
    client.capture(ANALYTICS_EVENTS.firstMessageSent, base);
    store.markFirstMessageSent();
  }
  client.capture(ANALYTICS_EVENTS.messageSent, {
    ...base,
    ...(context.latencyMs !== undefined
      ? { latency_ms: context.latencyMs }
      : {}),
    ...(context.stepCount !== undefined
      ? { step_count: context.stepCount }
      : {}),
    ...(context.outcome !== undefined ? { outcome: context.outcome } : {}),
    ...(context.promptTokens !== undefined
      ? { prompt_tokens: context.promptTokens }
      : {}),
    ...(context.completionTokens !== undefined
      ? { completion_tokens: context.completionTokens }
      : {}),
    ...(context.cachedTokens !== undefined
      ? { cached_tokens: context.cachedTokens }
      : {}),
    ...(context.costUsd !== undefined ? { cost_usd: context.costUsd } : {}),
    ...(context.localEngine !== undefined
      ? { local_engine: context.localEngine }
      : {}),
    ...(context.fallbackCalls !== undefined
      ? { fallback_calls: context.fallbackCalls }
      : {}),
    ...(context.prefillMs !== undefined
      ? { prefill_ms: context.prefillMs }
      : {}),
    ...(context.genMs !== undefined ? { gen_ms: context.genMs } : {}),
    ...(context.genTokensPerS !== undefined
      ? { gen_tokens_per_s: context.genTokensPerS }
      : {}),
    ...(context.toolCalls !== undefined ? { tool_calls: context.toolCalls } : {}),
    ...(context.cancelPhase !== undefined
      ? { cancel_phase: context.cancelPhase }
      : {}),
    ...(context.cancelBy !== undefined ? { cancel_by: context.cancelBy } : {}),
    ...messageErrorCategoryProps(context.outcome, context.errorCategory),
  });
}

/**
 * Context of `local_engine_failed`. `stage` and `reasonCode` come from
 * the engine's closed vocabulary (`download` / `verify` / `backend` /
 * `start`; `network`, `checksum`, …). Anything outside a short lowercase
 * word is sent as `unknown`, so a path, a URL or an error message can
 * never leave the machine through this event.
 */
export interface LocalEngineFailedContext {
  engine: "atomic-core" | "llama-server";
  stage: string;
  reasonCode: string;
}

const FIXED_WORD = /^[a-z][a-z_]{0,23}$/;
function fixedWord(value: string): string {
  return FIXED_WORD.test(value) ? value : "unknown";
}

/**
 * Emit `local_engine_failed` when the local engine could not be installed
 * or started and the operator was shown the way forward (retry, or
 * llama.cpp). Carries `{ engine, stage, reason_code }` only. No-ops when
 * analytics is disabled.
 */
export function captureLocalEngineFailed(
  client: AnalyticsClient | null,
  context: LocalEngineFailedContext,
): void {
  if (!client) return;
  client.capture(ANALYTICS_EVENTS.localEngineFailed, {
    engine: context.engine === "llama-server" ? "llama-server" : "atomic-core",
    stage: fixedWord(context.stage),
    reason_code: fixedWord(context.reasonCode),
  });
}

/**
 * Context of `image_generated`, one per `image.generate` call. Shape
 * only: where it ran, which model, how long, how many pictures and
 * whether it worked. Never the prompt, a path or Core's error message;
 * `errorCode` is Core's closed code (`REMOTE_QUOTA`, `GPU_BUSY`, ...),
 * lowercased, or `unknown`.
 */
export interface ImageGeneratedContext {
  kind: "cloud" | "local";
  /** The catalog id (`google/gemini-nano-banana-2.1`) or `local`. */
  model: string;
  durationMs: number;
  success: boolean;
  count: number;
  errorCode?: string;
}

/** A model id as catalogs spell it: `vendor/name-1.2`. Anything else is `unknown`. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/;

/** Emit `image_generated`. No-ops when analytics is disabled. */
export function captureImageGenerated(
  client: AnalyticsClient | null,
  context: ImageGeneratedContext,
): void {
  if (!client) return;
  client.capture(ANALYTICS_EVENTS.imageGenerated, {
    kind: context.kind === "local" ? "local" : "cloud",
    model: MODEL_ID.test(context.model) ? context.model : "unknown",
    duration_ms: Math.max(0, Math.round(context.durationMs)),
    success: context.success,
    count: Math.max(0, Math.trunc(context.count)),
    ...(context.errorCode !== undefined ? { error_code: fixedWord(context.errorCode.toLowerCase()) } : {}),
  });
}

/**
 * Context of `video_generated`, one per `video.generate` call that got
 * past approval. Shape only: which model, how long a clip was asked
 * for, and how it ended. Never the prompt, a path or a message;
 * `errorCode` is Core's closed code, lowercased, or `unknown`.
 */
export interface VideoGeneratedContext {
  /** The catalog id (`google/veo-3.1-fast`), `custom` or `default`. */
  model: string;
  /** Clip length asked for, in seconds. */
  durationSecs: number;
  outcome: "success" | "failed" | "cancelled";
  errorCode?: string;
}

/** Emit `video_generated`. No-ops when analytics is disabled. */
export function captureVideoGenerated(
  client: AnalyticsClient | null,
  context: VideoGeneratedContext,
): void {
  if (!client) return;
  const outcome = context.outcome === "success" || context.outcome === "cancelled" ? context.outcome : "failed";
  client.capture(ANALYTICS_EVENTS.videoGenerated, {
    model: MODEL_ID.test(context.model) ? context.model : "unknown",
    duration_secs: Math.max(0, Math.trunc(context.durationSecs)),
    outcome,
    ...(context.errorCode !== undefined ? { error_code: fixedWord(context.errorCode.toLowerCase()) } : {}),
  });
}

/**
 * How a terminal `ui_action` was triggered. A subset of the desktop's
 * `UI_VIA` list (desktop/main/analytics/catalog-values.ts), so the two
 * surfaces' events union on `action` + `via`.
 */
export type UiActionVia = "slash" | "palette" | "menu";

const UI_ACTION_VIA: readonly UiActionVia[] = ["slash", "palette", "menu"];

/** A built-in slash command name: `/report`, `/discord`, `/runmode`. Nothing else. */
const SLASH_ACTION = /^\/[a-z][a-z0-9-]{0,31}$/;

/**
 * Emit `ui_action` for a built-in terminal slash command (ATO-1465),
 * typed, picked in the palette or reached through the menu. Same event
 * name and property names as the desktop's `ui_action`; the client
 * stamps `surface` (`tui` here, `desktop` there) on every event, so a
 * dashboard can union both and split by surface.
 *
 * `action` is the command name only (`/report`), never its arguments.
 * The caller passes only names from the built-in registry; anything that
 * is not shaped like one is dropped here as a second guard. No-ops when
 * analytics is disabled.
 */
export function captureUiAction(
  client: AnalyticsClient | null,
  action: string,
  via: UiActionVia,
): void {
  if (!client) return;
  if (!SLASH_ACTION.test(action)) return;
  client.capture(ANALYTICS_EVENTS.uiAction, {
    action,
    via: UI_ACTION_VIA.includes(via) ? via : "slash",
  });
}

/** Why the latest release's policy says the running version must update. */
export type UpdateRequiredReason = "broken" | "below-minimum";

const UPDATE_REQUIRED_REASONS: readonly UpdateRequiredReason[] = ["broken", "below-minimum"];

/** A bare `1.2.3` style version, nothing else. */
const PLAIN_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/;

/** What one startup update check found (ATO-1007). */
export interface UpdateCheckedContext {
  /** Latest release version, without a leading `v`. */
  latestVersion: string;
  /** Whether a newer release than the running one exists. */
  updateAvailable: boolean;
  /** Set when the release policy requires leaving this version. */
  requiredReason?: UpdateRequiredReason | null;
}

/**
 * Emit `update_checked` after a successful startup update check
 * (ATO-1007): the "share of users on the current version" metric. The
 * client already stamps `app_version` on every event; this adds what the
 * running version cannot know on its own, the latest release at that
 * moment, so a dashboard reads `on_latest` directly instead of being
 * edited on every release. `update_required` counts installs still on a
 * version the release policy lists as broken or below its minimum
 * (update-policy.ts).
 *
 * Fixed words and version strings only. A failed check sends nothing
 * (offline is not a version). No-ops when analytics is disabled.
 */
export function captureUpdateChecked(
  client: AnalyticsClient | null,
  context: UpdateCheckedContext,
): void {
  if (!client) return;
  const latest = context.latestVersion.trim().replace(/^v/i, "");
  if (!PLAIN_VERSION.test(latest)) return;
  const reason =
    context.requiredReason && UPDATE_REQUIRED_REASONS.includes(context.requiredReason)
      ? context.requiredReason
      : null;
  client.capture(ANALYTICS_EVENTS.updateChecked, {
    latest_version: latest,
    on_latest: !context.updateAvailable,
    update_required: reason !== null,
    ...(reason ? { required_reason: reason } : {}),
  });
}
