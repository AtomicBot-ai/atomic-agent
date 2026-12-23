// The window's only door to the agent: Tauri commands handled in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ChatEvent, SessionTurn } from "./model";
import type { ObjectiveRecord, Project, Projects, Sources } from "./projects";
import type { TurnContext } from "./development";

export type AgentStatus =
  | { state: "starting"; step: string }
  | { state: "ready"; port: number; llama: { url?: string; reachable?: boolean; error?: string | null } | null }
  | { state: "desktopOpen"; pid: number }
  | { state: "error"; message: string };

export interface SessionRow {
  id: string;
  title: string | null;
  updatedAt: number;
  turnCount: number;
  archived?: boolean;
  trashed?: boolean;
}

export interface Approval {
  approvalId: string;
  sessionId: string;
  tool: string;
  category: string;
  reason: string;
  preview?: string;
  commandShape?: string;
}

export const health = () => invoke<{ llama?: { url?: string; reachable?: boolean; error?: string | null } }>("api_get", { path: "/health" });
export const agentStatus = () => invoke<AgentStatus | null>("agent_status");
export const restartAgent = () => invoke<void>("agent_restart");
export const newId = () => invoke<string>("new_id");

/** Every chat, trashed ones included (the sidebar shows those under Trash). */
export async function listSessions(): Promise<SessionRow[]> {
  const res = await invoke<{ sessions: SessionRow[] }>("api_get", { path: "/api/sessions?limit=300&scope=all" });
  return res.sessions ?? [];
}

export async function loadSession(id: string): Promise<SessionTurn[]> {
  const res = await invoke<{ turns?: SessionTurn[] }>("api_get", { path: `/api/sessions/${encodeURIComponent(id)}` });
  return res.turns ?? [];
}

/** Send a message; `projectId` puts a new chat in that project before its first turn. */
export const sendChat = (turnId: string, sessionId: string, text: string, projectId?: string | null, reasoning?: ReasoningLevel, incognito = false) =>
  invoke<void>("chat_send", { turnId, sessionId, text, projectId: projectId ?? null, reasoning: reasoning && reasoning !== "auto" ? reasoning : null, incognito });

export type ReasoningLevel = "auto" | "low" | "medium" | "high";
export interface Capabilities { reasoning?: { control: string; levels: ReasoningLevel[] } }
export const capabilities = () => invoke<Capabilities>("api_get", { path: "/api/capabilities" });

/** Settings and chat-management writes (the Rust side allows only these routes). */
const call = <T = unknown>(method: string, path: string, body: unknown = {}) => invoke<T>("api_call", { method, path, body });
export const renameChat = (id: string, title: string) => call("PATCH", `/api/sessions/${encodeURIComponent(id)}`, { title });
export const archiveChat = (id: string, archived: boolean) => call("POST", `/api/sessions/${encodeURIComponent(id)}/archived`, { archived });
export const trashChat = (id: string, trashed: boolean) => call("POST", `/api/sessions/${encodeURIComponent(id)}/trashed`, { trashed });
export const exportChat = (sessionId: string) => invoke<string | null>("export_chat", { sessionId });

export interface McpServerConfig {
  name: string;
  transport: { kind: "stdio"; command: string; args?: string[]; env?: Record<string, string> } | { kind: "streamable_http" | "sse"; url: string; headers?: Record<string, string> };
  enabled?: boolean;
  trust?: string;
  approval?: string;
  [key: string]: unknown;
}
export interface McpStatus { name: string; state: string; lastError?: string; toolCount?: number; authRequired?: boolean }
export interface AgentConfig {
  mcp?: { servers?: McpServerConfig[] };
  localModels?: { url?: string };
  llm?: { providers?: Array<{ id: string; kind: string; baseUrl?: string; defaultChatModel?: string }>; activeTextProvider?: string };
  [key: string]: unknown;
}
export const getConfig = () => invoke<{ path: string; config: AgentConfig; sha256: string }>("api_get", { path: "/api/config" });
export const patchConfig = (patch: Record<string, unknown>) => call<{ config: AgentConfig }>("PATCH", "/api/config", patch);
export const mcpServer = (name: string, op: "restart" | "enable" | "disable") =>
  call<{ server: McpStatus | null }>("POST", `/api/mcp/servers/${encodeURIComponent(name)}/${op}`);
export const recheckLocalModel = () => call("POST", "/api/local-model/recheck");
export const setActiveModel = (providerId: string, model?: string) => call("POST", "/api/llm/active", { providerId, ...(model ? { model } : {}) });
export const bridgeStatus = () => invoke<{ service: string | null; port: boolean; url: string }>("bridge_status");

export const guardRecord = (project: string, tool: string, status: string) => invoke<boolean>("guard_record", { project, tool, status });
export const guardMemo = (project: string, sessionId: string, m: { factorio: boolean; calls: number; failures: number }) =>
  invoke<boolean>("guard_memo", { project, sessionId, ...m });

import type { SavedAttachment } from "./attachments";
export interface AttachResult { name: string; saved?: SavedAttachment; error?: string }
export const attachPick = () => invoke<AttachResult[]>("attach_pick");
export const attachDevelop = (projectId: string, path: string) => invoke<{ directory: string; added: number } | null>("attach_develop", { projectId, path });
export const attachDiscard = (path: string) => invoke<boolean>("attach_discard", { path });
export const onAttachDropped = (cb: (r: AttachResult[]) => void): Promise<UnlistenFn> => listen<AttachResult[]>("attach-dropped", (e) => cb(e.payload));

export type CodingMode = "default" | "plan" | "auto";
export const getCodingMode = (sessionId: string) =>
  invoke<{ mode: string }>("api_get", { path: `/api/coding-mode?sessionId=${encodeURIComponent(sessionId)}` });
export const setCodingMode = (sessionId: string, mode: CodingMode) => call("POST", "/api/coding-mode", { mode, sessionId });
export const rollbackLastTurn = (sessionId: string) => call<{ text?: string }>("POST", `/api/sessions/${encodeURIComponent(sessionId)}/rollback-last-turn`, {});

export interface StoredSources {
  notes: string; automatic: boolean; extract?: boolean; checkpoint?: boolean;
  files: Array<{ name: string; text: string; linked?: boolean; pinned?: boolean }>;
  lessons?: Array<{ kind: "observation" | "fix" | "avoid" | "convention"; text: string; enabled: boolean }>;
}
export const sourcesGet = (projectId: string) => invoke<StoredSources>("sources_get", { projectId });
export const sourcesSave = (projectId: string, data: StoredSources) => invoke<StoredSources>("sources_save", { projectId, data });
/** Pick any files: ZIPs are unpacked, outside files copied in, text linked; null when cancelled. */
export type AddedFiles = { linked: number; folders: string[]; copied: string[]; notes: string[] };
export const sourcesAdd = (projectId: string) => invoke<AddedFiles | null>("sources_add", { projectId });
export const sourcesLink = (projectId: string) => invoke<StoredSources["files"]>("sources_link", { projectId });
export interface EditState { text: string; revision: string; history: Array<{ id: string; name: string; after: string; time: number }>; prior: string | null }
export const sourceEdit = (projectId: string, name: string, opts: { revision?: string; text?: string; checkpoint?: string } = {}) =>
  invoke<EditState>("source_edit", { projectId, name, revision: opts.revision ?? null, text: opts.text ?? null, checkpoint: opts.checkpoint ?? null });

export const putSecret = (name: string, value: string | null) => call("PUT", `/api/secrets/${encodeURIComponent(name)}`, { value });
export const mcpSignIn = (name: string) => invoke<{ state: string; authUrl?: string }>("mcp_sign_in", { name });
export const mcpAuthStatus = (name: string) => invoke<{ state: string; error?: string }>("api_get", { path: `/api/mcp/servers/${encodeURIComponent(name)}/auth` });
export const mcpSignOut = (name: string) => call("POST", `/api/mcp/servers/${encodeURIComponent(name)}/auth/signout`);
export const modelsCli = (args: string[]) => invoke<{ code: number | null; stdout: string; stderr: string }>("models_cli", { args });

export interface RewindPoint { turnIndex: number; priorQuestions: number; text: string; at: number }
export interface RewindPreview { text: string; removed: { questions: number; replies: number }; files: Array<{ path: string; action: "restore" | "delete" }>;
  notRestorable: Array<{ path: string; reason?: string }>; incomplete: boolean; uncovered: Array<{ tool: string; count: number }> }
const sid = (id: string) => `/api/sessions/${encodeURIComponent(id)}`;
export const rewindPoints = (id: string) => invoke<{ points: RewindPoint[] }>("api_get", { path: `${sid(id)}/rewind-points` }).then((r) => r.points ?? []);
export const rewindPreview = (id: string, p: RewindPoint) => call<RewindPreview>("POST", `${sid(id)}/rewind/preview`, { priorQuestions: p.priorQuestions, expectText: p.text });
export const rewind = (id: string, p: RewindPoint, opts: { files: boolean; conversation: boolean }) =>
  call<{ text: string; restored?: unknown[]; deleted?: unknown[]; failed?: unknown[] }>("POST", `${sid(id)}/rewind`,
    { priorQuestions: p.priorQuestions, expectText: p.text, files: opts.files, conversation: opts.conversation, keepBranch: true });
export const forkChat = (id: string, p: RewindPoint) => call<{ id: string; title?: string }>("POST", `${sid(id)}/fork`, { priorQuestions: p.priorQuestions, expectText: p.text });
export interface VersionedQuestion { priorQuestions: number; live: { text: string; at: number } | null; versions: Array<{ ref: string; text: string; at: number; keptAt: number }>; compacted?: boolean }
export const messageVersions = (id: string) => invoke<{ questions: VersionedQuestion[] }>("api_get", { path: `${sid(id)}/message-versions` }).then((r) => r.questions ?? []);
export const switchVersion = (id: string, q: VersionedQuestion, ref: string) =>
  call("POST", `${sid(id)}/switch-version`, { priorQuestions: q.priorQuestions, ...(q.live ? { expectText: q.live.text } : {}), ref });
export const previousReplies = (id: string) => invoke<{ previous: Array<{ index: number; text: string; at: number }> }>("api_get", { path: `${sid(id)}/previous-replies` }).then((r) => r.previous ?? []);
export const restorePreviousReply = (id: string, index?: number) => call("POST", `${sid(id)}/restore-previous-reply`, index === undefined ? {} : { index });

export const liveTurns = () => invoke<Record<string, string>>("live_turns");
export const appInfo = () => invoke<{ version: string; stateDir: string; appDir: string; agentOverride: string | null }>("app_info");

export const attachBytes = (name: string, bytes: Uint8Array) => invoke<AttachResult>("attach_bytes", { name, bytes: Array.from(bytes) });
export const mentionList = (sessionId: string | null, projectId: string | null, query: string) => invoke<string[]>("mention_list", { sessionId, projectId, query });
export const mentionRead = (sessionId: string | null, projectId: string | null, text: string) =>
  invoke<import("./mentions").MentionedFile[]>("mention_read", { sessionId, projectId, text });
export const compactChat = (id: string) => call("POST", `/api/sessions/${encodeURIComponent(id)}/compact`, {});

export interface SearchHit { sessionId: string; title: string | null; updatedAt: number; line: number; kind: string; snippet: string }
export const searchChats = (q: string) =>
  invoke<{ hits: SearchHit[] }>("api_get", { path: `/api/sessions/search?q=${encodeURIComponent(q)}&scope=all&limit=30` }).then((r) => r.hits ?? []);

export interface MemoryNote { id: number; content: string; updatedAt: number; source: string; tags: string[]; disabled: boolean; workingDir: string | null }
export interface ProfileFact { key: string; value: string; pinned: boolean; updatedAt: number; disabled?: boolean }
export const memoryNotes = () => invoke<{ notes: MemoryNote[] }>("api_get", { path: "/api/memory/notes?limit=200" }).then((r) => r.notes ?? []);
export const editNote = (id: number, change: { text?: string; disabled?: boolean }) => call("PATCH", `/api/memory/notes/${id}`, change);
export const deleteNote = (id: number) => call("DELETE", `/api/memory/notes/${id}`);
export const profileFacts = () => invoke<{ facts: ProfileFact[] }>("api_get", { path: "/api/memory/profile" }).then((r) => r.facts ?? []);
export const editFact = (key: string, change: { value?: string; disabled?: boolean }) => call("PATCH", `/api/memory/profile/${encodeURIComponent(key)}`, change);
export const deleteFact = (key: string) => call("DELETE", `/api/memory/profile/${encodeURIComponent(key)}`);
export interface Skill { name: string; description: string; source: string; disabled?: boolean; dangerous?: boolean }
export const skills = () => invoke<{ skills: Skill[] }>("api_get", { path: "/api/skills" }).then((r) => r.skills ?? []);

export const quitNow = () => invoke<void>("quit_now");
export const onCloseRequested = (cb: () => void): Promise<UnlistenFn> => listen("close-requested", () => cb());

export const listProjects = () => invoke<Projects>("projects_list");
export const saveProject = (input: { id?: string; name?: string; folder?: string; instructions?: string }) =>
  invoke<Project>("project_save", { input });
export const deleteProject = (id: string) => invoke<void>("project_delete", { id });
export const assignChat = (sessionId: string, projectId: string | null) => invoke<void>("chat_assign", { sessionId, projectId });
export const projectSources = (id: string) => invoke<Sources>("project_sources", { id });
export const sourceText = (id: string, name: string) => invoke<string>("project_source_text", { id, name });
export const projectObjectives = (id: string) => invoke<ObjectiveRecord[]>("project_objectives", { id });
export const folderExists = (path: string) => invoke<boolean>("folder_exists", { path });
export const cancelChat = (turnId: string) => invoke<boolean>("chat_cancel", { turnId });
export const steer = (sessionId: string, text: string) => invoke<{ steered?: boolean }>("steer", { sessionId, text });
export const resolveApproval = (approvalId: string, decision: "allow-once" | "allow-in-chat" | "deny") =>
  invoke("resolve_approval", { approvalId, decision });

export interface Delivery {
  token: string;
  name: string;
  path: string;
  count: number;
  bytes: number;
  sha256: string;
}

/** Check a ZIP the agent delivered: inside the chat's folder, intact (CRC), and from this run when `turnId` is given. */
export const verifyZip = (sessionId: string, path: string, turnId?: string | null) =>
  invoke<Delivery>("verify_zip", { sessionId, path, turnId: turnId ?? null });
/** Save a copy of a checked ZIP; resolves to the saved path, or null if the dialog was cancelled. */
/** A run's text record (Markdown, JSON or text inside the chat folder or its workspace). */
export const recordRead = (sessionId: string, path: string) => invoke<string>("record_read", { sessionId, path });
export const saveZip = (token: string) => invoke<string | null>("save_zip", { token });

/** A build in the bridge's Builds folder, checked with that folder as its root. */
export const verifyBuild = (projectId: string, path: string) => invoke<Delivery>("verify_build", { projectId, path });

/** What a turn in this chat carries; an empty `turnId` is a preview. */
export const turnContext = (turnId: string, sessionId: string | null, projectId: string | null) =>
  invoke<TurnContext>("turn_context", { turnId, sessionId, projectId });

export interface KitMod { folder: string; name: string; version: string; factorioVersion: string }
export interface Kit { name: string; path: string; mods: KitMod[]; tests: number; sourceRecord: boolean; updatedAt: number }
export interface Build { name: string; path: string; bytes: number; updatedAt: number }
export interface FactorioPanel { workspace: string | null; bridge: string; bridgeExplicit: boolean; kits: Kit[]; builds: Build[] }
export const factorioPanel = (projectId: string) => invoke<FactorioPanel>("factorio_panel", { projectId });

export const onStatus = (cb: (s: AgentStatus) => void): Promise<UnlistenFn> => listen<AgentStatus>("agent-status", (e) => cb(e.payload));
export const onChat = (cb: (e: ChatEvent) => void): Promise<UnlistenFn> => listen<ChatEvent>("chat", (e) => cb(e.payload));
export const onApproval = (cb: (e: { event: string; data: any }) => void): Promise<UnlistenFn> =>
  listen<{ event: string; data: any }>("approval", (e) => cb(e.payload));

export interface ReleaseCheck { id: string; label: string; level: "pass" | "warn" | "fail"; detail: string; files: string[] }
export interface Release { name: string | null; version: string | null; factorioVersion: string | null; title: string | null; checks: ReleaseCheck[]; verdict: "ready" | "warnings" | "blocked" }
/** STABLE readiness of a ZIP that passed the integrity check. */
export const releaseCheck = (token: string) => invoke<Release>("release_check", { token });

export interface DiffEntry { name: string; before: number; after: number }
export interface BuildDiff { older: string; newer: string; added: DiffEntry[]; removed: DiffEntry[]; changed: DiffEntry[]; unchanged: number; bytesBefore: number; bytesAfter: number }
export const buildCompare = (older: string, newer: string) => invoke<BuildDiff>("build_compare", { older, newer });

export type AcceptanceStatus = "pending" | "pass" | "fail" | "skip";
export interface AcceptanceItem { id: string; text: string; status: AcceptanceStatus; note: string; version: string; updatedAt: number }
export const acceptanceGet = (projectId: string) => invoke<AcceptanceItem[]>("acceptance_get", { projectId });
export const acceptanceSave = (projectId: string, items: AcceptanceItem[]) => invoke<AcceptanceItem[]>("acceptance_save", { projectId, items });

export interface UpdateInfo { current: string; latest: string | null; url?: string; notes?: string }
export const updateCheck = () => invoke<UpdateInfo>("update_check");

/** Open an https link in the system browser (GitHub release pages only). */
export const openUrl = (url: string) => invoke<void>("open_url", { url });
/** Show a bridge build's folder in the file manager. */
export const revealBuild = (projectId: string, path: string) => invoke<void>("reveal_build", { projectId, path });

export interface StableCopy { path: string; removed: string[]; release: Release }
/** Save a copy of a checked ZIP without dev/test files (null when the dialog was cancelled). */
export const releaseStable = (token: string) => invoke<StableCopy | null>("release_stable", { token });

/** Open a chat in its own window (or bring that window forward). */
export const openChatWindow = (sessionId: string, title: string) => invoke<void>("open_chat_window", { sessionId, title });
/** changelog.txt files of the project's mods, and putting a new version block at the top of one. */
export const changelogTargets = (projectId: string) => invoke<string[]>("changelog_targets", { projectId });
export const changelogInsert = (projectId: string, path: string, entry: string) => invoke<void>("changelog_insert", { projectId, path, entry });

export interface PluginPart { id: string; kind: string; name: string; enabled: boolean; runsCode: boolean; active: boolean; missingKeys: string[] }
export interface PluginOverview {
  name: string; version: string; description: string; format: string | null; sourceLabel: string; enabled: boolean;
  filesOk: boolean; error: string | null; counts: Record<string, number>; runsCode: boolean; trust: "no-code" | "code-allowed" | "code-off";
  codeParts: string[]; needsKey: boolean; missingKeys: string[]; parts: PluginPart[]; notes: string[]; installedAt: string; updatedAt: string;
}
export interface CliOut { code: number | null; stdout: string; stderr: string }
/** The agent's `plugin` command (the Rust side allows only the Plugins screen's own calls). */
export const pluginCli = <T extends object = object>(args: string[]) => invoke<CliOut & T>("plugin_cli", { args });
export async function pluginList(): Promise<PluginOverview[]> {
  const r = await pluginCli(["list", "--json"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || "The agent could not list plugins.");
  return (JSON.parse(r.stdout).plugins ?? []) as PluginOverview[];
}
export const pluginPick = (kind: "folder" | "zip") => invoke<string | null>("plugin_pick", { kind });
export const pluginInstall = (source: string, opts: { acceptCode?: boolean; acknowledgeRisk?: boolean; force?: boolean } = {}) =>
  invoke<CliOut>("plugin_install", { source, acceptCode: !!opts.acceptCode, acknowledgeRisk: !!opts.acknowledgeRisk, force: !!opts.force });
export const pluginBundledVersion = () => invoke<string>("plugin_bundled_version");
export interface MarketRow { name: string; source: string; plugins: string; fetched: string }
export interface MarketPlugin { name: string; version: string; description: string; installed: boolean; blocked: string }

export interface CommandRow { name: string; command: string; description: string; argumentHint?: string; source: string; runsShell?: boolean }
/** Slash commands (the person's own and plugins') for the chat's folder. */
export const listCommands = (sessionId: string | null) =>
  invoke<{ commands?: CommandRow[] }>("api_get", { path: `/api/commands${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}` }).then((r) => r.commands ?? []);
export const renderCommand = (name: string, args: string, sessionId: string | null) =>
  call<{ text: string; modelRefused?: string }>("POST", "/api/commands/render", { name, args, ...(sessionId ? { sessionId } : {}) });

export interface ImageData { path: string; url: string; width: number; height: number; bytes: number; depth: number }
/** An image from the chat's or project's folders, as a data URL. */
export const imageLoad = (path: string, sessionId: string | null, projectId: string | null) => invoke<ImageData>("image_load", { path, sessionId, projectId });
export interface GfxFile { path: string; rel: string; width: number; height: number; bytes: number; depth: number }
export const graphicsList = (projectId: string) => invoke<GfxFile[]>("graphics_list", { projectId });
