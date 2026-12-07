import type { LocalModelDef } from "../../local-llm/catalog/models-catalog.js";
import type { BackendVariantPreference, CoreBackendVariant } from "../../local-llm/backend/windows-backend-variant.js";
import type { SwaFullPreference } from "../../local-llm/server/swa-full.js";
import type { CpuMoePreference } from "../../local-llm/server/cpu-moe.js";
import type { LoraAdapter } from "../../local-llm/server/lora-adapter.js";
import type { LocalModelSampling } from "../../local-llm/catalog/model-sampling-sets.js";

export type LocalLlmMode = "external" | "managed";

/**
 * A three-way local-template switch: `auto` lets the runtime decide per
 * model family, `on` / `off` force it. Used by
 * `localModels.useServerTemplate` and `localModels.thinking`.
 */
export type LocalTemplateSetting = "auto" | "on" | "off";

export interface UserManagedLocalLlmConfig {
  /** Managed process owner. Default `"atomic-core"`; files before v77 migrate to it (llama.cpp stays selectable). */
  engine?: "llama-server" | "atomic-core";
  /** Id of the local model the managed chat daemon loads, from the catalog or `customModels`. `null` (default) means none has been chosen yet. */
  modelId: string | null;
  /** Loopback port the managed chat daemon listens on; in `managed` mode the agent talks to `http://127.0.0.1:<port>`. Default `19091`. */
  port: number;
  /** Folder for the managed backends, downloaded models and their state files. `null` (default) uses `<stateDir>/models`, for example `~/.atomic-agent/models`. */
  dataDirOverride: string | null;
  /**
   * When true, managed-mode start (TUI auto-start / `s`, CLI
   * `models start`) checks GitHub Releases and replaces the llama.cpp
   * zip if a newer tag (or a stale Windows variant) is available.
   * Default `true` since config v41. Older files stored an unused
   * `false` default — those migrate to `true`. Set `false` to pin the
   * installed backend.
   */
  autoUpdate: boolean;
  /**
   * Compute-device preference for the managed llama.cpp daemon:
   *   - `"auto"` (default) — enumerate via `llama-server --list-devices`
   *     at start and pick the best discrete GPU; CPU fallback when none.
   *   - a concrete backend device id (e.g. `"Vulkan0"`) — pin offload to
   *     that device.
   *   - `"cpu"` — force CPU-only (`-ngl 0`).
   * Resolved in `startDaemon` via `resolveManagedDevice`.
   */
  device: string;
  /**
   * Which llama.cpp build (release zip) the managed backend installs.
   * Windows-only — every other platform, Linux arm64 included,
   * publishes a single asset, so there is nothing for the preference to
   * choose between and it is ignored there.
   *   - `"auto"` (default) — probe `nvidia-smi`: the cuda-12.4 build for
   *     a driver reporting CUDA >= 12.4, Vulkan for Blackwell cards
   *     (12.4 has no code for them), older drivers and no NVIDIA GPU.
   *     Never cuda-13.3 while that zip ships without its CUDA runtime
   *     (ATO-244, see `selectWindowsBackendAsset`).
   *   - `"cpu"` — the CPU-only build. For machines whose Vulkan stack
   *     cannot load a model at all (iGPU-only boxes); also written back
   *     automatically when a GPU build fails to serve (see
   *     `cpu-backend-fallback.ts`). Distinct from `device: "cpu"`, which
   *     only disables offload — the broken compute backend would still
   *     be baked into the binary.
   *   - `"vulkan"` / `"cuda-12.4"` / `"cuda-13.3"` — pin that build
   *     (and undo an automatic CPU fallback after a driver fix). A pinned
   *     `"cuda-13.3"` needs the CUDA Toolkit's runtime on the PATH.
   * Added in config v47; older files transparently get `"auto"`.
   */
  backendVariant: BackendVariantPreference;
  /**
   * Which build Atomic Core installs on Windows x64 (the `atomic-core`
   * engine; `backendVariant` above is the llama-server engine's).
   *   - `"auto"` (default) — Core's recommendation for this hardware.
   *   - `"cpu"` — Core's CPU build. Written only after a start found
   *     Core's GPU build crashing on load and the CPU build then served
   *     the model; every later Core install, update and "Download again"
   *     keeps it. Set back to `"auto"` and run `atomic-agent models
   *     update` to try the GPU build again.
   * Ignored on every other platform. Older files inherit `"auto"`.
   */
  coreBackendVariant: CoreBackendVariant;
  /**
   * llama-server context window (`--ctx-size`) for the managed chat
   * daemon.
   *   - `0` (default) — auto: fit the context to the target device's
   *     free VRAM at start (see `estimateContextSize`); on a device that
   *     shares the system's RAM (Apple silicon, an integrated GPU) also
   *     leaving the system its headroom and the cache within its share of
   *     physical memory (`resolveContextKvBudgetMiB`). On a GPU with
   *     memory of its own the fit is held to 131,072, and a launch whose
   *     owner grows it starts at 32,768 and grows toward that as the
   *     conversation does (`context-growth.ts`).
   *   - a positive value — pin `--ctx-size` exactly, clamped only to the
   *     model's trained context ceiling. The settings list offers 32,768,
   *     65,536, 131,072 and `CONTEXT_SIZE_MODEL_MAX` (1,048,576: "the
   *     model's maximum", which that clamp turns into the trained
   *     context of whichever model is loaded).
   */
  contextSize: number;
  /**
   * Multi-GPU tensor split for the managed chat daemon. Empty (the
   * default) keeps the single-device behavior: `device` auto-picks the
   * best GPU and pins offload there. Two or more non-negative ratios
   * (at least one positive, e.g. `[3, 1]` for a 75%/25% split) launch
   * llama-server with `--split-mode layer --tensor-split <ratios>` so
   * the model's layers spread across GPUs proportionally. With
   * `device: "auto"` no single device is pinned — llama.cpp sees every
   * GPU; an explicit comma-separated `device` list (e.g.
   * `"Vulkan0,Vulkan1"`) restricts the split to those devices.
   * `device: "cpu"` wins over this field and disables splitting. The
   * embedding daemon is never split — it keeps pinning one device.
   * Added in config v48; older files inherit `[]` transparently.
   */
  tensorSplit: number[];
  /**
   * llama-server request slots (`--parallel`) for the managed chat
   * daemon: `"auto"` (the default since config v63) or a pinned 1..8.
   *
   * Fusion workers run one per slot, so this is the ceiling on how many
   * of them run at once rather than queueing. `"auto"` derives it from
   * the context the daemon is launched with — llama.cpp divides that
   * context between the slots, and a slot smaller than a worker's own
   * prompt cannot serve one (see `worker-slots.ts`). That makes the
   * number a property of the machine, which is the party that knows it.
   *
   * `"auto"` also reads which way fusion is pointing. With the legs
   * swapped — a local orchestrator and cloud workers — the daemon serves
   * exactly one stream, so it launches with one slot: a second one
   * cannot be used and is not free (see `local-leg-role.ts`).
   *
   * A pinned number is honoured as written, in either direction: an
   * external server, an unusual model, a benchmark. Applied on the next
   * daemon start.
   */
  parallel: number | "auto";
  /**
   * `--swa-full` for a sliding-window model (Gemma 4 and kin): keep the
   * whole context in the sliding layers so a partially matching prompt
   * reuses its matching prefix instead of re-reading everything — at a
   * several-fold KV cost for those layers.
   *   - `"auto"` (default) — on when the full-SWA KV estimate fits the
   *     launch's memory budget (see `swa-full.ts`), else off.
   *   - `"on"` / `"off"` — always / never.
   * Models without sliding-window layers ignore it. Applied on the next
   * daemon start.
   */
  swaFull: SwaFullPreference;
  /**
   * Experts of a mixture-of-experts model on the CPU (`--n-cpu-moe`,
   * ATO-2380): `"auto"` (default) moves the fewest layers' experts to
   * system RAM when the model does not fit the GPU's free memory (on Apple
   * silicon, Metal's working set, ATO-2455); `"off"` never; a number 1..512
   * pins that many layers. Dense models and CPU-only launches ignore it
   * (see `cpu-moe.ts`). Additive and unversioned: absent means `"auto"`.
   * Applied on the next daemon start.
   *
   * Other unified-memory GPUs get no flag. On Apple silicon the fit is
   * weighed with the cache at the 32,768-token floor, and only when the
   * whole model and its cache still fit RAM minus the system's headroom.
   */
  cpuMoe?: CpuMoePreference;
  /**
   * Other computers that lend memory to one model through llama.cpp RPC
   * (ATO-2338): `"host:port"` of each one running `atomic-agent models
   * rpc-worker`. Empty (default) means this computer alone. Needs an
   * engine build with RPC; the launch refuses otherwise. RPC traffic is
   * not authenticated: list only computers on a network you trust.
   * Additive and unversioned. Applied on the next daemon start.
   */
  rpcServers?: string[];
  /**
   * Draft-model speculative decoding (`--model-draft`, ATO-2424):
   * `"off"` (default); `"auto"` uses the catalog's draft for the chat
   * model; a model id or an absolute path to a `.gguf` names one. The
   * draft is added only when it fits in what the fitted context window
   * left, on a GPU, with the llama-server engine (Atomic Core does not run
   * speculative decoding on TurboQuant yet), for a model whose cache can
   * drop rejected tokens and a draft with the same tokenizer. A launch the
   * draft breaks retries once without it. Additive and unversioned.
   * Applied on the next daemon start.
   */
  draftModel?: string;
  /**
   * Stop the managed chat daemon when the last CLI session exits.
   * `true` (default) — closing the terminal frees the RAM/VRAM the
   * model was holding; a second live session keeps the daemon up (see
   * `session-registry.ts`). `false` — keep the model warm between
   * sessions; the operator stops it via `atomic-agent models stop`.
   * Standalone daemons started with `models start` are never touched.
   * Added in config v34; older files transparently get `true`.
   */
  stopOnExit: boolean;
  /**
   * Bring the managed chat daemon back by itself when it dies (or, from
   * the wedge watchdog, stops answering) while this TUI owns it. `true`
   * (default): a crashed or killed llama-server is restarted within a
   * few seconds and a parked turn resumes on it; three deaths within a
   * minute of their start stop the retries and name the fault. `false`:
   * a dead daemon stays dead until `/llm restart` or `R`. Files that
   * predate the key get `true`.
   */
  autoRestart: boolean;
  /**
   * LoRA adapters for the managed chat server, keyed by local model id
   * (ATO-1106): `{ "<modelId>": { "path": "/abs/adapter.gguf", "scale": 0.8 } }`.
   * The adapter of the model being launched is passed as `--lora` (or
   * `--lora-scaled` when `scale` is not 1); a missing file fails that
   * launch with its path. A running server launched with another adapter
   * is restarted on the next start instead of adopted. Additive and
   * unversioned: absent means no adapters, as before.
   */
  loraAdapters?: Record<string, LoraAdapter>;
  /**
   * Folder that holds the downloaded models (ATO-2106), for example one on
   * an external disk. Absent (default) keeps them in `<dataDir>/models`.
   * `atomic-agent models dir <path>` moves the models there and writes
   * this key; `models dir --reset` moves them back and removes it. `~` is
   * the home directory. Additive and unversioned.
   */
  modelsDirOverride?: string;
  /**
   * Keep the chat daemon's prompt cache on disk between runs (ATO-456).
   * `true`: the managed server starts with `--slot-save-path`, the cache
   * of every idle slot is saved before a managed stop and the newest
   * saves are loaded back after the next start, so a long conversation
   * continues without the model reading it all again. A save is only
   * loaded into a launch with the same model, engine build and cache
   * flags; others are deleted. At most 8 GiB on disk, oldest first.
   * `false` (default): nothing is written.
   */
  promptDiskCache: boolean;
  /**
   * Share the local model with other apps and devices (ATO-2336): `true` makes `atomic-agent serve` answer `GET /raw/v1/models` and `POST /raw/v1/chat/completions`, the bare model with no agent, for callers that send the share key (`atomic-agent models share` turns this on and prints the key). Off when absent (the default): those routes answer 404. Additive and unversioned: a file without the key reads as `false`.
   */
  share: boolean;
  /**
   * ATO-2483: with `share` on, also listen for the shared model on the
   * local network (`0.0.0.0`), not only on this computer (`127.0.0.1`).
   * Absent or `false` (default): this computer only. Read only while
   * `share` is on, and any off removes it, so the network is always an
   * explicit choice. Only the
   * `/raw/v1` routes are on that listener. Additive and unversioned.
   */
  shareNetwork?: boolean;
  /**
   * ATO-2483: the port of the shared model's own listener (default 8787,
   * serve's own default port). A serve already listening on it answers the
   * `/raw/v1` routes on its main listener instead. Additive and unversioned.
   */
  sharePort?: number;
}

/**
 * How model and backend files are fetched. Added in config v52.
 * `connections` is the number of parallel HTTP range requests one file
 * is split across (1–64). Hugging Face's CDN caps each connection, so
 * one stream is slow regardless of the link; `1` restores the old
 * single-stream behaviour. The `ATOMIC_AGENT_DOWNLOAD_CONNECTIONS` env
 * var, when set, wins over this file value (operator override).
 */
export interface LocalModelDownloadConfig {
  /** Parallel HTTP range requests one model or backend file is split across, 1 to 64. Default `16`; `1` downloads in a single stream. `ATOMIC_AGENT_DOWNLOAD_CONNECTIONS` wins when set. */
  connections: number;
  /**
   * Origin that serves Hugging Face for this install (config v53), e.g.
   * a regional mirror. Catalogue and custom-model URLs stay canonical
   * `https://huggingface.co/...`; the endpoint is applied at request
   * time, so switching it never invalidates a partial download. The
   * `HF_ENDPOINT` env var (what `huggingface_hub` honours) wins over
   * this value when set.
   */
  hfEndpoint: string;
}

/**
 * Memory-v2 phase 1B. Second managed `llama-server` instance dedicated
 * to `/embedding`. Lives next to the chat daemon in `<stateDir>/llamacpp/`
 * but runs as a separate OS process on its own port. The reason is
 * structural: `--embeddings` switches llama-server to pooling-only
 * mode, so the same process cannot serve `/completion` and `/embedding`
 * simultaneously.
 *
 * Lifecycle is tied to the chat daemon at the CLI level
 * (`atomic-agent models start` brings both up, `models stop` brings
 * both down) but failure isolation is preserved: if the embedding
 * daemon refuses to start, the chat daemon still runs and the memory
 * subsystem transparently falls back to FTS5-only recall.
 *
 * `enabled=false` (default) ⇒ no second daemon, no embedding writes,
 * no hybrid recall — observably identical to phase 1A.
 */
export interface UserManagedEmbeddingLlmConfig {
  /** Master switch for the managed embeddings daemon. Hybrid recall also needs `memory.embeddings.enabled` and a chosen `modelId`; when off, recall is keyword-only. Default `false`. */
  enabled: boolean;
  /** `EmbeddingModelId` from the catalog, or `null` when not chosen. */
  modelId: string | null;
  /** Loopback port the managed embeddings daemon listens on. Default `19092`. */
  port: number;
  /** Base URL of the embedding-only llama-server. */
  url: string;
}

export interface RuntimeLocalModelsConfig {
  url: string;
  apiKey: string | null;
  healthPath: string;
  completionPath: string;
  /** Upper bound on `n_predict` for each completion when the caller omits `maxTokens`. */
  completionMaxTokens: number;
  healthTimeoutMs: number;
  /**
   * For a unary `complete()`, the whole-request budget. For
   * `completeStream()`, an **idle** budget: how long llama-server may
   * stay silent between bytes once the reply has started. A healthy
   * generation refreshes it on every chunk, so it never caps how long
   * an answer may be — see `streamTotalTimeoutMs` for that — and it
   * does not bound the wait for the first byte — see
   * `firstTokenTimeoutMs`.
   */
  requestTimeoutMs: number;
  /**
   * How long a `completeStream()` may wait for its FIRST byte, from the
   * moment the request is sent. That wait is queueing behind busy slots
   * plus prompt evaluation — on one GPU shared by several fusion
   * workers, legitimately many minutes — so it has its own budget
   * rather than `requestTimeoutMs`: at 300 s a queued worker whose slot
   * had not evaluated a single token was cancelled as if the server
   * were dead. Never shorter than `requestTimeoutMs` in effect.
   * Env-only, like the other local-LLM timeouts:
   * `ATOMIC_AGENT_LLAMA_FIRST_TOKEN_TIMEOUT_MS`.
   */
  firstTokenTimeoutMs: number;
  /**
   * Absolute cap on one streaming response, measured from the moment
   * response headers arrive. `requestTimeoutMs` only bounds silence,
   * so without this a server dribbling one byte just under the idle
   * budget would pin a slot, a session and — in headless `run` — a
   * process forever. Deliberately far above any honest local
   * generation; it is a backstop, not a budget.
   */
  streamTotalTimeoutMs: number;
  healthRetries: number;
  healthRetryBackoffMs: number;
  /**
   * Maximum number of attempts for `complete()` and the initial
   * non-streaming fetch of `completeStream()`. Retries apply only to
   * transport-level errors (network failures, HTTP 5xx) — 4xx grammar
   * or validation errors short-circuit immediately.
   */
  completionRetries: number;
  /** Base delay between completion retries; grows exponentially with jitter. */
  completionRetryBackoffMs: number;
  defaultSlotId: number;
  /** `external` uses `url`; `managed` overrides runtime `url` to localhost + `managed.port`. */
  mode: LocalLlmMode;
  /** Mirrors `UserConfigFile.localModels.useServerTemplate`. */
  useServerTemplate: LocalTemplateSetting;
  /** Mirrors `UserConfigFile.localModels.thinking`. */
  thinking: LocalTemplateSetting;
  /** Mirrors `UserConfigFile.localModels.reasoningBudgetTokens`. */
  reasoningBudgetTokens: number;
  /**
   * Mirrors `UserConfigFile.localModels.drySampler`. Optional so a
   * hand-built runtime config that predates the field reads as off.
   */
  drySampler?: boolean;
  /**
   * Mirrors `UserConfigFile.localModels.modelSampling`. Optional so a
   * hand-built runtime config that predates the field reads as off.
   */
  modelSampling?: boolean;
  /** Mirrors `UserConfigFile.localModels.modelSamplingOverrides` (ATO-2482). */
  modelSamplingOverrides?: Readonly<Record<string, LocalModelSampling>>;
  /**
   * Mirrors `UserConfigFile.localModels.strictToolArgs`. Optional so a
   * hand-built runtime config that predates the field reads as off.
   */
  strictToolArgs?: boolean;
  /**
   * Where `completionMaxTokens` and `requestTimeoutMs` came from
   * (ATO-922): the env override or `config.json`. Logged at start so a
   * file value the env silently beat is visible. Optional so a
   * hand-built runtime config reads as "unknown".
   */
  valueSources?: LocalModelsValueSources;
  managed: UserManagedLocalLlmConfig;
  /**
   * Memory-v2 phase 1B. Second managed daemon for `/embedding`.
   * Mirrors `UserConfigFile.localModels.embeddings`. The runtime
   * connects to `http://127.0.0.1:<embeddings.port>` for embedding
   * requests when `embeddings.enabled` is true and the daemon is
   * healthy. Disabled / unreachable ⇒ FTS5-only recall path.
   */
  embeddings: UserManagedEmbeddingLlmConfig;
  /** Parallel-connection download settings (config v52). */
  download: LocalModelDownloadConfig;
}

/** Which layer set a local-model knob (ATO-922). */
export type LocalModelsValueSource = "env" | "config";

export interface LocalModelsValueSources {
  completionMaxTokens: LocalModelsValueSource;
  requestTimeoutMs: LocalModelsValueSource;
}

export interface UserLocalModelsConfig {
  /** Base URL of the External llama-server the agent talks to when `mode` is `external`; `managed` mode uses `managed.port` instead. Default `http://127.0.0.1:9931`. */
  url: string;
  mode: LocalLlmMode;
  /**
   * Upper bound on `n_predict` for grammar-constrained tool-call
   * completions. Added in config v7 to let users raise the cap
   * without juggling the `ATOMIC_AGENT_LLAMA_MAX_TOKENS` env var.
   * Range [64, 131072]. The env var, when set, still wins over
   * this file value (operator override).
   */
  completionMaxTokens: number;
  /**
   * Budget of one request to the local model: the whole request for a
   * unary completion, the idle gap between bytes for a stream (see
   * `RuntimeLocalModelsConfig.requestTimeoutMs`). Default 300 000 ms.
   * `ATOMIC_AGENT_LLAMA_REQUEST_TIMEOUT_MS`, when set, still wins over
   * this file value (ATO-922). Unversioned and additive: an older file
   * has no field and reads the default, as before.
   */
  requestTimeoutMs: number;
  /**
   * Render local prompts through the model's own chat template
   * (llama-server `POST /apply-template`) instead of atag's hand-built
   * framing. `auto` (default) uses the template for every family
   * without a hand-built profile — everything but Gemma and Qwen —
   * so Llama, GLM, Mistral and other GGUFs get their turn markers.
   * `on` forces it for every model, `off` keeps the raw framing.
   * The GBNF grammar applies either way. Added in config v66.
   */
  useServerTemplate: LocalTemplateSetting;
  /**
   * The template's thinking switch (`chat_template_kwargs:
   * {enable_thinking}`) on server-templated prompts, for families
   * whose template reads it. `auto` (default) leaves the template's
   * own default; `on` / `off` set it. Added in config v66. Since v68
   * `off` also reaches the hand-built prompt of a `qwen-think` model:
   * the prompt ends with the template's own disabled marker and the
   * grammar drops the reasoning prelude.
   */
  thinking: LocalTemplateSetting;
  /**
   * How many tokens a local reasoning model may spend thinking before
   * a tool call, on the grammar path. The GBNF prelude bounds the
   * think block at `reasoningBudgetTokens × 4` characters; past that
   * the sampler admits only the close sentinel, so the model is forced
   * to close the block and emit the call. `0` leaves the prelude
   * unbounded. The forced final step (`reply` / `finish`) is never
   * cut. Range `0` or [64, 32768]. llama.cpp caps one grammar
   * quantifier at 1,999 repetitions (#600); the prelude chains
   * quantifiers under it, so the whole range is enforced (ATO-607).
   * Added in config v68; default `0` since v78 (was 1500).
   */
  reasoningBudgetTokens: number;
  /**
   * Turn on llama.cpp's DRY ("don't repeat yourself") sampler for every
   * `/completion` request to a llama.cpp-family engine (Atomic Core, the
   * managed llama-server, an External llama-server). It penalises a
   * token that would extend a sequence already in the last 256 tokens
   * of prompt plus reply, which targets the verbatim prose loops small
   * models fall into. Ollama, cloud providers and the vision describe call
   * never see it. Default `false`, unversioned and additive:
   * an older file has no field and reads as off.
   */
  drySampler: boolean;
  /**
   * Use the sampling a local model's authors recommend (ATO-2202): the
   * `general.sampling.*` keys of its GGUF header, else a
   * `generation_config.json` next to the file, for temperature, top-p,
   * top-k, min-p and the repeat penalty. A value the request sets itself
   * and the `ATOMIC_AGENT_LLAMA_*` overrides still win; a field the
   * model does not name keeps the built-in default (0.2 / 0.95 / 40).
   * llama.cpp-family engines only. Default `true` since v80 (ATO-2480;
   * it was `false` from ATO-2202): an older file's `false` migrates to
   * `true`, and an explicit `false` in a v80+ file is honoured.
   *
   * ATO-2482: a curated model's catalog `sampling` (the model card's
   * values, one set per thinking mode) sits over the header and is used
   * under the same switch. The person's own sets
   * (`modelSamplingOverrides`, `customModels[].sampling`) apply either way.
   */
  modelSampling: boolean;
  /**
   * The person's own sampling per model id (ATO-2482): `{ "qwen-3.5-4b":
   * { "temperature": 0.6, "noThinking": { "temperature": 0.5 } } }`.
   * Fields are `temperature`, `topP`, `topK`, `minP`, `presencePenalty`,
   * `repeatPenalty`, `repeatLastN`; `thinking` / `noThinking` hold a set
   * for one mode. Applied over the model's own values whether
   * `modelSampling` is on or not; a request's own field and the
   * `ATOMIC_AGENT_LLAMA_*` overrides still win. Written by `atomic-agent
   * models sampling` and the desktop's Sampling row. Absent by default,
   * unversioned and additive. An added model keeps its set on its own
   * entry instead (`customModels[].sampling`).
   */
  modelSamplingOverrides?: Record<string, LocalModelSampling>;
  /**
   * Hold a local model's tool ARGUMENTS to each tool's JSON Schema on
   * the grammar path, not only its tool names (ATO-633): a key the
   * schema does not know, a missing required key or a value outside an
   * `enum` cannot be sampled. Applies to the tools on the generic call
   * branch; a tool whose schema does not convert stays on the any-object
   * path (`src/llm/grammar/strict-tool-args.ts`). Default `false`,
   * unversioned and additive: an older file has no field and reads as off.
   */
  strictToolArgs: boolean;
  managed: UserManagedLocalLlmConfig;
  /**
   * Memory-v2 phase 1B. Optional second managed daemon for
   * embeddings. Added in config v12; older files are upgraded with
   * `{ enabled: false, modelId: null, port: 19092 }`.
   */
  embeddings: UserManagedEmbeddingLlmConfig;
  /** Parallel-connection download settings (config v52). */
  download: LocalModelDownloadConfig;
  /**
   * GGUF models the operator added from an arbitrary Hugging Face repo
   * (config v44). Each entry is a whole `LocalModelDef` with a
   * `custom-` prefixed id; `loadConfig()` publishes them to the catalog
   * registry so curated and added models resolve through one lookup.
   * Older files inherit `[]`.
   */
  customModels: LocalModelDef[];
}
