import { useEffect, useMemo, useState } from "react";
import type { SearchHit, SessionRow } from "../api";
import * as api from "../api";
import { sessionTitle } from "../model";
import { chatCount, chatsFor, type Projects } from "../projects";
import { IconChevron, IconGear, IconGrid, IconPlus, IconSearch, IconSidebar } from "../icons";

function group(ts: number, now: number): string {
  const day = 86_400_000;
  const age = now - ts;
  if (age < day) return "Today";
  if (age < 2 * day) return "Yesterday";
  if (age < 7 * day) return "Previous 7 days";
  if (age < 30 * day) return "Previous 30 days";
  return "Older";
}

export function Sidebar({ sessions, trash, projects, currentChat, currentProject, running, settingsOpen, pinned, pluginsOpen, onPlugins, onSelect, onOpenProject, onNew, onNewProject, onCollapse, onRestore, onSettings }: {
  sessions: SessionRow[];
  /** Chats in the trash, which can be put back. */
  trash: SessionRow[];
  settingsOpen: boolean;
  pluginsOpen: boolean;
  onPlugins: () => void;
  /** Pinned chat ids, newest pin first. */
  pinned: string[];
  onRestore: (id: string) => void;
  onSettings: () => void;
  projects: Projects;
  currentChat: string | null;
  currentProject: string | null;
  running: Set<string>;
  onSelect: (id: string) => void;
  onOpenProject: (id: string) => void;
  onNew: () => void;
  onNewProject: () => void;
  onCollapse: () => void;
}) {
  const [query, setQuery] = useState("");
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const q = query.trim().toLowerCase();
  // Words inside chats, from the agent's transcript search (3 letters or more).
  const [hits, setHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    if (q.length < 3) { setHits([]); return; }
    const t = setTimeout(() => { api.searchChats(q).then(setHits).catch(() => setHits([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const archived = useMemo(() => sessions.filter((s) => s.archived && (!q || sessionTitle(s).toLowerCase().includes(q))).sort((a, b) => b.updatedAt - a.updatedAt), [sessions, q]);
  const shownProjects = useMemo(
    () => projects.projects.filter((p) => !q || p.name.toLowerCase().includes(q) || chatsFor(sessions, projects, p.id, q).length > 0),
    [projects, sessions, q],
  );
  // A search also finds chats inside projects; otherwise the list holds chats in no project.
  const groups = useMemo(() => {
    const now = Date.now();
    const rows = q ? sessions.filter((s) => !s.archived && sessionTitle(s).toLowerCase().includes(q)) : chatsFor(sessions, projects, null).filter((s) => !pinned.includes(s.id));
    const out = new Map<string, SessionRow[]>();
    if (!q) {
      const pins = pinned.flatMap((id) => sessions.filter((s) => s.id === id && !s.archived));
      if (pins.length) out.set("Pinned", pins);
    }
    for (const s of [...rows].sort((a, b) => b.updatedAt - a.updatedAt)) {
      const g = group(s.updatedAt, now);
      out.set(g, [...(out.get(g) ?? []), s]);
    }
    return [...out.entries()];
  }, [sessions, projects, q, pinned]);

  return (
    <aside className="flex h-full w-[272px] shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <div className="flex items-center gap-2 pl-1">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent-strong text-[13px] font-bold text-ink">F</span>
          <span className="text-[15px] font-semibold">Forgeworks</span>
        </div>
        <button aria-label="Hide sidebar" title="Hide sidebar" onClick={onCollapse} className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-text">
          <IconSidebar className="h-5 w-5" />
        </button>
      </div>
      <div className="px-2">
        <button onClick={onNew} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm hover:bg-raised">
          <IconPlus className="h-4.5 w-4.5" /> New chat
        </button>
        <button onClick={onPlugins} className={`mt-0.5 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${pluginsOpen ? "bg-raised text-text" : "hover:bg-raised"}`}>
          <IconGrid className="h-4.5 w-4.5" /> Plugins
        </button>
        <label className="mt-1 flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted focus-within:bg-raised">
          <IconSearch className="h-4.5 w-4.5" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats and projects"
            className="w-full bg-transparent text-text placeholder:text-muted outline-none" />
        </label>
      </div>
      <nav className="mt-2 flex-1 overflow-y-auto px-2 pb-4">
        <div className="mb-3">
          <div className="flex items-center pr-1">
            <button onClick={() => setProjectsOpen(!projectsOpen)} aria-expanded={projectsOpen}
              className="flex flex-1 items-center gap-1 px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase hover:text-muted">
              <IconChevron className={`h-3 w-3 transition-transform ${projectsOpen ? "rotate-90" : ""}`} /> Projects
            </button>
            <button aria-label="New project" title="New project" onClick={onNewProject} className="mt-1 rounded p-1 text-dim hover:bg-raised hover:text-text">
              <IconPlus className="h-3.5 w-3.5" />
            </button>
          </div>
          {projectsOpen && shownProjects.map((p) => (
            <button key={p.id} onClick={() => onOpenProject(p.id)} title={p.folder}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${p.id === currentProject ? "bg-raised text-text" : "text-[#cfcfcf] hover:bg-raised"}`}>
              <span className="h-2 w-2 shrink-0 rounded-sm bg-accent-strong" />
              <span className="truncate">{p.name}</span>
              <span className="ml-auto shrink-0 text-[11px] text-dim">{chatCount(projects, p.id) || ""}</span>
            </button>
          ))}
          {projectsOpen && shownProjects.length === 0 && (
            <p className="px-2.5 py-1 text-[13px] text-dim">{q ? "No matching projects" : "No projects yet"}</p>
          )}
        </div>
        {groups.length === 0 && !hits.length && <p className="px-2.5 py-2 text-sm text-dim">{q ? "No matching chats" : "No chats outside projects"}</p>}
        {hits.length > 0 && (
          <div className="mb-3">
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase">In messages</div>
            {hits.slice(0, 20).map((h, i) => (
              <button key={`${h.sessionId}-${h.line}-${i}`} onClick={() => onSelect(h.sessionId)}
                className={`flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left hover:bg-raised ${h.sessionId === currentChat ? "bg-raised" : ""}`}>
                <span className="truncate text-[13px] text-[#cfcfcf]">{sessionTitle({ title: h.title, id: h.sessionId })}</span>
                <span className="line-clamp-2 text-[11px] text-dim">
                  {h.snippet.split(/(«[^»]*»)/).map((part, j) => part.startsWith("«") ? <mark key={j} className="bg-transparent text-accent">{part.slice(1, -1)}</mark> : part)}
                </span>
              </button>
            ))}
          </div>
        )}
        {groups.map(([name, rows]) => (
          <div key={name} className="mb-3">
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase">{name}</div>
            {rows.map((s) => {
              const inProject = projects.projects.find((p) => p.id === projects.chats[s.id]);
              return (
                <button key={s.id} onClick={() => onSelect(s.id)} title={sessionTitle(s)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${s.id === currentChat ? "bg-raised text-text" : "text-[#cfcfcf] hover:bg-raised"}`}>
                  <span className="truncate">{sessionTitle(s)}</span>
                  {q && inProject && <span className="ml-auto shrink-0 truncate text-[11px] text-dim">{inProject.name}</span>}
                  {running.has(s.id) && <span className="fw-pulse ml-auto h-2 w-2 shrink-0 rounded-full bg-accent" />}
                </button>
              );
            })}
          </div>
        ))}
        {archived.length > 0 && (
          <div className="mb-2">
            <button onClick={() => setArchivedOpen(!archivedOpen)} aria-expanded={archivedOpen}
              className="flex w-full items-center gap-1 px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase hover:text-muted">
              <IconChevron className={`h-3 w-3 transition-transform ${archivedOpen ? "rotate-90" : ""}`} /> Archived <span className="ml-1 normal-case">{archived.length}</span>
            </button>
            {archivedOpen && archived.map((s) => (
              <button key={s.id} onClick={() => onSelect(s.id)} title={sessionTitle(s)}
                className={`flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-sm ${s.id === currentChat ? "bg-raised text-text" : "text-muted hover:bg-raised"}`}>
                <span className="truncate">{sessionTitle(s)}</span>
              </button>
            ))}
          </div>
        )}
        {trash.length > 0 && (
          <div className="mb-2">
            <button onClick={() => setTrashOpen(!trashOpen)} aria-expanded={trashOpen}
              className="flex w-full items-center gap-1 px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase hover:text-muted">
              <IconChevron className={`h-3 w-3 transition-transform ${trashOpen ? "rotate-90" : ""}`} /> Trash <span className="ml-1 normal-case">{trash.length}</span>
            </button>
            {trashOpen && trash.map((s) => (
              <div key={s.id} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-dim">
                <span className="min-w-0 flex-1 truncate" title={sessionTitle(s)}>{sessionTitle(s)}</span>
                <button onClick={() => onRestore(s.id)} className="shrink-0 rounded px-1.5 text-[11px] text-muted hover:bg-raised hover:text-text">Restore</button>
              </div>
            ))}
          </div>
        )}
      </nav>
      <div className="border-t border-line p-2">
        <button onClick={onSettings} className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${settingsOpen ? "bg-raised text-text" : "text-muted hover:bg-raised hover:text-text"}`}>
          <IconGear className="h-4.5 w-4.5" /> Settings
        </button>
      </div>
    </aside>
  );
}
