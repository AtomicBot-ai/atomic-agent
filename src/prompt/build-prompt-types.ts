import type { ModelProfile } from "../llm/model-profile.js";
import type {
  PromptMessages,
  ToolCallTransport,
} from "../llm/provider/completion-types.js";
import type { ThinkingSetting } from "../llm/server-template-policy.js";
import type { ProfileFact } from "../memory/profile-store.js";
import type { ProfileClipStats } from "./clip-profile-section.js";
import type { ConversationPackStart } from "../session/conversation-turn.js";
import type { SessionState } from "../session/session-state.js";
import type {
  CapabilitiesSummary,
  SkillCatalogEntry,
  ToolDescriptor,
} from "./stable-prefix.js";
import type { TokenBudgetLimits } from "./token-budget.js";
import type { AnswerChannel } from "./answer-style.js";
import type { ToolRole } from "../tools/tool-roles.js";

export interface BuildPromptInput {
  workspace?: import("../session/workspace-context.js").SessionWorkspace;
  /**
   * Path-scoped project rules for a local prompt (ATO-2443), which has no
   * cloud workspace: each joins `### project-rules`, after the
   * conversation, once a file tool touched a matching file. A cloud prompt
   * reads `workspace.pathRules` instead.
   */
  pathRules?: readonly import("../session/workspace-context.js").PathRule[];
  /**
   * Estimated cost of the request's native `tools` array (JSON schemas),
   * set on a `native_tools` link in either model mode. The window holds
   * it beside the prompt text, so the budget subtracts it (ATO-1678;
   * before, only the cloud budget did). Absent on the grammar transport.
   */
  toolSchemaTokens?: number;
  /**
   * `toolSchemaTokens` split into built-in tools and one part per MCP
   * server, summing to it (ATO-2453). Set only together with it, by
   * `toolSchemaPromptInput`; absent when no MCP tool is on the wire.
   */
  toolSchemaParts?: readonly import("./prompt-part-shares.js").PromptPart[];
  /** Stage 1 metadata only: does not change rendering or budgets yet. */
  modelMode?: import("../llm/model-mode.js").ResolvedModelMode;
  session: SessionState;
  toolDescriptors: readonly ToolDescriptor[];
  capabilities: CapabilitiesSummary;
  skillCatalog: readonly SkillCatalogEntry[];
  /**
   * Installed skills the catalog budget left out. Forwarded into
   * `buildStablePrefix`, which ends `### skills` on a truncation marker
   * when it is above zero (issue #466). Omitted / `0` keeps the prefix
   * byte-identical to the legacy output.
   */
  skillCatalogDropped?: number;
  systemPersona?: string;
  /**
   * The session's latched user persona (ATO-54), forwarded into
   * `buildStablePrefix` as `### persona`. Omitted: no block.
   */
  persona?: import("./persona-block.js").PersonaPromptInput;
  /**
   * Single-stream decode speed of the local worker daemon (tokens per
   * second), measured once at daemon start and held on the model profile
   * manager. Rendered into the `### fusion` machine facts as "~N tok/s";
   * `null` / absent says nothing. Read only when that block renders.
   */
  fusionTokensPerSecond?: number | null;
  /**
   * What past fusion runs on this machine showed (ATO-949), from the
   * outcome log's summary, held per session. Rendered into the
   * `### fusion` block as "Past runs here: …"; absent or empty says
   * nothing.
   */
  fusionPastRuns?: readonly string[] | null;
  /**
   * Transport the serving link uses for tool calls. Forwarded into
   * `buildStablePrefix`, where `"native_tools"` swaps the text-JSON
   * emission mandate for native function-calling guidance (issue #285).
   * Omitted or `"grammar"` keeps the stable prefix byte-identical to
   * the legacy output.
   */
  toolTransport?: ToolCallTransport;
  /**
   * The turn's tool role (`tool-roles.ts`), forwarded into
   * `buildStablePrefix` (per-role `### tools` block) and used to keep
   * `### loaded-tools` free of tools the prefix already describes in
   * full. Omitted or `"full"` keeps both byte-identical to the
   * pre-role output.
   */
  toolRole?: ToolRole;
  /**
   * The surface that shows this turn's reply (`answer-style.ts`). Set,
   * the stable prefix carries `### answer-style` for that channel, in
   * its short form unless `modelMode` is `cloud`. Omitted (benchmarks,
   * fusion workers, HTTP, scheduler), no block: the prefix is
   * byte-identical to before ATO-966.
   */
  answerChannel?: AnswerChannel;
  /**
   * Pre-formatted current date (see `formatCurrentDate`) rendered as a
   * `CURRENT DATE:` line in the variable tail just before `### respond`.
   * Lives in the tail, not the stable prefix, so it never affects
   * KV-cache reuse. When omitted the line is not rendered.
   */
  currentDate?: string;
  tokenBudget?: number;
  conversationMaxTokens?: number;
  /** Overrides `agent.conversationMaxPairs` for this build. */
  conversationMaxPairs?: number;
  /**
   * Overrides `agent.conversationLowWater` for this build: the share of
   * a limit the transcript drops to when that limit overflows, so the
   * cut holds for the steps that follow instead of moving every step.
   */
  conversationLowWater?: number;
  /**
   * The model's context window, when something other than the profile
   * probe knows it.
   *
   * `profile.contextWindow` is filled only by the llama-server `/props`
   * probe, so on a cloud model the budget had no window at all and every
   * window-relative decision — the auto cap especially — silently fell
   * back to a fixed number. The provider catalogue does know, and this
   * is how that reaches the budget. Kept separate from `profile` so the
   * UI can still tell a probed window from a catalogued one.
   */
  contextWindow?: number | null;
  /**
   * Render the compact scaffold (ATO-1116, `compact-prompt.ts`). The
   * agent step passes its session-latched decision
   * (`CompactPromptLatch`) so the stable prefix cannot flip
   * mid-session. Omitted: decided here from `agent.prompt.compact` and
   * the resolved window, statelessly.
   */
  compactPrompt?: boolean;
  /**
   * The window the latched {@link compactPrompt} decision was made
   * from. When set (including `null`), the compact skill catalog budget
   * is scaled to it instead of this step's window, so a step that
   * cannot see the window keeps the same catalog bytes. Ignored without
   * `compactPrompt`.
   */
  compactPromptWindow?: number | null;
  /**
   * Whether `profile.contextWindow` describes the model *this* prompt
   * is being built for. Default `true` — every single-leg caller.
   *
   * The profile comes from the llama-server `/props` probe, so its
   * window is the local model's. In Fusion the two legs are different
   * models: a cloud orchestrator's prompt was being budgeted against
   * the local worker's per-slot `n_ctx` (`--ctx-size / --parallel`, so
   * 262144/16 = 16384 on a 16-slot daemon), which both clipped the
   * transcript to a fraction of the cloud window and drew a gauge that
   * read past 100% — the pinned newest task plus fixed overhead do not
   * fit a window that small. `false` makes `contextWindow` above the
   * only source, which for a cloud leg is its catalogue entry.
   */
  profileWindowApplies?: boolean;
  /**
   * The local worker leg's request-slot count as the llama-server
   * reported it, `null` (or absent) until observed. The `### fusion`
   * machine facts state it for an external server, whose `--parallel`
   * the config cannot know. See `resolveFusionMachineFacts`.
   */
  liveWorkerSlots?: number | null;
  /**
   * The operator's request behind the running turn, as the runtime
   * recorded it (`pickOriginalRequest`). Rendered as `### request`
   * before `### conversation` only when the packer has dropped the user
   * turn that carried it — see `request-section.ts`.
   */
  originalRequest?: string;
  /**
   * Overrides `agent.sessionSectionsMaxTokens` for this build. `0` (or
   * omitted) keeps the `tokenBudget * 0.15` share.
   */
  sessionSectionsMaxTokens?: number;
  worldSnapshotMaxTokens?: number;
  completionMaxTokens?: number;
  /**
   * Overrides `localModels.reasoningBudgetTokens` for this build. Only
   * counted when the profile reasons and thinking is not switched off:
   * the reply reserve then keeps room for the tool call after the think
   * block (ATO-1295).
   */
  reasoningBudgetTokens?: number;
  transientNotice?: string;
  /**
   * The serving route changed since the session's previous turn
   * (`route-change-note.ts`). Rendered as `### route` right after
   * `### conversation`, on every step of that one turn and never again:
   * after the transcript, so the next turn dropping it leaves the
   * conversation's cached tokens untouched, and in the tail, so the
   * stable prefix never moves.
   */
  routeNote?: string;
  /**
   * Text the user's UserPromptSubmit hooks printed for this
   * turn (ATO-2198). Rendered as `### hook-context` after `### route` and `### hook-session-start`,
   * in the tail for the same reason.
   */
  hookContext?: string;
  /**
   * What SessionStart hooks printed for this session (ATO-2198). Rendered
   * as `### hook-session-start` right before `### hook-context`, in the tail;
   * the runtime passes the same text on every turn, so the cloud journal
   * keeps one entry and never retracts it.
   */
  sessionHookContext?: string;
  profile?: ModelProfile;
  /**
   * Suppress the llama-server template artifacts around the generation
   * point: the trailing reasoning-open prefill (`<think>` for
   * qwen-think) and the Gemma turn-framing tokens (system-turn opener,
   * `<|think|>` system token, trailing turn close + model-turn opener).
   *
   * Set for prompts served over an OpenAI-compatible *chat* API
   * (`toolTransport: "native_tools"`): there the prompt ships as a chat
   * message, the provider applies its own template server-side, and a
   * literal open tag is at best noise the model echoes back — and at
   * worst corrupted server-side (Ollama Cloud mangles literal
   * `<think>`/`</think>` strings; ollama/ollama#17248, issue #283).
   * The prefill only makes sense on the raw text-completion (grammar)
   * transport, where the local template expects the tag pre-typed.
   */
  suppressReasoningPrefill?: boolean;
  /**
   * `localModels.thinking` as it applies to the hand-built prompt (F49):
   * `off` on a profile with a prompt-side disabled marker (`qwen-think`)
   * ends the prompt with the template's own empty think block instead
   * of the open-tag prefill; `on` / `auto` change nothing, and so does
   * any value on a profile without a marker (Gemma 4's turn framing).
   * Defaults to the config value. Ignored when the prefill is suppressed.
   */
  thinking?: ThinkingSetting;
  profileFacts?: readonly ProfileFact[];
  profileMaxTokens?: number;
  userMessage?: string | null;
  contextualKeywordGate?: boolean;
  /**
   * Hide profile facts with `voteScore <= -threshold`, pinned or not.
   * Defaults to `config.memory.voting.profileFilterThreshold`; `0`
   * disables the filter.
   */
  profileFilterThreshold?: number;
  recallPreviewChars?: number;
  recallMaxTokens?: number;
  memoryIndexMaxTokens?: number;
  /**
   * Memory-v2 phase 5. Safety cap for the `### lessons` pointer
   * section. Defaults to `config.memory.lessons.maxTokens` (300).
   */
  lessonsMaxTokens?: number;
  /**
   * Memory-v2 phase 7b. Safety cap for the `### procedures` pointer
   * section. Defaults to `config.memory.procedures.maxTokens` (400).
   */
  proceduresMaxTokens?: number;
  /** Safety cap for `### loaded-tools` (defaults to `agent.loadedToolsMaxTokens`). */
  loadedToolsMaxTokens?: number;
}

export interface BuiltPromptTruncationFlags {
  loadedSkills: boolean;
  sessionFacts: boolean;
  loadedTools: boolean;
  profile: boolean;
  worldSnapshot: boolean;
  conversation: boolean;
  recalled: boolean;
  memoryIndex: boolean;
}

export interface BuiltPrompt {
  cloudContext?: import("../session/cloud-context.js").CloudContext;
  contextBudget?: { window: number | null; replyReserve: number };
  /** Diagnostic only; never included in the model-visible text. */
  modelMode?: import("../llm/model-mode.js").ResolvedModelMode;
  /** Untrimmed active history, used only to plan compaction before packing loses content. */
  compactionBudget?: { cap: number; activeTokens: number; activePairs: number };
  text: string;
  stablePrefix: string;
  tail: string;
  /**
   * The same prompt as structure — stable prefix, the packed turns, and
   * the tail without its `### conversation` section — for a provider
   * that sends history as real chat messages. Built from the same packed
   * conversation as `text`, so the two never disagree.
   */
  messages: PromptMessages;
  tokens: {
    compaction?: number;
    stablePrefix: number;
    loadedSkills: number;
    sessionFacts: number;
    loadedTools: number;
    profile: number;
    worldSnapshot: number;
    conversation: number;
    recalled: number;
    memoryIndex: number;
    taskPolicy: number;
    /**
     * The `### project` block (ATO-42) as sent, after its
     * `PROJECT_SECTION_MAX_TOKENS` cut; included in `total` (ATO-2452).
     * Absent when the chat is in no project.
     */
    project?: number;
    /**
     * Path-scoped project rules attached so far (ATO-2443): the local
     * `### project-rules` section, or the cloud journal's `project-rule:`
     * entries. Absent when none is attached.
     */
    projectRules?: number;
    /**
     * The `### lessons` and `### procedures` blocks as sent, after their
     * `memory.*.maxTokens` cut; included in `total` (ATO-2775). Absent
     * when nothing was recalled.
     */
    lessons?: number;
    procedures?: number;
    /**
     * The native `tools` array sent beside the text (`toolSchemaTokens`);
     * included in `total`. Absent when the request carries none.
     */
    toolSchema?: number;
    total: number;
  };
  /**
   * The reply reserve the local budget held back
   * (`effectiveReplyReserve`), for diagnostics only: not `n_predict`.
   * The cloud prompt reports it on `contextBudget` instead.
   */
  replyReserve?: number;
  limits: TokenBudgetLimits;
  truncated: boolean;
  truncation: BuiltPromptTruncationFlags;
  contextWindow: number | null;
  conversationCapEffective: number;
  /**
   * `agent.conversationMaxTokens` was left at `0` — the transcript takes
   * whatever the window leaves rather than sitting under a fixed
   * ceiling. Reported rather than inferred: under auto the configured
   * figure in `limits.conversation` is a *fallback* for an unknown
   * window, not a ceiling, and comparing it against
   * `conversationCapEffective` — which is how the UI decides what is
   * holding the transcript down — would name the wrong knob.
   */
  conversationCapAuto: boolean;
  droppedTurns: number;
  /** Macro-turns the prompt carries. */
  conversationPairs: number;
  /** Macro-turns dropped whole. */
  droppedPairs: number;
  /** The cap in force, i.e. `agent.conversationMaxPairs`. */
  conversationPairsCap: number;
  /** Which limit made the cut, when history was trimmed at all. */
  conversationBoundBy: "pairs" | "tokens" | null;
  /**
   * Where the transcript was cut, for the session to remember so the
   * next build holds the same start (`SessionState.conversationPackStart`).
   * `null` when nothing was dropped.
   */
  conversationPackStart: ConversationPackStart | null;
  /**
   * Token cost of each macro-turn, oldest first.
   *
   * Published so the context panel can answer "what would N tasks cost?"
   * with a prefix sum instead of waiting for the next prompt build —
   * lowering the pair count has to move the gauge while the operator is
   * looking at it, not one turn later. Per-turn costs are already
   * memoised, so this is close to free.
   */
  pairCosts: number[];
  /**
   * Present only when `memory.profile.maxTokens` left facts out of
   * `### profile` (issue #407). Counts, never values.
   */
  profileClip?: ProfileClipStats;
  /**
   * ATO-42: the `### project` block of the local prompt, when the chat is
   * in a project with instructions. `tokens` is the full text's estimate,
   * `truncated` says the block was cut to `PROJECT_SECTION_MAX_TOKENS`.
   * Absent on the cloud prompt, which carries the whole text.
   */
  project?: { name: string | null; tokens: number; truncated: boolean };
  /**
   * What `tokens.toolSchema` is made of, by MCP server (ATO-2453): the
   * input's `toolSchemaParts`, passed through when the schemas were
   * counted. Absent otherwise.
   */
  toolSchemaParts?: readonly import("./prompt-part-shares.js").PromptPart[];
}
