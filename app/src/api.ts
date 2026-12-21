// The window's only door to the agent: Tauri commands handled in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ChatEvent, SessionTurn } from "./model";
import type { ObjectiveRecord, Project, Projects, Sources } from "./projects";
import type { TurnContext } from "./development";

export type AgentStatus =
  | { state: "starting"; step: string }
  | { state: "ready"; port: number; llama: { url?: string; reachable?: boolean } | null }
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

export const health = () => invoke<{ llama?: { url?: string; reachable?: boolean } }>("api_get", { path: "/health" });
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
export const sendChat = (turnId: string, sessionId: string, text: string, projectId?: string | null, reasoning?: ReasoningLevel) =>
  invoke<void>("chat_send", { turnId, sessionId, text, projectId: projectId ?? null, reasoning: reasoning && reasoning !== "auto" ? reasoning : null });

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
