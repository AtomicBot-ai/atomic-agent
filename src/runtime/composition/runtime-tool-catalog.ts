import { OperationJournal } from "../../tools/operation-journal.js";
import type { AtomicAgentConfig } from "../../config/index.js";
import type { ToolProgressSlide } from "../../agent/agent-contract.js";
import { DEFAULT_MAX_AUDIO_BYTES, getConfig, getStateSecretDirectories, getStateSecretPaths, getTrustConfigPaths } from "../../config/index.js";
import type { CreateAgentRuntimeOptions } from "../runtime-contract.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";
import type { DangerousToolOptions } from "../../approval/dangerous-tool.js";
import type { ApprovalGate } from "../../approval/approval-gate.js";
import type { SessionStore } from "../../session/session-store.js";
import type { SkillRegistry } from "../../skills/skill-registry.js";
import { LlamaServerClient } from "../../llm/llama-server-client.js";
import { renewTransportPool } from "../../llm/transport-deadlines.js";
import type { ProviderRegistry } from "../../llm/provider/index.js";
import { resolveLlmConfig } from "../../llm/provider/index.js";
import type { ResolvedRunMode } from "../../llm/run-mode/index.js";
import { visionCapableAlternatives } from "../../llm/provider/model-vision.js";
import { providerIdIsLlamaServer } from "../../llm/provider/registry/active-text-provider.js";
import { audioInputAllowedOn } from "../vision-route.js";
import { resolveModelPricingFor } from "../resolve-model-pricing.js";
import type { SessionUsageLedger } from "../../session/usage-meter.js";
import type { CostAccumulator } from "../../llm/provider/cost-accumulator.js";
import { isLocalServerUrl, isLocalWorkerProvider } from "../../llm/provider/openai/local-server-url.js";
import { ToolRegistry } from "../../tools/tool-registry.js";
import { FileCheckpointStore, fileCheckpointsRoot } from "../../tools/os/fs/fs-checkpoint-store.js";
import { checkpointBeforeInvoke } from "../../tools/os/fs/fs-checkpoint-targets.js";
import { knownSecretsFromEnv, type KnownSecret } from "../../error-reporting/secret-detector.js";
import { commandIssuedSecrets } from "../../llm/provider/openai/api-key-command.js";
import { processSecrets } from "../../error-reporting/process-secrets.js";
import { isSecretEnvName } from "../../sandbox/command-env.js";
import { resolveExtraApiKeys } from "../../config/resolve-llm-api-key.js";
import { createToolSecretSource } from "../../config/tool-secrets.js";
import type { ToolOutputSpill } from "../../tools/tool-output-spill.js";
import { finishTool } from "../../tools/finish.js";
import { buildAskUserTool, replyTool } from "../../tools/conversation/index.js";
import { browserScenarioDir, buildBrowserPageRenderer, buildBrowserTools, UserSiteApprovals, type BrowserExtractModelRef } from "../../tools/browser/index.js";
import type { BrowserBackend } from "../../tools/browser/browser-backend.js";
import { registerOsScreenTools, registerOsTools, type DeclaredInputsRegistry, type LspPoolRef, type ShellJobRegistry, type WebSearchKeyHelp } from "../../tools/os/index.js";
import { registerVerifyTools, runChecks } from "../../tools/verify/index.js";
import { guardAutofixDefaultBranchPush, registerGithubTools } from "../../tools/github/index.js";
import { resolveGithubToken } from "../../github/index.js";
import { registerSkillTools, skillNameForPath, trackSkillEdits } from "../../tools/skill/index.js";
import { SkillChangeRecorder, skillCuratorPaths } from "../../skills/curator/index.js";
import { isProjectFolderTrusted } from "../../skills/project-trust.js";
import { buildToolViewTool } from "../../tools/tool-view/index.js";
import { planUpdateTool } from "../../tools/plan/index.js";
import { buildCanvasRenderTool } from "../../tools/canvas/index.js";
import { uiRenderTool } from "../../tools/ui/index.js";
import { applyToolSearch, buildToolSearchTool, deferredToolNames, toolSearchActive } from "../../tools/tool-search/index.js";
import { buildConversationHistoryTool, buildSessionsSearchTool, registerMemoryTools, type RegisterMemoryToolsOptions } from "../../tools/memory/index.js";
import { buildFilesSearchTool, type FileIndexApi } from "../../tools/files/index.js";
import { buildResearchDeepTool } from "../../tools/research/index.js";
import { registerLogbookTools } from "../../tools/logbook/index.js";
import { registerAppTools } from "../../tools/app/index.js";
import { logbookNotesStayLocal, logbookToolOffered } from "../../logbook/index.js";
import { sessionGroundingSource, verifyProfileNameFacts } from "../../memory/name-grounding.js";
import { registerVisionTools, type VisionDescribeProviderSource, type VisionProviderSource } from "../../tools/vision/index.js";
import { IMAGE_GENERATE_TOOL, openRouterImageKey, registerImageTools } from "../../tools/image/index.js";
import { registerVideoTools, VIDEO_GENERATE_TOOL, VIDEO_RENDER_HTML_TOOL } from "../../tools/video/index.js";
import { AUDIO_TRANSCRIBE_TOOL, registerAudioListenTools, registerAudioTools } from "../../tools/audio/index.js";
import { captureImageGenerated, captureVideoGenerated } from "../../analytics/analytics-events.js";
import type { AnalyticsClient } from "../../analytics/analytics-client.js";
import { buildFusionDelegateTool, readSlotOccupancy, servedModelName, turnCanAsk, type FusionDelegateDeps } from "../../tools/fusion/index.js";
import type { TurnOrigin } from "../turn-controller.js";
import { MintedSessionMetadata, buildSubagentRunTool } from "../../tools/subagent/index.js";
import { confineReads } from "../../tools/read-scope/index.js";
import { McpManager, buildMcpPromptGetTool, buildMcpPromptListTool, buildMcpResourceListTool, buildMcpResourceReadTool, buildMcpToolDescriptors, createMcpSamplingHandler, mergeMcpDescriptors, applyMcpToolNameRule, buildMcpToolNameRule } from "../../mcp/index.js";
import { DEFAULT_TOOL_DESCRIPTORS } from "../../prompt/tool-descriptors.js";
import type { McpServerConfig } from "../../mcp/mcp-types.js";
import { mcpAppsUiFromEnv } from "../../mcp/mcp-apps.js";
import { loadPluginMcpServers } from "../../plugins/plugin-mcp.js";
import { createPluginMcpLiveStop } from "../../plugins/plugin-mcp-live.js";
import { loadRuntimeAgentProfiles } from "../agent-profile-sources.js";
import type { ToolDescriptor } from "../../prompt/stable-prefix.js";
import { filterToolDescriptorsByConfig } from "../filter-disabled-tools.js";
import { readAtomicMailApiKey } from "../../atomic-mail/index.js";
import { COMPOSIO_SERVER_NAME, resolveComposioServerConfig } from "../../composio/index.js";
import { ownMcpServerCheck } from "./own-mcp-servers.js";
import { activePolicy, mcpServerPolicy } from "../../policy/index.js";
import { isForeignLlamaServer } from "../../llm/run-mode/foreign-llama-server.js";

export { isForeignLlamaServer };

/** Header names whose value is a credential (`Authorization`, `X-Api-Key`, `Cookie`, ...). */
const SECRET_HEADER = /authorization|api[-_]?key|token|secret|password|cookie|auth/i;

/**
 * The exact secrets masked in tool output (ATO-1077): the agent's `.env`
 * (loaded into `process.env`) and the credentials stored in the config
 * file: provider keys and secret headers, the local server's key,
 * webhook secrets, MCP servers' secret env values and headers, and the
 * tokens provider key commands printed this process (Vertex AI), and
 * secrets held in memory only (serve's API key, `processSecrets`). Read
 * per call, so a key added through `/providers` mid-session is covered.
 */
export function runtimeKnownSecrets(
  config: Partial<Pick<AtomicAgentConfig, "llm" | "localModels" | "webhooks" | "mcp">>,
  env: NodeJS.ProcessEnv = process.env,
): KnownSecret[] {
  const out = knownSecretsFromEnv(env);
  const add = (label: string, value: unknown): void => {
    if (typeof value === "string" && value.length > 0) out.push({ label, value });
  };
  const addHeaders = (label: string, headers: Readonly<Record<string, string>> | undefined): void => {
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (!SECRET_HEADER.test(name)) continue;
      add(label, value);
      // `Bearer <token>` also appears without its scheme.
      const token = /^\S+\s+(\S{8,})$/.exec(value)?.[1];
      if (token !== undefined) add(label, token);
    }
  };
  for (const entry of config.llm?.providers ?? []) {
    add(`${entry.id}-key`, entry.apiKey);
    // Masking only: every named variable, the OpenAI ones included (ATO-1703).
    for (const extra of resolveExtraApiKeys(entry, env, { scopeOpenAiKey: false })) {
      add(`${entry.id}-key`, extra);
    }
    addHeaders(`${entry.id}-header`, entry.headers);
  }
  // Tokens printed by provider key commands (Vertex AI) live only in memory.
  for (const secret of commandIssuedSecrets()) add(secret.label, secret.value);
  // The key `serve` runs with, when no env variable carries it (ATO-1705).
  for (const secret of processSecrets()) add(secret.label, secret.value);
  add("local-models-key", config.localModels?.apiKey);
  for (const [name, hook] of Object.entries(config.webhooks ?? {})) {
    add(`webhook-${name}-secret`, hook.secret);
  }
  for (const server of config.mcp?.servers ?? []) {
    for (const [name, value] of Object.entries(server.env ?? {})) {
      if (isSecretEnvName(name)) add(`mcp-${server.name}-${name}`, value);
    }
    if (server.transport.kind !== "stdio") addHeaders(`mcp-${server.name}-header`, server.transport.headers);
  }
  return out;
}

export function createRuntimeToolRegistry(
  config: AtomicAgentConfig,
  browserBackend: BrowserBackend,
  dangerous: DangerousToolOptions,
  outputSpill?: ToolOutputSpill,
  /** The model `browser.extract` calls; bootstrap fills it in once the completer exists. */
  browserExtract: BrowserExtractModelRef = {},
  /** "My files" (ATO-2507): `research.deep` reads the text of its `files.search` hits here. */
  fileIndex?: FileIndexApi,
) {


  const toolRegistry = new ToolRegistry({
    journal: new OperationJournal(config.paths.stateDir),
    ...(outputSpill ? { outputSpill } : {}),
    knownSecrets: () => runtimeKnownSecrets(getConfig()),
    // Outside text read on a session holds its risky silent approvals
    // for the rest of the turn when `agent.taintReview` is on (ATO-618).
    onUntrustedOutput: (sessionId, source) =>
      dangerous.approvals.noteUntrustedContent(sessionId, source),
    // "Roll back here" (ATO-1056): what a file tool is about to change is
    // saved first, per session, so a chat can be taken back with its files.
    beforeInvoke: checkpointBeforeInvoke(new FileCheckpointStore(fileCheckpointsRoot(config.paths.stateDir))),
  });
  toolRegistry.register(finishTool);
  toolRegistry.register(replyTool);
  if (config.browser.enabled) {
    const domainPolicy = {
      blockedDomains: config.browser.blockedDomains,
      allowedDomains: config.browser.allowedDomains,
      userProfile: config.browser.connect === "user-chrome",
      ...(config.browser.connect === "user-chrome" ? { userSites: new UserSiteApprovals() } : {}),
      // ATO-1377: the same switch as os.web.fetch and os.http.request.
      ...(config.http.urlDataGuard !== undefined ? { urlDataGuard: config.http.urlDataGuard } : {}),
    };
    for (const tool of buildBrowserTools(
      browserBackend,
      dangerous,
      domainPolicy,
      browserExtract,
      browserScenarioDir(config.paths.stateDir),
    )) {
      toolRegistry.register(tool);
    }
  }
  // ATO-2133: web research through this registry's os.web.search and
  // os.web.fetch (registered later; looked up per call), on the same
  // side-call model as browser.extract. The report goes through the fs
  // write funnel like canvas.render.
  // ATO-2507: or over My files through files.search (registered later),
  // reading each hit's indexed text; web search is read live per call.
  const myFiles = fileIndex;
  const researchDocuments = myFiles !== undefined && myFiles.passageText !== undefined
    ? {
        passageText: (path: string, page?: number) => myFiles.passageText?.(path, page) ?? null,
        listFolders: () => myFiles.listFolders(),
      }
    : undefined;
  toolRegistry.register(buildResearchDeepTool({
    ...dangerous,
    trustConfigPaths: getTrustConfigPaths(config.paths),
    tools: toolRegistry,
    model: browserExtract,
    ...(researchDocuments !== undefined ? { documents: researchDocuments } : {}),
    webSearchEnabled: () => getConfig().web.search.enabled,
  }));
  return toolRegistry;
}

/**
 * The `os.web.fetch` browser step (ATO-968): only the agent's own
 * browser, only when the browser tools are on, under the same domain
 * lists. The user's own Chrome is never read in the background.
 */
function webFetchRenderer(
  config: AtomicAgentConfig,
  backend: BrowserBackend | undefined,
): { webFetchRenderPage?: ReturnType<typeof buildBrowserPageRenderer> } {
  if (backend === undefined || !config.browser.enabled) return {};
  if (config.browser.connect === "user-chrome") return {};
  return {
    webFetchRenderPage: buildBrowserPageRenderer(backend, {
      blockedDomains: config.browser.blockedDomains,
      allowedDomains: config.browser.allowedDomains,
    }),
  };
}

export function registerRuntimeCoreTools(input: {
  config: AtomicAgentConfig;
  toolRegistry: ToolRegistry;
  dangerous: DangerousToolOptions;
  sessionStore: Pick<SessionStore, "listRecentWorkingDirs" | "listSummaryPage" | "listChatLines" | "searchTranscripts" | "listSearchableChatLines" | "load">
    & Partial<Pick<SessionStore, "isIncognito">>;
  logger: StructuredLogger;
  resolveOriginalRequest: (sessionId: string) => string | undefined;
  resolvePreviousReply?: (sessionId: string) => string | undefined;
  /** Whether the session's running turn can show an `ask_user` card (ATO-489). */
  canAskUser?: (sessionId: string) => boolean;
  declaredInputs: DeclaredInputsRegistry;
  shellJobs: ShellJobRegistry;
  skillRegistry: SkillRegistry;
  /** Where the user adds an Exa key, for the web-search error (ATO-345). */
  webSearchKeyHelp?: WebSearchKeyHelp;
  /** The agent's browser, for the `os.web.fetch` bot-wall step (ATO-968). */
  browserBackend?: BrowserBackend;
  /** "My files" (ATO-1621): `files.search` is registered when there is an index. */
  fileIndex?: FileIndexApi;
  /** Gets the language-server pool, for `@problems` (ATO-2472). */
  lspPoolRef?: LspPoolRef;
  /** ATO-2444: the session's event stream, for the slides `os.fs.write_pptx` lays out. Omitted: none. */
  emitAgentLoopEventFor?: FusionDelegateDeps["emitEvent"];
} & Pick<RegisterMemoryToolsOptions, "profileStore" | "notesStore" | "lessonStore" | "procedureStore">): void {
  const { config, toolRegistry, dangerous, sessionStore, resolveOriginalRequest, resolvePreviousReply, declaredInputs,
    shellJobs, skillRegistry, profileStore, notesStore, lessonStore, procedureStore, logger,
    webSearchKeyHelp, canAskUser, fileIndex, emitAgentLoopEventFor } = input;

  registerOsTools(toolRegistry, {
    ...dangerous,
    config: {
      http: config.http,
      web: config.web,
      projects: config.projects,
      tools: config.tools,
    },
    listRecentSessionDirs: (limit) => sessionStore.listRecentWorkingDirs(limit),
    resolveOriginalRequest: resolveOriginalRequest,
    resolvePreviousReply,
    declaredInputs,
    // The trust surface (`config.json` + `.env`) is resolved once, here,
    // and injected into the fs tools — the tools layer must not know
    // where it lives. Pinned by the level-4 `trust_config` case in
    // bootstrap.test.ts.
    trustConfigPaths: getTrustConfigPaths(config.paths),
    // Lets `os.web.search` persist its result cache and provider cooldown
    // across processes (#256); `web.search.persistCache: false` opts out.
    // Pinned by the `#256` seam case in bootstrap.test.ts — the direct
    // persistence tests cannot see this line.
    stateDir: config.paths.stateDir,
    // The closed-repository switch, read live: the Integrations hub
    // writes `git.remoteSync` and resets the config cache, so the very
    // next `git push` through the shell sees the new answer without a
    // restart. The guard never reads config itself.
    shellPolicy: {
      isGitRemoteSyncEnabled: () => getConfig().git.remoteSync,
      // ATO-2505: how sure an argument finding must be to ask in bypass.
      // Unset reads as NaN, which the guard takes as its default 0.7.
      argScanThreshold: () => getConfig().agent.security?.argScanThreshold ?? Number.NaN,
    },
    shellJobs,
    ...(webSearchKeyHelp === undefined ? {} : { webSearchKeyHelp }),
    ...webFetchRenderer(config, input.browserBackend),
    // A folder the operator trusted (any project skill or instruction
    // file said yes to) starts language servers without a question
    // (ATO-503). Read live, like the skill gate.
    isTrustedProject: (dir) => isProjectFolderTrusted(config.paths.userConfigFile, config.skills.projectTrust, dir),
    ...(input.lspPoolRef === undefined ? {} : { lspPoolRef: input.lspPoolRef }),
    // ATO-2444: a deck's slides reach the session's UIs as `tool_progress`, one per slide.
    ...(emitAgentLoopEventFor === undefined ? {} : {
      onPptxProgress: (sessionId: string, update: { fraction: number; elapsedMs: number; label: string; slide: ToolProgressSlide }) =>
        emitAgentLoopEventFor(sessionId, { type: "tool_progress", tool: "os.fs.write_pptx", ...update }),
    }),
  });
  // Computer use (ATO-525): screenshot, click, type, key — macOS, and
  // the screenshot alone on Windows and Linux (ATO-527); opt-in
  // (`tools.screen.enabled`, default off). A screenshot asks as
  // `screen_capture`, every input action as `screen_control`; the
  // descriptors follow the same gate below.
  registerOsScreenTools(toolRegistry, {
    ...dangerous,
    enabled: config.tools.screen.enabled,
    // ATO-1018: drawing marks only (and the screenshot it reads), on by default.
    point: config.tools.screen.point,
  });
  // The read-only `verify.*` family: syntax per file, and (below) a
  // command / service / page run against a throwaway copy of the
  // working directory. Registered next to the OS tools because it is
  // the review half of what they build.
  registerVerifyTools(toolRegistry, {
    ...dangerous,
    config: { browser: config.browser },
    // The same guard policy as `os.shell.run`: a `git push` started by
    // verify.run obeys the remote-sync switch too (ATO-1266).
    shellPolicy: {
      isGitRemoteSyncEnabled: () => getConfig().git.remoteSync,
      // ATO-2505: how sure an argument finding must be to ask in bypass.
      // Unset reads as NaN, which the guard takes as its default 0.7.
      argScanThreshold: () => getConfig().agent.security?.argScanThreshold ?? Number.NaN,
    },
    // `{{secret:NAME}}` (ATO-2530), the same `toolSecrets` as the shell's.
    secrets: createToolSecretSource(config.paths.stateDir),
  });
  // Always registered; each call resolves `GITHUB_TOKEN` afresh so a
  // token saved in the Integrations hub works on the next turn. The
  // descriptors, by contrast, are gated on the token (see
  // `rebuildToolDescriptorsFromMcp`) so the model never sees tools it
  // cannot exercise.
  registerGithubTools(toolRegistry, {
    ...dangerous,
    // `github.pr.autofix` pushes obey the same switch as os.git.push (ATO-2331).
    isRemoteSyncEnabled: () => getConfig().git.remoteSync,
    stateDir: () => config.paths.stateDir,
  });
  // While autofix is on for a repo, os.git.push refuses its default branch (ATO-2516).
  guardAutofixDefaultBranchPush(toolRegistry, {
    stateDir: () => config.paths.stateDir,
    isRemoteSyncEnabled: () => getConfig().git.remoteSync,
  });
  // Skill scripts inherit the shell's filtered environment and its
  // passthrough list (ATO-877): one answer to "which keys reach a child".
  // Skill history (ATO-580): every `skill.view` / `skill.run_script` of a
  // user-installed skill counts as a use, and the file tools snapshot a
  // skill folder before the agent changes it and log the change after.
  const skillHistory = new SkillChangeRecorder(config.paths.globalSkillsDir, skillCuratorPaths(config.paths.stateDir));
  const reportSkillHistoryError = (err: unknown, tool: string): void => {
    logger.warn("skill history: bookkeeping failed; the tool call was not affected", {
      tool,
      error: err instanceof Error ? err.message : String(err),
    });
  };
  registerSkillTools(
    toolRegistry,
    skillRegistry,
    dangerous,
    config.tools.shell.envPassthrough,
    config.paths.stateDir,
    (record) => {
      if (record.source !== "global" || record.plugin !== undefined) return;
      const name = skillNameForPath(config.paths.globalSkillsDir, record.rootDir);
      if (name === null) return;
      void skillHistory.recordUse(name).catch((err: unknown) => reportSkillHistoryError(err, "skill usage"));
    },
    // `{{secret:NAME}}` in a script's args and env (ATO-2530).
    createToolSecretSource(config.paths.stateDir),
  );
  trackSkillEdits(toolRegistry, { recorder: skillHistory, onError: reportSkillHistoryError });
  // `tool.view` is registered with `tool.search` in the MCP catalog phase:
  // it reads the same live descriptor list.
  // The live checklist (ATO-486): pure, always on, no approval.
  toolRegistry.register(planUpdateTool);
  // ATO-1137: a chart or HTML page saved as a new file in the working
  // folder and shown in the chat as a canvas. Always on; the write goes
  // through the fs approval funnel like `os.fs.write`.
  toolRegistry.register(buildCanvasRenderTool({
    ...dangerous,
    trustConfigPaths: getTrustConfigPaths(config.paths),
  }));
  // ATO-2457: a ready card (decision, form, cards) the host draws itself;
  // pure, always on, no approval. The terminal prints its text form.
  toolRegistry.register(uiRenderTool);
  // Clarifying questions with ready answers (ATO-489): through the
  // approval gate, so the turn waits like an approval and only the
  // person answers. Registered for the whole process, but each turn
  // offers it only where a question card is drawn (TUI, CLI, Telegram,
  // an HTTP client sending `X-Atomic-Questions`): `surfaceShowsQuestions`
  // in executeTurn. Hidden from the desktop until ATO-1502 ships its card.
  // A call from a turn where it is hidden is answered at once, no question raised.
  toolRegistry.register(buildAskUserTool({
    approvals: dangerous.approvals,
    ...(canAskUser !== undefined ? { canAsk: canAskUser } : {}),
  }));
  // Older stored names stay out of the prompt until checked against actual
  // user messages. The background walk never deletes facts or blocks boot.
  const nameGroundingSource = sessionGroundingSource(sessionStore);
  if (config.memory.profile.enabled) {
    void verifyProfileNameFacts({ store: profileStore, source: nameGroundingSource, logger })
      .catch((err: unknown) => {
        logger.warn("profile name check failed; unchecked names stay out of the prompt", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }
  registerMemoryTools(toolRegistry, {
    profileStore,
    profileEnabled: config.memory.profile.enabled,
    notesStore,
    notesEnabled: config.memory.notes.enabled,
    notesRecallDefaultK: config.memory.notes.recallDefaultK,
    notesMaxContentChars: config.memory.notes.maxContentChars,
    lessonStore,
    lessonsEnabled: config.memory.lessons.enabled,
    procedureStore,
    proceduresEnabled: config.memory.procedures.enabled,
    nameGroundingSource,
    // ATO-586: an incognito chat's memory writes are refused.
    ...(sessionStore.isIncognito
      ? { isIncognitoSession: (sessionId: string) => sessionStore.isIncognito!(sessionId) }
      : {}),
  });
  // ATO-1151: search past chats word for word, then read around a hit.
  // Read-only and always on; the index is built on the first search.
  toolRegistry.register(buildSessionsSearchTool({ source: sessionStore }));
  // ATO-2261: the compacted part of the calling chat, word for word.
  toolRegistry.register(buildConversationHistoryTool({ source: sessionStore }));
  // ATO-1621: passages from the folders in My files, with ready citations.
  if (fileIndex) toolRegistry.register(buildFilesSearchTool({ index: fileIndex }));
  // ATO-2363: reads the local logbook; its descriptor is gated live below.
  // It asks first when the model serving the step is not on this computer.
  registerLogbookTools(toolRegistry, {
    ...dangerous,
    stateDir: config.paths.stateDir,
    notesStayLocal: (providerId) => {
      const live = getConfig();
      const llm = resolveLlmConfig(live);
      return logbookNotesStayLocal({
        entries: llm.providers,
        providerId: providerId ?? llm.activeTextProvider,
        fallbackChain: llm.fallback?.chain,
        localModelsUrl: live.localModels.url,
      });
    },
  });
  // ATO-2459: My apps (<stateDir>/apps, shared with the desktop). Each
  // change asks first; incognito chats keep nothing.
  registerAppTools(toolRegistry, {
    ...dangerous,
    stateDir: config.paths.stateDir,
    trustConfigPaths: getTrustConfigPaths(config.paths),
    localStepChars: () => getConfig().agent.batchToolResultCharCap,
    ...(sessionStore.isIncognito
      ? { isIncognitoSession: (sessionId: string) => sessionStore.isIncognito!(sessionId) }
      : {}),
  });
}

export function registerRuntimeVisionTools(input: {
  config: AtomicAgentConfig;
  toolRegistry: ToolRegistry;
  resolveCurrentVisionProvider: VisionProviderSource;
  /**
   * ATO-1588: `vision.describe`'s lookup, which also follows the turn's
   * own model. Absent: the describe tool uses `resolveCurrentVisionProvider`.
   */
  resolveTurnVisionProvider?: VisionDescribeProviderSource;
  logger: StructuredLogger;
}): void {
  const { config, toolRegistry, resolveCurrentVisionProvider, resolveTurnVisionProvider, logger } = input;

  registerVisionTools(toolRegistry, {
    provider: config.vision.enabled ? (resolveTurnVisionProvider ?? resolveCurrentVisionProvider) : undefined,
    enabled: config.vision.enabled,
    maxImagesPerCall: config.vision.maxImagesPerCall,
    maxImageBytes: config.vision.maxImageBytes,
    // A refusal names vision-capable models on the same provider, read
    // from the live config so it follows the entry being refused.
    visionAlternatives: (providerId) => {
      const entry = resolveLlmConfig(getConfig()).providers.find(
        (candidate) => candidate.id === providerId,
      );
      return entry ? visionCapableAlternatives(entry) : [];
    },
    logger,
  });
  // `audio.listen` (ATO-497, decision 62): registered unless
  // `vision.audioInput` is `false`; the descriptor gate
  // (`audioOnLiveRoute`) offers it. Unset (auto) means a local model
  // that reports audio only, so a call on a cloud link is refused
  // unless the operator set `true`. Each call also checks the model can hear.
  const audioInput = config.vision.audioInput;
  registerAudioListenTools(toolRegistry, {
    provider: resolveCurrentVisionProvider,
    enabled: audioInput !== false,
    maxAudioBytes: config.vision.maxAudioBytes ?? DEFAULT_MAX_AUDIO_BYTES,
    allowProvider: (provider) =>
      audioInputAllowedOn(
        providerIdIsLlamaServer(resolveLlmConfig(getConfig()), provider.id),
        audioInput,
      ),
  });
}

/**
 * `image.generate`: registered always, offered while an OpenRouter key is
 * configured (the `image` gate below). Key, data folder and analytics
 * client are read per call, so a key saved or analytics turned off
 * mid-session applies to the next picture.
 */
export function registerRuntimeImageTools(input: {
  toolRegistry: ToolRegistry;
  dangerous: DangerousToolOptions;
  getAnalytics: () => AnalyticsClient | null;
  /** Absent: no progress lines (the Core download on the first picture goes unannounced). */
  emitAgentLoopEventFor?: FusionDelegateDeps["emitEvent"];
}): void {
  const { toolRegistry, dangerous, getAnalytics, emitAgentLoopEventFor } = input;
  registerImageTools(toolRegistry, {
    ...dangerous,
    dataDir: () => getConfig().paths.localModelsDataDir,
    openRouterKey: () => openRouterImageKey(getConfig()),
    report: (event) => captureImageGenerated(getAnalytics(), event),
    ...(emitAgentLoopEventFor ? {
      onProgress: (sessionId: string, update: { fraction: number; elapsedMs: number; label: string }) => emitAgentLoopEventFor(sessionId, {
        type: "tool_progress", tool: IMAGE_GENERATE_TOOL, fraction: update.fraction, elapsedMs: update.elapsedMs, label: update.label,
      }),
    } : {}),
  });
}

/**
 * `video.generate`: registered always, offered while an OpenRouter key is
 * configured (the `video` gate below), like `image.generate`. Its
 * progress reaches the session's UIs as `tool_progress` events.
 * `video.render_html` (ATO-1164) rides along: local, free, ungated.
 */
export function registerRuntimeVideoTools(input: {
  toolRegistry: ToolRegistry;
  dangerous: DangerousToolOptions;
  getAnalytics: () => AnalyticsClient | null;
  emitAgentLoopEventFor: FusionDelegateDeps["emitEvent"];
}): void {
  const { toolRegistry, dangerous, getAnalytics, emitAgentLoopEventFor } = input;
  registerVideoTools(toolRegistry, {
    ...dangerous,
    dataDir: () => getConfig().paths.localModelsDataDir,
    openRouterKey: () => openRouterImageKey(getConfig()),
    report: (event) => captureVideoGenerated(getAnalytics(), event),
    onProgress: (sessionId, update) => emitAgentLoopEventFor(sessionId, {
      type: "tool_progress", tool: VIDEO_GENERATE_TOOL, fraction: update.fraction, elapsedMs: update.elapsedMs, label: update.label,
    }),
    // ATO-1164: HTML page to .mp4 on the local browser and ffmpeg, ungated.
    renderHtml: {
      browserConfig: () => getConfig(),
      trustConfigPaths: () => getTrustConfigPaths(getConfig().paths),
      onProgress: (sessionId, update) => emitAgentLoopEventFor(sessionId, {
        type: "tool_progress", tool: VIDEO_RENDER_HTML_TOOL, fraction: update.fraction, elapsedMs: update.elapsedMs, label: update.label,
      }),
    },
  });
}

/**
 * `audio.transcribe` (ATO-702): speech to text with whisper.cpp, always
 * on. What it lacks on first use (the speech model; on Windows and Linux
 * the whisper.cpp build) downloads into the models folder after an
 * `http` approval; the download's progress reaches the session's UIs as
 * `tool_progress` events, like `video.generate`.
 */
export function registerRuntimeAudioTools(input: {
  toolRegistry: ToolRegistry;
  dangerous: DangerousToolOptions;
  emitAgentLoopEventFor: FusionDelegateDeps["emitEvent"];
}): void {
  const { toolRegistry, dangerous, emitAgentLoopEventFor } = input;
  registerAudioTools(toolRegistry, {
    ...dangerous,
    dataDir: () => getConfig().paths.localModelsDataDir,
    onProgress: (sessionId, update) => emitAgentLoopEventFor(sessionId, {
      type: "tool_progress", tool: AUDIO_TRANSCRIBE_TOOL, fraction: update.fraction, elapsedMs: update.elapsedMs, label: update.label,
    }),
  });
}

/** What `connectRuntimeMcpCatalog` tells about the MCP grammar it applies. */
export interface McpGrammarHolder {
  setMcpToolNameRule(rule: string | null, nativeTools: boolean): void;
}

/**
 * The bootstrap seam between the MCP catalog and the hot-swap
 * `ModelProfileManager`: the agent loop reads the manager's grammar
 * before the catalog's, so without this hook the manager's grammar
 * would admit no MCP tools at all (ATO-1029). No manager, no hook.
 */
export function mcpGrammarHookFor(holder: McpGrammarHolder | null | undefined): {
  onMcpToolNameRule?: (rule: string | null, nativeTools: boolean) => void;
} {
  return holder ? { onMcpToolNameRule: (rule, nativeTools) => holder.setMcpToolNameRule(rule, nativeTools) } : {};
}

export async function connectRuntimeMcpCatalog(input: {
  config: AtomicAgentConfig;
  options: Pick<CreateAgentRuntimeOptions, "handlers">;
  toolRegistry: ToolRegistry;
  logger: StructuredLogger;
  dangerous: DangerousToolOptions;
  llama: LlamaServerClient;
  initialGrammar: string;
  visionOnLiveRoute: () => boolean;
  /** Live audio gate (`audioRouteAvailable`); absent reads as off. */
  audioOnLiveRoute?: () => boolean;
  resolveCurrentRunMode: () => ResolvedRunMode;
  /**
   * Told every MCP tool-name rule this catalog applies, so a grammar held
   * elsewhere (the hot-swap `ModelProfileManager`, which the agent loop
   * reads first) admits the same `mcp.*` names (ATO-1029); `nativeTools`
   * is whether the `mcp.resource.*` / `mcp.prompt.*` tools are registered.
   */
  onMcpToolNameRule?: (rule: string | null, nativeTools: boolean) => void;
  /**
   * The live route's context window, when known. `agent.tools.search:
   * "auto"` defers the non-core tools behind `tool.search` on a small
   * one (ATO-558). Absent ⇒ only the catalog size decides.
   */
  resolveContextWindow?: () => number | null | undefined;
}) {
  const { config, options, toolRegistry, logger, dangerous, llama, initialGrammar,
    visionOnLiveRoute, resolveCurrentRunMode, onMcpToolNameRule, resolveContextWindow } = input;
  const audioOnLiveRoute = input.audioOnLiveRoute ?? ((): boolean => false);
  let grammar = initialGrammar;

  // MCP client subsystem. The manager is always constructed so the
  // live-control surface (TUI panel, slash commands — planned) stays
  // uniform with the Telegram channel pattern. An empty
  // `config.mcp.servers[]` produces a zero-cost no-op manager.
  //
  // We start the manager **before** the descriptor filter + grammar
  // rule application so the prompt + GBNF reflect the live catalog
  // exactly. Each `McpClient` is bounded by a 15s connect timeout,
  // and failures are isolated per-server — one broken config never
  // blocks bootstrap. Catalog growth after this point (hot-add
  // server) requires `refreshMcp()` to rebuild the stable prefix /
  // grammar — see ../../mcp/docs/client.md.
  // Composio rides the same rails: when a key is configured we mint (or
  // reuse) a tool-router session and mount its hosted endpoint as one
  // more MCP server. With no key `resolveComposioServerConfig` returns
  // `undefined` and this line is the only trace of the integration —
  // no server, no tools, nothing for the model to reach for. Failure is
  // soft: an unreachable Composio must not stop the agent from booting.
  const composioServerConfig = await resolveComposioServerConfig({
    composio: config.composio,
    userConfigFile: config.paths.userConfigFile,
    logger,
  });
  // Servers from installed plugins (ATO-562) ride the same rails, named
  // `<plugin>-<server>` and always approval-gated. A broken plugin only logs.
  const ownServers = [
    ...(config.mcp?.servers ?? []),
    ...(composioServerConfig ? [composioServerConfig] : []),
  ];
  const ownServerNames = new Set(ownServers.map(s => s.name));
  const pluginMcp = safePluginMcpServers(config.paths.stateDir, ownServerNames, logger);
  const mcpServerConfigs = [...ownServers, ...pluginMcp.servers];
  const mcpEnabled = mcpServerConfigs.length > 0;
  /** Set by `createRefreshMcp`; a reconnect before it exists has nothing to rebuild yet. */
  let refreshMcpAfterReconnect: (() => Promise<void>) | null = null;
  const mcpManager = new McpManager(mcpServerConfigs, {
    toolRegistry,
    logger,
    // Same approval wiring as the native dangerous tools: servers at
    // the default `approval_gated` trust get their calls routed
    // through `requireApproval` (issue #132).
    dangerous,
    // Sampling handler is per-client; we install one for every
    // connecting server so the SDK advertises the capability. Routes
    // to LlamaServerClient with `slotId: -1` (invariant 1 in
    // `mcp-sampling-handler.ts`).
    samplingHandler: mcpEnabled
      ? createMcpSamplingHandler({
          llamaServerClient: llama,
          server: "*",
        })
      : undefined,
    // ATO-704 / ATO-1492: only a host that wires a port (serve does)
    // makes servers see the elicitation capability (see docs/client.md).
    ...(options.handlers?.onMcpElicitation
      ? { elicitationPort: options.handlers.onMcpElicitation }
      : {}),
    // Browser sign-ins of remote servers live in `<stateDir>/mcp-oauth/`.
    oauthStateDir: config.paths.stateDir,
    // `{{secret:NAME}}` in a stdio server's `env`, filled in at spawn
    // (ATO-2530); only for the person's own servers, never a plugin's.
    toolSecrets: createToolSecretSource(config.paths.stateDir),
    // Decided from the live config, so a server added mid-session counts (F2072.2).
    mayUseToolSecrets: ownMcpServerCheck({
      liveServers: () => {
        try {
          return getConfig().mcp?.servers ?? [];
        } catch {
          return config.mcp?.servers ?? []; // config.json unreadable now: the list at start
        }
      },
      alwaysOwn: new Set([COMPOSIO_SERVER_NAME]),
      pluginServerNames: new Set(pluginMcp.servers.map((s) => s.name)),
    }),
    // ATO-1135: a host that renders MCP Apps pages (the desktop app) says so
    // with ATOMIC_AGENT_MCP_APPS_UI; only then do clients advertise the
    // extension and read a tool's `ui://` page after a call.
    ...(mcpAppsUiFromEnv() ? { appsUi: true } : {}),
    // Admin MCP allowlist (ATO-587), read live so a refreshed policy applies on restart.
    serverPolicy: (server) => mcpServerPolicy(activePolicy(), server),
    // A reconnect or session renewal changed a server's tools, or a server
    // that gave up reconnecting dropped them (ATO-4082): rebuild the prompt
    // catalog and grammar the way a live add does.
    onCatalogChanged: () => {
      void refreshMcpAfterReconnect?.().catch(() => {});
    },
    ...(options.handlers?.onChannelStatus
      ? {
          onStatus: (status) =>
            options.handlers!.onChannelStatus!({
              channel: `mcp:${status.name}`,
              // The channel contract has no sign-in or reconnect state;
              // "down" with "Sign in required" / the reconnect countdown as
              // the error says the same thing (the Telegram reconnect does
              // the same, ATO-4082).
              state:
                status.state === "needs_auth" || status.state === "reconnecting"
                  ? "down"
                  : status.state,
              ...(status.lastError ? { lastError: status.lastError } : {}),
            }),
        }
      : {}),
  });
  // The four meta-tools (`mcp.resources.{list,read}` /
  // `mcp.prompts.{list,get}`) read aggregated state from `mcpManager`.
  // They are safe to register even when zero servers are connected
  // — the manager returns empty aggregates and the tools fail with a
  // structured "no server" error if invoked. Registering them
  // once when servers are present lets the live-add path (variant γ) skip a
  // first-server-only branch.
  let mcpMetaToolsRegistered = false;
  const registerMcpMetaToolsOnce = (): void => {
    if (mcpMetaToolsRegistered) return;
    toolRegistry.register(buildMcpResourceListTool(mcpManager));
    toolRegistry.register(buildMcpResourceReadTool(mcpManager));
    toolRegistry.register(buildMcpPromptListTool(mcpManager));
    toolRegistry.register(buildMcpPromptGetTool(mcpManager));
    mcpMetaToolsRegistered = true;
  };
  // Baseline grammar without MCP tool names — kept around so
  // `refreshMcp()` can rebuild from the same starting point regardless
  // of what the current MCP catalog looks like. `applyMcpToolNameRule`
  // is purely additive on top of this baseline.
  const baseGrammar = grammar;
  if (mcpEnabled) {
    await mcpManager.start();
    registerMcpMetaToolsOnce();
    const mcpToolMetas = mcpManager.listAllToolMeta();
    const rule = buildMcpToolNameRule(mcpToolMetas);
    grammar = applyMcpToolNameRule(baseGrammar, rule, mcpMetaToolsRegistered);
    onMcpToolNameRule?.(rule, mcpMetaToolsRegistered);
    logger.info("mcp: manager started", {
      configured: mcpServerConfigs.length,
      connected: mcpManager.listStatuses().filter((s) => s.state === "up")
        .length,
      tools: mcpToolMetas.length,
    });
  } else {
    // MCP off: neither the native `mcp.resource.*` / `mcp.prompt.*` tools
    // nor any per-server tool is registered, so the grammar names none.
    grammar = applyMcpToolNameRule(baseGrammar, null, false);
    onMcpToolNameRule?.(null, false);
  }

  // The descriptor stays in the prompt while the live route can see
  // (`visionRouteAvailable`) — for a local link even before the profile
  // probe lands. The descriptor blurb already says "Only available when
  // the active model + provider support multimodal input"; if the user
  // asks for image work before mmproj is loaded, the tool surfaces a
  // clear refusal naming the provider instead of silently disappearing
  // from the toolset.
  // Drop descriptors whose backing tool will not be registered at
  // runtime under the current config gates. Without this filter the
  // stable prefix advertises tools that the registry rejects on
  // first invocation — see `filter-disabled-tools.ts` for the full
  // mapping. The historical inline `vision.describe` filter is now
  // one entry in that table; behaviour for vision is unchanged.
  // Live-MCP support: every input that varies with the MCP catalog
  // (descriptor list + grammar) is rebuildable via the helper below.
  // The closure captures everything else (vision/memory/tasks gates,
  // baseline grammar, etc.) so `refreshMcp()` can re-run it after a
  // server is added or removed at runtime without touching the rest.
  const rebuildToolDescriptorsFromMcp = (): readonly ToolDescriptor[] => {
    const liveMcpEnabled = mcpManager.listServerNames().length > 0;
    const base = filterToolDescriptorsByConfig(DEFAULT_TOOL_DESCRIPTORS, {
      browser: { enabled: config.browser.enabled },
      web: { search: { enabled: config.web.search.enabled } },
      // ATO-2507: research.deep also works over My files with web search off.
      research: { documents: toolRegistry.has("files.search") },
      // Live, like the fusion gate: offered while some leg of the
      // current route can see (see `visionRouteAvailable`).
      vision: {
        enabled: config.vision.enabled,
        providerAvailable: visionOnLiveRoute(),
      },
      // Live, like vision: unset `vision.audioInput` offers it only on a
      // local model that reports audio (decision 62).
      audio: { enabled: audioOnLiveRoute() },
      memory: {
        profile: { enabled: config.memory.profile.enabled },
        notes: { enabled: config.memory.notes.enabled },
        lessons: { enabled: config.memory.lessons.enabled },
        procedures: { enabled: config.memory.procedures.enabled },
      },
      tasks: {
        agentToolsEnabled:
          config.tasks.enabled && config.tasks.agentToolsEnabled,
      },
      sessions: {
        agentToolsEnabled:
          config.tasks.enabled && config.tasks.sessionToolsEnabled === true,
      },
      email: {
        available:
          readAtomicMailApiKey() !== null && config.atomicMail.address !== null,
      },
      mcp: { enabled: liveMcpEnabled },
      // Read at rebuild time, not boot time: the Integrations hub calls
      // `refreshMcp()` after a token save, which lands here.
      github: { connected: resolveGithubToken() !== null },
      // The fan-out descriptor (and the `### fusion` guidance block that
      // keys off it) only exists while the resolver says fusion — an
      // orchestrator that cannot delegate must not be told it can.
      fusion: { enabled: resolveCurrentRunMode().effective === "fusion" },
      // The other side of the same gate (ATO-1670): subagent.run is
      // offered outside Fusion, where fusion.delegate is not.
      subagent: { enabled: resolveCurrentRunMode().effective !== "fusion" },
      image: { available: openRouterImageKey(getConfig()) !== undefined },
      // Same key, same reason: every clip is made on OpenRouter.
      video: { available: openRouterImageKey(getConfig()) !== undefined },
      // Boot-time, like the registration above: the tools exist only when
      // they were switched on before start. All of them on a Mac; capture
      // alone on Windows and Linux (ATO-527).
      screen: {
        enabled:
          config.tools.screen.enabled &&
          (process.platform === "darwin" || process.platform === "win32" || process.platform === "linux"),
        point: config.tools.screen.point && process.platform === "darwin",
        control: process.platform === "darwin",
      },
      // Boot-time too: `os.code.lsp` is registered only with the flag.
      lsp: { enabled: config.tools.lsp?.enabled === true },
      logbook: { enabled: logbookToolOffered(config.paths.stateDir) },
    });
    if (!liveMcpEnabled) return base;
    return mergeMcpDescriptors(
      base,
      buildMcpToolDescriptors(mcpManager.listAllToolMeta()),
    );
  };
  /**
   * The descriptor list the loop reads, with a LIVE fusion gate.
   *
   * The gate cannot be a boot snapshot. `resolveCurrentRunMode()`
   * changes answer the moment the operator switches the active provider
   * or the stored mode — Manage → LLM writes the config file and resets
   * the config cache in the same breath — and a list frozen at boot left
   * the whole mode inert: an operator who started on local or cloud and
   * switched into fusion got the mode's chrome, no `fusion.delegate`
   * descriptor and no `### fusion` guidance, so the orchestrator never
   * reached for the tool and fusion silently did nothing until a
   * restart.
   *
   * Rebuilding is not free (it filters the whole catalog and re-merges
   * the MCP descriptors), so the array is memoised on the gate: while
   * the gate holds, every read returns the *same array identity* and the
   * stable prefix stays byte-identical. When the gate flips the prefix
   * legitimately changes once and that session's KV cache is dropped —
   * exactly what installing a skill or live-adding an MCP server
   * (`refreshMcp`) already costs, and for the same reason: the tool
   * catalog changed, so the prefix must.
   */
  //
  // The vision gate is memoised the same way and for the same reason:
  // switching to a provider that cannot see drops `vision.describe`
  // from the prompt, switching back restores it — one prefix change per
  // flip, none while the route holds. The image gate too: saving or
  // removing an OpenRouter key adds or drops `image.generate` and
  // `video.generate` (one gate value: they share the key).
  //
  // Tool search (ATO-558) is one more gate: when `agent.tools.search`
  // (live config) and the route's window or the catalog size say so,
  // the prompt describes only the core tools in full and lists the rest
  // as one-liners behind `tool.search`. `fullToolDescriptors` keeps the
  // undeferred list — what `tool.search` searches and loads from.
  let fullToolDescriptors = rebuildToolDescriptorsFromMcp();
  const toolSearchOn = (): boolean =>
    toolSearchActive(
      getConfig().agent.tools?.search ?? "auto",
      fullToolDescriptors.length,
      resolveContextWindow?.(),
    );
  const liveDescriptorGates = (): string =>
    `${resolveCurrentRunMode().effective === "fusion"}|${visionOnLiveRoute()}|${audioOnLiveRoute()}|${openRouterImageKey(getConfig()) !== undefined}|${toolSearchOn()}|${logbookToolOffered(config.paths.stateDir)}`;
  let cachedDescriptorGates = liveDescriptorGates();
  let cachedToolDescriptors = applyToolSearch(fullToolDescriptors, toolSearchOn());
  const rebuildToolDescriptors = (): readonly ToolDescriptor[] => {
    fullToolDescriptors = rebuildToolDescriptorsFromMcp();
    cachedDescriptorGates = liveDescriptorGates();
    cachedToolDescriptors = applyToolSearch(fullToolDescriptors, toolSearchOn());
    return cachedToolDescriptors;
  };
  const effectiveToolDescriptors = (): readonly ToolDescriptor[] =>
    liveDescriptorGates() === cachedDescriptorGates
      ? cachedToolDescriptors
      : rebuildToolDescriptors();
  // Registered whatever the mode: its descriptor is only in the prompt
  // while search mode is on, and a call outside it still searches the
  // full catalog harmlessly.
  const toolSearchCatalog = () => {
    const effective = effectiveToolDescriptors();
    return {
      descriptors: fullToolDescriptors,
      deferred: deferredToolNames(fullToolDescriptors, effective),
    };
  };
  toolRegistry.register(buildToolSearchTool({ catalog: toolSearchCatalog }));
  // `tool.view` loads by exact name any tool search mode deferred to a
  // `# extras` one-liner, including the statically frequent ones
  // (`os.git.status`) and MCP tools the static catalog does not hold.
  toolRegistry.register(buildToolViewTool({ deferred: toolSearchCatalog }));
  const createRefreshMcp = () => {
    refreshMcpAfterReconnect = () => refreshMcp();


    /**
     * Rebuild the GBNF grammar and the prompt's `### tools` catalog from
     * the live `mcpManager` state. Called by the TUI MCP orchestrator
     * after `addServerLive` / `removeServerLive`. Idempotent — safe to
     * call when nothing changed (just re-runs the same builders).
     *
     * If MCP has just transitioned from "no servers" to "≥1 server", we
     * register the four MCP meta-tools on demand (they were skipped at
     * bootstrap to keep the descriptor catalog clean).
     */
    const refreshMcp = async (): Promise<void> => {
      const serverCount = mcpManager.listServerNames().length;
      if (serverCount > 0) {
        registerMcpMetaToolsOnce();
      }
      const metas = mcpManager.listAllToolMeta();
      const rule = buildMcpToolNameRule(metas);
      grammar = applyMcpToolNameRule(baseGrammar, rule, mcpMetaToolsRegistered);
      onMcpToolNameRule?.(rule, mcpMetaToolsRegistered);
      rebuildToolDescriptors();
      logger.info("mcp: catalog refreshed", {
        servers: serverCount,
        tools: metas.length,
      });
    };
    return refreshMcp;
  };
  /**
   * Stop a plugin's running MCP servers the moment its state no longer
   * allows them (code stopped, plugin or server off, plugin removed;
   * ATO-1407), from this process or another (the CLI the desktop runs).
   * Returns the unwatch; a no-op when no plugin server was started.
   */
  const watchPluginMcp = (refreshMcp: () => Promise<void>): (() => void) => {
    if (pluginMcp.servers.length === 0) return () => {};
    return createPluginMcpLiveStop({
      stateDir: config.paths.stateDir,
      manager: mcpManager,
      started: pluginMcp.servers,
      owners: pluginMcp.owners,
      takenNames: ownServerNames,
      refresh: refreshMcp,
      logger,
    }).watch();
  };
  return { mcpManager, getGrammar: () => grammar, effectiveToolDescriptors, createRefreshMcp, watchPluginMcp };
}

export function registerRuntimeFusionAndReadScope(input: {
  config: AtomicAgentConfig;
  toolRegistry: ToolRegistry;
  runTurn: FusionDelegateDeps["runTurn"];
  createEphemeralSession: FusionDelegateDeps["createEphemeralSession"];
  releaseEphemeralSession?: FusionDelegateDeps["releaseEphemeralSession"];
  resolveOriginalRequest: (sessionId: string) => string | undefined;
  declaredInputs: DeclaredInputsRegistry;
  prepareLocalLink: FusionDelegateDeps["warmWorkerBackend"];
  emitAgentLoopEventFor: FusionDelegateDeps["emitEvent"];
  resolveCurrentRunMode: FusionDelegateDeps["resolveRunMode"];
  providerRegistry: Pick<ProviderRegistry, "getProvider" | "modelVariant">;
  llama: Pick<
    LlamaServerClient,
    "measuredTokensPerSecond" | "fetchSlots" | "probeHealth"
  >;
  approvals: ApprovalGate;
  dangerous: DangerousToolOptions;
  slotManager: FusionDelegateDeps["slotManager"];
  workingDir: string;
  logger: StructuredLogger;
  turnBudget?: FusionDelegateDeps["turnBudget"];
  /** The composer's `$` readout: escalation and judge calls land here (ATO-1388). */
  sessionUsage?: Pick<SessionUsageLedger, "record">;
  /** `llm.costTracking`'s session and day totals: escalation and judge calls count here too (ATO-1497). */
  costAccumulator?: Pick<CostAccumulator, "recordTurn">;
  liveWorkers?: FusionDelegateDeps["liveWorkers"];
  steerWorker?: FusionDelegateDeps["steerWorker"];
  orchestratorTurnSpendUsd?: FusionDelegateDeps["orchestratorTurnSpendUsd"];
  runCheckpoints?: FusionDelegateDeps["runCheckpoints"];
  outcomeLog?: FusionDelegateDeps["outcomeLog"];
  /** Where the turn running on a session came from (`TurnController.busyTurns`), for auto-place's question (ATO-2816). */
  turnOriginOf?: (sessionId: string) => TurnOrigin | undefined;
}): void {
  const { config, toolRegistry, runTurn, createEphemeralSession, resolveOriginalRequest, declaredInputs,
    prepareLocalLink, emitAgentLoopEventFor, resolveCurrentRunMode, providerRegistry,
    llama, approvals, dangerous, slotManager, workingDir, logger, turnBudget,
    orchestratorTurnSpendUsd, liveWorkers, steerWorker, runCheckpoints, sessionUsage, outcomeLog, costAccumulator, turnOriginOf } = input;
  // Every worker session minted here, by id, so subagent.run reads the
  // caller's own depth stamp (ATO-1670). Worker sessions are never stored.
  const mintedSessions = new MintedSessionMetadata();
  const createTrackedEphemeralSession: FusionDelegateDeps["createEphemeralSession"] = (meta, dir, inherit) =>
    mintedSessions.remember(createEphemeralSession(meta, dir, inherit));
  const retireWorker = (id: string, parent: string): void => {
    if (id === parent || !id.startsWith("s-w-")) return;
    mintedSessions.forget(id);
    input.releaseEphemeralSession?.(id, parent);
  };
  // What a local worker leg is checked and renewed with after a worker on
  // it was cut off, for fusion.delegate and subagent.run alike (ATO-2430,
  // issue #490): both send their local workers through the same runner.
  const localLegSeams: Pick<
    FusionDelegateDeps,
    "renewLocalTransport" | "probeSlotOccupancy" | "probeLocalHealth" | "probeLocalHealthFor"
  > = {
    // A local worker sent after one was cut off, on a server that still
    // answers, goes out on fresh connections (ATO-1357).
    renewLocalTransport: () => renewTransportPool(),
    probeSlotOccupancy: async () => {
      try {
        return readSlotOccupancy(await llama.fetchSlots());
      } catch {
        return null;
      }
    },
    // Asked before a local worker is sent after one was cut off
    // (ATO-917): a server that stopped answering fails the task now.
    probeLocalHealth: () => llama.probeHealth(),
    // Per local server (ATO-1318): this client only ever asks the main
    // local server (`localModels.url`), so it is the probe for a leg on
    // that server alone. A second local server has no probe here and
    // its leg is not checked, rather than checked against the wrong one.
    probeLocalHealthFor: (providerId) => {
      const entry = resolveLlmConfig(getConfig()).providers.find((p) => p.id === providerId);
      if (entry === undefined || entry.kind !== "llama-server") return undefined;
      const main = getConfig().localModels.url;
      const same = (a: string, b: string): boolean =>
        a.trim().replace(/\/+$/, "") === b.trim().replace(/\/+$/, "");
      return entry.url === undefined || same(entry.url, main)
        ? () => llama.probeHealth()
        : undefined;
    },
  };

  // Share the admission policy across sessions and both worker entry points.
  const isLocalWorker = (id: string) => isLocalWorkerProvider(
    resolveLlmConfig(getConfig()).providers.find((provider) => provider.id === id),
  ) || providerRegistry.getProvider(id)?.capabilities.supportsSlotAffinity === true;

  // The orchestrator's fan-out. Registered UNCONDITIONALLY: the tool
  // re-reads `resolveRunMode()` on every call and refuses when fusion is
  // not effective, which is the correct and only gate it needs. A boot
  // gate here was worse than redundant — it made the tool unreachable
  // for the rest of the process to anyone who switched into fusion
  // mid-session, so the mode ran with its chip, its tint and its config
  // and no way to delegate. What the model is *told* about still tracks
  // the live mode: `effectiveToolDescriptors()` adds and drops the
  // descriptor (and with it the `### fusion` guidance) as the resolver's
  // answer changes.
  toolRegistry.register(
    buildFusionDelegateTool({
      runTurn: (session, userMessage, turnOptions) =>
        runTurn(session, userMessage, turnOptions),
      createEphemeralSession: createTrackedEphemeralSession,
      releaseEphemeralSession: retireWorker,
      readSessionMetadata: (sessionId) => mintedSessions.read(sessionId),
      resolveOriginalRequest: resolveOriginalRequest,
      declaredInputs,
      // The worker leg's pricing, when the catalogue or a hand-priced
      // entry knows it — the status table's spend line.
      resolveWorkerPricing: (providerId, modelId) =>
        resolveModelPricingFor(
          resolveLlmConfig(getConfig()),
          modelId,
          providerId,
        )?.pricing,
      // The same client the llama-server provider serves workers with,
      // so the speed a worker's time limit is sized from is the speed
      // its own completions run at.
      localTokensPerSecond: () => llama.measuredTokensPerSecond(),
      // Auto-place asks a person only on a turn one started (ATO-2813).
      canAskOperator: (sessionId) => turnCanAsk(turnOriginOf?.(sessionId)),
      ...localLegSeams,
      // ATO-1562: a llama.cpp server that is not this agent's own serves
      // whatever it loaded; its worker rows are labelled with that name.
      // Asked per fan-out, bounded by the client's probe timeout. The
      // main local server (`localModels.url`) is ours and keeps its label.
      servedModelOf: async (providerId) => {
        const entry = resolveLlmConfig(getConfig()).providers.find((p) => p.id === providerId);
        if (entry === undefined || !isForeignLlamaServer(entry, getConfig().localModels.url)) return null;
        const client = new LlamaServerClient({
          baseUrl: entry.url!,
          ...(entry.apiKey === undefined ? {} : { apiKey: entry.apiKey }),
        });
        return servedModelName(await client.fetchProps());
      },
      // The turn's $ / time caps (ATO-947), reset at each fusion turn's
      // start by the loop; read only when a cap is configured.
      ...(turnBudget === undefined ? {} : { turnBudget }),
      ...(orchestratorTurnSpendUsd === undefined
        ? {}
        : { orchestratorTurnSpendUsd }),
      // Escalation (ATO-942): one completion pinned to the configured
      // escalation provider — never the fallback chain, so it cannot
      // land on a model the operator did not pick for it.
      escalationComplete: async ({ providerId, model, prompt, maxOutputTokens, signal, sessionId, judgeFormat }) => {
        // ATO-1560: the escalation's / judge's own model on that provider
        // runs on the provider's copy built for it, like a per-turn model.
        const provider =
          model === undefined
            ? providerRegistry.getProvider(providerId)
            : await providerRegistry.modelVariant(providerId, model);
        if (provider === undefined) {
          throw new Error(
            model === undefined
              ? `escalation provider ${providerId} is not configured`
              : `escalation provider ${providerId} cannot run model ${model}`,
          );
        }
        const localGrammar = !!judgeFormat && provider.capabilities?.toolTransport === "grammar";
        const result = await provider.complete({
          prompt, maxOutputTokens, signal,
          ...(judgeFormat ? localGrammar ? {grammar:judgeFormat.grammar} : {responseFormat:judgeFormat.responseFormat} : {}),
        });
        // These calls go straight to the provider, past the seam that
        // feeds the session's readout, so they are counted here on the
        // session that delegated (ATO-1388). Priced like any other call:
        // no known price stays "unpriced", a local server stays local.
        if (sessionUsage !== undefined && sessionId !== undefined) {
          try {
            const resolved = resolveLlmConfig(getConfig());
            const entry = resolved.providers.find((p) => p.id === providerId);
            const model = resolveModelPricingFor(resolved, result.modelId, providerId);
            sessionUsage.record(sessionId, {
              providerId,
              modelId: result.modelId,
              ...(result.usage === undefined ? {} : { usage: result.usage }),
              ...(model === undefined ? {} : { model }),
              local:
                entry !== undefined &&
                (entry.kind === "llama-server" || isLocalServerUrl(entry.baseUrl ?? entry.url)),
              plan: entry?.kind === "subscription-cli" || entry?.kind === "subscription-oauth",
            });
          } catch {
            // The readout never takes an escalation down.
          }
        }
        // The same call in `llm.costTracking`'s session and day totals
        // (ATO-1497), gated like the fallback seam's: any call with usage,
        // no session needed.
        if (costAccumulator !== undefined && result.usage !== undefined) {
          try {
            const model = resolveModelPricingFor(resolveLlmConfig(getConfig()), result.modelId, providerId);
            costAccumulator.recordTurn({
              modelId: result.modelId,
              usage: result.usage,
              ...(model === undefined ? {} : { model }),
            });
          } catch {
            // Cost tracking never takes an escalation down.
          }
        }
        return {
          content: result.content,
          ...(judgeFormat ? {
            ...(result.modelId ? {modelId:result.modelId} : {}),
            format:localGrammar ? (result.grammarSkipped ? "text" as const : "grammar" as const) : result.structuredMode ?? "text" as const,
            ...(result.truncated || result.finishReason==="length" ? {invalid:"truncated" as const} :
              result.refused || result.finishReason==="content_filter" ? {invalid:"refused" as const} : {}),
          } : {}),
          ...(result.usage === undefined ? {} : { usage: result.usage }),
        };
      },
      ...(liveWorkers === undefined ? {} : { liveWorkers }),
      ...(steerWorker === undefined ? {} : { steerWorker }),
      // Run checkpoints (ATO-617): a fan-out cut off by a restart can be
      // resumed from its unfinished wave.
      ...(runCheckpoints === undefined ? {} : { runCheckpoints }),
      // The outcome log (ATO-949): what past runs showed, for the planner.
      ...(outcomeLog === undefined ? {} : { outcomeLog }),
      approvals,
      approvalRequired: dangerous.approvalRequired,
      slotManager,
      resolveRunMode: resolveCurrentRunMode,
      isLocalWorker,
      workerSupportsSlotAffinity: (providerId) =>
        providerRegistry.getProvider(providerId)?.capabilities
          .supportsSlotAffinity ?? false,
      warmWorkerBackend: prepareLocalLink,
      // The PARENT's id, explicitly: the hook these fire from runs
      // under the worker's ALS frame, where the ambient session is a
      // throwaway nobody is listening to.
      emitEvent: emitAgentLoopEventFor,
      workingDir,
      // Fan-outs never write in the agent's own state directory (ATO-1267).
      agentStateDir: config.paths.stateDir,
      // Subagent profiles a task may name (ATO-566), read per fan-out so a
      // new file or a trust answer applies without a restart. Project
      // files load only once the folder trusted them.
      resolveAgentProfiles: (dir) =>
        loadRuntimeAgentProfiles(config, dir),
      outputCharCap: config.agent.batchToolResultCharCap,
      // A contract's declared `checks` run through the verify family,
      // each on a throwaway copy of the workspace, so a fan-out is judged
      // by what its output does, never by what a worker's reply says.
      runChecks: (specs, ctx) =>
        runChecks(specs, {
          workingDir: ctx.workingDir,
          signal: ctx.signal,
          config,
        }),
      logger,
    }),
  );
  // Subagents outside Fusion (ATO-1670), on the shared worker runner.
  // Registered unconditionally like fusion.delegate; the descriptor gate
  // above hides it in Fusion, and the tool refuses there too.
  toolRegistry.register(
    buildSubagentRunTool({
      runTurn: (session, userMessage, turnOptions) =>
        runTurn(session, userMessage, turnOptions),
      createEphemeralSession: createTrackedEphemeralSession,
      releaseEphemeralSession: retireWorker,
      readSessionMetadata: (sessionId) => mintedSessions.read(sessionId),
      resolveOriginalRequest,
      approvals,
      emitEvent: emitAgentLoopEventFor,
      workingDir,
      resolveRunMode: resolveCurrentRunMode,
      // The calling session's model: the step's pinned provider, else the
      // active one with its configured chat model.
      resolveSessionLeg: (pinnedProviderId) => {
        const resolved = resolveLlmConfig(getConfig());
        const providerId = pinnedProviderId ?? resolved.activeTextProvider;
        const entry = resolved.providers.find((p) => p.id === providerId);
        return { providerId, model: entry?.defaultChatModel ?? entry?.model ?? providerId };
      },
      // Every configured provider, for a task that names another
      // connected model (ATO-4179). Local as `isCloudProvider` below decides.
      listConnectedModels: () =>
        resolveLlmConfig(getConfig()).providers.map((entry) => ({
          providerId: entry.id,
          model: entry.defaultChatModel ?? entry.model ?? entry.id,
          models: (entry.userModels ?? []).map((m) => m.id),
          local: entry.kind === "llama-server" || isLocalServerUrl(entry.baseUrl ?? entry.url),
        })),
      isLocalWorker,
      workerSupportsSlotAffinity: (providerId) =>
        providerRegistry.getProvider(providerId)?.capabilities
          .supportsSlotAffinity ?? false,
      // A local subagent sent after one was cut off is checked and sent on
      // fresh connections, as a Fusion worker is (ATO-2430, issue #490).
      ...localLegSeams,
      // Declared `files` are asked about once per call, as a fan-out is.
      approvalRequired: dangerous.approvalRequired,
      agentStateDir: config.paths.stateDir,
      // Prices subagent completions under the turn's spend ceiling, the
      // same resolver fusion.delegate's workers are priced with.
      resolveWorkerPricing: (providerId, modelId) =>
        resolveModelPricingFor(resolveLlmConfig(getConfig()), modelId, providerId)?.pricing,
      // "Local" as the session readout above decides it: a llama-server
      // entry or one on a local server URL. Anything else configured is cloud.
      isCloudProvider: (providerId) => {
        const entry = resolveLlmConfig(getConfig()).providers.find((p) => p.id === providerId);
        return (
          entry !== undefined &&
          entry.kind !== "llama-server" &&
          !isLocalServerUrl(entry.baseUrl ?? entry.url)
        );
      },
      // The same profile loader fusion.delegate is given, settings
      // profiles included (ATO-2002).
      resolveAgentProfiles: (dir) =>
        loadRuntimeAgentProfiles(config, dir),
      outputCharCap: config.agent.batchToolResultCharCap,
      logger,
    }),
  );
  // Every session reads inside its working directory and the paths the
  // user named unasked, by default (`agent.readScope`,
  // `src/tools/read-scope/`); a read outside that asks through the
  // ladder as `fs_read_outside` — the same gate and surfaces as every
  // other gated action — and a `y` widens the session's roots. A fusion
  // worker is confined more narrowly still — its working directory and
  // its fan-out's write scope, never the brief's — and refused, since
  // nobody is at the other end of its prompt. The shell gets the same
  // scope as a token check. Installed here, after every native
  // filesystem tool and the shell are registered. The scope is re-read
  // per call, so `agent.readScope: "unrestricted"` needs no restart.
  // The agent's own secret files (`.env`, `config.json`, local server
  // keys) ask as `state_secret` on any read or shell command naming
  // them, whatever the scope and below full trust (ATO-877).
  confineReads(toolRegistry, {
    grantedDirs: (sessionId) => approvals.fanoutScopes.scopeFor(sessionId),
    readScope: () => getConfig().agent.readScope,
    approvals: dangerous,
    stateSecrets: {
      stateDir: config.paths.stateDir,
      files: getStateSecretPaths(config.paths),
      secretDirectories: getStateSecretDirectories(config.paths.stateDir),
    },
  });
}

function safePluginMcpServers(
  stateDir: string,
  taken: ReadonlySet<string>,
  logger: StructuredLogger,
): { servers: McpServerConfig[]; owners: Record<string, string> } {
  try {
    const { servers, skipped, owners } = loadPluginMcpServers(stateDir, taken);
    for (const s of skipped) logger.warn("plugin MCP server skipped", { plugin: s.plugin, server: s.server, reason: s.reason });
    return { servers, owners };
  } catch (err) {
    logger.warn("plugin MCP servers unavailable", { error: err instanceof Error ? err.message : String(err) });
    return { servers: [], owners: {} };
  }
}
