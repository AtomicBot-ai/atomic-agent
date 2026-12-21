import { useEffect, useMemo, useState } from "react";
import * as api from "../api";
import type { SessionRow } from "../api";
import { sessionTitle } from "../model";
import { chatsFor, formatAgo, formatBytes, groupSources, nameInGroup, type ChatSort, type ObjectiveRecord, type Project, type Projects, type SourceGroup, type Sources } from "../projects";
import { IconChevron, IconFile, IconPlus, IconSearch, IconX } from "../icons";
import { Select } from "./Select";

type Tab = "chats" | "sources" | "objectives" | "instructions";
const TABS: { id: Tab; label: string }[] = [
  { id: "chats", label: "Chats" }, { id: "sources", label: "Sources" },
  { id: "objectives", label: "Objectives" }, { id: "instructions", label: "Instructions" },
];

export function ProjectPage({ project, projects, sessions, onOpenChat, onNewChat, onChanged, onDeleted }: {
  project: Project;
  projects: Projects;
  sessions: SessionRow[];
  onOpenChat: (id: string) => void;
  onNewChat: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [tab, setTab] = useState<Tab>("chats");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setTab("chats"); setConfirmDelete(false); setError(null); }, [project.id]);

  return (
    <div className="mx-auto w-full max-w-4xl px-6 py-8">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-semibold">{project.name}</h1>
          <p className="mt-1 truncate font-mono text-xs text-dim" title={project.folder}>{project.folder}</p>
        </div>
        <button onClick={onNewChat} className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-ink hover:bg-[#4ade80]">
          <IconPlus className="h-4 w-4" /> New chat
        </button>
      </div>

      <div role="tablist" className="mt-6 flex gap-1 border-b border-line">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3.5 py-2 text-sm ${tab === t.id ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="py-5">
        {tab === "chats" && <ChatsTab project={project} projects={projects} sessions={sessions} onOpenChat={onOpenChat} />}
        {tab === "sources" && <SourcesTab project={project} />}
        {tab === "objectives" && <ObjectivesTab project={project} />}
        {tab === "instructions" && (
          <SettingsTab project={project} onSaved={onChanged} onError={setError}
            onDelete={() => setConfirmDelete(true)} />
        )}
        {error && <div className="mt-4 rounded-lg border border-danger/40 bg-[#1a0d0d] px-3 py-2 text-[13px] text-danger">{error}</div>}
      </div>

      {confirmDelete && (
        <Dialog title={`Delete ${project.name}?`} onClose={() => setConfirmDelete(false)}>
          <p className="text-sm text-muted">The project is removed. Its chats stay in your history and simply leave the project. Files in the project folder are not touched.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button onClick={() => setConfirmDelete(false)} className="rounded-lg border border-line px-3.5 py-1.5 text-sm hover:border-[#3a3a3a]">Cancel</button>
            <button onClick={() => api.deleteProject(project.id).then(onDeleted).catch((e) => { setConfirmDelete(false); setError(String(e)); })}
              className="rounded-lg bg-danger px-3.5 py-1.5 text-sm font-medium text-ink">Delete project</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ChatsTab({ project, projects, sessions, onOpenChat }: { project: Project; projects: Projects; sessions: SessionRow[]; onOpenChat: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ChatSort>("recent");
  const rows = useMemo(() => chatsFor(sessions, projects, project.id, query, sort), [sessions, projects, project.id, query, sort]);
  return (
    <div>
      <div className="flex gap-2">
        <label className="flex flex-1 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 text-sm focus-within:border-[#333]">
          <IconSearch className="h-4 w-4 text-muted" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this project's chats" className="w-full bg-transparent outline-none placeholder:text-dim" />
        </label>
        <Select label="Sort chats" value={sort} onChange={(v) => setSort(v as ChatSort)} className="w-40 text-sm">
          <option value="recent">Most recent</option>
          <option value="oldest">Oldest</option>
          <option value="name">Name</option>
        </Select>
      </div>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
        {rows.length === 0 && <li className="px-4 py-6 text-center text-sm text-dim">{query ? "No matching chats." : "No chats in this project yet."}</li>}
        {rows.map((s) => (
          <li key={s.id}>
            <button onClick={() => onOpenChat(s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-panel">
              <span className="min-w-0 flex-1 truncate text-sm">{sessionTitle(s)}</span>
              <span className="shrink-0 text-xs text-dim">{formatAgo(s.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SourcesTab({ project }: { project: Project }) {
  const [data, setData] = useState<Sources | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
  useEffect(() => { api.projectSources(project.id).then(setData).catch((e) => setError(String(e))); }, [project.id]);
  const groups = useMemo(() => (data ? groupSources(data.files) : []), [data]);
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!data) return <p className="text-sm text-dim">Loading sources…</p>;
  const show = (name: string) => api.sourceText(project.id, name).then((text) => setPreview({ name, text })).catch((e) => setError(String(e)));
  return (
    <div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
        <span>{data.files.length} {data.files.length === 1 ? "file" : "files"}</span>
        <span>{data.automatic ? "Used automatically in chats" : "Not used automatically"}</span>
        {data.lessons > 0 && <span>{data.lessons} saved {data.lessons === 1 ? "lesson" : "lessons"}</span>}
      </div>
      {data.notes.trim() && <p className="mt-3 rounded-lg border border-line bg-panel px-3 py-2 text-sm whitespace-pre-wrap">{data.notes}</p>}
      {groups.length === 0 && <p className="mt-6 text-center text-sm text-dim">No sources saved for this project. Sources are added in Forgeworks AI for now.</p>}
      <div className="mt-4 flex flex-col gap-2">
        {groups.map((g) => (
          <Group key={g.key} group={g} expanded={open.has(g.key)} onShow={show}
            onToggle={() => setOpen((s) => { const n = new Set(s); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })} />
        ))}
      </div>
      {preview && (
        <Dialog title={preview.name} wide onClose={() => setPreview(null)}>
          <pre className="max-h-[65vh] overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted">{preview.text || "(empty)"}</pre>
        </Dialog>
      )}
    </div>
  );
}

function Group({ group, expanded, onToggle, onShow }: { group: SourceGroup; expanded: boolean; onToggle: () => void; onShow: (name: string) => void }) {
  const missing = group.files.filter((f) => f.unavailable).length;
  return (
    <div className="rounded-xl border border-line">
      <button onClick={onToggle} aria-expanded={expanded} className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-panel">
        <IconChevron className={`h-4 w-4 text-muted transition-transform ${expanded ? "rotate-90" : ""}`} />
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${group.kind === "zip" ? "bg-accent-soft text-accent" : "bg-raised text-muted"}`}>
          {group.kind === "zip" ? "ZIP" : group.kind === "folder" ? "Folder" : "Files"}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm">{group.label}</span>
        {missing > 0 && <span className="text-xs text-warn">{missing} missing</span>}
        <span className="shrink-0 text-xs text-dim">{group.files.length} · {formatBytes(group.bytes)}</span>
      </button>
      {expanded && (
        <ul className="max-h-80 overflow-y-auto border-t border-line py-1">
          {group.files.map((f) => (
            <li key={f.name}>
              <button onClick={() => onShow(f.name)} disabled={f.unavailable} title={f.name}
                className="flex w-full items-center gap-2 px-4 py-1.5 text-left text-[13px] hover:bg-panel disabled:cursor-default disabled:opacity-60">
                <IconFile className="h-3.5 w-3.5 shrink-0 text-dim" />
                <span className="min-w-0 flex-1 truncate font-mono">{nameInGroup(f, group)}</span>
                {f.pinned && <span className="text-[11px] text-accent">pinned</span>}
                {f.linked && <span className="text-[11px] text-muted">{f.unavailable ? "missing" : "linked"}</span>}
                <span className="w-16 shrink-0 text-right text-[11px] text-dim">{f.unavailable ? "" : formatBytes(f.bytes)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ObjectivesTab({ project }: { project: Project }) {
  const [rows, setRows] = useState<ObjectiveRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.projectObjectives(project.id).then(setRows).catch((e) => setError(String(e))); }, [project.id]);
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!rows) return <p className="text-sm text-dim">Loading objectives…</p>;
  if (rows.length === 0) {
    return <p className="text-center text-sm text-dim">No saved objectives under this folder. The agent saves them with factorio_checkpoint while it works on a Factorio project.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {rows.map((r) => (
        <section key={r.project} className="rounded-xl border border-line p-4">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted" title={r.project}>{r.project}</h3>
            <span className="shrink-0 text-xs text-dim">updated {formatAgo(r.updatedAt)}</span>
          </div>
          <ol className="mt-3 flex list-decimal flex-col gap-1.5 pl-5 text-sm">
            {r.objectives.map((o, i) => <li key={i}>{o}</li>)}
          </ol>
        </section>
      ))}
      <p className="text-xs text-dim">Read from the bridge's checkpoint records. The agent updates them; edit them through a chat.</p>
    </div>
  );
}

function SettingsTab({ project, onSaved, onError, onDelete }: { project: Project; onSaved: () => void; onError: (e: string | null) => void; onDelete: () => void }) {
  const [name, setName] = useState(project.name);
  const [folder, setFolder] = useState(project.folder);
  const [text, setText] = useState(project.instructions);
  const [saved, setSaved] = useState(false);
  useEffect(() => { setName(project.name); setFolder(project.folder); setText(project.instructions); }, [project]);
  const dirty = name !== project.name || folder !== project.folder || text !== project.instructions;
  const save = async () => {
    onError(null);
    if (folder !== project.folder && !(await api.folderExists(folder.trim()))) { onError("That folder does not exist on this computer."); return; }
    try {
      await api.saveProject({ id: project.id, name, folder, instructions: text });
      setSaved(true); setTimeout(() => setSaved(false), 1500);
      onSaved();
    } catch (e) { onError(String(e)); }
  };
  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-muted">Instructions every chat in this project follows</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} maxLength={16000}
          className="rounded-xl border border-line bg-panel p-3 font-mono text-[13px] leading-relaxed outline-none focus:border-[#333]" />
        <span className="self-end text-xs text-dim">{text.length} / 16000</span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="rounded-lg border border-line bg-panel px-3 py-2 outline-none focus:border-[#333]" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Folder</span>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" />
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button onClick={save} disabled={!dirty} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim">
          {saved ? "Saved" : "Save changes"}
        </button>
        <button onClick={onDelete} className="ml-auto rounded-lg border border-line px-3.5 py-2 text-sm text-danger hover:border-danger">Delete project</button>
      </div>
    </div>
  );
}

export function Dialog({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`w-full ${wide ? "max-w-4xl" : "max-w-md"} rounded-2xl border border-line bg-panel p-5 shadow-2xl`}>
        <div className="mb-3 flex items-center gap-3">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h2>
          <button aria-label="Close" onClick={onClose} className="rounded-lg p-1 text-muted hover:bg-raised hover:text-text"><IconX className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Create a project: a name and a folder that exists on this computer. */
export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (p: Project) => void }) {
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setError(null);
    const f = folder.trim();
    if (!f.startsWith("/")) { setError("Enter the folder's full path, starting with /."); return; }
    if (!(await api.folderExists(f))) { setError("That folder does not exist on this computer."); return; }
    try { onCreated(await api.saveProject({ name: name.trim() || undefined, folder: f })); } catch (e) { setError(String(e)); }
  };
  return (
    <Dialog title="New project" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Folder</span>
          <input autoFocus value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/mnt/other/ChatGPT-Workspace/Factorio-Mods"
            className="rounded-lg border border-line bg-ink px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Name <span className="text-dim">(optional, defaults to the folder name)</span></span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
            className="rounded-lg border border-line bg-ink px-3 py-2 outline-none focus:border-[#333]" />
        </label>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <div className="mt-2 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-lg border border-line px-3.5 py-1.5 text-sm">Cancel</button>
          <button onClick={() => void create()} className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-ink hover:bg-[#4ade80]">Create project</button>
        </div>
      </div>
    </Dialog>
  );
}
