/**
 * Shared completion request/response shapes for every text LLM provider.
 * `LlamaServerClient` and cloud adapters both speak this surface so the
 * agent loop stays provider-agnostic above the registry seam.
 */

import type { ModelSamplingDefaults } from "../../local-llm/catalog/gguf-sampling.js";

export type ToolCallTransport = "grammar" | "native_tools";

/**
 * How hard a reasoning model may think for one completion. Mapped per
 * provider family in the body builder (OpenRouter `reasoning.effort`,
 * OpenAI-compatible `reasoning_effort`); providers without a mapping
 * ignore it.
 */
export type ReasoningEffort = "low" | "medium" | "high";

export interface CompletionUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /**
   * Prompt tokens the service served from its prompt cache
   * (`prompt_tokens_details.cached_tokens` on OpenAI, OpenRouter and
   * Gemini's compatibility layer). A subset of `promptTokens`, priced at
   * the model's `cacheRead` rate when one is known. Absent — not zero —
   * when the service did not report it.
   */
  cachedTokens?: number;
  /**
   * Prompt tokens this call wrote to the service's prompt cache
   * (`prompt_tokens_details.cache_write_tokens` on Kimi). A subset of
   * `promptTokens`, disjoint from `cachedTokens`, priced at the model's
   * `cacheWrite` rate when one is known (ATO-912). Absent when the
   * service did not report it.
   */
  cacheWriteTokens?: number;
  /**
   * What the service itself says the call cost, in USD (OpenRouter's
   * `usage.cost`). Preferred over any price-table estimate because it
   * is the bill, not a guess at it. Absent when the service said
   * nothing (ATO-569).
   */
  costUsd?: number;
}

/**
 * One turn of the packed conversation, as the prompt builder renders it:
 * the same rows `### conversation` carries as text, with each
 * tool-result body already capped exactly as the text form caps it.
 * Provider-neutral on purpose — a native-tools provider lays these out as
 * real chat messages, a grammar provider never reads them.
 */
export type PromptTurn =
  | { kind: "user"; text: string }
  | { kind: "assistant_reply"; text: string }
  | {
      kind: "assistant_tool_call";
      tool: string;
      args: Record<string, unknown>;
      callId?: string;
      /**
       * The model's own reasoning from the inference that emitted this
       * call. Set only on calls of the current (un-replied) macro-turn,
       * and only on the first call of a batch, where the transcript keeps
       * it. A local server that renders the chat template gets it back as
       * `reasoning_content`, so a template that keeps thinking between
       * tool steps (Qwen `preserve_thinking`, Flint) sees it; every other
       * layout ignores it.
       */
      reasoning?: string;
      /**
       * Gemini 3's thought signature of the step that emitted this call,
       * on the step's first recorded call (ATO-1680). Only a Gemini body
       * writes it back; every other layout ignores it.
       */
      thoughtSignature?: string;
    }
  | {
      kind: "tool_result";
      tool: string;
      status: "ok" | "error";
      body: string;
      truncated: boolean;
      callId?: string;
    };

/**
 * The prompt as structure instead of as one string: the three zones a
 * native-message request lays out as `system`, history and a final
 * `user` message. `prompt` (the flat text) is always present beside it
 * and is what every other transport sends; the two are built from the
 * same packed conversation, so they cannot disagree about what the
 * model sees.
 */
export interface PromptMessages {
  /** Historical checkpoint, outside the stable system instructions. */
  contextSummary?: string;
  /** The stable prefix, byte for byte. */
  system: string;
  /** The packer's one-line recap of dropped turns, or `null`. */
  droppedSummary: string | null;
  /** The visible conversation, oldest first. */
  turns: ReadonlyArray<PromptTurn>;
  /** The variable tail without `### conversation`: the final user message. */
  tail: string;
}

/**
 * The prompt as two messages, for a local provider that renders through
 * the model's own chat template (`/apply-template`): the stable prefix
 * as the system message, the tail as the user message. `prompt` stays
 * the raw text for providers and paths that do not render.
 */
export interface ChatPromptParts {
  system: string;
  user: string;
  /** Salted hash of `system`; the rendered prefix is cached by it. */
  prefixHash: string;
  /** `chat_template_kwargs.enable_thinking`; absent leaves the template's default. */
  enableThinking?: boolean;
}

export interface CompletionRequest {
  /** Full-context capacity check; internal, never serialized as an API field. */
  contextBudget?: { window: number | null; replyReserve: number };
  /** Internal policy of the attempted link; never part of the API request body. */
  modelMode?: import("../model-mode.js").ResolvedModelMode;
  prompt: string;
  /**
   * The same prompt as structure. Set only for main-turn requests built
   * for a native-tools link; providers that lay history out as real
   * messages read it, everything else ignores it and sends `prompt`.
   */
  messages?: PromptMessages;
  /** See `ChatPromptParts`. Only grammar (llama-server) links receive it. */
  chat?: ChatPromptParts;
  grammar?: string;
  slotId?: number;
  cachePrompt?: boolean;
  stop?: string[];
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  /**
   * Output ceiling for the turn this request belongs to (a fusion
   * worker's `workerMaxOutputTokens`). A per-step `maxTokens` — the
   * truncation retry's raised cap — wins over it; absent both, the
   * provider's own ceiling applies.
   */
  maxOutputTokens?: number;
  /**
   * How hard a reasoning model should think on this completion (the
   * turn's `reasoningEffort`). Spelled per vendor by the body builder
   * (`reasoning: { effort }` on OpenRouter, `reasoning_effort` on
   * OpenAI-compatible services) and omitted for kinds that document
   * neither. Ignored by grammar-only providers. Set by the fusion
   * fan-out for its workers.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * The reasoning level a person picked for this chat (ATO-490,
   * `reasoning-levels.ts`). Unlike `reasoningEffort` it beats the
   * model's own `params` and `extraBody`, and it is sent only to a model
   * that reasons (`cloudTakesReasoningOverride`); anything else gets the
   * body it got without it. Absent, nothing changes.
   */
  reasoningOverride?: ReasoningEffort;
  /**
   * Ask the server to skip the reasoning channel for this request
   * (`chat_template_kwargs: { enable_thinking: false }`). Sent only to an
   * OpenAI-compatible server on a local or private-network address, where
   * the field is the chat template's own; strict cloud APIs reject
   * unknown fields, so every other provider ignores it. Never serialized
   * under this name. Context compaction sets it.
   */
  disableThinking?: boolean;
  seed?: number;
  repeatPenalty?: number;
  repeatLastN?: number;
  /**
   * The serving model's own recommended sampling (ATO-2202), attached by
   * the llama-server provider from the model profile. The llama-server
   * client uses it under this request's explicit fields and the
   * `ATOMIC_AGENT_LLAMA_*` overrides, over its built-in defaults, and only
   * when `localModels.modelSampling` is on. Ignored by other providers.
   */
  modelSampling?: ModelSamplingDefaults;
  /**
   * The person's own sampling for the serving model (ATO-2482,
   * `localModels.modelSamplingOverrides` or an added model's
   * `sampling`), attached by the llama-server provider. Used over
   * `modelSampling` whether `localModels.modelSampling` is on or not;
   * the request's explicit fields and the env overrides still win.
   * Ignored by other providers.
   */
  userSampling?: ModelSamplingDefaults;
  sessionId?: string;
  signal?: AbortSignal;
  /**
   * This request's own transport deadline, in place of the provider's
   * configured `requestTimeoutMs`, for a caller that owns a longer
   * deadline through `signal` (context compaction's per-part limit).
   * Honoured by llama-server unary completions and OpenAI-compatible
   * requests; never serialized.
   */
  requestTimeoutMs?: number;
  imageData?: ReadonlyArray<{ id: number; data: string }>;
  /** OpenAI tools path — ignored by grammar-only providers. */
  tools?: ReadonlyArray<Record<string, unknown>>;
  /**
   * Qualified tool name -> the wire name `tools` offers it under, only
   * where that is not the plain escape (ATO-1365). The history's
   * `tool_calls` are named through it. Never serialized.
   */
  toolWireNames?: ReadonlyMap<string, string>;
  toolChoice?: unknown;
  parallelToolCalls?: boolean;
  /**
   * OpenAI-compatible Structured Outputs envelope. When set, the
   * provider attaches `response_format: { type: "json_schema", ... }`
   * to the request so the model is forced to emit valid JSON matching
   * `schema`. Used by reflection/link-gen/vote/rewriter/distill
   * sub-runners on cloud providers — GBNF (`grammar`) cannot be
   * enforced over OpenAI-compatible APIs, so this is the cross-vendor
   * equivalent. Ignored by grammar-only providers (llama-server) —
   * they rely on `grammar` instead.
   */
  responseFormat?: ResponseFormatJsonSchema;
  /**
   * How far the server got through the prompt before the first token
   * (ATO-1027): on a local model the first message can spend minutes
   * here with nothing to show. llama-server only — when set, a stream
   * asks for `return_progress` and calls this for each `prompt_progress`
   * frame instead of yielding it. Never serialized; every other provider
   * ignores it.
   */
  onPromptProgress?: (progress: PromptProgress) => void;
}

/**
 * One llama.cpp `prompt_progress` frame: prompt tokens evaluated so far
 * (`processed`, the cached ones included) out of `total`, of which
 * `cached` came from the KV cache, and the evaluation time so far.
 */
export interface PromptProgress {
  processed: number;
  total: number;
  cached: number;
  elapsedMs: number;
}

/**
 * OpenAI-compatible Structured Outputs descriptor. Mirrors the
 * `response_format` payload accepted by chat-completions when
 * `type === "json_schema"`. `strict: true` is the recommended
 * default — it makes the provider validate against `schema` server-side
 * and rejects malformed completions before they hit our parsers.
 */
export interface ResponseFormatJsonSchema {
  /** Short identifier exposed to the provider (must match `^[a-zA-Z0-9_-]+$`). */
  name: string;
  /** Human-readable description of what the schema captures. Optional. */
  description?: string;
  /** JSON Schema object. Should be self-contained — no $ref. */
  schema: Record<string, unknown>;
  /**
   * When true, the provider enforces strict adherence to `schema`
   * (every property in `required`, no extra fields beyond what
   * `additionalProperties: false` allows). Defaults to true at the
   * provider adapter level.
   */
  strict?: boolean;
}

export interface CompletionTiming {
  promptMs: number;
  predictedMs: number;
  promptTokens: number;
  predictedTokens: number;
  /**
   * Decode speed as the server stated it (llama.cpp
   * `timings.predicted_per_second`), tokens per second. Absent when the
   * provider does not report one; `stepSpeedFromCompletion` then
   * derives it from `predictedTokens` / `predictedMs` where it can.
   */
  predictedPerSecond?: number;
  /**
   * Speculative decoding (llama.cpp `timings.draft_n` /
   * `draft_n_accepted`): tokens the draft model proposed this request,
   * and how many of them the main model kept. Absent unless the server
   * runs with a draft model.
   */
  draftTokens?: number;
  draftAcceptedTokens?: number;
}

/**
 * Why the runtime ended a completion itself, before the provider did.
 *
 * `fabricated_transcript`: the plain content kept writing atag's own text
 * transcript (`assistant_tool_call:` / `tool_result[...]:` lines) instead
 * of calling tools, so the stream was aborted
 * (`createFabricatedTranscriptWatcher`). `calls` / `results` are the
 * transcript lines seen when it was cut. Not a truncation and not a
 * provider failure: the completion is judged like one whose text was
 * detected as fabricated after it finished.
 *
 * `repetition`: a local model's reply fell into a loop, one block of
 * `periodChars` characters repeated back to back
 * (`createStreamRepetitionWatcher`), so the llama-server stream was
 * aborted. The completion is marked `truncated`, and
 * `detectModelFailure` reports it as a repetitive truncation: the step
 * is retried without raising the cap.
 */
export type CompletionEarlyStop =
  | {
      reason: "fabricated_transcript";
      calls: number;
      results: number;
    }
  | {
      reason: "repetition";
      channel: "content" | "reasoning";
      periodChars: number;
    };

export interface CompletionResult {
  /** Final unary response mode after a schema fallback, if known. */
  structuredMode?: "schema" | "text";
  refused?: true;
  servedModelMode?: import("../model-mode.js").ResolvedModelMode;
  content: string;
  reasoningContent: string;
  stop: boolean;
  truncated: boolean;
  timing: CompletionTiming;
  cacheHitTokens: number;
  slotId: number;
  modelId: string | null;
  /** Populated by cloud providers from `usage` blocks. */
  usage?: CompletionUsage;
  /** Raw OpenAI tool_calls when transport is native_tools. */
  toolCalls?: ReadonlyArray<OpenAiToolCall>;
  finishReason?: string | null;
  /**
   * llama-server's own `stop_type` (`eos`, `word`, `limit`, `none`), as
   * it sent it. Only the llama-server client sets it. `limit` with
   * `finishReason: "length"` is a reply cut at `n_predict`; `limit` on a
   * context overflow keeps `finishReason` unset.
   */
  stopType?: string;
  /** Set when the runtime cut the completion short. See `CompletionEarlyStop`. */
  earlyStop?: CompletionEarlyStop;
  /**
   * The output cap the request actually carried on the wire
   * (`max_tokens`, or `max_completion_tokens` from a passthrough); `null`
   * when it carried none, so any cut was the provider's own limit.
   * Absent when the provider does not report it — callers then fall back
   * to the cap they asked for.
   */
  sentMaxTokens?: number | null;
  /**
   * Tool-call transport of the provider that actually served this
   * completion. Providers never set it — it is stamped by the fallback
   * chain wrapper so the caller parses the response with the transport of
   * the link that answered, not the primary's. Absent on the direct
   * (non-wrapped) path, where the caller's own `toolTransport` is
   * authoritative.
   */
  servedTransport?: ToolCallTransport;
  /**
   * Rate-limit windows the provider reported with this completion: the
   * response headers on HTTP providers, the CLI's rate-limit events on
   * subscription CLIs. The latest reading the provider holds for the
   * account, so it describes the account, not just this one call.
   * Absent when the provider reported none (ATO-569).
   */
  rateLimits?: readonly import("./rate-limits.js").RateLimitWindow[];
  /**
   * The provider's generation id (`id` on the response / SSE chunks),
   * when it sends one. Recorded in the trace so a billed completion
   * can be looked up at the provider.
   */
  generationId?: string;
  /**
   * Tools the provider left out of the request that produced this
   * completion, in the order it dropped them: the server refused the
   * JSON schema of each one, so the request was sent again without it
   * (ATO-1399). The model never saw them. The agent loop turns each into
   * a `tool_disabled` event so the person is told (ATO-1417). Absent
   * when every tool the caller sent went out.
   */
  droppedTools?: readonly DroppedTool[];
  /**
   * The request carried a GBNF grammar and the server got it without
   * one: this server refused our grammar with a 400 earlier, so the
   * llama-server client stopped sending it there (ATO-1675). Nothing held
   * the reply to the call shape, so the step reads plain prose as a
   * reply, as on native tools. Absent when the grammar went out.
   */
  grammarSkipped?: true;
  /**
   * The subscription CLI that served this completion is older than the
   * oldest version Atomic Agent supports (ATO-1685's `--version` check).
   * The agent loop turns it into one `cli_outdated` event per session
   * (ATO-2523), so the person is told before a flag it lacks breaks a
   * turn. Absent when the version is new enough or could not be read.
   */
  cliOutdated?: CliOutdated;
}

/** An outdated subscription CLI (`CompletionResult.cliOutdated`). */
export interface CliOutdated {
  cli: "claude" | "codex";
  /** "Claude Code" or "Codex". */
  productName: string;
  /** `x.y.z` as `--version` printed it. */
  version: string;
  /** The oldest `x.y.z` Atomic Agent works with. */
  minimum: string;
  /** The update command(s) for this platform, plain text, in the order to offer them. */
  updateCommands: readonly string[];
}

/** One tool a provider left out of a request (`CompletionResult.droppedTools`). */
export interface DroppedTool {
  /** The tool's own name, as the registry knows it (not its wire name). */
  name: string;
  /** `schema_rejected`: the server did not accept the tool's JSON schema. */
  reason: "schema_rejected";
}

export interface OpenAiToolCall {
  id?: string;
  type?: "function";
  function: {
    name: string;
    arguments: string;
  };
  /**
   * Gemini 3's `extra_content.google.thought_signature` on this call,
   * which the next request must hand back (ATO-1680). Absent from every
   * other service.
   */
  thoughtSignature?: string;
}

export interface StreamChunk {
  delta: string;
  reasoningDelta: string;
  done: boolean;
  /**
   * Tool-call transport of the link that is serving this stream.
   * Providers never set it — the fallback streamer seam stamps it on
   * every chunk so live consumers (the step executor's stream parser)
   * can adapt to a cross-transport fallover BEFORE the final return
   * value arrives: `CompletionResult.servedTransport` only exists once
   * the stream finishes, which is too late to classify reasoning deltas
   * live. Absent on the direct (non-wrapped) path, where the caller's
   * configured `toolTransport` is authoritative.
   */
  servedTransport?: ToolCallTransport;
}

export interface StreamFinalResult {
  content: string;
  reasoningContent: string;
  toolCalls?: ReadonlyArray<OpenAiToolCall>;
  finishReason?: string | null;
  usage?: CompletionUsage;
  modelId?: string | null;
  /** See `CompletionResult.generationId`. */
  generationId?: string;
  /**
   * Whether the underlying transport actually delivered a trustworthy
   * terminal signal — an explicit provider `finish_reason` on any chunk,
   * or a parser-recognized terminal event (e.g. `[DONE]`) — before the
   * stream ended. `false` (or absent) means the connection just closed
   * (bare EOF / read error) without either: not asserted, so callers must
   * not treat an absent value as confirmation of a clean completion.
   */
  terminalObserved?: boolean;
  /**
   * Set when the consumer ended the stream itself. The tool calls on the
   * result are then only those whose arguments had fully arrived.
   */
  earlyStop?: CompletionEarlyStop;
}
