# Prompt assembly

Status: current
Owner: src/prompt/

## Stable prefix

`buildStablePrefix` owns persona, rules, skill catalog, tools, capabilities and instructions. Catalog/role changes intentionally alter these bytes; loading a tool/skill or writing a profile does not. The grammar is sent per request, outside the cached prefix. The capabilities block may carry one [`machine:` line](../machine-line.ts) (installed RAM, CPU name, GPU presence, OS name; never free memory or disk), read once per runtime and rendered only when the serving provider is on a loopback address, so hardware details stay off cloud and network providers.

`### answer-style` ([answer-style.ts](../answer-style.ts)) follows `### rules` when the turn names the surface that shows the reply: terminal (TUI), desktop (sidecar), Telegram or Discord, mapped from the turn origin. It says how the final reply should read (answer first, no retold tool output, paths as code, headings only for long replies) plus that surface's limits (Telegram: no tables, under 3500 characters). A cloud model mode gets the full form (~130-150 tokens); local or unset gets a one-line short form (~40 tokens). The bytes depend only on channel and mode, so the prefix stays cache-stable within a session. Fusion workers, scheduler, HTTP and CLI turns pass no channel and get no block.

`### persona` ([persona-block.ts](../persona-block.ts)) follows `### answer-style` (or `### rules`) when the session runs under a user persona from `agent.personas` (ATO-54). It adds the user's instructions and optional style to the built-in system text and never replaces it. The persona is resolved once per session (env override, then the closest project binding, then `active`) and held by [persona-latch.ts](../persona-latch.ts), so a `/persona` switch or a config edit applies to the next session and never moves a live prefix. No persona, no block.

The [compact scaffold](../compact-prompt.ts) (`agent.prompt.compact`, default `auto`: on when the known window is at most 64K tokens, off when it is unknown) renders each tool's authored short form from [compact-tool-forms.ts](../compact-tool-forms.ts): a short summary, `argsSchema` unchanged, no examples, and `compact.tier: "rare"` tools as one-liners that `tool.view` loads. Persona, rules and instructions use shorter variants, and the skill catalog budget is `min(skills.catalogTokenBudget, 0.5% of the window)`. With every default tool mounted the estimate drops from about 9.6k to 3.7k tokens. The agent loop latches the decision per session together with the window it was made from (`CompactPromptLatch`, handed to the step as `StepDependencies.compactPromptLatch`), so a step that cannot see the window keeps the earlier scaffold and skill catalog budget instead of flipping the prefix; only a different known window re-decides. A fallback link decides from its own window.

## Local variable tail

The actual flat assembly in `build-prompt.ts` is:

1. Optional project (the client's project instructions, ATO-42, capped at `PROJECT_SECTION_MAX_TOKENS`), memory-index, session-facts, recalled; world.
2. Optional request when the original user request was packed out of view.
3. Optional context summary, then fresh conversation.
4. Optional route, hook-session-start (ATO-2198: what SessionStart hooks printed, on every turn of the session), hook-context (what UserPromptSubmit hooks printed for this turn), profile, lessons, procedures, loaded-skills, loaded-tools, task-policy, notice.
5. Respond anchor and profile-specific generation framing.

Empty optional sections are omitted. Notice composition and structured messages share this contract. Sections changed by a step follow conversation; moving them above it can invalidate already read transcript context. The turn's memory snapshot is fetched before stepping.

## Local budget and packing

Configured caps, context-window detection, reserved completion capacity and section budgets jointly bound the prompt. The reply reserve of the flat assembly (`effectiveReplyReserve`) is `localModels.completionMaxTokens`, at most half a known window, and on any route with a known window under 32k at most what leaves the prompt 16k (never below a quarter of the window or 1024): 8k reserves 2048, 16k 4096, 24k 8192, 32k and up are unchanged. With half of a 16k window reserved the default scaffold left the transcript only the 512-token floor. A local reasoning model that thinks on the prompt with a bounded `localModels.reasoningBudgetTokens` gets at least that budget plus 1024 tokens for the tool call, within the cap and half the window (ATO-1295): on 16k a 4000 budget reserves 5024 instead of 4096, and the runtime warns at load time when even that cannot fit. The reserve is the budget's figure, not `n_predict`. ConversationMaxTokens=0 means auto; the configured fallback when a window is unknown is not an arbitrary tiny token share. The packer retains its cut between overflows and cuts deeper when prefix reuse is unavailable; for the same reason [the compaction planner](../plan-compaction.ts) keeps a smaller tail there. Profile, lessons, procedures and loaded sections consume room that must not be counted twice. On a `native_tools` link the request's `tools` array (`toolSchemaTokens`, estimated from the same adapter that builds it) is subtracted too and counted in `tokens.total` as `tokens.toolSchema`, in local mode as in cloud (ATO-1678): a local Ollama, LM Studio or Fusion worker prompt used to be packed as if the schemas took no room. The built prompt reports the reserve it held back as `replyReserve`. A chat's reasoning level (ATO-490) on a grammar link plans the reserve for the level's think budget (`LOCAL_REASONING_BUDGET_TOKENS`, the bound its grammar sends) in place of `localModels.reasoningBudgetTokens`. When the fixed sections (prefix, tool schemas, memory, world) leave too little for that reserve beside the 512-token transcript floor, the reserve shares the leftover with the transcript instead ([crowded window](../crowded-window.ts), ATO-1678): half of it, at least `MIN_SMALL_WINDOW_REPLY_RESERVE`, never more than the full reserve; a 32k window with 20.5k of prefix and schemas reserves 5853 and gives the transcript 5853, where it used to pin the transcript to the floor and still overflow. On a known window the pinned current task is re-packed under a halved cap, up to four times, until it fits its cap ([fit](../fit-pinned-conversation.ts)); before, the pins alone sent 10.5k tokens against a 512 cap. A local step whose fixed part leaves less than the floor, that minimum reserve and the safety margin fails before the request with `ContextWindowTooSmallError` (cause `context_window_too_small`, not reported to error reporting), which asks for a bigger context or fewer tools and MCP servers.

Read the implementation for exact defaults; historical ~2.5k targets are not a universal current window ceiling.

`sessionSectionsMaxTokens` bounds session-facts and loaded-skills. An explicit cap is enforced verbatim, without a floor or a clamp to the model window: later world/memory/tool sections are not known at that point. An oversized cap can squeeze conversation to its floor and still overflow the window. These limitations are pinned in build-prompt tests; do not infer a total-prompt guarantee from this one cap.

## Cloud history

An explicit `modelMode: cloud` selects [build-cloud-prompt.ts](../build-cloud-prompt.ts) after the same stable prefix. It extends [the session journal](../../session/cloud-context.ts) with unmodified transcript records and full selected context updates. There are no section quotas, pair eviction, repeat-read substitution or post-reply aging. State updates follow the available conversation, identify the version they supersede and are omitted when unchanged. Skills already present as a full tool result are tagged instead of duplicated. Flat rendering and native messages use the same entries; native cloud messages have an empty mutable tail and durable call IDs.

Assembly is pure. Runtime saves its journal candidate before inference, while preview discards the candidate. A checkpoint carries the latest active instructions/state in full ahead of the unchanged suffix. Local/cloud switching preserves the journal; content clipped before the first cloud request cannot be recovered.

The [cloud workspace snapshot](../../runtime/docs/cloud-workspace.md) is an explicit input prepared before budget calculation. Its path and enabled descriptions determine capabilities/catalog; instruction blocks and `cloudLoadedSkills` enter the mutable journal. Body edits/removals never change the prefix, while catalog changes may. Disabled and source-switched skills are deactivated before compaction; local loaded state is independent. Cloud catalogs get a larger budget than `skills.catalogTokenBudget`: 2.5% of the window in catalog tokens (128K assumed when unknown), at least the configured budget and at most 100,000 tokens; skills beyond it are counted in the truncation line.

The remaining history budget comes from the actual window minus stable prefix, native schemas, reply reserve and a 1024-token safety margin. With an unknown window no arbitrary history cap is substituted. Cloud compaction is driven by window pressure, never the local pair cap. The inference seam rebuilds on cloud/fallback transitions for the attempted policy/window, and the OpenAI builder checks the final messages, schemas and effective output reserve before sending. An oversized request fails without hidden clipping. These are heuristic estimates; provider rejection remains authoritative. [Cloud context tests](../cloud-context.test.ts) and [execution seam tests](../../agent/cloud-context-seam.test.ts) exercise retention and accounting.

## Sources and tests

- [Assembly](../build-prompt.ts), [stable prefix](../stable-prefix.ts), [budget](../token-budget.ts).
- [Assembly tests](../build-prompt.test.ts), [auto cap](../conversation-cap-auto.test.ts), [profile invariants](../../llm/profile-invariants.test.ts).
- [Model framing](../../llm/docs/profiles.md), [tool contracts](../../tools/docs/contracts.md).

The pure [compaction planner](../plan-compaction.ts) measures history before mechanical packing. [The session projection](../../session/session-compaction.ts) feeds flat/native prompts and preview from one checkpoint and suffix, retaining covered task/user requests verbatim. Summary tokens are counted separately. Model calls and persistence belong to [runtime compaction](../../runtime/docs/compaction.md), never to prompt assembly or preview.

### Local Fusion result workers

In automatic mode a worker with `fusionReceipt.mode === "result"` uses the
compact scaffold from the first step, even for a large or unknown local window.
An explicit prompt setting still wins. The choice depends on the worker role,
never on its mutable notice or reply gate. The terminal step retains the same
catalogue and the execution gate still enforces the restricted tool set.
