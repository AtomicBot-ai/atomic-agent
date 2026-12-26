import { contextBridge, ipcRenderer, webUtils } from "electron";

/**
 * The whole surface the renderer gets. No `ipcRenderer`, no `require`,
 * no Node globals — every call is a named method with a fixed channel,
 * and every subscription hands back an unsubscribe.
 */
type Unsubscribe = () => void;

function on(channel: string, cb: (payload: unknown) => void): Unsubscribe {
  const listener = (_event: unknown, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/* Backlog 03 — what the window put on screen at boot, for `--first-run-probe`
   (main.ts firstRunProbe) and only for it: main adds the argument to that
   launch alone, so a normal one runs no frame loop.

   A fresh install showed the chat window for half a second before the
   wizard, then a title card that waited for a click. Both are facts about
   FRAMES, which no read of the DOM taken afterwards can see. So every
   animation frame from the first is classified by what it shows, and each
   change of view is kept with its wall-clock time and frame number. It lives
   here rather than in renderer.js so that it is watching before the page's
   own script has run, and reads only the DOM, never the renderer's state. */
type BootView = { view: "blank" | "chat" | "intro" | "wizard"; at: number; frame: number };
const BOOT_PAINT: { views: BootView[]; frames: number; input: { type: string; at: number } | null; done: boolean } =
  { views: [], frames: 0, input: null, done: false };

function bootView(): BootView["view"] {
  const ob = document.getElementById("onboarding");
  if (ob) return ob.classList.contains("ob-intro-layer") ? "intro" : "wizard";
  const drawn = (id: string) => (document.getElementById(id)?.childElementCount ?? 0) > 0;
  return drawn("content") || drawn("sidebar") ? "chat" : "blank";
}

if (process.argv.includes("--atomic-boot-probe")) {
  const frame = () => {
    BOOT_PAINT.frames += 1;
    const view = bootView();
    const last = BOOT_PAINT.views[BOOT_PAINT.views.length - 1];
    if (!last || last.view !== view) BOOT_PAINT.views.push({ view, at: Date.now(), frame: BOOT_PAINT.frames });
    // Done once the wizard is past its title card, or after 15 s of frames.
    if (view === "wizard" || Date.now() - BOOT_PAINT.views[0]!.at > 15_000) { BOOT_PAINT.done = true; return; }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // The probe presses nothing; an input here would mean the card did not leave by itself.
  for (const type of ["keydown", "mousedown", "wheel", "paste"]) {
    document.addEventListener(type, () => { BOOT_PAINT.input ??= { type, at: Date.now() }; }, true);
  }
}

/* The platform as a class on <body> (`platform-darwin`, `platform-win32`,
   `platform-linux`), so the stylesheet can give the window chrome of each
   its room: macOS insets traffic lights at the left of the toolbar, Windows
   overlays its controls at the right, Linux draws a normal frame. Set before
   the first paint the renderer makes. */
window.addEventListener("DOMContentLoaded", () => {
  document.body.classList.add(`platform-${process.platform}`);
});

/** Main's answer (platform.ts voiceSupported); macOS-only if it cannot say. */
function voiceSupportedNow(): boolean {
  try {
    return ipcRenderer.sendSync("app:voiceSupported") === true;
  } catch {
    return process.platform === "darwin";
  }
}

contextBridge.exposeInMainWorld("atomic", {
  allowInspection:(id:string,folder:string)=>ipcRenderer.invoke("forgeworks:inspection",id,folder),
  editLinked:(id:string,folder:string,name:string,request:unknown)=>ipcRenderer.invoke("forgeworks:editLinked",id,folder,name,request),
  localFlux:(action:string,p:unknown)=>ipcRenderer.invoke("forgeworks:flux",action,p),
  zipBytes:(bytes:ArrayBuffer)=>ipcRenderer.invoke("forgeworks:zipBytes",bytes),
  /** Process supervision. */
  status: () => ipcRenderer.invoke("agent:status"),
  start: () => ipcRenderer.invoke("agent:start"),
  /** ATO-274: `reason` is "setup_finished" when setup closing asks, "telegram" from the Telegram tab (ATO-900); analytics only. */
  restart: (reason?: "setup_finished" | "telegram") => ipcRenderer.invoke("agent:restart", reason),
  // ATO-2769: the give-up card's ways out of a settings file the agent refused (main/config-repair-ipc.ts).
  openConfig: () => ipcRenderer.invoke("agent:openConfig"),
  repairConfig: (field: string) => ipcRenderer.invoke("agent:repairConfig", field),
  onStatus: (cb: (payload: unknown) => void) => on("agent:status", cb),
  onLog: (cb: (payload: unknown) => void) => on("agent:log", cb),
  /** ATO-767: the automatic restarts after an unexpected exit (agent-auto-restart.ts). */
  onAutoRestart: (cb: (payload: unknown) => void) => on("agent:autoRestart", cb),

  /** Read-only resources, each `{ok, data}` or `{ok:false, error}`. */
  capabilities: () => ipcRenderer.invoke("agent:capabilities"),
  config: () => ipcRenderer.invoke("agent:config"),
  // ATO-32: {ok, data: {tiers: {<key>: [{tier, label, model}]}}}; ok:false on a core without the route.
  modelTiers: () => ipcRenderer.invoke("agent:modelTiers"),
  skills: (sessionId?: string | null) => ipcRenderer.invoke("agent:skills", sessionId),
  /** ATO-1250: GET/POST /api/project-trust — {supported:false} against an agent without the route. */
  projectTrust: (sessionId?: string | null) => ipcRenderer.invoke("agent:projectTrust", sessionId),
  projectTrustAnswer: (body: unknown) => ipcRenderer.invoke("agent:projectTrustAnswer", body),
  /** ATO-2441: GET /api/commands and POST /api/commands/render; {supported:false} from the list against an agent without the route. */
  commandList: (sessionId?: string | null) => ipcRenderer.invoke("agent:commandList", sessionId),
  commandRender: (body: { name: string; args?: string; sessionId?: string | null }) => ipcRenderer.invoke("agent:commandRender", body),
  /** ATO-4569 / ATO-4570: POST /api/offers/post-reply and /answer; {supported:false} against an agent without the route. */
  postReplyOffer: (sessionId: string) => ipcRenderer.invoke("agent:postReplyOffer", sessionId),
  postReplyOfferAnswer: (body: { offer: string; answer: string; sessionId?: string; cadence?: string; hour?: number }) => ipcRenderer.invoke("agent:postReplyOfferAnswer", body),
  /** ATO-1461: GET/POST /api/fallback/local-question — {supported:false} against an agent without the route. */
  appendLocalQuestion: () => ipcRenderer.invoke("agent:appendLocalQuestion"),
  appendLocalQuestionAnswer: (answer: "keep" | "off") => ipcRenderer.invoke("agent:appendLocalQuestionAnswer", answer),
  /** ATO-1144: the saved approval rules, and removing one of the global file's. */
  approvalRules: (sessionId?: string | null) => ipcRenderer.invoke("agent:approvalRules", sessionId),
  approvalRuleDelete: (id: string) => ipcRenderer.invoke("agent:approvalRuleDelete", id),
  /** ATO-1087: GET/POST /api/offline-mode — {supported:false} against an agent without the route. */
  offlineMode: () => ipcRenderer.invoke("agent:offlineMode"),
  offlineModeSet: (enabled: boolean) => ipcRenderer.invoke("agent:offlineModeSet", enabled),
  /** ATO-1082: GET/POST /api/privacy-shield — {supported:false} against an agent without the route. */
  privacyShield: () => ipcRenderer.invoke("agent:privacyShield"),
  privacyShieldSet: (enabled: boolean) => ipcRenderer.invoke("agent:privacyShieldSet", enabled),
  /** ATO-2527: POST { localNames } to /api/privacy-shield: hide names with a local model. */
  privacyShieldNamesSet: (enabled: boolean) => ipcRenderer.invoke("agent:privacyShieldNamesSet", enabled),
  /** ATO-445: the agent's webhook routes: list, add (the reply holds the secret once), remove. */
  webhooks: () => ipcRenderer.invoke("agent:webhooks"),
  webhookCreate: (body: unknown) => ipcRenderer.invoke("agent:webhookCreate", body),
  webhookDelete: (name: string) => ipcRenderer.invoke("agent:webhookDelete", name),
  tasks: () => ipcRenderer.invoke("agent:tasks"),
  sessions: () => ipcRenderer.invoke("agent:sessions"),
  models: () => ipcRenderer.invoke("agent:models"),
  session: (id: string) => ipcRenderer.invoke("agent:session", id),
  searchSessions: (q: string) => ipcRenderer.invoke("agent:searchSessions", q),
  // item 6: DELETE /api/sessions/{id} — the sidebar's delete is a real one
  deleteSession: (id: string) => ipcRenderer.invoke("agent:deleteSession", id),
  // ATO-455: PATCH /api/sessions/{id} — rename a chat
  renameSession: (id: string, title: string) => ipcRenderer.invoke("agent:renameSession", id, title),
  // ATO-1150: the chat archive flag, kept by the agent (POST /api/sessions/{id}/archived).
  setSessionArchived: (id: string, archived: boolean) => ipcRenderer.invoke("agent:setSessionArchived", id, archived),
  // ATO-1054: save one chat as Markdown / PDF / Word / HTML (asks where in a save dialog)
  exportSession: (id: string) => ipcRenderer.invoke("agent:exportSession", id),
  // ATO-581: Share chat… — a redacted file, then (asked twice) a secret gist
  shareSession: (id: string) => ipcRenderer.invoke("agent:shareSession", id),
  // ATO-576: a project's next new chat in a git worktree of its own, and the agent's worktrees of that project
  worktreeNewChat: (projectId: string) => ipcRenderer.invoke("worktree:newChat", projectId),
  worktreeList: (projectId: string) => ipcRenderer.invoke("worktree:list", projectId),
  worktreeRemove: (projectId: string, path: string) => ipcRenderer.invoke("worktree:remove", projectId, path),
  /** ATO-4205: with `sessionId`, the mode of that chat only. */
  codingMode: (mode?: string, sessionId?: string) => ipcRenderer.invoke("agent:codingMode", mode, sessionId),

  /** One turn of the agent loop, streamed back over `onChat`. */
  // ATO-42: `projectId` puts a NEW chat (no sessionId yet) in that project from its first turn.
  /** ATO-490: `reasoning` is the chat's level (low | medium | high); absent for Auto. */
  /** ATO-1148: `turnModel` is the chat's project cloud model; absent for the agent's own. */
  /** ATO-2285: `commandModel` is an own slash command's `model:` as the agent resolved it; it wins for this turn. */
  /** ATO-4205: `codingMode` is the mode a fresh chat picked before it had an id. */
  chat: (messages: Array<{ role: string; content: string }>, sessionId?: string, projectId?: string, reasoning?: string,
    turnModel?: { providerId: string; model: string } | null, commandModel?: { providerId: string; model: string } | null, codingMode?: string | null) =>
    ipcRenderer.invoke("agent:chat", {
      messages, sessionId, ...(projectId ? { projectId } : {}), ...(reasoning ? { reasoning } : {}), ...(turnModel ? { turnModel } : {}),
      ...(commandModel ? { commandModel } : {}),
      ...(codingMode ? { codingMode } : {}),
    }),
  /** ATO-1148: each working folder's own cloud model (main/project-model.ts). */
  projectModels: () => ipcRenderer.invoke("app:projectModels"),
  /** ATO-3981: `listedFor` is whose model list the model came from; main refuses it under another provider. */
  setProjectModel: (dir: string, pick: { providerId: string; model: string; listedFor?: string } | null) =>
    ipcRenderer.invoke("app:setProjectModel", { dir, providerId: pick ? pick.providerId : null, model: pick ? pick.model : null, listedFor: pick?.listedFor ?? null }),
  cancel: (turnId: string) => ipcRenderer.invoke("agent:cancel", turnId),
  onChat: (cb: (payload: unknown) => void) => on("agent:chat", cb),

  /** Approvals raised by gated tools. */
  onApproval: (cb: (payload: unknown) => void) => on("agent:approval", cb),
  /* ATO-2755: a card drawn or kept for its chat, told to main for the "needs your OK"
     notification (main/approval-notify-ipc.ts); a click on it opens that chat here. */
  approvalNotify: (payload: unknown) => ipcRenderer.send("approvalNotify:describe", payload),
  approvalNotifyTake: () => ipcRenderer.invoke("approvalNotify:take"),
  approvalNotifyPending: (ids: string[]) => ipcRenderer.send("approvalNotify:pending", ids),
  onApprovalNotifyOpen: (cb: (payload: unknown) => void) => on("approvalNotify:open", cb),
  approve: (approvalId: string, decision: "allow-once" | "allow-in-chat" | "allow-always" | "deny", reason?: string) =>
    ipcRenderer.invoke("agent:approve", { approvalId, decision, reason }),
  /** ATO-1502: answer an ask_user question (POST /api/question/answer). */
  answerQuestion: (req: { approvalId: string; selected?: string[]; other?: string; skip?: boolean }) =>
    ipcRenderer.invoke("agent:answerQuestion", req),
  /** ATO-1492: an MCP server's question to the person, and its answer (never through approve). */
  onMcpElicitation: (cb: (payload: unknown) => void) => on("agent:mcpElicitation", cb),
  onMcpElicitationClosed: (cb: (payload: unknown) => void) => on("agent:mcpElicitationClosed", cb),
  mcpElicitationAnswer: (id: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>) =>
    ipcRenderer.invoke("agent:mcpElicitationAnswer", { id, action, ...(content ? { content } : {}) }),
  /** B01 QA, ATO-198: the turns main streams, for a page that loads while they run. */
  liveTurns: () => ipcRenderer.invoke("agent:liveTurns"),
  /** B01 review: the agent replays the approvals still pending (asked once the page has taken the turns over). */
  replayApprovals: () => ipcRenderer.invoke("agent:replayApprovals"),
  /* ATO-1063: the mini chat page (main/mini-chat-ipc.ts). The page: start
     getting the agent's frames on onChat / onApproval, and "Open in big
     window" for its chat. The main window: "a chat is waiting" and taking it once. */
  miniChatAttach: () => ipcRenderer.invoke("mini:attach"),
  miniChatOpenInMain: (sessionId: string) => ipcRenderer.invoke("mini:openInMain", sessionId),
  miniChatTake: () => ipcRenderer.invoke("mini:take"),
  onMiniChatOpen: (cb: (payload: unknown) => void) => on("mini:openSession", cb),
  /* The page names its chat once the turn says it; the main window keeps an
     approval of that chat for it instead of drawing it in the chat on screen. */
  miniChatSession: (sessionId: string, title: string) => ipcRenderer.send("mini:session", { sessionId, title }),
  miniChatSessions: () => ipcRenderer.invoke("mini:sessions"),
  onMiniChatSession: (cb: (payload: unknown) => void) => on("mini:sessionKnown", cb),
  /* ATO-561: a chat from the sidebar in a window of its own (main/chat-popout-ipc.ts), which loads
     the mini chat page. The main window opens it; that page asks which chat it was opened for. */
  chatPopoutOpen: (sessionId: string) => ipcRenderer.invoke("chatPopout:open", sessionId),
  chatPopoutMine: () => ipcRenderer.invoke("chatPopout:mine"),
  /* ATO-2391: the desktop pet's page (main/pet-ipc.ts), and the main window's half:
     an Allow / Deny from the pet, answered by this window's own card (renderer/pet-relay.js). */
  pet: {
    attach: () => ipcRenderer.invoke("pet:attach"),
    onView: (cb: (payload: unknown) => void) => on("pet:view", cb),
    hover: (inside: boolean) => ipcRenderer.send("pet:hover", inside === true),
    drag: (phase: "start" | "end") => ipcRenderer.send("pet:drag", phase),
    answer: (approvalId: string, decision: "allow" | "deny") => ipcRenderer.invoke("pet:answer", { approvalId, decision }),
    open: () => ipcRenderer.send("pet:open"),
    menu: () => ipcRenderer.send("pet:menu"),
    /* ATO-2513: the bubble takes the keyboard after a click on it, and gives it back. */
    focus: (on: boolean) => ipcRenderer.send("pet:focus", on === true),
    /* ATO-2513: the made pet that shows (main/pet-skins-ipc.ts), and the main window's "Make your own pet". */
    skin: () => ipcRenderer.invoke("pet:skinGet"),
    onSkin: (cb: (payload: unknown) => void) => on("pet:skin", cb),
    skins: () => ipcRenderer.invoke("pet:skins"),
    saveSkin: (name: string, frames: Record<string, string>) => ipcRenderer.invoke("pet:saveSkin", { name, frames }),
    useSkin: (id: string) => ipcRenderer.invoke("pet:useSkin", id),
    deleteSkin: (id: string) => ipcRenderer.invoke("pet:deleteSkin", id),
    onOpenMaker: (cb: () => void) => on("pet:openMaker", () => cb()),
  },
  onPetRelay: (cb: (payload: unknown) => void) => on("pet:relayAnswer", cb),
  petRelayResult: (reqId: string, handled: boolean) => ipcRenderer.send("pet:relayResult", { reqId, handled: handled === true }),
  /* ATO-2741: Settings › General's Desktop pet switch and the palette row (renderer/pet-settings.js);
     the same show / hide as View › Desktop Pet, and every change from either side comes back here. */
  petPrefs: () => ipcRenderer.invoke("pet:prefsGet"),
  petSetEnabled: (on: boolean) => ipcRenderer.invoke("pet:setEnabled", on === true),
  onPetPrefs: (cb: (payload: unknown) => void) => on("pet:prefsChanged", cb),

  /** Setup wizard: real config writes and the real model catalogue. */
  configGet: () => ipcRenderer.invoke("cli:configGet"),
  /** `via` (settings | slash) only matters for analytics.enabled: it is what `analytics_disabled` says. */
  configSet: (key: string, value: string, via?: string) =>
    ipcRenderer.invoke("cli:configSet", via === undefined ? { key, value } : { key, value, via }),
  modelsList: () => ipcRenderer.invoke("cli:modelsList"),
  chatModelsList: () => ipcRenderer.invoke("cli:chatModelsList"),
  modelsUse: (id: string) => ipcRenderer.invoke("cli:modelsUse", id),
  /** `opts.trigger` (onboarding | settings | selector) only labels the download for analytics. */
  modelsPull: (id: string, opts?: { trigger?: string; mmproj?: boolean }) =>
    opts === undefined ? ipcRenderer.invoke("cli:modelsPull", id) : ipcRenderer.invoke("cli:modelsPull", id, opts),
  /** ATO-1745: the engine card's "Download model again": a damaged file is deleted first, then the usual pull. */
  modelsRedownload: (id: string) => ipcRenderer.invoke("cli:modelsRedownload", id),
  cancelPull: () => ipcRenderer.invoke("cli:cancelPull"),
  onPull: (cb: (payload: unknown) => void) => on("cli:pull", cb),
  /** ATO-1503: pause keeps the partial file, resume continues from it (renderer/dl-pause.js). */
  pausePull: (id?: string) => ipcRenderer.invoke("cli:pausePull", id),
  resumePull: (id?: string) => ipcRenderer.invoke("cli:resumePull", id),
  pullPauseState: () => ipcRenderer.invoke("cli:pullPauseState"),
  onPullPaused: (cb: (payload: unknown) => void) => on("cli:pullPaused", cb),
  modelsSearch: (query: string, provider?: string, limit?: number) =>
    ipcRenderer.invoke("cli:modelsSearch", { query, provider, limit }),
  upsertProvider: (entry: Record<string, unknown>) => ipcRenderer.invoke("cli:upsertProvider", entry),
  setProviderModel: (id: string, model: string) =>
    ipcRenderer.invoke("cli:setProviderModel", { id, model }),
  providerModels: (id: string, kind: string, live?: boolean) => ipcRenderer.invoke("cli:providerModels", { id, kind, live: live === true }),
  // r6 cloud item 2: a real one-token completion, the only check that can fail.
  verifyProviderKey: (entry: Record<string, unknown>, model: string) =>
    ipcRenderer.invoke("cli:verifyProviderKey", { entry, model }),
  // ATO-161: an empty key field — a saved key or a variable behind it? Yes or no.
  providerKeyPresent: (entry: { id?: string; kind: string; apiKeyEnvVar?: string; baseUrl?: string }) =>
    ipcRenderer.invoke("cli:providerKeyPresent", entry),
  // ATO-756: {ok, status: {cli, installed, binPath, signedIn, apiKeyLogin?}} — never a token.
  subscriptionStatus: (cli: "claude" | "codex") => ipcRenderer.invoke("cli:subscriptionStatus", cli),
  // ATO-845: open the system terminal with `claude` / `codex login` running. {ok, terminal?, reason?}
  subscriptionLogin: (cli: "claude" | "codex") => ipcRenderer.invoke("cli:subscriptionLogin", cli),
  // ATO-1684: ask the CLI itself whether it is signed in. {ok, check: {cli, state, via, fix, apiKeyLogin?, checkedAt}}
  subscriptionLiveCheck: (cli: "claude" | "codex", force?: boolean) => ipcRenderer.invoke("cli:subscriptionLiveCheck", { cli, force: force === true }),
  // ATO-1741: ChatGPT sign-in through the bundled agent. {ok, state, reason?, providerId?}; never a link or token.
  chatgptOauthStart: () => ipcRenderer.invoke("chatgptOauth:start"),
  chatgptOauthCancel: () => ipcRenderer.invoke("chatgptOauth:cancel"),
  chatgptOauthStatus: () => ipcRenderer.invoke("chatgptOauth:status"),
  // ATO-2511: `atag logout chatgpt`. {ok, state: "signed_out" | "failed", hadSignIn?, reason?, detail?}
  chatgptOauthSignOut: () => ipcRenderer.invoke("chatgptOauth:signOut"),
  removeProvider: (id: string) => ipcRenderer.invoke("cli:removeProvider", id),
  modelsStart: () => ipcRenderer.invoke("cli:modelsStart"),
  traceUsage: (stateDir: string, sessionId: string) =>
    ipcRenderer.invoke("cli:traceUsage", { stateDir, sessionId }),
  // item 4: per-call tool durations from the trace
  traceTools: (stateDir: string, sessionId: string) =>
    ipcRenderer.invoke("cli:traceTools", { stateDir, sessionId }),
  // ATO-639: the trace as turns → steps → model and tool calls, for Diagnostics' Timeline
  traceTree: (stateDir: string, sessionId: string) =>
    ipcRenderer.invoke("cli:traceTree", { stateDir, sessionId }),
  hostRam: () => ipcRenderer.invoke("app:hostRam"),
  // ATO-1186: memory the app itself uses, {bytes} | null (composer status line).
  appMemory: () => ipcRenderer.invoke("app:memory"),
  modelSpotlightIds: () => ipcRenderer.invoke("app:modelSpotlightIds"),
  keyEnv: () => ipcRenderer.invoke("app:keyEnv"),
  // ATO-507: free space on the models disk, {freeBytes, totalBytes, path} | null
  diskSpace: () => ipcRenderer.invoke("app:diskSpace"),
  // ATO-2819: the low disk level the window may have missed while loading
  // ({freeBytes, level, path} | null), then every change of it.
  diskLow: () => ipcRenderer.invoke("app:diskLow"),
  onDiskLow: (cb: (payload: unknown) => void) => on("disk:low", cb),
  // ATO-577 / ATO-579: Settings › Diagnostics' Doctor and Data rows.
  doctorRun: (fix: boolean) => ipcRenderer.invoke("doctor:run", fix === true),
  // ATO-41: every config.json key with value, default and description (`atag config list --json`).
  settingsReference: () => ipcRenderer.invoke("settings:reference"),
  dataBackup: () => ipcRenderer.invoke("data:backup"),
  dataRestore: () => ipcRenderer.invoke("data:restore"),
  dataMove: () => ipcRenderer.invoke("data:move"),
  dataReset: () => ipcRenderer.invoke("data:reset"),

  /** Shell affordances. */
  // ATO-731: the chat on screen moves to the folder picked (sessionId), without restarting the agent.
  chooseWorkspace: (sessionId?: string | null) => ipcRenderer.invoke("app:chooseWorkspace", sessionId ?? null),
  openPath: (path: string) => ipcRenderer.invoke("app:openPath", path),
  // ATO-2529: <stateDir>/guard.md, its state and Create / Open (main/guard-rules-ipc.ts).
  guardRules: () => ipcRenderer.invoke("app:guardRules"),
  guardRulesOpen: () => ipcRenderer.invoke("app:guardRulesOpen"),
  // ATO-1424 (macOS): a new Terminal window in `cwd` (home if missing) with `command` typed, not run.
  // → {ok:true, cwd, usedHome} | {ok:false, error:"unsupported"|"invalid-request"|"empty-command"|
  //   "command-too-long"|"control-characters"|"open-failed", message}
  terminalOpenWithCommand: (req: { command: string; cwd?: string | null; shell?: "powershell" }) => ipcRenderer.invoke("terminal:openWithCommand", req),
  // Chat review Д23: `fromReply` for a chip from a reply's text, which main checks again.
  fileMenu: (path: string, fromReply?: boolean) => ipcRenderer.invoke("app:fileMenu", path, fromReply === true),
  // item 5: existence check for the files a turn wrote (fs.stat only)
  statPaths: (paths: string[]) => ipcRenderer.invoke("app:statPaths", paths),
  // Chat review Д23: which paths a reply names are files in the home folder, and opening one
  replyPaths: (paths: string[]) => ipcRenderer.invoke("app:replyPaths", paths),
  openReplyPath: (path: string) => ipcRenderer.invoke("app:openReplyPath", path),
  // ATO-1053: the preview panel reads a file through main (file-preview.ts), never the disk itself.
  filePreview: (path: string) => ipcRenderer.invoke("app:filePreview", path),
  filePreviewAction: (path: string, action: "open" | "reveal") => ipcRenderer.invoke("app:filePreviewAction", path, action),
  // ATO-2347: the panel's editor saves through main (file-save.ts). `stamp` is the size and time the panel read;
  // → {ok:true, path, size, mtimeMs} | {ok:false, reason:"changed", size, mtimeMs} | {ok:false, reason}.
  filePreviewSave: (path: string, text: string, stamp: { size: number; mtimeMs: number }, force?: boolean) =>
    ipcRenderer.invoke("app:filePreviewSave", path, text, stamp, force === true),
  // ATO-2410: a deck's slides as pictures; {ok:true, kind:'pdf', base64} | {ok:true, kind:'html', html, width} | {ok:false, reason}.
  filePreviewSlides: (path: string, retry?: boolean) => ipcRenderer.invoke("app:filePreviewSlides", path, retry === true),
  // ATO-2445: where a reply's `path:line` chip points; {ok:true, path} | {ok:false, reason:'missing'|'remote'|'bad-path'}.
  resolveLinePath: (sessionId: string | null, path: string) => ipcRenderer.invoke("app:resolveLinePath", { sessionId, path }),
  // ATO-2445: the editors found ([{id, name}]) and opening a previewed file in one at a line; {ok:true} | {ok:false, reason}.
  editors: () => ipcRenderer.invoke("app:editors"),
  openInEditor: (path: string, id: string, line?: number, col?: number) => ipcRenderer.invoke("app:openInEditor", path, id, line, col),
  // ATO-2445: one folder of the chat's project tree; {ok:true, root, name, rel, entries:[{name, rel, dir, mark?, changed?}], cut, git} | {ok:false, reason}.
  filesTree: (sessionId: string | null, rel: string) => ipcRenderer.invoke("files:tree", { sessionId, rel }),
  // ATO-1136: an HTML artifact kept in main and served sandboxed; answers {ok:true, url:'atomic-art://…/'} | {ok:false, reason}.
  artifactPut: (html: string) => ipcRenderer.invoke("app:artifactPut", html),
  artifactDrop: (url: string) => ipcRenderer.invoke("app:artifactDrop", url),
  // ATO-2457: a card's box on screen saved as a PNG; {ok:true, path} | {ok:false, reason:'canceled'|'bad-rect'|'failed'}.
  artifactPng: (rect: { x: number; y: number; width: number; height: number }, title: string) =>
    ipcRenderer.invoke("app:artifactPng", rect, title),
  // Studio's "From chat" clip: Show in Finder / Save As… for a reply's file in the home folder.
  // {ok:true[, path]} | {ok:false, reason:'missing'|'outside'|'not-a-file'|'canceled'|'failed'}
  replyReveal: (path: string) => ipcRenderer.invoke("app:replyReveal", path),
  replySaveAs: (path: string) => ipcRenderer.invoke("app:replySaveAs", path),
  // ATO-408: a picture file as a data: URL (CSP allows only data: images), and the
  // image viewer's Save As… / Reveal. Shared with ATO-404–406 (the person's attachments):
  // {ok:true, dataUrl} | {ok:false, reason:'missing'|'too-large'|'outside'}
  imageDataUrl: (path: string) => ipcRenderer.invoke("app:imageDataUrl", path),
  imageSaveAs: (path: string) => ipcRenderer.invoke("app:imageSaveAs", path),
  imageReveal: (path: string) => ipcRenderer.invoke("app:imageReveal", path),
  /** Studio (Images + Video), main/studio-ipc.ts. Every call answers
   *  {ok:true, data} | {ok:false, error:{code, message, details?}};
   *  shapes in renderer/studio/CONTRACT.md. */
  studio: {
    catalog: (kind: "image" | "video") => ipcRenderer.invoke("studio:catalog", kind),
    generateImage: (req: unknown) => ipcRenderer.invoke("studio:generateImage", req),
    generateVideo: (req: unknown) => ipcRenderer.invoke("studio:generateVideo", req),
    estimateVideo: (req: unknown) => ipcRenderer.invoke("studio:estimateVideo", req),
    job: (kind: "image" | "video", id: string) => ipcRenderer.invoke("studio:job", kind, id),
    activeJobs: () => ipcRenderer.invoke("studio:activeJobs"),
    cancel: (kind: "image" | "video", id: string) => ipcRenderer.invoke("studio:cancel", kind, id),
    gallery: (kind: "image" | "video", opts?: { offset?: number; limit?: number; includeArchived?: boolean }) =>
      ipcRenderer.invoke("studio:gallery", kind, opts ?? {}),
    galleryDelete: (kind: "image" | "video", ids: string[]) => ipcRenderer.invoke("studio:galleryDelete", kind, ids),
    pin: (kind: "image" | "video", id: string, on: boolean) => ipcRenderer.invoke("studio:pin", kind, id, on === true),
    setPoster: (id: string, bytes: Uint8Array) => ipcRenderer.invoke("studio:setPoster", id, bytes),
    outputDir: (kind: "image" | "video") => ipcRenderer.invoke("studio:outputDir", kind),
    chooseOutputDir: (kind: "image" | "video") => ipcRenderer.invoke("studio:chooseOutputDir", kind),
    setOutputDir: (kind: "image" | "video", path: string | null) => ipcRenderer.invoke("studio:setOutputDir", kind, path),
    price: (modelId: string, params: unknown) => ipcRenderer.invoke("studio:price", modelId, params),
    pickImages: (multiple?: boolean) => ipcRenderer.invoke("studio:pickImages", multiple === true),
    preview: (path: string) => ipcRenderer.invoke("studio:preview", path),
    revealInFinder: (path: string) => ipcRenderer.invoke("studio:reveal", path),
    saveAs: (path: string) => ipcRenderer.invoke("studio:saveAs", path),
    /** Every change of a generation this window started (progress, done, failed, stopped). */
    onJob: (cb: (job: unknown) => void) => on("studio:job", cb),
    /* Local models: ids are `<family>:<quant>` from catalog(kind).local.models[].local.quants[].id. */
    localDownload: (id: string, opts?: { workflow?: string }) => ipcRenderer.invoke("studio:localDownload", id, opts ?? {}),
    localCancel: (id: string) => ipcRenderer.invoke("studio:localCancel", id),
    localDelete: (id: string) => ipcRenderer.invoke("studio:localDelete", id),
    localLoad: (id: string, opts?: { workflow?: string }) => ipcRenderer.invoke("studio:localLoad", id, opts ?? {}),
    localEngine: () => ipcRenderer.invoke("studio:localEngine"),
    localPrepare: () => ipcRenderer.invoke("studio:localPrepare"),
    localState: () => ipcRenderer.invoke("studio:localState"),
    /** Download progress, the image engine install, model loads: one LocalEvent per change. */
    onLocal: (cb: (event: unknown) => void) => on("studio:local", cb),
    /* The local chat model and local generations on one memory (main/studio-gpu-share.ts):
       whether chat is paused for Studio, the generation running, how many are queued, chat turns held. */
    gpuShare: () => ipcRenderer.invoke("studio:gpuShare"),
    /* ATO-809: Improve prompt (main/studio-improve-prompt.ts): whether a chat model can rewrite, and one rewrite. */
    improveReady: () => ipcRenderer.invoke("studio:improveReady"),
    improvePrompt: (kind: "image" | "video", prompt: string) => ipcRenderer.invoke("studio:improvePrompt", kind, prompt),
    onGpuShare: (cb: (state: unknown) => void) => on("studio:gpuShare", cb),
  },
  /** ATO-404/405: composer attachments (main/attachments-ipc.ts). */
  attachPick: (kind: "images" | "files") => ipcRenderer.invoke("attachments:pick", kind),
  attachReadPicked: (path: string) => ipcRenderer.invoke("attachments:readPicked", path),
  recheckZip:(sid:string,path:string)=>ipcRenderer.invoke("forgeworks:recheck",sid,path),
  delivery:(turn:string,index?:number)=>ipcRenderer.invoke("forgeworks:delivery",turn,index),
  developAttachment:(id:string,folder:string,path:string)=>ipcRenderer.invoke("attachments:develop",id,folder,path),
  attachDropZip: (file:File) => {
    const path=webUtils.getPathForFile(file);
    if(!path) throw Error("Use the file picker for this ZIP.");
    return ipcRenderer.invoke("attachments:dropZip",path);
  },
  attachSave: (source: { path?: string; bytes?: Uint8Array; name?: string }) => ipcRenderer.invoke("attachments:save", source),
  attachDiscard: (path: string) => ipcRenderer.invoke("attachments:discard", path),
  attachCheck: (path: string) => ipcRenderer.invoke("attachments:check", path),
  attachOpen: (path: string) => ipcRenderer.invoke("attachments:open", path),
  /** ATO-1594: the composer's @ file palette (main/file-mentions-ipc.ts). The folder is the chat's,
   *  chosen in main. Answers {ok:true, paths:string[]} (best 50; [] for a remote agent) | {ok:false, error}. */
  mentionsSearch: (sessionId: string | null, query: string) =>
    ipcRenderer.invoke("mentions:search", { sessionId, query }),
  /** ATO-532: other apps' windows for the composer's window picker, and one of them captured (main/window-snapshot-ipc.ts). */
  snapshotWindows: () => ipcRenderer.invoke("snapshot:windows"),
  snapshotCapture: (id: string) => ipcRenderer.invoke("snapshot:capture", id),
  /** W2: the picker's permission card opens macOS's Screen Recording pane (the address is fixed in main). */
  snapshotOpenSettings: () => ipcRenderer.invoke("snapshot:openSettings"),
  /** ATO-1067: model servers on the local network, and a check of one address (main/lan-discovery-ipc.ts). View-only. */
  lanFind: () => ipcRenderer.invoke("lan:find"),
  lanCheck: (url: string) => ipcRenderer.invoke("lan:check", url),
  // ATO-2483: Settings › Models › "Share this model" (main/model-share-ipc.ts).
  modelShare: () => ipcRenderer.invoke("modelShare:get"),
  modelShareSet: (mode: string, rotate?: boolean) => ipcRenderer.invoke("modelShare:set", { mode, rotate: rotate === true }),
  /** ATO-1152: `/btw`, a side question the agent answers without saving it (main/side-question-ipc.ts). */
  askSideQuestion: (question: string, sessionId?: string) =>
    ipcRenderer.invoke("agent:btw", { question, ...(sessionId ? { sessionId } : {}) }),
  /** ATO-2432: `/council`, the model council (main/council-ipc.ts); frames arrive on onCouncilFrame. */
  council: (request: unknown) => ipcRenderer.invoke("agent:council", request),
  councilStop: (id: string) => ipcRenderer.invoke("agent:council-stop", { id }),
  onCouncilFrame: (cb: (frame: unknown) => void): Unsubscribe => on("agent:council-frame", cb),
  /** ATO-586: a new incognito chat's id, and closing one (deleted on the agent); main/incognito-chats-ipc.ts. */
  incognitoOpen: () => ipcRenderer.invoke("incognito:open"),
  incognitoClose: (id: string) => ipcRenderer.invoke("incognito:close", { id }),
  /** ATO-2332: the chat Trash: list (purges past 30 days), put, restore, delete forever, empty (main/chat-trash-ipc.ts). */
  chatTrashList: () => ipcRenderer.invoke("chatTrash:list"),
  // ATO-2747: `place` is where the chat sat (pinned, archived, its chat folder), for Restore.
  chatTrashPut: (id: string, title: string, place?: { pinned?: boolean; archived?: boolean; folder?: string }) =>
    ipcRenderer.invoke("chatTrash:put", { ...(place || {}), id, title }),
  chatTrashRestore: (id: string) => ipcRenderer.invoke("chatTrash:restore", { id }),
  chatTrashForget: (id: string) => ipcRenderer.invoke("chatTrash:forget", { id }),
  chatTrashEmpty: () => ipcRenderer.invoke("chatTrash:empty"),
  /** ATO-1040: the chat's goal, and set / pause / resume / clear (main/session-goal-ipc.ts). */
  goalGet: (sessionId: string) => ipcRenderer.invoke("goal:get", { sessionId }),
  goalAction: (sessionId: string, body: { action: string; criteria?: string[]; maxRounds?: number }) =>
    ipcRenderer.invoke("goal:action", { sessionId, body }),
  /** A dropped File's path on disk ("" for one that has none); the sandboxed window cannot read it itself. */
  pathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  micStatus: () => ipcRenderer.invoke("app:micStatus"),
  micRequest: () => ipcRenderer.invoke("app:micRequest"),
  resetMicPermission: () => ipcRenderer.invoke("app:resetMicPermission"),
  openMicSettings: () => ipcRenderer.invoke("app:openMicSettings"),
  openExternal: (url: string) => ipcRenderer.invoke("app:openExternal", url),
  /** 13: the page's ground colour (#rrggbb), for the window's own background. */
  windowGround: (color: string) => ipcRenderer.invoke("app:windowGround", color),
  // item 6: the sidebar's own pin/read state (Electron userData/prefs.json). ATO-165: the
  // chat row's menu is drawn in the window now (renderer chatMenuHTML), so no native menu here.
  prefsGet: () => ipcRenderer.invoke("app:prefsGet"),
  // ATO-1127: the agent on another computer.
  remoteGet: () => ipcRenderer.invoke("app:remoteGet"),
  remoteSet: (remote: { url: string; token: string }) => ipcRenderer.invoke("app:remoteSet", remote),
  remoteClear: () => ipcRenderer.invoke("app:remoteClear"),
  // ATO-1030: hardware acceleration, as this run has it and as the next launch will.
  gpuGet: () => ipcRenderer.invoke("app:gpuGet"),
  gpuSet: (on: boolean) => ipcRenderer.invoke("app:gpuSet", on),
  prefsSet: (prefs: { pinned: string[]; seen: Record<string, number>; archived?: string[] }) =>
    ipcRenderer.invoke("app:prefsSet", prefs),
  // ATO-1034: chat folders (~/.atomic-agent/chat-folders.json, main/chat-folders.ts).
  foldersGet: () => ipcRenderer.invoke("app:foldersGet"),
  foldersSet: (value: unknown) => ipcRenderer.invoke("app:foldersSet", value),
  // ATO-42: projects (~/.atomic-agent/projects.json, main/projects-store.ts).
  projectsList: () => ipcRenderer.invoke("projects:list"),
  pickProjectSources: (id: string, folder: string, kind: "link" | "zip") =>
    ipcRenderer.invoke("forgeworks:pickSources", id, folder, kind),
  projectSources: (id: string, folder: string, data?: unknown) =>
    ipcRenderer.invoke("forgeworks:sources", id, folder, data),
  projectsSave: (project: { id?: string; name?: string; folder?: string; instructions?: string }) =>
    ipcRenderer.invoke("projects:save", project),
  projectsDelete: (id: string) => ipcRenderer.invoke("projects:delete", id),
  projectsAssign: (payload: { sessionId: string; projectId: string | null }) =>
    ipcRenderer.invoke("projects:assign", payload),
  // ATO-1012: {ok, file: {path, name, exists, head, also}} for the Edit project sheet.
  projectsInstructionsFile: (id: string) => ipcRenderer.invoke("projects:instructionsFile", id),
  onProjectsChanged: (cb: () => void) => on("projects:changed", () => cb()),
  // ATO-1173: worker chats, each in its own copy of the project folder (main/project-workers-ipc.ts).
  projectsStartWorkers: (payload: { coordinatorSid: string; projectId: string; tasks: string[] }) =>
    ipcRenderer.invoke("projects:startWorkers", payload),
  reviewWorker: (group: string, sid: string) => ipcRenderer.invoke("projects:reviewWorker", group, sid),
  resumeWorker: (group: string, sid: string) => ipcRenderer.invoke("projects:resumeWorker", group, sid),
  projectsWorkers: () => ipcRenderer.invoke("projects:workers"),
  onWorkersStarted: (cb: (payload: unknown) => void) => on("projects:workersStarted", cb),
  onWorkersChanged: (cb: (payload: unknown) => void) => on("projects:workersChanged", cb),
  // ATO-1072: saved recipes (userData/recipes.json, main/recipes-store.ts).
  recipesList: () => ipcRenderer.invoke("recipes:list"),
  recipesSave: (recipe: { id?: string; title: string; description?: string; prompt: string; params: Array<{ key: string; default?: string }> }) =>
    ipcRenderer.invoke("recipes:save", recipe),
  recipesDelete: (id: string) => ipcRenderer.invoke("recipes:delete", id),
  onMenu: (cb: (command: unknown) => void) => on("app:menu", cb),
  /** ATO-2754: `{on}` while a quit waits for the agent's answer about running work (main/quit-checking.ts). */
  onQuitChecking: (cb: (payload: unknown) => void) => on("app:quitChecking", cb),
  /* ATO-523: the global hotkey's one-line box (main/quick-entry-window.ts).
     The box's page: what it opened with, the draft kept while it is away,
     Esc, Enter. The main window: "a text is waiting" and taking it once.
     Settings › General: the switch and the combo. */
  quickEntryOpened: () => ipcRenderer.invoke("app:quickEntryOpened"),
  quickEntryDraft: (text: string) => ipcRenderer.send("app:quickEntryDraft", text),
  quickEntryHide: () => ipcRenderer.send("app:quickEntryHide"),
  quickEntryReplace: (text: string) => ipcRenderer.invoke("app:quickEntryReplace", text),
  quickEntryOpenSettings: () => ipcRenderer.invoke("app:quickEntryOpenSettings"),   // ATO-2736
  quickEntryOpenAccessibility: () => ipcRenderer.invoke("app:quickEntryOpenAccessibility"),
  quickEntryTrust: () => ipcRenderer.invoke("app:quickEntryTrust"),
  quickEntryPaste: () => ipcRenderer.invoke("app:quickEntryPaste"),
  quickEntryCopy: (text: string) => ipcRenderer.invoke("app:quickEntryCopy", text),   // ATO-2750
  // ATO-2738: what was selected and what the answer will put there, before Replace.
  quickEntryReplacePreview: (text: string) => ipcRenderer.invoke("app:quickEntryReplacePreview", text),
  quickEntrySubmit: (text: string) => ipcRenderer.invoke("app:quickEntrySubmit", text),
  // ATO-2478: the mini chat's ⌘↩ (Ctrl+Enter): a new chat in the background in the main window.
  quickEntryBackground: (text: string) => ipcRenderer.invoke("app:quickEntryBackground", text),
  onQuickEntry: (cb: (payload: unknown) => void) => on("app:quickEntry", cb),
  quickEntryTake: () => ipcRenderer.invoke("app:quickEntryTake"),
  quickEntryGet: () => ipcRenderer.invoke("app:quickEntryGet"),
  quickEntrySet: (patch: { enabled?: boolean; accelerator?: string }) => ipcRenderer.invoke("app:quickEntrySet", patch),
  quickEntryPause: (paused: boolean) => ipcRenderer.invoke("app:quickEntryPause", paused),
  // ATO-985: Settings › General's "Use selected text" switch, and the mini chat's last Translate language (main/selected-text-ipc.ts).
  selectedTextGet: () => ipcRenderer.invoke("app:selectedTextGet"),
  selectedTextSet: (patch: { use?: boolean; translateTo?: string }) => ipcRenderer.invoke("app:selectedTextSet", patch),
  /* ATO-1064: dictation into any app (main/dictate-anywhere-window.ts).
     The pill's page: what it opened with, the microphone's audio, Done,
     Esc, a microphone that would not open. Settings › General: the switch,
     hold key or combo, and the Accessibility pane the hold key needs. */
  dictateOpened: () => ipcRenderer.invoke("app:dictateOpened"),
  dictateAudio: (chunk: Uint8Array) => ipcRenderer.send("dictate:audio", chunk),
  dictateStop: () => ipcRenderer.send("app:dictateStop"),
  dictateCancel: () => ipcRenderer.send("app:dictateCancel"),
  dictateMicFailed: (why: { denied: boolean; detail?: string }) => ipcRenderer.send("app:dictateMicFailed", why),
  dictateFix: () => ipcRenderer.invoke("app:dictateFix"),   // ATO-2750: the failure pill's button
  onDictate: (cb: (payload: unknown) => void) => on("app:dictate", cb),
  dictateGet: () => ipcRenderer.invoke("app:dictateGet"),
  dictateSet: (patch: { enabled?: boolean; mode?: "hold" | "toggle"; accelerator?: string }) => ipcRenderer.invoke("app:dictateSet", patch),
  dictatePause: (paused: boolean) => ipcRenderer.invoke("app:dictatePause", paused),
  dictateOpenPrivacy: () => ipcRenderer.invoke("app:dictateOpenPrivacy"),
  // ATO-1042: the starter model main fetches on a first launch (downloading, ready, failed).
  onStarterModel: (cb: (ev: unknown) => void) => on("app:starterModel", cb),
  starterGet: () => ipcRenderer.invoke("app:starterGet"),
  // ATO-1044: the best model for this computer, downloading behind the starter, then the ask.
  onUpgradeModel: (cb: (ev: unknown) => void) => on("app:upgradeModel", cb),
  upgradeGet: () => ipcRenderer.invoke("app:upgradeGet"),
  upgradeSwitch: () => ipcRenderer.invoke("app:upgradeSwitch"),
  upgradeLater: () => ipcRenderer.invoke("app:upgradeLater"),
  upgradeDownload: () => ipcRenderer.invoke("app:upgradeDownload"),   // ATO-1475: the ask's Download click
  upgradeNotNow: () => ipcRenderer.invoke("app:upgradeNotNow"),       // ATO-1475: Not now, kept across launches

  /** Item 7 (settings surface): tasks, health, schedule preview. */
  task: (id: string) => ipcRenderer.invoke("agent:task", id),
  cancelTask: (id: string) => ipcRenderer.invoke("agent:cancelTask", id),
  runTask: (id: string) => ipcRenderer.invoke("agent:runTask", id),
  /** ATO-590: pause / resume a waiting task and its past runs (main/task-controls-ipc.ts). */
  pauseTask: (id: string) => ipcRenderer.invoke("agent:pauseTask", id),
  resumeTask: (id: string) => ipcRenderer.invoke("agent:resumeTask", id),
  taskRuns: (id: string) => ipcRenderer.invoke("agent:taskRuns", id),
  /** ATO-2257: the task board, cards in lanes, and a card's lane / note / assignee (main/workboard-ipc.ts). */
  taskBoard: () => ipcRenderer.invoke("agent:taskBoard"),
  moveTaskCard: (id: string, patch: unknown) => ipcRenderer.invoke("agent:moveTaskCard", id, patch),
  /** ATO-2498: a card's comment thread and the profile picker (main/workboard-ipc.ts). */
  boardComments: (id: string) => ipcRenderer.invoke("agent:boardComments", id),
  addBoardComment: (id: string, text: string) => ipcRenderer.invoke("agent:addBoardComment", id, text),
  boardProfiles: (taskId?: string) => ipcRenderer.invoke("agent:boardProfiles", taskId),
  /** ATO-458: suggested tasks for the empty chat screen (main/ideas-ipc.ts). */
  ideasRefresh: () => ipcRenderer.invoke("agent:ideasRefresh"),
  ideaAccept: (id: string) => ipcRenderer.invoke("agent:ideaAccept", id),
  ideaDismiss: (id: string) => ipcRenderer.invoke("agent:ideaDismiss", id),
  /** ATO-4566: starter cards from the working folder's names (main/starter-suggestions-ipc.ts). */
  starterSuggestions: (dir: string) => ipcRenderer.invoke("agent:starterSuggestions", dir),
  health: () => ipcRenderer.invoke("agent:health"),
  /** ATO-134: whether the agent runs a turn this window does not stream (a scheduled task, Telegram), for a switch to wait on. */
  agentBusyAnywhere: () => ipcRenderer.invoke("agent:busyAnywhere"),
  /** Agent 0.6.6 live routes (main/agent-live.ts): a deep-merge config patch and per-server MCP control. */
  configPatch: (patch: Record<string, unknown>) => ipcRenderer.invoke("agent:configPatch", patch),
  mcpServer: (name: string, op: "restart" | "enable" | "disable") => ipcRenderer.invoke("agent:mcpServer", { name, op }),
  /** MCP browser sign-in: main opens the sign-in page in the browser; the window polls the status. */
  mcpAuthStart: (name: string) => ipcRenderer.invoke("mcp:authStart", name),
  mcpAuthStatus: (name: string) => ipcRenderer.invoke("mcp:authStatus", name),
  mcpAuthSignOut: (name: string) => ipcRenderer.invoke("mcp:authSignOut", name),
  /** ATO-859: Telegram pairing on the running agent; a start's answer carries the one-time code for the screen only. */
  telegramPairing: (op: "start" | "status" | "cancel", replaceOwner?: boolean) =>
    ipcRenderer.invoke("agent:telegramPairing", { op, replaceOwner: replaceOwner === true }),
  // ATO-758: the live channel's state and another poller of the same bot.
  telegramChannel: () => ipcRenderer.invoke("agent:telegramChannel"),
  /** ATO-426 (main/telegram-token-check.ts): one getMe before a token is saved; the answer never carries the token. */
  telegramCheckToken: (value: string) => ipcRenderer.invoke("telegram:checkToken", { value }),
  // ATO-516: the Discord bot's live state (GET /api/discord/channel).
  discordChannel: () => ipcRenderer.invoke("agent:discordChannel"),
  /** ATO-2464 (main/linear-key-check.ts): one `viewer` query before a Linear key is saved; the answer never carries the key. */
  linearCheckKey: (value: string) => ipcRenderer.invoke("linear:checkKey", { value }),
  /** ATO-1094: the next-step suggestion stored after a chat's last turn (`{supported, text}`). */
  nextStep: (sessionId: string) => ipcRenderer.invoke("agent:nextStep", sessionId),
  taskCreate: (input: { message: string; kind: string; expression: string; tz?: string }) =>
    ipcRenderer.invoke("cli:taskCreate", input),
  taskPreview: (form: Record<string, string>, now?: number) =>
    ipcRenderer.invoke("app:taskPreview", { form, now }),
  /** ATO-1113: "Run overnight": pick its folder (the chat's own does not change), then start the task. */
  /** ATO-2500: the model picker's favourites, in the file the terminal uses (main/model-favorites-ipc.ts). */
  modelFavLoad: (legacy?: string[]) => ipcRenderer.invoke("modelFav:load", legacy),
  modelFavSet: (key: string, on: boolean) => ipcRenderer.invoke("modelFav:set", key, on),
  /** ATO-1467: the interview invite (main/interview-invite-ipc.ts). */
  interviewCheck: (input: { busy: boolean; onboarding: boolean; error: boolean }) => ipcRenderer.invoke("interview:check", input),
  interviewShown: (input: { busy: boolean; onboarding: boolean; error: boolean }) => ipcRenderer.invoke("interview:shown", input),
  interviewOpen: (via: "menu" | "card" | "slash") => ipcRenderer.invoke("interview:open", via),
  interviewDismiss: (reason: "later" | "never") => ipcRenderer.invoke("interview:dismiss", reason),
  overnightPickFolder: (current?: string, purpose?: "project") => ipcRenderer.invoke("overnight:pickFolder", current, purpose),
  overnightStart: (input: { message: string; folder: string; maxCostUsd: number | null; hours: number; notifyTelegram: boolean }) =>
    ipcRenderer.invoke("overnight:start", input),
  /** ATO-1624: My files (main/my-files-ipc.ts). Each answers `{ok, ...}` or `{ok:false, reason, error}`. */
  filesPickFolder: () => ipcRenderer.invoke("files:pickFolder"),
  filesAddFolder: (path: string) => ipcRenderer.invoke("files:addFolder", path),
  filesRemoveFolder: (path: string) => ipcRenderer.invoke("files:removeFolder", path),
  filesListFolders: () => ipcRenderer.invoke("files:listFolders"),
  filesStatus: () => ipcRenderer.invoke("files:status"),
  /** ATO-2501: read the skipped scans, photos and audio again. `{ok, requeued}`. */
  filesRetry: () => ipcRenderer.invoke("files:retry"),
  /** ATO-2383: My apps (main/my-apps-ipc.ts), artifact pages kept in <stateDir>/apps and opened in their own window. */
  appsSave: (input: { name: string; html: string; chatId?: string }) => ipcRenderer.invoke("apps:save", input),
  appsList: () => ipcRenderer.invoke("apps:list"),
  appsRename: (id: string, name: string) => ipcRenderer.invoke("apps:rename", id, name),
  appsDelete: (id: string) => ipcRenderer.invoke("apps:delete", id),
  appsOpen: (id: string) => ipcRenderer.invoke("apps:open", id),
  // ATO-2459: versions with restore, and an OS launcher per app.
  appsVersions: (id: string) => ipcRenderer.invoke("apps:versions", id),
  appsRestore: (id: string, version: number) => ipcRenderer.invoke("apps:restore", id, version),
  appsInstall: (id: string) => ipcRenderer.invoke("apps:install", id),
  appsUninstall: (id: string) => ipcRenderer.invoke("apps:uninstall", id),
  /** ATO-2442: Settings › Usage (main/usage-ipc.ts): `{ok, data}` or `{ok:false, error, detail, unsupported}`. */
  usageReport: (query: { days: number | "all"; compare?: string | null }) => ipcRenderer.invoke("usage:report", query),
  /** ATO-1629 / ATO-1061: facts about the person from a Claude or ChatGPT export (main/import-facts-ipc.ts). */
  importFactsInfo: () => ipcRenderer.invoke("importFacts:info"),
  /** ATO-2740: `kind` on Windows and Linux, whose dialog picks a file or a folder, not both; macOS sends none. */
  importFactsPick: (source: "claude" | "chatgpt", kind?: "file" | "folder") => ipcRenderer.invoke("importFacts:pick", source, kind),
  importFactsStart: (input: { source: "claude" | "chatgpt"; path: string; cloud?: { provider: string; consent: boolean } }) =>
    ipcRenderer.invoke("importFacts:start", input),
  importFactsJob: (id: string) => ipcRenderer.invoke("importFacts:job", id),
  importFactsStop: (id: string) => ipcRenderer.invoke("importFacts:stop", id),
  importFactsForget: (id: string) => ipcRenderer.invoke("importFacts:forget", id),
  importFactsSave: (id: string, approvedIds: string[]) => ipcRenderer.invoke("importFacts:save", id, approvedIds),
  /** ATO-2482: one local model's sampling, model default or the person's own (model-sampling-ipc.ts). */
  modelSamplingGet: (id: string) => ipcRenderer.invoke("modelSampling:get", id),
  modelSamplingSet: (id: string, set: Record<string, unknown> | null) => ipcRenderer.invoke("modelSampling:set", id, set),
  /** ATO-1091: `atag models fit-test` from Settings › Models (fit-test-ipc.ts). */
  fitTestSupported: () => ipcRenderer.invoke("fitTest:supported"),
  fitTestJudges: () => ipcRenderer.invoke("fitTest:judges"),
  fitTestStart: (opts?: { models?: string[]; judge?: string | null }) => ipcRenderer.invoke("fitTest:start", opts ?? {}),
  fitTestCancel: () => ipcRenderer.invoke("fitTest:cancel"),
  onFitTestProgress: (cb: (payload: unknown) => void) => on("fitTest:progress", cb),
  /** ATO-2106: where the downloaded models live, and moving them (models-folder-ipc.ts). */
  modelsFolderInfo: () => ipcRenderer.invoke("modelsFolder:info"),
  modelsFolderChoose: () => ipcRenderer.invoke("modelsFolder:choose"),
  modelsFolderMove: (opts: { path?: string; reset?: boolean }) => ipcRenderer.invoke("modelsFolder:move", opts),
  modelsFolderCancel: () => ipcRenderer.invoke("modelsFolder:cancel"),
  onModelsFolderProgress: (cb: (payload: unknown) => void) => on("modelsFolder:progress", cb),
  /** ATO-2489: model servers already running here, `atag local-servers --json` (local-servers-ipc.ts). */
  localServersDetect: () => ipcRenderer.invoke("localServers:detect"),
  // ATO-2490: start / load / unload / pull / rm / adopt on Ollama and LM Studio.
  localServersAct: (input: unknown) => ipcRenderer.invoke("localServers:act", input),
  localServersCancel: () => ipcRenderer.invoke("localServers:cancel"),
  onLocalServersProgress: (cb: (payload: unknown) => void) => on("localServers:progress", cb),
  quit: () => ipcRenderer.invoke("app:quit"),
  skillList: (sessionId?: string | null) => ipcRenderer.invoke("cli:skillList", sessionId),
  configGetKey: (key: string) => ipcRenderer.invoke("cli:configGetKey", key),

  /** Item 7 part B: the Skills, Memory and MCP tabs. */
  skill: (name: string, sessionId?: string | null) => ipcRenderer.invoke("agent:skill", name, sessionId),
  uninstallSkill: (name: string, source?: string) => ipcRenderer.invoke("agent:uninstallSkill", { name, source }),
  configSetPath: (key: string, value: unknown) => ipcRenderer.invoke("cli:configSetPath", { key, value }),
  skillShow: (name: string) => ipcRenderer.invoke("cli:skillShow", name),
  skillSetDisabled: (name: string, disabled: boolean, scope?: "global" | "workspace", sessionId?: string | null) =>
    ipcRenderer.invoke("cli:skillSetDisabled", { name, disabled, scope, sessionId }),
  skillProjectEnabled: (enabled: boolean, sessionId?: string | null) =>
    ipcRenderer.invoke("cli:skillProjectEnabled", { enabled, sessionId }),
  /** ATO-67: learned skills waiting for review (main/skill-drafts-ipc.ts). */
  skillDrafts: () => ipcRenderer.invoke("cli:skillDrafts"),
  skillDraftShow: (id: string) => ipcRenderer.invoke("cli:skillDraftShow", id),
  skillDraftApprove: (id: string) => ipcRenderer.invoke("cli:skillDraftApprove", id),
  skillDraftDiscard: (id: string) => ipcRenderer.invoke("cli:skillDraftDiscard", id),
  /** ATO-2401: Show once, a routine recorded once and saved as a skill draft (main/show-once-ipc.ts). */
  showOnceState: () => ipcRenderer.invoke("showOnce:state"),
  showOnceStart: () => ipcRenderer.invoke("showOnce:start"),
  showOnceStop: () => ipcRenderer.invoke("showOnce:stop"),
  showOnceCancel: () => ipcRenderer.invoke("showOnce:cancel"),
  showOnceOpenAccessibility: () => ipcRenderer.invoke("showOnce:openAccessibility"),
  /** ATO-2744: one whitelisted macOS Privacy pane (main/privacy-pane.ts); refused off macOS. */
  privacyOpen: (pane: "fullDiskAccess" | "inputMonitoring") => ipcRenderer.invoke("privacy:open", pane),
  onShowOnceState: (cb: (payload: unknown) => void) => on("showOnce:state", cb),
  // ATO-2499: the Record card's switches, a draft's step pictures, the Screen Recording pane.
  showOnceSetOption: (key: string, value: boolean) => ipcRenderer.invoke("showOnce:setOption", key, value),
  showOnceDraftSnapshots: (id: string) => ipcRenderer.invoke("showOnce:draftSnapshots", id),
  showOnceOpenScreenRecording: () => ipcRenderer.invoke("showOnce:openScreenRecording"),
  /** ATO-954: Settings › Plugins (main/plugins-ipc.ts). */
  pluginList: () => ipcRenderer.invoke("cli:pluginList"),
  /** ATO-1129: Settings › Connections › Phone push (main/push-ipc.ts). */
  pushStatus: () => ipcRenderer.invoke("cli:pushStatus"),
  pushSet: (op: "on" | "off" | "test" | "newTopic") => ipcRenderer.invoke("cli:pushSet", op),
  /** ATO-2493: Settings › Connections › Connect phone (main/phone-ipc.ts). */
  phoneStatus: () => ipcRenderer.invoke("phone:status"),
  phoneSetEnabled: (enabled: boolean) => ipcRenderer.invoke("phone:setEnabled", { enabled }),
  phonePair: () => ipcRenderer.invoke("phone:pair"),
  phoneDevices: () => ipcRenderer.invoke("phone:devices"),
  phoneRevoke: (id: string) => ipcRenderer.invoke("phone:revoke", { id }),
  pluginSet: (name: string, op: "enable" | "disable" | "allow-code" | "deny-code", part?: string) =>
    ipcRenderer.invoke("cli:pluginSet", { name, op, part }),
  pluginRemove: (name: string) => ipcRenderer.invoke("cli:pluginRemove", name),
  /** Settings › Plugins' "Install from folder…": main's picker, then `atag plugin install <folder>`. */
  pluginPickFolder: () => ipcRenderer.invoke("cli:pluginPickFolder"),
  pluginInstall: (folder: string, confirmCaution?: boolean) => ipcRenderer.invoke("cli:pluginInstall", { folder, confirmCaution }),
  /** ATO-1102: "Test skill" on a skill card (main/skill-eval-ipc.ts). */
  skillEvalProbe: (name: string) => ipcRenderer.invoke("cli:skillEvalProbe", name),
  skillEvalRun: (name: string) => ipcRenderer.invoke("cli:skillEvalRun", name),
  skillEvalCancel: () => ipcRenderer.invoke("cli:skillEvalCancel"),
  skillBrowse: (query?: string) => ipcRenderer.invoke("cli:skillBrowse", query ?? ""),
  /** Д45: the hub's last answer for the query, kept by main; `{ok:false}` when there is none. */
  skillBrowseCached: (query?: string) => ipcRenderer.invoke("cli:skillBrowseCached", query ?? ""),
  // PR #916: confirmCaution approves a caution verdict only (`--yes`); acknowledgeRisk is the dangerous override.
  skillInstall: (identifier: string, acknowledgeRisk?: boolean, confirmCaution?: boolean) =>
    ipcRenderer.invoke("cli:skillInstall", { identifier, acknowledgeRisk: !!acknowledgeRisk, confirmCaution: !!confirmCaution }),
  clawhubSkillDetail: (apiBase: string, slug: string, owner?: string | null) =>
    ipcRenderer.invoke("app:clawhubSkillDetail", { apiBase, slug, owner: owner ?? null }),
  memoryQuery: (stateDir: string, name: string, params?: unknown[]) =>
    ipcRenderer.invoke("app:memoryQuery", { stateDir, name, params: params ?? [] }),
  /** ATO-582: `{op:'note.edit', id, text}` / `{op:'note.delete', id}` / `{op:'profile.delete', key}`, through the agent. */
  memoryWrite: (op: unknown) => ipcRenderer.invoke("app:memoryWrite", op),
  /** ATO-321: count (apply false) or clear (apply true) notes and lessons created before `before` (YYYY-MM-DD). */
  memoryForget: (before: string, apply: boolean) => ipcRenderer.invoke("cli:memoryForget", { before, apply: apply === true }),

  /** Item 7 part C: the LLM, Telegram and Import tabs. */
  modelsEngine: (action: string) => ipcRenderer.invoke("cli:modelsEngine", action),
  modelsStatus: () => ipcRenderer.invoke("cli:modelsStatus"),
  modelsListEmbeddings: () => ipcRenderer.invoke("cli:modelsListEmbeddings"),
  modelsStop: () => ipcRenderer.invoke("cli:modelsStop"),
  // ATO-119: `stop` lets main stop a server that has the model loaded before it deletes.
  modelsRemove: (id: string, opts?: { stop?: boolean }) => ipcRenderer.invoke("cli:modelsRemove", id, opts ?? {}),
  // An embedding model's files (no `atag models` verb removes one).
  modelsRemoveEmbedding: (id: string, opts?: { stop?: boolean }) => ipcRenderer.invoke("cli:modelsRemoveEmbedding", id, opts ?? {}),
  // ATO-125: what the managed servers really run, asked on their ports.
  modelsServed: () => ipcRenderer.invoke("cli:modelsServed"),
  modelsPullEmbedding: (id: string) => ipcRenderer.invoke("cli:modelsPullEmbedding", id),
  modelsUseEmbedding: (idOrDisable: string) => ipcRenderer.invoke("cli:modelsUseEmbedding", idOrDisable),
  modelsUpdate: () => ipcRenderer.invoke("cli:modelsUpdate"),
  /** ATO-135: the chats' queued messages, kept in main across a closed window (not across a quit). */
  queuesKeep: (snapshot: Record<string, string[]>) => ipcRenderer.send("app:queuesKeep", snapshot),
  queuesTake: (): unknown => ipcRenderer.sendSync("app:queuesTake"),
  /** ATO-130: Settings' llama.cpp update waiting for its turn behind a model start, or running. */
  onCoreUpdate: (cb: (payload: unknown) => void) => on("core:update", cb),
  /** The local engine (Atomic Chat Core) failed to download or start: {stage, why, detail, at}, or null once it works again. */
  onEngineFailure: (cb: (payload: unknown) => void) => on("engine:failure", cb),
  /** The engine failure main keeps, for a window opened after it happened. */
  engineFailure: () => ipcRenderer.invoke("engine:failure"),
  /** ATO-374: the agent moved the local model to the CPU build because the GPU build could not load it: {at}, or null once a start runs without the switch. */
  onEngineCpuFallback: (cb: (payload: unknown) => void) => on("engine:cpuFallback", cb),
  /** The CPU switch main keeps, for a window opened after it happened. */
  engineCpuFallback: () => ipcRenderer.invoke("engine:cpuFallback"),
  /** ATO-4601: the last start warned that the model's quant type is one the engine runs wrong: {text, at}, or null once a start has nothing to say. */
  onEngineQuantWarning: (cb: (payload: unknown) => void) => on("engine:quantWarning", cb),
  /** The quant warning main keeps, for a window opened after it happened. */
  engineQuantWarning: () => ipcRenderer.invoke("engine:quantWarning"),
  /** The launch installing Atomic Core's backend before the model starts: {running}. Its progress comes as `cli:pull` frames (kind runtime). */
  onEngineLaunchInstall: (cb: (payload: unknown) => void) => on("engine:launchInstall", cb),
  engineLaunchInstall: () => ipcRenderer.invoke("engine:launchInstall"),
  onUpdatePhase: (cb: (payload: unknown) => void) => on("cli:updatePhase", cb),
  modelsDevices: () => ipcRenderer.invoke("cli:modelsDevices"),
  modelsUseDevice: (id: string) => ipcRenderer.invoke("cli:modelsUseDevice", id),
  configUnset: (key: string) => ipcRenderer.invoke("cli:configUnset", key),
  importRun: (input: Record<string, unknown>) => ipcRenderer.invoke("cli:importRun", input),
  importDefaults: () => ipcRenderer.invoke("app:importDefaults"),
  /** W2: Import's Choose… (a folder, or the Claude export's .zip): {ok, path} or {ok:false, cancelled}. */
  importPickSource: (source: string) => ipcRenderer.invoke("app:importPickSource", source),
  // ATO-1156: `atag handoff` — fresh Claude Code / Codex sessions, and continue one in a new chat.
  handoffList: (agent: string) => ipcRenderer.invoke("cli:handoffList", agent),
  handoffStart: (agent: string, id: string) => ipcRenderer.invoke("cli:handoffStart", agent, id),
  // ATO-1014: the way back, a Markdown brief of a chat for Claude Code / Codex.
  handoffTo: (to: string, sessionId: string) => ipcRenderer.invoke("cli:handoffTo", to, sessionId),
  handoffReveal: (path: string) => ipcRenderer.invoke("cli:handoffReveal", path),
  // ATO-1157: the Agents sheet's list of Claude Code / Codex sessions (main/agent-hub-ipc.ts).
  hubScan: () => ipcRenderer.invoke("hub:scan"),
  // ATO-2737: the line "Open on local model" types, naming the app's own agent by full path.
  hubLaunchCommand: (agent: string) => ipcRenderer.invoke("hub:launchCommand", agent),
  // ATO-556: atomicagent:// links — main keeps what came in until the window takes it; `deeplink:new` says there is more.
  deeplinkTake: () => ipcRenderer.invoke("app:deeplinkTake"),
  onDeeplink: (cb: () => void) => on("deeplink:new", () => cb()),
  llamaLogTail: (dataDir: string | null) => ipcRenderer.invoke("app:llamaLogTail", dataDir),
  llamaProbe: (url: string) => ipcRenderer.invoke("app:llamaProbe", url),
  dotenvKeys: (stateDir: string) => ipcRenderer.invoke("app:dotenvKeys", stateDir),
  envPresent: (names: string[]) => ipcRenderer.invoke("app:envPresent", names),
  dotenvSet: (stateDir: string, key: string, value: string | null) =>
    ipcRenderer.invoke("app:dotenvSet", { stateDir, key, value }),
  /** Settings › Connections › Composio (main/composio-key.ts): the key goes in once and never comes back out. */
  composioSaveKey: (stateDir: string, value: string) => ipcRenderer.invoke("composio:saveKey", { stateDir, value }),
  composioRemoveKey: (stateDir: string) => ipcRenderer.invoke("composio:removeKey", stateDir),
  composioCheck: (stateDir: string) => ipcRenderer.invoke("composio:check", stateDir),
  /** ATO-1494 (main/composio-accounts-ipc.ts): named accounts per app and the one each app acts through. */
  composioListAccounts: (stateDir: string) => ipcRenderer.invoke("composio:listAccounts", { stateDir }),
  composioAddAccount: (input: { toolkit: string; alias: string; connectedAccountId: string; isDefault?: boolean }) => ipcRenderer.invoke("composio:addAccount", input),
  composioRemoveAccount: (toolkit: string, alias: string) => ipcRenderer.invoke("composio:removeAccount", { toolkit, alias }),
  composioSetDefault: (toolkit: string, alias: string | null) => ipcRenderer.invoke("composio:setDefault", { toolkit, alias }),

  platform: process.platform,
  /** Windows: repaint the overlaid window controls for the page's theme. */
  setChromeTheme: (dark: boolean) => ipcRenderer.invoke("app:chromeTheme", dark),
  build: () => ipcRenderer.invoke("app:build"),
  /** `kind` (dump | report) only labels the bundle for analytics. */
  debugBundle: (kind?: "dump" | "report") =>
    kind === undefined ? ipcRenderer.invoke("app:debugBundle") : ipcRenderer.invoke("app:debugBundle", kind),
  /** ATO-1466: the support id (read only with analytics off) and whether analytics is on. */
  supportId: () => ipcRenderer.invoke("app:supportId"),
  /** ATO-1466: support id, analytics on/off, install channel and the scrubbed agent.log tail for a bug report. */
  bugReportInfo: () => ipcRenderer.invoke("app:bugReportInfo"),
  /** ATO-1466: write that scrubbed log tail to Downloads, for a link too long to carry it. */
  bugReportSaveLog: () => ipcRenderer.invoke("app:bugReportSaveLog"),
  unverified: () => ipcRenderer.invoke("app:unverified"),
  unverifiedSet: (id: string, on: boolean) => ipcRenderer.invoke("app:unverifiedSet", { id, on }),

  /** Item 2 (voice input): on-device dictation.
   *  `voiceAudio` is the only `ipcRenderer.send` on this bridge and the only
   *  binary payload — it fires ten times a second while recording and there
   *  is nothing to answer. The chunk crosses as a Uint8Array (main checks
   *  for exactly that; it is NOT a Buffer on the other side). */
  /** False where there is no speech helper (Windows, Linux): the composer
   *  then draws no microphone at all rather than a disabled one. */
  voiceSupported: voiceSupportedNow(),
  voiceProbe: () => ipcRenderer.invoke("voice:probe"),
  voiceStart: (locales: string[]) => ipcRenderer.invoke("voice:start", locales),
  voiceAudio: (chunk: Uint8Array) => ipcRenderer.send("voice:audio", chunk),
  voiceStop: () => ipcRenderer.invoke("voice:stop"),
  voiceCancel: () => ipcRenderer.invoke("voice:cancel"),
  voiceInstall: (locale: string) => ipcRenderer.invoke("voice:install", locale),
  voiceSetLocales: (locales: string[]) => ipcRenderer.invoke("voice:setLocales", locales),
  onVoice: (cb: (payload: unknown) => void) => on("app:voice", cb),
  /** ATO-1074: an audio file transcribed on this machine (main/transcribe-file.ts). */
  transcribeAvailable: () => ipcRenderer.invoke("speech:fileAvailable"),
  transcribeFile: (req: { job: string; path: string }) => ipcRenderer.invoke("speech:transcribeFile", req),
  transcribeCancel: (job: string) => ipcRenderer.invoke("speech:transcribeCancel", job),
  onTranscribe: (cb: (payload: unknown) => void) => on("app:transcribe", cb),
  /** ATO-2333: Record a meeting (main/meeting-ipc.ts). `meetingAudio` is a send, like voiceAudio. */
  meetingAvailable: () => ipcRenderer.invoke("meeting:available"),
  meetingStart: () => ipcRenderer.invoke("meeting:start"),
  meetingAudio: (chunk: Uint8Array, peak: number) => ipcRenderer.send("meeting:audio", chunk, peak),
  meetingStop: () => ipcRenderer.invoke("meeting:stop"),
  meetingStatus: () => ipcRenderer.invoke("meeting:status"),
  meetingFinish: (id: string) => ipcRenderer.invoke("meeting:finish", id),
  meetingDiscard: (id: string) => ipcRenderer.invoke("meeting:discard", id),
  meetingRecoverable: () => ipcRenderer.invoke("meeting:recoverable"),
  meetingReveal: (path: string) => ipcRenderer.invoke("meeting:reveal", path),
  onMeeting: (cb: (payload: unknown) => void) => on("app:meeting", cb),
  /** ATO-2534: the logbook's ● chip (main/logbook-ipc.ts). `logbookChipVisible` is a send, repeated every 15 s. */
  logbookStatus: () => ipcRenderer.invoke("logbook:status"),
  logbookAct: (action: "pause" | "resume" | "stop", minutes?: number) => ipcRenderer.invoke("logbook:act", action, minutes),
  logbookChipVisible: (visible: boolean) => ipcRenderer.send("logbook:chipVisible", visible),
  onLogbook: (cb: (payload: unknown) => void) => on("app:logbook", cb),
  /** ATO-2514: the other side of the call (main/meeting-system-ipc.ts). `meetingSystemAudio` is a send. */
  meetingSystemStart: () => ipcRenderer.invoke("meeting:system-start"),
  meetingSystemAudio: (chunk: Uint8Array, peak: number) => ipcRenderer.send("meeting:system-audio", chunk, peak),
  meetingSystemStop: () => ipcRenderer.invoke("meeting:system-stop"),
  meetingOpenScreenSettings: () => ipcRenderer.invoke("meeting:open-screen-settings"),
  /** ATO-2514: speakers told apart by voice (main/meeting-voices-ipc.ts). */
  meetingVoicesStatus: () => ipcRenderer.invoke("meeting:voices-status"),
  meetingVoicesInstall: () => ipcRenderer.invoke("meeting:voices-install"),
  meetingVoicesCancel: () => ipcRenderer.invoke("meeting:voices-cancel"),
  meetingVoicesRemove: () => ipcRenderer.invoke("meeting:voices-remove"),
  // ATO-2514: Settings, Meetings (main/meeting-library-ipc.ts).
  meetingSettingsGet: () => ipcRenderer.invoke("meeting:settings-get"),
  meetingSettingsSet: (patch: { systemAudio?: boolean; voices?: boolean; folder?: null }) => ipcRenderer.invoke("meeting:settings-set", patch),
  meetingChooseFolder: () => ipcRenderer.invoke("meeting:choose-folder"),
  meetingList: () => ipcRenderer.invoke("meeting:list"),
  meetingOpen: (name: string, which?: "notes") => ipcRenderer.invoke("meeting:open", name, which),
  meetingShow: (name: string) => ipcRenderer.invoke("meeting:show", name),
  meetingTrash: (name: string) => ipcRenderer.invoke("meeting:trash", name),
  /** ATO-2526: Settings › Logbook and the day timeline (main/logbook-timeline-ipc.ts). */
  logbookRefresh: () => ipcRenderer.invoke("logbook:refresh"),
  logbookSave: (input: Record<string, unknown>) => ipcRenderer.invoke("logbook:save", input),
  logbookDay: (day: string) => ipcRenderer.invoke("logbook:day", day),
  logbookDelete: (input: { day: string; at?: string[]; all?: boolean }) => ipcRenderer.invoke("logbook:delete", input),
  onLogbookTimeline: (cb: (payload: unknown) => void) => on("app:logbookTimeline", cb),
  /** ATO-1167: the neural reading voice through Atomic Core (main/core-speech.ts). */
  ttsCoreStatus: (model: string) => ipcRenderer.invoke("tts:coreStatus", model),
  ttsCorePrepare: (model: string) => ipcRenderer.invoke("tts:corePrepare", model),
  ttsCorePrepareCancel: () => ipcRenderer.invoke("tts:corePrepareCancel"),
  ttsCoreSpeak: (req: { text: string; model: string }) => ipcRenderer.invoke("tts:coreSpeak", req),
  ttsCoreCancel: () => ipcRenderer.invoke("tts:coreCancel"),
  onTtsCore: (cb: (payload: unknown) => void) => on("app:ttsCore", cb),

  /** Lane B — backend switch: whole-file config writes + agent restart, main-process side. */
  switchBackend: (kind: "cloud" | "local") => ipcRenderer.invoke("cli:switchBackend", kind),
  activateProvider: (id: string, opts?: { background?: boolean }) => ipcRenderer.invoke("cli:activateProvider", id, opts),
  selectCloudModel: (id: string, model: string, opts?: { background?: boolean }) => ipcRenderer.invoke("cli:selectCloudModel", { id, model, background: opts?.background === true }),
  selectLocalModel: (id: string) => ipcRenderer.invoke("cli:selectLocalModel", id),
  /** Run mode — Fusion: RunModeOrchestrator's writes (enter / swap / workers / worker model), each a whole-file write + agent restart. */
  enterFusion: (pins?: { orchestratorProvider?: string; workerProvider?: string }) =>
    ipcRenderer.invoke("cli:enterFusion", pins ?? {}),
  swapFusionLegs: () => ipcRenderer.invoke("cli:swapFusionLegs"),
  /** How a daemon a swap started in the background, without waiting, came up (item 11). */
  onDaemon: (cb: (payload: unknown) => void) => on("cli:daemon", cb),
  /** ATO-123: the local model server brought back after it stopped — each notice (restarting, back, failed, gave up), and the state now. */
  onDaemonWatch: (cb: (payload: unknown) => void) => on("app:daemonWatch", cb),
  daemonWatch: () => ipcRenderer.invoke("app:daemonWatch"),
  fusionWorkers: (workers: number) => ipcRenderer.invoke("cli:fusionWorkers", workers),
  /** ATO-606: llm.runMode.fusion.workerReasoning, "default" removing it (main/fusion-reasoning-ipc.ts). */
  fusionWorkerReasoning: (level: string) => ipcRenderer.invoke("cli:fusionWorkerReasoning", level),
  /** ATO-1754: one Fusion role's provider and model, providerId null clearing it (main/fusion-roles-ipc.ts). */
  fusionRole: (req: { role: string; providerId: string | null; model?: string }) => ipcRenderer.invoke("cli:fusionRole", req),
  /** ATO-2818: llm.runMode.fusion.autoPlace / autoPlaceProvider, off removing the key (main/fusion-auto-place-ipc.ts). */
  fusionAutoPlace: (req: { on?: boolean; providerId?: string | null }) => ipcRenderer.invoke("cli:fusionAutoPlace", req),
  composerEngine: (engine: string, leg?: string) => ipcRenderer.invoke("cli:composerEngine", engine, leg),
  fusionModel: (leg: string, model: string) => ipcRenderer.invoke("cli:fusionModel", leg, model),
  fusionWorkerModel: (id: string) => ipcRenderer.invoke("cli:fusionWorkerModel", id),
  useManagedMode: () => ipcRenderer.invoke("cli:useManagedMode"),
  setExternalLlamaUrl: (url: string) => ipcRenderer.invoke("cli:setExternalLlamaUrl", url),
  providersReady: () => ipcRenderer.invoke("cli:providersReady"),

  /** Lane B — context before the first message (item 3): the projection's sources. */
  traceBaseline: (stateDir: string, model: string | null, workingDir: string | null) =>
    ipcRenderer.invoke("cli:traceBaseline", { stateDir, model, workingDir }),
  modelWindow: (providerId: string, kind: string, model: string) =>
    ipcRenderer.invoke("cli:modelWindow", { providerId, kind, model }),
  llamaProps: (url: string, apiKey?: string) => ipcRenderer.invoke("agent:llamaProps", { url, apiKey }),
  contextPreview: (sessionId: string | null, message: string) =>
    ipcRenderer.invoke("agent:contextPreview", { sessionId, message }),
  /** ATO-259: summarize the chat's older history now (POST /api/sessions/{id}/compact). */
  /** ATO-661: `instructions` is what the summary must keep (`/compact <what to keep>`). */
  compactSession: (sessionId: string, instructions?: string) =>
    ipcRenderer.invoke("agent:compactSession", { sessionId, ...(instructions ? { instructions } : {}) }),
  /** ATO-1299: remove the chat's last question and answer (POST /api/sessions/{id}/rollback-last-turn). */
  rollbackLastTurn: (sessionId: string, expectText?: string, expectPriorQuestions?: number, expectUnanswered?: boolean) =>
    ipcRenderer.invoke("agent:rollbackLastTurn", { sessionId, expectText, expectPriorQuestions, expectUnanswered }),
  /** ATO-563: put a file back as it was before one reply (its question: priorQuestions + expectText), POST /api/sessions/{id}/fs/restore. */
  fsRestore: (sessionId: string, path: string, priorQuestions: number, expectText: string) =>
    ipcRenderer.invoke("agent:fsRestore", { sessionId, path, priorQuestions, expectText }),
  /** ATO-1056/1058: roll a chat back to a question (files first), preview it, or fork it there (chat-rewind-ipc.ts). */
  rewindPreview: (sessionId: string, priorQuestions: number, expectText: string) =>
    ipcRenderer.invoke("agent:rewindPreview", { sessionId, priorQuestions, expectText }),
  rewind: (sessionId: string, priorQuestions: number, expectText: string, files?: boolean, conversation?: boolean, keepBranch?: boolean) =>
    ipcRenderer.invoke("agent:rewind", { sessionId, priorQuestions, expectText, files, conversation, keepBranch }),
  forkSession: (sessionId: string, priorQuestions: number, expectText: string) =>
    ipcRenderer.invoke("agent:forkSession", { sessionId, priorQuestions, expectText }),
  /** ATO-2114: the earlier answers kept for the last question, and putting one back (answer-versions-ipc.ts). */
  previousReplies: (sessionId: string) => ipcRenderer.invoke("agent:previousReplies", { sessionId }),
  restorePreviousReply: (sessionId: string, index: number) =>
    ipcRenderer.invoke("agent:restorePreviousReply", { sessionId, index }),
  /** ATO-2470: every version of every question (edits, earlier answers), and switching to one (answer-versions-ipc.ts). */
  messageVersions: (sessionId: string) => ipcRenderer.invoke("agent:messageVersions", { sessionId }),
  switchMessageVersion: (sessionId: string, priorQuestions: number, expectText: string | undefined, ref: string) =>
    ipcRenderer.invoke("agent:switchVersion", { sessionId, priorQuestions, expectText, ref }),
  /** ATO-448: continue a reply a restart cut off (POST /api/sessions/{id}/resume); `release` gives it back. */
  resumeInterruptedTurn: (sessionId: string, release?: boolean) =>
    ipcRenderer.invoke("agent:resumeInterruptedTurn", { sessionId, release: release === true }),

  /** Item 7A — add a model from Hugging Face (the port lives in main/huggingface.ts). */
  hfResolve: (ref: string) => ipcRenderer.invoke("cli:hfResolve", ref),
  hfCancel: () => ipcRenderer.invoke("cli:hfCancel"),
  /** The Hugging Face mirror (main/hf-mirror.ts): where lookups and downloads go, and its save. */
  hfMirror: () => ipcRenderer.invoke("cli:hfMirror"),
  hfMirrorSet: (value: string) => ipcRenderer.invoke("cli:hfMirrorSet", value),
  hfDef: (repo: unknown, index: number) => ipcRenderer.invoke("cli:hfDef", { repo, index }),
  hfAdd: (repo: unknown, index: number) => ipcRenderer.invoke("cli:hfAdd", { repo, index }),
  /** ATO-1402: pick a .gguf on disk and register it where it lies (main/local-gguf.ts). */
  ggufPick: () => ipcRenderer.invoke("cli:ggufPick"),
  /** The GGUF models already on this computer (main/local-models-found.ts): our store, LM Studio,
   *  the Hugging Face cache, Jan, llama.cpp's cache. `{ models: [{ path, name, sizeBytes, source, quant?, registered }] }`;
   *  cached for 30 s unless `fresh`. */
  discoverLocalModels: (opts?: { fresh?: boolean }) => ipcRenderer.invoke("cli:discoverLocalModels", opts ?? {}),
  /** Register a found file where it lies (no copy) and switch chats to it. Only a path
   *  discoverLocalModels returned is accepted. `{ ok, error?, id? }`; `registerOnly` (the setup's
   *  Use) adds the entry and answers its id, and the caller starts it through its own pull. */
  useLocalModel: (path: string, opts?: { registerOnly?: boolean }) => ipcRenderer.invoke("cli:useLocalModel", path, opts ?? {}),
  hfProjector: (id: string, mmprojUrl: string, mmprojFilename: string, name?: string) =>
    ipcRenderer.invoke("cli:hfProjector", { id, mmprojUrl, mmprojFilename, name }),

  /** r5 item 9 — the desktop's own state directory, and the TUI import offer.
   *  `tuiSetupPresent` reports env var NAMES only; `importFromTui` copies only
   *  the flags that are ticked and never touches the source. */
  firstRun: () => ipcRenderer.invoke("app:firstRun"),
  /** ATO-416: {title, text, log} once after the desktop's data moved into the shared directory, else null. */
  stateMergeNotice: () => ipcRenderer.invoke("app:stateMergeNotice"),
  /** Backlog 03 — `firstRun().fresh`, handed over with the window rather than
   *  asked for, so the renderer can open the wizard before its first paint. */
  freshAtBoot: process.argv.includes("--atomic-fresh-state"),
  /** Backlog 03 — the boot frames above; empty unless main armed the probe. */
  bootPaint: () => BOOT_PAINT,
  tuiSetupPresent: () => ipcRenderer.invoke("app:tuiSetupPresent"),
  importFromTui: (opts: Record<string, boolean>) => ipcRenderer.invoke("app:importFromTui", opts),
  /** r5 item 7 — setup wizard: the streamed runtime phase, the custom-endpoint
   *  whole-file write, and the first-run import scan. */
  // `fresh`: the recovery card's Download again (main forgets the active Core's install record first).
  modelsUpdateStream: (via?: "setup" | "settings", opts?: { fresh?: boolean }) => ipcRenderer.invoke("cli:modelsUpdateStream", via, opts),
  setExternalLlamaUrls: (chatUrl: string, embeddingUrl?: string) =>
    ipcRenderer.invoke("cli:setExternalLlamaUrls", { chatUrl, embeddingUrl: embeddingUrl ?? "" }),
  detectImportAgents: () => ipcRenderer.invoke("app:detectImportAgents"),

  /** Item 7C — mid-turn steering (POST/GET/DELETE /api/sessions/{id}/steer). */
  steer: (sessionId: string, text: string) => ipcRenderer.invoke("agent:steer", { sessionId, text }),
  undeliveredSteers: (sessionId: string) => ipcRenderer.invoke("agent:undeliveredSteers", sessionId),
  ackSteers: (sessionId: string, through: number, discarded: number) =>
    ipcRenderer.invoke("agent:ackSteers", { sessionId, through, discarded }),
  /** ATO-568 — one Fusion worker's Stop / Steer, and what the agent supports (404 on an older agent). */
  fusionWorkersList: (sessionId: string) => ipcRenderer.invoke("agent:fusionWorkers", sessionId),
  fusionWorkerStop: (sessionId: string, taskId: string) =>
    ipcRenderer.invoke("agent:fusionWorkerStop", { sessionId, taskId }),
  fusionWorkerSteer: (sessionId: string, taskId: string, text: string) =>
    ipcRenderer.invoke("agent:fusionWorkerSteer", { sessionId, taskId, text }),
  /** ATO-2485 — the agent's shell jobs in the terminal panel; the typed text goes to the job only. */
  agentJobsList: (sessionId: string) => ipcRenderer.invoke("agentJobs:list", sessionId),
  agentJobOutput: (sessionId: string, jobId: number, since: number) =>
    ipcRenderer.invoke("agentJobs:output", { sessionId, jobId, since }),
  agentJobInput: (sessionId: string, jobId: number, text: string, eof: boolean, secret?: boolean) =>
    ipcRenderer.invoke("agentJobs:input", { sessionId, jobId, text, eof, secret: secret === true }),
  /** ATO-2486: a job's password the agent asked for (shell_secret_input), or a skip. */
  answerShellSecret: (req: { approvalId: string; value?: string; skip?: boolean }) =>
    ipcRenderer.invoke("agentJobs:secret", req),
  agentJobStop: (sessionId: string, jobId: number) => ipcRenderer.invoke("agentJobs:stop", { sessionId, jobId }),
  agentJobResize: (sessionId: string, jobId: number, cols: number, rows: number) =>
    ipcRenderer.invoke("agentJobs:resize", { sessionId, jobId, cols, rows }),

  /** ATO-229 — app updates (main/updater.ts). Nothing downloads or installs
   *  except through updateDownload / updateInstall, each a click. Every call
   *  answers the updater's state; `onUpdateState` gets every change. */
  updateState: () => ipcRenderer.invoke("updates:get"),
  updateCheck: () => ipcRenderer.invoke("updates:check"),
  updateDownload: () => ipcRenderer.invoke("updates:download"),
  updateCancel: () => ipcRenderer.invoke("updates:cancel"),
  updateInstall: () => ipcRenderer.invoke("updates:install"),
  updateLater: () => ipcRenderer.invoke("updates:later"),
  updateDismiss: () => ipcRenderer.invoke("updates:dismiss"),
  updateSkip: () => ipcRenderer.invoke("updates:skip"),
  updateSetAuto: (on: boolean) => ipcRenderer.invoke("updates:setAuto", on === true),
  // ATO-575: read beta builds too.
  updateSetBeta: (on: boolean) => ipcRenderer.invoke("updates:setBeta", on === true),
  onUpdateState: (cb: (payload: unknown) => void) => on("updates:state", cb),

  /** Analytics (desktop/ANALYTICS.md): fire and forget. Main re-validates
   *  every event against its allowlist and drops anything it does not know;
   *  nothing is sent while analytics is off. */
  track: (event: string, props?: Record<string, unknown>) => {
    if (typeof event !== "string") return;
    try {
      ipcRenderer.send("analytics:track", { event, props: props && typeof props === "object" ? props : {} });
    } catch {
      /* a value that cannot cross the bridge is dropped, never thrown at the caller */
    }
  },
  /** A renderer error for the crash report. Main scrubs it (no message, basenames only). */
  reportError: (payload: { kind: "error" | "unhandledrejection"; name: string; message: string; stack: string }) => {
    if (!payload || typeof payload !== "object") return;
    try {
      ipcRenderer.send("errors:report", {
        kind: payload.kind,
        name: String(payload.name ?? ""),
        message: String(payload.message ?? ""),
        stack: typeof payload.stack === "string" ? payload.stack.slice(0, 20_000) : "",
      });
    } catch {
      /* never thrown at the caller */
    }
  },
});
