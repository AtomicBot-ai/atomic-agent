// The window's only door to the agent: Tauri commands handled in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ChatEvent, SessionTurn } from "./model";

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

export async function listSessions(): Promise<SessionRow[]> {
  const res = await invoke<{ sessions: SessionRow[] }>("api_get", { path: "/api/sessions?limit=300&scope=all" });
  return (res.sessions ?? []).filter((s) => !s.trashed);
}

export async function loadSession(id: string): Promise<SessionTurn[]> {
  const res = await invoke<{ turns?: SessionTurn[] }>("api_get", { path: `/api/sessions/${encodeURIComponent(id)}` });
  return res.turns ?? [];
}

export const sendChat = (turnId: string, sessionId: string, text: string) =>
  invoke<void>("chat_send", { turnId, sessionId, text });
export const cancelChat = (turnId: string) => invoke<boolean>("chat_cancel", { turnId });
export const steer = (sessionId: string, text: string) => invoke<{ steered?: boolean }>("steer", { sessionId, text });
export const resolveApproval = (approvalId: string, decision: "allow-once" | "allow-in-chat" | "deny") =>
  invoke("resolve_approval", { approvalId, decision });

export const onStatus = (cb: (s: AgentStatus) => void): Promise<UnlistenFn> => listen<AgentStatus>("agent-status", (e) => cb(e.payload));
export const onChat = (cb: (e: ChatEvent) => void): Promise<UnlistenFn> => listen<ChatEvent>("chat", (e) => cb(e.payload));
export const onApproval = (cb: (e: { event: string; data: any }) => void): Promise<UnlistenFn> =>
  listen<{ event: string; data: any }>("approval", (e) => cb(e.payload));
