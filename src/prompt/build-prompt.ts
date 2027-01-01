import { projectSessionConversation } from "../session/session-compaction.js";
import { buildCloudPrompt } from "./build-cloud-prompt.js";
import {
  buildSkillCatalogSection,
  cloudSkillCatalogBudget,
  reclipSkillCatalog,
} from "../skills/skill-catalog.js";
import { getConfig } from "../config/index.js";
import { getReasoningTurnFraming } from "../llm/model-profile.js";
import { thinkingDisabledOnBuiltPrompt } from "../llm/server-template-policy.js";
import { clipProfileSection } from "./clip-profile-section.js";
import { PROFILE_SECTION_CAPTION } from "../memory/profile-renderer.js";
import {
  renderMemoryIndexSection,
  renderRecalledSection,
} from "../memory/notes-renderer.js";
import { renderLessonsSection } from "../memory/lessons/lessons-renderer.js";
import { renderProceduresSection } from "../memory/procedures/procedures-renderer.js";
import { pairTokenCosts } from "../session/conversation-turn.js";
import { packConversationToFit } from "./fit-pinned-conversation.js";
import type { PromptMessages } from "../llm/provider/completion-types.js";
import {
  packedConversationTurns,
  renderPackedConversation,
  fitWorldSnapshotSection,
} from "./build-prompt-world-conversation.js";
import type {
  BuildPromptInput,
  BuiltPrompt,
  BuiltPromptTruncationFlags,
} from "./build-prompt-types.js";
import { resolveFusionMachineFacts } from "./fusion-machine-facts.js";
import { renderRequestSection, requestInView } from "./request-section.js";
import { buildStablePrefix } from "./stable-prefix.js";
import { capabilitiesForServedModel } from "./machine-line.js";
import { servedProviderOnThisMachine } from "../llm/provider/provider-on-this-machine.js";
import {
  applyCompactToolForms,
  compactSkillCatalogBudget,
  decideCompactPrompt,
} from "./compact-prompt.js";
import { buildSessionSectionParts } from "./session-tail-sections.js";
import { renderLoadedToolsSection } from "./render-loaded-tools.js";
import { partitionByRole } from "../tools/tool-roles.js";
import { renderTaskPolicy } from "./render-task-policy.js";
import {
  checkBudget,
  CONVERSATION_CAP_AUTO,
  CONVERSATION_CAP_AUTO_FALLBACK,
  defaultBudget,
  effectiveConversationBudget,
  estimateTokens,
  SESSION_SECTIONS_CAP_AUTO,
  truncateToTokens,
} from "./token-budget.js";
import { readSessionProject, renderSessionProjectBody } from "../session/session-project.js";
import { clipLocalPathRules, localPathRulesBudget, renderLocalPathRules } from "./path-rule-sections.js";

/**
 * ATO-42: the most the `### project` block takes in the local prompt. The
 * client caps the text at 16k characters; a small local window gets the
 * start of it, the cloud prompt (its own `project` section) all of it.
 */
export const PROJECT_SECTION_MAX_TOKENS = 1_500;

export type {
  BuildPromptInput,
  BuiltPrompt,
  BuiltPromptTruncationFlags,
} from "./build-prompt-types.js";

// Current section order and cache contracts: docs/assembly.md.
// Historical phase rationale: ../../docs/archive/2026-10-06/MEMORY_FABRIC_V2.md.
// Loaded/profile/lesson/procedure data stays after the conversation.

/**
 * Assembles the prompt with the stable prefix at the top (persona + tools +
 * capabilities + skill catalog) and the variable tail at the bottom
 * (memory / `### session-facts` / world / conversation, then the sections
 * a step can change: `### profile`, lessons, procedures,
 * `### loaded-skills`, `### loaded-tools`).
 *
 * Budgeting:
 *  - `sessionSectionsMaxTokens` caps `### loaded-skills` + `### session-facts`
 *    (shared) via `truncateToTokens` on a combined string. Session facts are
 *    placed first in the combined string so the tail of that blob is trimmed
 *    from loaded skills first, matching the legacy `known facts` +
 *    `loaded skills` order. Left at `0` it is a `tokenBudget * 0.15` share,
 *    which is what `tokenBudget` meant for this section before the key
 *    existed.
 *  - `worldSnapshotMaxTokens` caps the ARIA snapshot. It is a safety net,
 *    not a regular truncation path — the snapshot is already compressed
 *    upstream by `aria-compressor`.
 *  - `conversationMaxTokens` caps the transcript. When the model profile
 *    carries a physical `contextWindow`, the effective cap is further
 *    clamped so that `stablePrefix + sessionParts + world + completion + safety`
 *    still fits. Older turns become a deterministic one-line summary.
 *
 * The world snapshot and the conversation transcript live strictly in the
 * variable tail, so expanding them does NOT invalidate the KV cache over
 * the stable prefix.
 */
/**
 * The window this prompt is budgeted against: the probe's, unless the
 * caller says the probe speaks for another model
 * (`profileWindowApplies: false`), then the caller's catalogue window.
 * Exported so the step can latch the compact-scaffold decision on the
 * exact window `buildPrompt` will use.
 */
export function resolvePromptContextWindow(
  input: Pick<BuildPromptInput, "profile" | "profileWindowApplies" | "contextWindow">,
): number | null {
  const probedWindow =
    (input.profileWindowApplies ?? true)
      ? (input.profile?.contextWindow ?? null)
      : null;
  return probedWindow ?? input.contextWindow ?? null;
}

export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const config = getConfig();
  const budgetTotal = input.tokenBudget ?? config.agent.tokenBudget;
  const conversationMaxTokens =
    input.conversationMaxTokens ?? config.agent.conversationMaxTokens;
  // `0` means "let the window decide" (`CONVERSATION_CAP_AUTO`).
  const conversationCapAuto = conversationMaxTokens <= CONVERSATION_CAP_AUTO;
  const conversationMaxPairs =
    input.conversationMaxPairs ?? config.agent.conversationMaxPairs;
  // A model with no partial prefix reuse re-reads the whole prompt at
  // every cut, so it cuts deeper and less often; an operator who set the
  // share lower still keeps their own number.
  const configuredLowWater =
    input.conversationLowWater ?? config.agent.conversationLowWater;
  const conversationLowWater =
    input.profile?.prefixReuse === "none"
      ? Math.min(configuredLowWater, 0.5)
      : configuredLowWater;
  const worldSnapshotMaxTokens =
    input.worldSnapshotMaxTokens ?? config.agent.worldSnapshotMaxTokens;
  const sessionSectionsMaxTokens =
    input.sessionSectionsMaxTokens ?? config.agent.sessionSectionsMaxTokens;
  const completionMaxTokens =
    input.completionMaxTokens ?? config.localModels.completionMaxTokens;
  // A reasoning model thinks inside the reply reserve before its tool
  // call; a bounded think block is reserved for on top (ATO-1295). Not
  // when the profile has no reasoning channel or thinking is off.
  const reasoningBudgetTokens =
    input.profile !== undefined &&
    input.profile.reasoningStyle !== "none" &&
    (input.thinking ?? config.localModels.thinking) !== "off"
      ? (input.reasoningBudgetTokens ?? config.localModels.reasoningBudgetTokens)
      : 0;

  // Under auto the conversation share is pinned to the schema default
  // rather than left to `defaultBudget`'s `tokenBudget * 0.35`.
  //
  // That share is a sensible split of a *fixed* budget; it is a
  // catastrophic ceiling for an operator who asked for no ceiling. With
  // the default `tokenBudget: 3000` it is 1050 tokens, and when nothing
  // knows the window `computeEffectiveConversationCap` returns the
  // configured figure verbatim — so pressing "set auto" on a model whose
  // window could not be probed took the transcript from 32k to 1050, a
  // 30x cut in the exact direction the button promises to go. "Let the
  // window decide" must never quietly mean "assume a tiny window".
  const limits = defaultBudget(budgetTotal, {
    conversation: conversationCapAuto
      ? CONVERSATION_CAP_AUTO_FALLBACK
      : conversationMaxTokens,
    worldSnapshot: worldSnapshotMaxTokens,
    // Left at the sentinel, the share stays in charge, so an operator who
    // never writes this key keeps the exact prompt they had.
    ...(sessionSectionsMaxTokens > SESSION_SECTIONS_CAP_AUTO
      ? { session: sessionSectionsMaxTokens }
      : {}),
  });

  // Chat-transport prompts drop every llama-server template artifact:
  // no turn framing, no reasoning system token, no trailing prefill
  // (see `BuildPromptInput.suppressReasoningPrefill`).
  const suppressPrefill = input.suppressReasoningPrefill === true;
  const turnFraming =
    input.profile !== undefined && !suppressPrefill
      ? getReasoningTurnFraming(input.profile)
      : undefined;

  // The probe first, then whatever the caller resolved (the provider
  // catalogue, for a cloud model that has no `/props` to read). Before
  // this the budget simply had no window off the local path.
  //
  // The probe only speaks for the model it probed. `profileWindowApplies`
  // is how a caller serving a different model this step — a Fusion
  // orchestrator on a cloud leg, with a llama-server profile in hand for
  // the workers — says so, and drops to the catalogue instead.
  const contextWindow = resolvePromptContextWindow(input);

  // Compact scaffold for small windows (ATO-1116). A step passes the
  // session-latched decision (`CompactPromptLatch`) together with the
  // window it was made from, so neither the scaffold nor the
  // window-scaled skill catalog can flip mid-session; a direct caller
  // gets the stateless decision from the same config and window.
  const compactPrompt =
    input.compactPrompt ??
    decideCompactPrompt(config.agent.prompt?.compact ?? "auto", contextWindow).compact;
  const catalogWindow =
    input.compactPrompt !== undefined && input.compactPromptWindow !== undefined
      ? input.compactPromptWindow
      : contextWindow;
  const catalogTokenBudget = compactPrompt
    ? compactSkillCatalogBudget(config.skills.catalogTokenBudget, catalogWindow)
    : config.skills.catalogTokenBudget;

  const workspaceCatalog = input.workspace ? buildSkillCatalogSection(
    input.workspace.skills.entries.filter(e => !e.disabledReasons.length).map(e => e.record),
    // A cloud workspace may ship many skills: a larger, window-scaled budget, still capped (ATO-312).
    { tokenBudget: input.workspace.cloud ? cloudSkillCatalogBudget(catalogTokenBudget, catalogWindow) : catalogTokenBudget },
  ) : undefined;
  // A catalog built upstream used the configured budget; the compact
  // scaffold re-packs it against the window-scaled one.
  const upstreamCatalog =
    !workspaceCatalog && compactPrompt && catalogTokenBudget < config.skills.catalogTokenBudget
      ? reclipSkillCatalog(input.skillCatalog, input.skillCatalogDropped ?? 0, catalogTokenBudget)
      : undefined;
  const effectiveCatalog = workspaceCatalog ?? upstreamCatalog;
  const stablePrefix = buildStablePrefix({
    toolDescriptors: input.toolDescriptors,
    // The session's folder, in every model mode: bootstrap capabilities
    // carry the folder the runtime started in, and a live folder switch
    // only moves `session.workingDir`. Local mode prepares no workspace,
    // so gating on it left the old folder in the prompt (issue #1121).
    // The prefix still moves only when the folder does.
    // ATO-1721: the machine line only for a model served on this machine.
    capabilities: capabilitiesForServedModel(
      { ...input.capabilities, workingDir: input.session.workingDir },
      servedProviderOnThisMachine(config, input.modelMode?.providerId),
    ),
    skillCatalog: effectiveCatalog?.entries ?? input.skillCatalog,
    ...(effectiveCatalog ? { skillCatalogDropped: effectiveCatalog.dropped } : input.skillCatalogDropped !== undefined
      ? { skillCatalogDropped: input.skillCatalogDropped }
      : {}),
    ...(compactPrompt ? { compact: true } : {}),
    reasoningSystemToken: suppressPrefill
      ? undefined
      : input.profile?.reasoningSystemToken,
    maxParallelToolCalls: config.agent.maxParallelToolCalls,
    // Config, like `fusion` below: moves only when the operator edits the
    // account list, which also remounts Composio.
    composioAccounts: config.composio.accounts,
    // Only read when the `### fusion` block actually renders. Config
    // values, so they move only when the operator writes the config
    // file — the same event that already flips the fusion descriptor
    // gate and drops the KV cache once. The observed slot count moves
    // once, when first observed; the measured decode speed is per daemon
    // instance and moves only on a restart, which drops the local cache
    // anyway.
    fusion: resolveFusionMachineFacts(config, {
      workerSlots: input.liveWorkerSlots ?? null,
      tokensPerSecond: input.fusionTokensPerSecond ?? null,
      pastRuns: input.fusionPastRuns ?? null,
    }),
    ...(turnFraming !== undefined
      ? { turnSystemOpen: turnFraming.systemOpen }
      : {}),
    ...(input.systemPersona !== undefined
      ? { systemPersona: input.systemPersona }
      : {}),
    ...(input.persona !== undefined ? { persona: input.persona } : {}),
    ...(input.toolTransport !== undefined
      ? { toolTransport: input.toolTransport }
      : {}),
    ...(input.toolRole !== undefined ? { toolRole: input.toolRole } : {}),
    // Short form for anything not explicitly cloud: `resolveModelMode`
    // treats an unset mode as local, and a local window pays for every
    // prefix byte on every step. Mode is per link, and a link change
    // already rebuilds the prompt (`prepareForLink`).
    ...(input.answerChannel !== undefined
      ? {
          answerStyle: {
            channel: input.answerChannel,
            compact: input.modelMode?.mode !== "cloud",
          },
        }
      : {}),
  });

  if (input.modelMode?.mode === "cloud") return buildCloudPrompt(input, stablePrefix);

  const sessionParts = buildSessionSectionParts(input.session, limits.session);
  // ATO-42: the client's project instructions, fixed for the turn, so they
  // sit ahead of the conversation; capped so a small window keeps room.
  const projectFull = renderSessionProjectBody(input.session);
  const project =
    projectFull !== null ? truncateToTokens(projectFull, PROJECT_SECTION_MAX_TOKENS) : null;
  const projectTokens = project !== null ? estimateTokens(project) : 0;
  // ATO-2443: path rules a file tool attached; after the conversation, capped for a small window.
  const projectRulesFull = renderLocalPathRules(input.pathRules ?? input.workspace?.pathRules ?? [], input.session.turns,
    input.workspace ? [input.session.workingDir, input.workspace.workingDir] : [input.session.workingDir]);
  const projectRules =
    projectRulesFull !== null ? clipLocalPathRules(projectRulesFull, localPathRulesBudget(contextWindow)) : null;
  const projectRulesTokens = projectRules !== null ? estimateTokens(projectRules) : 0;
  const projectReport =
    projectFull !== null && project !== null
      ? {
          name: readSessionProject(input.session)?.name ?? null,
          tokens: estimateTokens(projectFull),
          truncated: project.length < projectFull.length,
        }
      : null;
  const loadedForTail = sessionParts.loaded;
  const factsForTail = sessionParts.facts;
  const sessionPartsForBudget = [loadedForTail, factsForTail]
    .filter(Boolean)
    .join("\n\n");

  const loadedToolsMaxTokens =
    input.loadedToolsMaxTokens ?? config.agent.loadedToolsMaxTokens;
  // A loaded tool the prefix already describes in full for this role
  // (an out-of-role load from an earlier turn under another role, or a
  // frequent tool loaded by hand) is not rendered twice: the tail copy
  // would cost tokens and say nothing the prefix does not.
  const describedInFull = new Set(
    partitionByRole(
      input.toolRole,
      compactPrompt ? applyCompactToolForms(input.toolDescriptors) : input.toolDescriptors,
    )
      .inRole.filter((d) => d.tier !== "rare")
      .map((d) => d.name),
  );
  const loadedToolsRendered = renderLoadedToolsSection(
    input.session,
    loadedToolsMaxTokens,
    { skip: describedInFull },
  );
  const loadedToolsTokens = loadedToolsRendered.tokens;

  const profileMaxTokens =
    input.profileMaxTokens ?? config.memory.profile.maxTokens;
  const contextualKeywordGate =
    input.contextualKeywordGate ?? config.memory.profile.contextualKeywordGate;
  const profileFilterThreshold =
    input.profileFilterThreshold ?? config.memory.voting.profileFilterThreshold;
  // Whole fact lines, pinned first; `clip` carries the counts whenever a
  // fact was left out, so the loop can warn (issue #407). The vote
  // filter runs before the clip, so a downvoted fact never takes a line.
  const profileSection =
    input.profileFacts !== undefined
      ? clipProfileSection(input.profileFacts, {
          userMessage: input.userMessage ?? null,
          contextualKeywordGate,
          profileFilterThreshold,
          maxTokens: profileMaxTokens,
          caption: PROFILE_SECTION_CAPTION,
        })
      : null;
  const profile = profileSection?.text ?? null;
  const profileTokens = profile !== null ? estimateTokens(profile) : 0;

  const recallPreviewChars =
    input.recallPreviewChars ?? config.memory.recallInjection.previewChars;
  const recallMaxTokens =
    input.recallMaxTokens ?? config.memory.recallInjection.maxTokens;
  const recalledNotes = input.session.recalledNotes;
  const recalledFull =
    recalledNotes !== undefined && recalledNotes.length > 0
      ? renderRecalledSection(recalledNotes, {
          previewChars: recallPreviewChars,
        })
      : null;
  const recalled =
    recalledFull !== null
      ? truncateToTokens(recalledFull, recallMaxTokens)
      : null;
  const recalledTokens = recalled !== null ? estimateTokens(recalled) : 0;

  const memoryIndexMaxTokens =
    input.memoryIndexMaxTokens ?? config.memory.index.maxTokens;
  const memoryIndexEntries = input.session.memoryIndex;
  const memoryIndexFull =
    memoryIndexEntries !== undefined && memoryIndexEntries.length > 0
      ? renderMemoryIndexSection(memoryIndexEntries)
      : null;
  const memoryIndex =
    memoryIndexFull !== null
      ? truncateToTokens(memoryIndexFull, memoryIndexMaxTokens)
      : null;
  const memoryIndexTokens =
    memoryIndex !== null ? estimateTokens(memoryIndex) : 0;

  const lessonsMaxTokens =
    input.lessonsMaxTokens ?? config.memory.lessons.maxTokens;
  const recalledLessons = input.session.recalledLessons;
  const lessonsFull =
    recalledLessons !== undefined && recalledLessons.length > 0
      ? renderLessonsSection(recalledLessons)
      : null;
  const lessons =
    lessonsFull !== null
      ? truncateToTokens(lessonsFull, lessonsMaxTokens)
      : null;
  const lessonsTokens = lessons !== null ? estimateTokens(lessons) : 0;

  const proceduresMaxTokens =
    input.proceduresMaxTokens ?? config.memory.procedures.maxTokens;
  const recalledProcedures = input.session.recalledProcedures;
  const proceduresFull =
    recalledProcedures !== undefined && recalledProcedures.length > 0
      ? renderProceduresSection(recalledProcedures)
      : null;
  const procedures =
    proceduresFull !== null
      ? truncateToTokens(proceduresFull, proceduresMaxTokens)
      : null;
  const proceduresTokens = procedures !== null ? estimateTokens(procedures) : 0;

  // The page is cut inside its untrusted fence, so the closing marker
  // stays (ATO-1378); the plain cut below is a safety net only.
  const worldFit = fitWorldSnapshotSection(input.session, limits.worldSnapshot);
  const worldSnapshotFull = worldFit.text;
  const worldSnapshot = truncateToTokens(
    worldSnapshotFull,
    limits.worldSnapshot,
  );

  // `contextWindow` was resolved above, before the stable prefix.
  const sessionTokenEstimate =
    estimateTokens(sessionPartsForBudget) + loadedToolsTokens + projectTokens + projectRulesTokens;
  // A `native_tools` link sends the tool schemas beside the text; the
  // window holds them too (ATO-1678). The cloud prompt always counted
  // them; a local one (Ollama, LM Studio, a Fusion worker leg) did not,
  // so the transcript was packed into room the schemas already took.
  const toolSchemaTokens = Math.max(0, input.toolSchemaTokens ?? 0);
  // On a window the fixed part crowds, the reply reserve shares what is
  // left with the transcript (ATO-1678); `replyReserve` reports it.
  const { cap: conversationCapEffective, replyReserve } = effectiveConversationBudget({
    configuredCap: limits.conversation,
    ...(conversationCapAuto ? { autoFill: true } : {}),
    contextWindow: contextWindow ?? undefined,
    stablePrefixTokens: estimateTokens(stablePrefix),
    sessionTokens: sessionTokenEstimate,
    worldSnapshotTokens: estimateTokens(worldSnapshot),
    profileTokens,
    recalledTokens,
    memoryIndexTokens,
    lessonsTokens,
    proceduresTokens,
    loadedToolsTokens,
    toolSchemaTokens,
    completionMaxTokens,
    reasoningBudgetTokens,
  });

  // One option set for every pack of this build: the `### request`
  // re-pack below must cut under the same low-water mark and from the
  // same remembered start, or the two packs could disagree about where
  // the transcript begins.
  const projection = projectSessionConversation(input.session);
  const contextSummary = projection.summary;
  const compactionTokens = contextSummary ? estimateTokens(contextSummary) : 0;
  const suffixCap = Math.max(1, conversationCapEffective - compactionTokens);
  const packOptions = {
    ...(projection.checkpoint ? { pinCurrentTask: false } : {}),
    maxPairs: conversationMaxPairs,
    lowWater: conversationLowWater,
    ...(projection.macroTurnStarts
      ? { macroTurnStarts: projection.macroTurnStarts }
      : {}),
    ...(projection.packStart
      ? { packStart: projection.packStart }
      : {}),
  };
  // On a known window the pinned task is packed to really fit the cap
  // (ATO-1678): the pins alone used to run past it.
  const windowKnown = contextWindow !== null && contextWindow > 0;
  let packed = packConversationToFit(
    projection.turns,
    suffixCap,
    packOptions,
    windowKnown,
  );
  // The operator's request, pinned only once the packer has dropped the
  // turn that carried it. It then takes its room out of the conversation
  // cap — a second pack, and only on that path — so the tail still fits
  // the window; the carrier stays dropped under the smaller cap, so the
  // decision cannot flip.
  const request = input.originalRequest?.trim() ?? "";
  const requestSection =
    request.length > 0 && !contextSummary?.includes(request) && !requestInView(request, packed.visibleTurns)
      ? renderRequestSection(request)
      : null;
  if (requestSection !== null) {
    const requestTokens = estimateTokens(requestSection);
    if (requestTokens < suffixCap) {
      packed = packConversationToFit(
        projection.turns,
        suffixCap - requestTokens,
        packOptions,
        windowKnown,
      );
    }
  }
  const conversation = renderPackedConversation(packed);
  const taskPolicy = renderTaskPolicy({
    userMessage: input.userMessage ?? null,
    turns: input.session.turns,
  });
  const taskPolicyTokens =
    taskPolicy === null ? 0 : estimateTokens(taskPolicy.body);

  // Tail order is by what can change WITHIN a turn. Everything ahead of
  // `### conversation` is fixed for the turn (the memory sections are
  // refreshed once, before the first step); everything that a step can
  // change — a `tool.view` adds to loaded-tools, a `skill.view` to
  // loaded-skills, a `memory.profile.set` to the profile — sits after
  // it, so a change lands in the part of the prompt that is re-read
  // anyway rather than ahead of a transcript the model would otherwise
  // have reused from its KV cache.
  // The tail is assembled in two halves around `### conversation`. The
  // flat text joins all three; the structured form (`messages`) sends the
  // conversation as real chat messages and the two halves as one final
  // user message.
  const tailBefore: string[] = [];
  if (project !== null) {
    tailBefore.push("### project", project, ``);
  }
  if (memoryIndex !== null) {
    tailBefore.push("### memory-index", memoryIndex, ``);
  }
  if (factsForTail !== null) {
    tailBefore.push("### session-facts", factsForTail, ``);
  }
  if (recalled !== null) {
    tailBefore.push("### recalled", recalled, ``);
  }
  tailBefore.push(`### world`, worldSnapshot, ``);
  // The operator's request, immediately before the conversation, only
  // while the packer has the turn that carried it out of view.
  if (requestSection !== null) {
    tailBefore.push(`### request`, requestSection, ``);
  }
  const conversationParts = [
    ...(contextSummary ? ["### context-summary", contextSummary, ""] : []),
    `### conversation`, conversation, ``,
  ];
  const tailAfter: string[] = [];
  if (input.routeNote && input.routeNote.length > 0) {
    tailAfter.push(`### route`, input.routeNote, ``);
  }
  if (input.sessionHookContext && input.sessionHookContext.length > 0) {
    tailAfter.push(`### hook-session-start`, input.sessionHookContext, ``);
  }
  if (input.hookContext && input.hookContext.length > 0) {
    tailAfter.push(`### hook-context`, input.hookContext, ``);
  }
  if (profile !== null) {
    tailAfter.push("### profile", profile, ``);
  }
  if (lessons !== null) {
    tailAfter.push("### lessons", lessons, ``);
  }
  if (procedures !== null) {
    tailAfter.push("### procedures", procedures, ``);
  }
  if (loadedForTail !== null) {
    tailAfter.push("### loaded-skills", loadedForTail, ``);
  }
  if (loadedToolsRendered.body !== null) {
    tailAfter.push("### loaded-tools", loadedToolsRendered.body, ``);
  }
  if (projectRules !== null) {
    tailAfter.push(`### project-rules`, projectRules, ``);
  }
  if (taskPolicy !== null) {
    tailAfter.push(`### task-policy`, taskPolicy.body, ``);
  }
  if (input.transientNotice && input.transientNotice.length > 0) {
    tailAfter.push(`### notice`, input.transientNotice, ``);
  }
  // Current date lives in the variable tail (not the stable prefix) so it
  // sits close to the generation point where the model actually attends to
  // it — empirically the stable-prefix placement was too far upstream and
  // the model kept anchoring on its training-era year. Rendered as a bold
  // standalone line so it stands out. Omitted when not provided.
  if (input.currentDate) {
    tailAfter.push(
      `CURRENT DATE: ${input.currentDate} — this is today. Use it for any time-relative reasoning; never assume an earlier year.`,
      ``,
    );
  }
  // Static 2-line emit anchor right before the (optional) reasoning prefill.
  // Kept out of the stable prefix so it sits as close as possible to the
  // generation point, which empirically prevents reasoning-mode repetition
  // loops (e.g. "I will write the response. I will check the response."
  // observed when the only trailing directive lived ~13k tokens upstream).
  // Byte-stable and short, so it does not meaningfully hurt cache reuse.
  tailAfter.push(`### respond`, input.toolRole === "builder"
    ? "Choose your next permitted action. If work remains, continue with a tool. Reply when complete, blocked or required to finish. Respect stop and final-step constraints."
    : "Respond now.", ``);
  // The structured form stops here: the framing and prefill below are
  // text-completion artifacts a chat transport never sees (they are
  // suppressed for it anyway — `suppressReasoningPrefill`).
  const messages: PromptMessages = {
    system: stablePrefix,
    ...(contextSummary ? { contextSummary } : {}),
    droppedSummary: packed.droppedSummary,
    turns: packedConversationTurns(packed),
    tail: [...tailBefore, ...tailAfter].join("\n"),
  };
  const tailParts: string[] = [
    ...tailBefore,
    ...conversationParts,
    ...tailAfter,
  ];
  if (turnFraming !== undefined) {
    // Gemma 4 turn-framing: close the system turn and open the model turn.
    // The model emits its own `<|channel>thought` block — we do NOT prefill
    // the reasoning open tag (a prefilled `<|channel>thought\n` reads as the
    // template's *thinking-disabled* marker and suppresses reasoning).
    tailParts.push(
      turnFraming.turnClose.trimEnd(),
      turnFraming.assistantOpen.trimEnd(),
      ``,
    );
  } else if (
    !suppressPrefill &&
    input.profile?.requiresPromptThinkPrefix &&
    input.profile.reasoningStyle !== "none"
  ) {
    const disabledMarker = input.profile.promptThinkingDisabledMarker;
    const thinking = input.thinking ?? config.localModels.thinking;
    if (
      disabledMarker !== undefined &&
      thinkingDisabledOnBuiltPrompt(thinking, input.profile)
    ) {
      // `thinking: off` (F49): the template's own disabled rendering —
      // an empty, closed think block — at the generation point, so the
      // model starts on the tool call. The request grammar drops its
      // prelude to match (`withoutReasoningPrelude`).
      tailParts.push(disabledMarker.trimEnd(), ``, ``);
    } else {
      tailParts.push(input.profile.reasoningOpenTag.trimEnd(), ``);
    }
  }
  const tail = tailParts.join("\n");

  const text = `${stablePrefix}\n${tail}`;

  const budgetResult = checkBudget(
    {
      stablePrefix,
      loadedSkills: sessionParts.budgetLoaded,
      sessionFacts: sessionParts.budgetFacts,
      worldSnapshot,
      conversation,
    },
    limits,
  );

  const truncation: BuiltPromptTruncationFlags = {
    loadedSkills: sessionParts.truncationLoaded,
    sessionFacts: sessionParts.truncationFacts,
    loadedTools: loadedToolsRendered.truncated,
    profile: profileSection?.clip !== undefined,
    worldSnapshot: worldFit.truncated || worldSnapshot !== worldSnapshotFull,
    conversation: packed.droppedCount > 0,
    recalled: recalledFull !== null && recalled !== recalledFull,
    memoryIndex: memoryIndexFull !== null && memoryIndex !== memoryIndexFull,
  };

  return {
    text,
    stablePrefix,
    tail,
    messages,
    ...(input.modelMode ? { modelMode: input.modelMode } : {}),
    tokens: {
      stablePrefix: budgetResult.perSection.stablePrefix,
      loadedSkills: budgetResult.perSection.loadedSkills,
      sessionFacts: budgetResult.perSection.sessionFacts,
      loadedTools: loadedToolsTokens,
      worldSnapshot: budgetResult.perSection.worldSnapshot,
      conversation: budgetResult.perSection.conversation,
      profile: profileTokens,
      recalled: recalledTokens,
      memoryIndex: memoryIndexTokens,
      taskPolicy: taskPolicyTokens,
      ...(projectTokens > 0 ? { project: projectTokens } : {}),
      ...(projectRulesTokens > 0 ? { projectRules: projectRulesTokens } : {}),
      ...(lessonsTokens > 0 ? { lessons: lessonsTokens } : {}),
      ...(proceduresTokens > 0 ? { procedures: proceduresTokens } : {}),
      ...(compactionTokens ? { compaction: compactionTokens } : {}),
      ...(toolSchemaTokens > 0 ? { toolSchema: toolSchemaTokens } : {}),
      total:
        budgetResult.perSection.total +
        loadedToolsTokens +
        profileTokens +
        recalledTokens +
        memoryIndexTokens +
        projectTokens +
        projectRulesTokens +
        lessonsTokens +
        proceduresTokens +
        taskPolicyTokens + compactionTokens + toolSchemaTokens,
    },
    replyReserve,
    limits,
    truncated:
      truncation.loadedSkills ||
      truncation.sessionFacts ||
      truncation.loadedTools ||
      truncation.profile ||
      truncation.worldSnapshot ||
      truncation.conversation ||
      truncation.recalled ||
      truncation.memoryIndex,
    truncation,
    ...(profileSection?.clip !== undefined
      ? { profileClip: profileSection.clip }
      : {}),
    ...(projectReport !== null ? { project: projectReport } : {}),
    ...(toolSchemaTokens > 0 && input.toolSchemaParts
      ? { toolSchemaParts: input.toolSchemaParts }
      : {}),
    contextWindow,
    conversationCapEffective,
    conversationCapAuto,
    droppedTurns: packed.droppedCount,
    conversationPairs: packed.visiblePairs,
    droppedPairs: packed.droppedPairs,
    conversationPairsCap: conversationMaxPairs,
    conversationBoundBy: packed.boundBy,
    conversationPackStart: packed.packStart
      ? { ...packed.packStart, index: packed.packStart.index + projection.offset }
      : null,
    compactionBudget: {
      cap: Math.max(0, conversationCapEffective - taskPolicyTokens - estimateTokens([
        input.transientNotice, input.routeNote, input.sessionHookContext, input.hookContext, input.currentDate, requestSection,
      ].filter(Boolean).join("\n"))),
      activeTokens: compactionTokens + estimateTokens(renderPackedConversation({ visibleTurns: projection.turns, droppedSummary: null })),
      activePairs: pairTokenCosts(projection.turns, projection.macroTurnStarts).length,
    },
    pairCosts: pairTokenCosts(
      projection.turns,
      projection.macroTurnStarts,
    ),
  };
}
