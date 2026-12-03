import type { ToolDescriptor } from "../prompt/stable-prefix.js";

/**
 * Config gates that decide which `DEFAULT_TOOL_DESCRIPTORS` entries
 * are actually backed by a registered tool at runtime.
 *
 * Background: each tool family is independently registered in
 * `bootstrap.ts` (see `registerMemoryTools`, `registerTaskTools`,
 * `registerVisionTools`) based on its master switch. The
 * **descriptor catalog** in `src/prompt/default-tool-descriptors-*.ts`
 * is static, however — it always lists every tool. Without this
 * filter the stable prefix advertises tools the registry will reject,
 * and the agent loop fails the turn with
 * `tool not registered in this agent: <name>` the moment the model
 * picks one of them (e.g. `memory.procedures.recall` under the
 * out-of-the-box default `memory.procedures.enabled=false`).
 *
 * The vision filter used to live inline in `bootstrap.ts`; this
 * module generalises it to cover every family with a runtime gate
 * (memory profile / notes / lessons / procedures, tasks, vision).
 *
 * Keep the gate names verbatim from the config schema — they double
 * as the documented mapping for downstream readers.
 */
export interface ToolGateConfig {
  /**
   * Browser gate. `enabled=false` drops the entire interactive
   * `browser.*` surface (navigate / click / type / read_aria / search /
   * tabs / scroll) from the stable prefix so the model never reaches for
   * the live browser; web work falls back to `os.web.search` +
   * `os.web.fetch`. The tools stay registered and grammar-valid.
   */
  browser: { enabled: boolean };
  web: { search: { enabled: boolean } };
  /**
   * Deep research (ATO-2507): `research.deep` reads the web or the
   * folders in My files, so it is offered while web search is on or
   * `files.search` is registered. Absent reads as no My files.
   */
  research?: { documents: boolean };
  vision: { enabled: boolean; providerAvailable: boolean };
  /**
   * Audio input gate (ATO-497, decision 62): the runtime passes the live
   * `audioRouteAvailable` answer (unset `vision.audioInput` = a local
   * model that reports audio only; `true` also cloud). Absent or `false`
   * drops `audio.listen`.
   */
  audio?: { enabled: boolean };
  memory: {
    profile: { enabled: boolean };
    notes: { enabled: boolean };
    lessons: { enabled: boolean };
    procedures: { enabled: boolean };
  };
  tasks: { agentToolsEnabled: boolean };
  /**
   * Cross-chat tools (ATO-570): `tasks.enabled` and
   * `tasks.sessionToolsEnabled`, default off. Absent means off, so a
   * hand-built gate set never advertises them; every runtime caller
   * passes it. The tools are not registered while it is off either
   * (`registerSessionTools`).
   */
  sessions?: { agentToolsEnabled: boolean };
  /**
   * The agent's own inbox. Without a registered Atomic Mail inbox the
   * `os.email.*` tools can only answer "set one up", so they leave the
   * prefix; the tools stay registered and grammar-valid.
   */
  email: { available: boolean };
  /**
   * MCP gate. `enabled=false` (or zero configured servers) drops the
   * aggregate `mcp.resource.*` and `mcp.prompt.*` descriptors from the
   * stable prefix so the agent does not see tools it cannot exercise.
   */
  mcp: { enabled: boolean };
  /**
   * GitHub gate. `connected=false` (no `GITHUB_TOKEN` in the hub)
   * drops the `github.*` descriptors — the tools stay registered and
   * would answer with "GitHub is not connected", but a catalog entry
   * for them only invites the model to try.
   */
  github: { connected: boolean };
  /**
   * Fusion gate. `enabled=false` drops `fusion.delegate` from the stable
   * prefix — and with it the whole `### fusion` guidance block, which
   * keys off the descriptor. `true` only when the run-mode resolver says
   * fusion is effective at boot: a cloud orchestrator with a configured
   * local worker leg. The tool re-checks the mode live on every call, so
   * a provider switch mid-session degrades it to a refusal rather than
   * needing a descriptor rebuild.
   */
  fusion: { enabled: boolean };
  /**
   * Subagent gate (ATO-1670). `enabled=false` drops `subagent.run`: the
   * runtime passes it while Fusion is the effective mode, where
   * `fusion.delegate` is the one way to hand work out. Absent: kept.
   */
  subagent?: { enabled: boolean };
  /**
   * Image generation gate. `available=false` (no OpenRouter key) drops
   * `image.generate`: until local image models can be installed
   * (ATO-411) a call without a key could only answer "add a key". Read
   * at rebuild time, so a key saved mid-session adds it.
   */
  image: { available: boolean };
  /**
   * Video generation gate. `available=false` (no OpenRouter key) drops
   * `video.generate`: every clip is made on OpenRouter, so without a key
   * a call could only answer "add a key". Read at rebuild time, like
   * the image gate.
   */
  video: { available: boolean };
  /**
   * Screen control gate (ATO-525). `enabled=false` — the default
   * `tools.screen.enabled`, or any host that is not macOS — drops the
   * four `os.screen.*` descriptors. Unlike the availability gates above,
   * the tools are then not registered either (`registerOsScreenTools`).
   * `point` (`tools.screen.point`, ATO-1018) keeps `os.screen.point` and
   * `os.screen.capture` without `enabled`: drawing marks is not control.
   * `control: false` (Windows and Linux, ATO-527) keeps only
   * `os.screen.capture` under `enabled`; omitted means `true`.
   */
  screen: { enabled: boolean; point?: boolean; control?: boolean };
  /**
   * Language-server navigation gate (ATO-2373): `tools.lsp.enabled`,
   * read at boot like the registration. Absent or `false` drops
   * `os.code.lsp`, which is then not registered either
   * (`registerOsTools`).
   */
  lsp?: { enabled: boolean };
  /**
   * Logbook gate (ATO-2363): `logbook.query` is offered while the
   * logbook is on or still keeps notes (`logbookToolOffered`). Absent
   * or `false` drops it; the tool stays registered.
   */
  logbook?: { enabled: boolean };
}

/**
 * Tool names grouped by the config switch that gates them.
 * The list mirrors `registerMemoryTools` / `registerTaskTools` /
 * `registerVisionTools` exactly — if a new tool is added there with
 * a master switch, add it here too **and** to
 * `filter-disabled-tools.test.ts`.
 */
const GATED_TOOLS = {
  browser: [
    "browser.navigate",
    "browser.click",
    "browser.type",
    "browser.read_aria",
    "browser.search",
    "browser.tabs",
    "browser.scroll",
    "browser.screenshot",
    "browser.act",
    "browser.extract",
    "browser.site_tools",
    "browser.debug",
    "browser.annotate",
    "browser.scenario",
  ],
  webSearch: ["os.web.search"],
  // research.deep searches the web or My files: with neither, nothing to
  // research (ATO-2133, ATO-2507).
  research: ["research.deep"],
  vision: ["vision.describe"],
  audio: ["audio.listen"],
  memoryProfile: [
    "memory.profile.set",
    "memory.profile.remove",
    "memory.profile.list",
    "memory.profile.history",
  ],
  memoryNotes: [
    "memory.notes.store",
    "memory.notes.recall",
    "memory.notes.forget",
  ],
  memoryLessons: ["memory.lessons.recall"],
  memoryProcedures: ["memory.procedures.recall"],
  tasks: [
    "tasks.schedule",
    "tasks.cron",
    "tasks.list",
    "tasks.cancel",
    "tasks.show",
    // ATO-2497; also hidden on every turn that does not run a task.
    "tasks.request_review",
    "tasks.block",
    "tasks.comment",
  ],
  sessions: [
    "sessions.list",
    "sessions.read",
    "sessions.send",
    "sessions.check",
  ],
  fusion: ["fusion.delegate"],
  subagent: ["subagent.run"],
  mcp: [
    "mcp.resource.list",
    "mcp.resource.read",
    "mcp.prompt.list",
    "mcp.prompt.get",
  ],
  github: [
    "github.whoami",
    "github.pr.list",
    "github.pr.create",
    "github.issue.list",
    "github.issue.create",
    "github.issue.comment",
    "github.pr.checks",
    "github.pr.autofix",
    "github.pr.review.reply",
  ],
  email: ["os.email.inbox", "os.email.send"],
  image: ["image.generate"],
  video: ["video.generate"],
  screen: [
    "os.screen.capture",
    "os.screen.click",
    "os.screen.type",
    "os.screen.key",
    "os.screen.elements",
    "os.screen.press",
    "os.screen.point",
  ],
  lsp: ["os.code.lsp"],
  logbook: ["logbook.query"],
} as const;

/**
 * `os.screen.*` that drive the mouse and keyboard, or press controls
 * through Accessibility (the element list only serves the press):
 * `screen.enabled` only.
 */
const SCREEN_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  "os.screen.click",
  "os.screen.type",
  "os.screen.key",
  "os.screen.elements",
  "os.screen.press",
]);

/**
 * Drop descriptors whose backing tool will not be registered at
 * runtime under the supplied gates. Pure / total / no side effects.
 */
export function filterToolDescriptorsByConfig(
  descriptors: readonly ToolDescriptor[],
  gates: ToolGateConfig,
): readonly ToolDescriptor[] {
  const disabled = new Set<string>();

  if (!gates.browser.enabled) {
    for (const name of GATED_TOOLS.browser) disabled.add(name);
  }
  if (!gates.web.search.enabled) {
    for (const name of GATED_TOOLS.webSearch) disabled.add(name);
  }
  if (!gates.web.search.enabled && gates.research?.documents !== true) {
    for (const name of GATED_TOOLS.research) disabled.add(name);
  }
  if (!gates.vision.enabled || !gates.vision.providerAvailable) {
    for (const name of GATED_TOOLS.vision) disabled.add(name);
  }
  if (gates.audio?.enabled !== true) {
    for (const name of GATED_TOOLS.audio) disabled.add(name);
  }
  if (!gates.memory.profile.enabled) {
    for (const name of GATED_TOOLS.memoryProfile) disabled.add(name);
  }
  if (!gates.memory.notes.enabled) {
    for (const name of GATED_TOOLS.memoryNotes) disabled.add(name);
  }
  if (!gates.memory.lessons.enabled) {
    for (const name of GATED_TOOLS.memoryLessons) disabled.add(name);
  }
  if (!gates.memory.procedures.enabled) {
    for (const name of GATED_TOOLS.memoryProcedures) disabled.add(name);
  }
  if (!gates.tasks.agentToolsEnabled) {
    for (const name of GATED_TOOLS.tasks) disabled.add(name);
  }
  if (gates.sessions?.agentToolsEnabled !== true) {
    for (const name of GATED_TOOLS.sessions) disabled.add(name);
  }
  if (!gates.mcp.enabled) {
    for (const name of GATED_TOOLS.mcp) disabled.add(name);
  }
  if (!gates.github.connected) {
    for (const name of GATED_TOOLS.github) disabled.add(name);
  }
  if (!gates.email.available) {
    for (const name of GATED_TOOLS.email) disabled.add(name);
  }
  if (!gates.fusion.enabled) {
    for (const name of GATED_TOOLS.fusion) disabled.add(name);
  }
  if (gates.subagent?.enabled === false) {
    for (const name of GATED_TOOLS.subagent) disabled.add(name);
  }
  if (!gates.image.available) {
    for (const name of GATED_TOOLS.image) disabled.add(name);
  }
  if (!gates.video.available) {
    for (const name of GATED_TOOLS.video) disabled.add(name);
  }
  if (gates.lsp?.enabled !== true) {
    for (const name of GATED_TOOLS.lsp) disabled.add(name);
  }
  if (gates.logbook?.enabled !== true) {
    for (const name of GATED_TOOLS.logbook) disabled.add(name);
  }
  const screenControl = gates.screen.control !== false;
  const screenPoint = gates.screen.point === true && screenControl;
  for (const name of GATED_TOOLS.screen) {
    const kept =
      name === "os.screen.point"
        ? screenPoint
        : SCREEN_CONTROL_TOOLS.has(name)
          ? gates.screen.enabled && screenControl
          : gates.screen.enabled || screenPoint;
    if (!kept) disabled.add(name);
  }

  if (disabled.size === 0) return descriptors;
  return descriptors.filter((d) => !disabled.has(d.name));
}

/** Exported for tests — keep in sync with `filterToolDescriptorsByConfig`. */
export const GATED_TOOL_NAMES = GATED_TOOLS;
