// Project views built from projects.json and the session list. Pure, so they are tested directly.
import type { SessionRow } from "./api";
import { sessionTitle } from "./model";

export interface Project { id: string; name: string; folder: string; instructions: string; createdAt: number }
export interface Projects { version: 1; projects: Project[]; chats: Record<string, string> }
export interface SourceRow { name: string; linked: boolean; pinned: boolean; unavailable: boolean; bytes: number }
export interface Sources { automatic: boolean; notes: string; files: SourceRow[]; lessons: number }
export interface ObjectiveRecord { project: string; objectives: string[]; updatedAt: number; sha256: string; mods?: string[] }

export type ChatSort = "recent" | "oldest" | "name";

/** Chats of one project, or (null) chats in no project, filtered and sorted. */
export function chatsFor(sessions: SessionRow[], projects: Projects, projectId: string | null, query = "", sort: ChatSort = "recent"): SessionRow[] {
  const q = query.trim().toLowerCase();
  const rows = sessions.filter((s) => !s.archived && (projects.chats[s.id] ?? null) === projectId && (!q || sessionTitle(s).toLowerCase().includes(q)));
  const by: Record<ChatSort, (a: SessionRow, b: SessionRow) => number> = {
    recent: (a, b) => b.updatedAt - a.updatedAt,
    oldest: (a, b) => a.updatedAt - b.updatedAt,
    name: (a, b) => sessionTitle(a).localeCompare(sessionTitle(b), undefined, { sensitivity: "base" }),
  };
  return rows.sort(by[sort]);
}

export function chatCount(projects: Projects, projectId: string): number {
  return Object.values(projects.chats).filter((p) => p === projectId).length;
}

export interface SourceGroup {
  /** Stable key: `zip:<id>` for an imported ZIP, `dir:<top folder>` or `root`. */
  key: string;
  label: string;
  kind: "zip" | "folder" | "root";
  files: SourceRow[];
  bytes: number;
}

/**
 * Group sources the way people think of them: each imported ZIP
 * (`Imported-XXXXXX/...`, one extraction) as one group instead of hundreds of
 * entries, then linked files by their top folder, then loose files.
 */
export function groupSources(files: SourceRow[]): SourceGroup[] {
  const groups = new Map<string, SourceGroup>();
  for (const f of files) {
    const zip = /^(?:Factorio-Mods\/)?Imported-([A-Za-z0-9]{6})\/(.+)$/.exec(f.name);
    const top = zip ? zip[2].split("/")[0] : f.name.includes("/") ? f.name.split("/")[0] : null;
    const key = zip ? `zip:${zip[1]}` : top ? `dir:${top}` : "root";
    const label = zip ? `${top && zip[2].includes("/") ? top : "ZIP"} · import ${zip[1]}` : top ?? "Project folder";
    const g = groups.get(key) ?? { key, label, kind: zip ? "zip" : top ? "folder" : "root", files: [], bytes: 0 };
    g.files.push(f);
    g.bytes += f.bytes;
    groups.set(key, g);
  }
  const order = { zip: 0, folder: 1, root: 2 } as const;
  return [...groups.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.label.localeCompare(b.label));
}

/** A file's path inside its group, for display. */
export function nameInGroup(file: SourceRow, group: SourceGroup): string {
  if (group.kind === "zip") return file.name.replace(/^(?:Factorio-Mods\/)?Imported-[A-Za-z0-9]{6}\//, "").split("/").slice(1).join("/") || file.name;
  if (group.kind === "folder") return file.name.split("/").slice(1).join("/");
  return file.name;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatAgo(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ts).toLocaleDateString();
}
