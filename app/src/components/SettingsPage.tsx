import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import type { MemoryNote, ProfileFact, SessionRow, Skill } from "../api";
import { sessionTitle } from "../model";
import { formatAgo } from "../projects";
import { Connections } from "./Connections";
import { PluginsTab } from "./PluginsTab";
import * as prefs from "../prefs";

export type SettingsSection = "general" | "keyboard" | "prompts" | "models" | "memory" | "skills" | "plugins" | "mcp" | "archived" | "storage" | "about";
const GROUPS: Array<{ title: string; items: Array<{ id: SettingsSection; label: string }> }> = [
  { title: "App", items: [{ id: "general", label: "General" }, { id: "prompts", label: "Prompts" }, { id: "keyboard", label: "Keyboard" }] },
  { title: "Agent", items: [{ id: "models", label: "Models" }, { id: "memory", label: "Memory" }, { id: "skills", label: "Skills" }] },
  { title: "Integrations", items: [{ id: "plugins", label: "Plugins" }, { id: "mcp", label: "MCP servers" }] },
  { title: "Data", items: [{ id: "archived", label: "Archived chats" }, { id: "storage", label: "Storage" }, { id: "about", label: "About" }] },
];
const btn = "rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

/** Settings: a page with a menu on the left, grouped like ChatGPT's. Agent settings are shared with Forgeworks AI. */
export function SettingsPage({ busy, onError, section, onSection, zoom, onZoom, sessions, onOpenChat, onChanged, addServer, onBack }: {
  busy: boolean; onError: (e: string | null) => void; section: SettingsSection; onSection: (s: SettingsSection) => void;
  zoom: number; onZoom: (z: number) => void; sessions: SessionRow[]; onOpenChat: (id: string) => void; onChanged: () => void;
  /** Open the MCP page with the Add custom MCP server dialog showing (a new value opens it again). */
  addServer?: number; onBack: () => void;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  return (
    <div className="flex h-full min-h-0">
      <nav className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line px-2 py-4" aria-label="Settings">
        <button onClick={onBack} className="mb-2 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-muted hover:bg-raised hover:text-text">← Back to chats</button>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings" aria-label="Search settings"
          className="mb-2 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm outline-none placeholder:text-dim focus:border-[#333]" />
        {GROUPS.map((g) => {
          const items = g.items.filter((i) => !needle || i.label.toLowerCase().includes(needle) || g.title.toLowerCase().includes(needle));
          if (!items.length) return null;
          return (
            <div key={g.title} className="mb-2">
              <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase">{g.title}</div>
              {items.map((i) => (
                <button key={i.id} onClick={() => onSection(i.id)} aria-current={section === i.id ? "page" : undefined}
                  className={`block w-full rounded-lg px-2.5 py-1.5 text-left text-sm ${section === i.id ? "bg-raised text-text" : "text-muted hover:bg-raised hover:text-text"}`}>{i.label}</button>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {section === "general" && <GeneralSection zoom={zoom} onZoom={onZoom} />}
        {section === "keyboard" && <KeyboardSection />}
        {section === "prompts" && <Page title="Prompts"><PromptsTab /></Page>}
        {section === "models" && <Connections busy={busy} onError={onError} view="models" />}
        {section === "memory" && <Page title="Memory"><MemoryTab onError={onError} /></Page>}
        {section === "skills" && <Page title="Skills"><SkillsTab onError={onError} /></Page>}
        {section === "plugins" && <PluginsTab onError={onError} />}
        {section === "mcp" && <Connections busy={busy} onError={onError} view="mcp" addServer={addServer} />}
        {section === "about" && <Connections busy={busy} onError={onError} view="about" />}
        {section === "archived" && <ArchivedSection sessions={sessions} onOpenChat={onOpenChat} onChanged={onChanged} onError={onError} />}
        {section === "storage" && <StorageSection />}
      </div>
    </div>
  );
}

function Page({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><h1 className="mx-auto max-w-3xl px-6 pt-8 text-2xl font-semibold">{title}</h1>{children}</div>;
}

function GeneralSection({ zoom, onZoom }: { zoom: number; onZoom: (z: number) => void }) {
  const row = "flex items-center gap-4 border-b border-line py-3.5";
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <h1 className="text-2xl font-semibold">General</h1>
      <div className="mt-4">
        <div className={row}>
          <div className="flex-1"><div className="text-sm">Text size</div><div className="text-xs text-muted">Also Ctrl+= and Ctrl+-; Ctrl+0 resets.</div></div>
          <select aria-label="Text size" value={zoom} onChange={(e) => onZoom(Number(e.target.value))} className="rounded-lg border border-line bg-panel px-2 py-1 text-sm">
            {prefs.ZOOMS.map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
          </select>
        </div>
        <div className={row}>
          <div className="flex-1"><div className="text-sm">Notifications</div><div className="text-xs text-muted">A desktop notice when a reply finishes while no Forgeworks window is in front.</div></div>
          <span className="text-xs text-dim">On</span>
        </div>
        <div className={row}>
          <div className="flex-1"><div className="text-sm">Default permission for new MCP servers</div><div className="text-xs text-muted">What “Add custom MCP server” starts with. Each server can be changed under MCP servers.</div></div>
          <DefaultPermission />
        </div>
        <div className={row}>
          <div className="flex-1"><div className="text-sm">Theme</div><div className="text-xs text-muted">Dark.</div></div>
        </div>
      </div>
    </div>
  );
}

function DefaultPermission() {
  const [v, setV] = useState(() => prefs.defaultPermission());
  return (
    <select aria-label="Default permission" value={v} onChange={(e) => { setV(e.target.value); prefs.setDefaultPermission(e.target.value); }} className="rounded-lg border border-line bg-panel px-2 py-1 text-sm">
      <option value="">Default (by trust)</option>
      <option value="ask">Ask every time</option>
      <option value="ask_writes">Allow read-only (local)</option>
      <option value="auto">Allow all tools</option>
    </select>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ["Ctrl+N", "New chat"], ["Ctrl+K", "Search chats and projects"], ["Ctrl+F", "Find in the open chat"], ["Ctrl+,", "Settings"],
  ["Ctrl+Shift+D", "Development panel"], ["Ctrl+= / Ctrl+- / Ctrl+0", "Text size"], ["Esc", "Stop the running reply"],
  ["Enter / Shift+Enter", "Send / new line"], ["Alt+Enter", "Queue a message while a reply runs"], ["↑ in an empty box", "Earlier messages"],
  ["@", "Mention a file"], ["/", "Saved prompts and commands"],
];

function KeyboardSection() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <h1 className="text-2xl font-semibold">Keyboard</h1>
      <table className="mt-4 w-full text-sm">
        <tbody>
          {SHORTCUTS.map(([k, d]) => (
            <tr key={k} className="border-b border-line"><td className="py-2.5 pr-4 font-mono text-xs text-accent">{k}</td><td className="py-2.5 text-muted">{d}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ArchivedSection({ sessions, onOpenChat, onChanged, onError }: { sessions: SessionRow[]; onOpenChat: (id: string) => void; onChanged: () => void; onError: (e: string | null) => void }) {
  const rows = sessions.filter((s) => s.archived).sort((a, b) => b.updatedAt - a.updatedAt);
  const act = (p: Promise<unknown>) => p.then(onChanged).catch((e) => onError(errText(e)));
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <h1 className="text-2xl font-semibold">Archived chats</h1>
      {rows.length === 0 ? <p className="mt-4 text-sm text-dim">No archived chats.</p> : (
        <ul className="mt-4 flex flex-col divide-y divide-line rounded-xl border border-line">
          {rows.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2.5">
              <button className="min-w-0 flex-1 truncate text-left text-sm hover:text-accent" onClick={() => onOpenChat(s.id)}>{sessionTitle(s)}</button>
              <span className="shrink-0 text-[11px] text-dim">{formatAgo(s.updatedAt)}</span>
              <button className={btn} onClick={() => void act(api.archiveChat(s.id, false))}>Unarchive</button>
              <button className={`${btn} hover:border-danger hover:text-danger`} onClick={() => void act(api.trashChat(s.id, true))}>Move to trash</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StorageSection() {
  const [info, setInfo] = useState<{ version: string; stateDir: string; appDir: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { api.appInfo().then(setInfo).catch(() => {}); }, []);
  const local = (() => { try { return Object.keys(localStorage).filter((k) => k.startsWith("fw.")); } catch { return []; } })();
  const clear = (match: (k: string) => boolean, what: string) => {
    try { local.filter(match).forEach((k) => localStorage.removeItem(k)); setMsg(`Cleared ${what}.`); } catch { setMsg("Could not clear it."); }
  };
  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <h1 className="text-2xl font-semibold">Storage</h1>
      <div className="mt-4 flex flex-col gap-3 text-sm">
        <div className="rounded-xl border border-line p-3">
          <div>Chats, projects, memory and agent settings</div>
          <div className="mt-0.5 font-mono text-xs break-all text-dim">{info?.stateDir}</div>
          <div className="mt-1 text-xs text-muted">Shared with Forgeworks AI; this app's own files (acceptance lists, plugin installs it staged) are in its forgeworks-next folder.</div>
        </div>
        <div className="rounded-xl border border-line p-3">
          <div>On this computer only</div>
          <div className="mt-1 text-xs text-muted">Drafts, sent-message history, pins, prompts, starters, text size: {local.length} entries in the window's storage.</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button className={btn} onClick={() => clear((k) => k.startsWith("fw.draft."), "unsent drafts")}>Clear drafts</button>
            <button className={btn} onClick={() => clear((k) => k === "fw.sent", "message history")}>Clear message history</button>
          </div>
        </div>
        {msg && <p className="text-xs text-accent">{msg}</p>}
      </div>
    </div>
  );
}

function MemoryTab({ onError }: { onError: (e: string | null) => void }) {
  const [notes, setNotes] = useState<MemoryNote[] | null>(null);
  const [facts, setFacts] = useState<ProfileFact[]>([]);
  const [editing, setEditing] = useState<Editing>(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => {
    try { const [n, f] = await Promise.all([api.memoryNotes(), api.profileFacts()]); setNotes(n); setFacts(f); }
    catch (e) { onError(errText(e)); setNotes([]); }
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  const act = async (p: Promise<unknown>) => { onError(null); try { await p; setEditing(null); await load(); } catch (e) { onError(errText(e)); } };
  const shown = (notes ?? []).filter((n) => !q || n.content.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">What the agent remembers between chats. Turning an entry off keeps it but stops the agent from using it.</p>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memory" aria-label="Search memory"
          className="w-56 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm outline-none focus:border-[#333]" />
      </div>
      <section>
        <h2 className="mb-2 text-[15px] font-medium">About you {facts.length ? <span className="text-sm text-dim">· {facts.length}</span> : null}</h2>
        {facts.length === 0 ? <p className="text-sm text-dim">No profile facts.</p> : (
          <div className="flex flex-col gap-2">
            {factGroups(facts, q).map(([group, rows]) => (
              <FactGroup key={group} group={group} rows={rows} filtered={!!q.trim()} openByDefault={!!q || rows.length <= 6} editing={editing} setEditing={setEditing} act={act} />
            ))}
          </div>
        )}
      </section>
      <section>
        <div className="mb-2 flex items-center gap-3">
          <h2 className="flex-1 text-[15px] font-medium">Notes {notes ? <span className="text-sm text-dim">· {notes.length}</span> : null}</h2>
        </div>
        {!notes ? <p className="text-sm text-dim">Loading…</p> : shown.length === 0 ? <p className="text-sm text-dim">No notes.</p> : (
          <ul className="flex flex-col gap-2">
            {shown.map((n) => (
              <li key={n.id} className="rounded-xl border border-line p-3">
                {editing?.kind === "note" && editing.id === n.id ? (
                  <textarea value={editing.text} rows={4} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                    className="w-full rounded-lg border border-line bg-panel p-2 text-[13px] outline-none" />
                ) : <p className={`text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] ${n.disabled ? "text-dim line-through" : ""}`}>{n.content}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-dim">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{n.source} · {formatAgo(n.updatedAt)}{n.tags.length ? ` · ${n.tags.join(", ")}` : ""}{n.workingDir ? ` · ${n.workingDir}` : ""}</span>
                  {editing?.kind === "note" && editing.id === n.id
                    ? <><button className={btn} onClick={() => void act(api.editNote(n.id, { text: editing.text }))}>Save</button><button className={btn} onClick={() => setEditing(null)}>Cancel</button></>
                    : <button className={btn} onClick={() => setEditing({ kind: "note", id: n.id, text: n.content })}>Edit</button>}
                  <button className={btn} onClick={() => void act(api.editNote(n.id, { disabled: !n.disabled }))}>{n.disabled ? "Turn on" : "Turn off"}</button>
                  <button className={`${btn} hover:text-danger`} onClick={() => void act(api.deleteNote(n.id))}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type Editing = { kind: "note"; id: number; text: string } | { kind: "fact"; key: string; text: string } | null;
const small = "shrink-0 whitespace-nowrap rounded-md border border-line px-2 py-0.5 text-[11px] text-muted hover:border-accent hover:text-text";

/** Facts grouped by their key's first word (`foi_build_x` → foi), matching the search. */
function factGroups(facts: ProfileFact[], q: string): Array<[string, ProfileFact[]]> {
  const needle = q.trim().toLowerCase();
  const by = new Map<string, ProfileFact[]>();
  for (const f of facts) {
    if (needle && !`${f.key} ${f.value}`.toLowerCase().includes(needle)) continue;
    const g = /^([a-z0-9]+)[_.-]/i.exec(f.key)?.[1].toLowerCase() ?? "other";
    by.set(g, [...(by.get(g) ?? []), f]);
  }
  const groups = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  // Single-entry groups read better together.
  const singles = groups.filter(([, r]) => r.length === 1).flatMap(([, r]) => r);
  const out = groups.filter(([, r]) => r.length > 1);
  if (singles.length) out.push(["other", singles.sort((a, b) => a.key.localeCompare(b.key))]);
  return out;
}

function FactGroup({ group, rows, filtered, openByDefault, editing, setEditing, act }: {
  group: string; rows: ProfileFact[]; filtered: boolean; openByDefault: boolean; editing: Editing; setEditing: (e: Editing) => void; act: (p: Promise<unknown>) => Promise<void>;
}) {
  const [open, setOpen] = useState(openByDefault);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setOpen(openByDefault); }, [openByDefault]);
  const off = rows.filter((r) => r.disabled).length;
  return (
    <div className="rounded-xl border border-line">
      <div className="flex items-center gap-2 px-3 py-2">
        <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={`text-dim transition-transform ${open ? "rotate-90" : ""}`}>›</span>
          <span className="font-mono text-sm">{group}</span>
          <span className="text-xs text-dim">{rows.length} {rows.length === 1 ? "entry" : "entries"}{off ? ` · ${off} off` : ""}</span>
        </button>
        {rows.length > 1 && <>
          <button className={small} onClick={() => void act(Promise.all(rows.filter((r) => !r.disabled).map((r) => api.editFact(r.key, { disabled: true }))))}>{filtered ? "Turn these off" : "Turn all off"}</button>
          {confirm
            ? <><span className="text-[11px] text-danger">Delete {rows.length}?</span>
                <button className={`${small} border-danger text-danger`} onClick={() => { setConfirm(false); void act(Promise.all(rows.map((r) => api.deleteFact(r.key)))); }}>Delete</button>
                <button className={small} onClick={() => setConfirm(false)}>Cancel</button></>
            : <button className={`${small} hover:border-danger hover:text-danger`} onClick={() => setConfirm(true)}>{filtered ? "Delete these…" : "Delete all…"}</button>}
        </>}
      </div>
      {open && (
        <ul className="flex flex-col divide-y divide-line border-t border-line">
          {rows.map((f) => <FactRow key={f.key} f={f} editing={editing} setEditing={setEditing} act={act} />)}
        </ul>
      )}
    </div>
  );
}

function FactRow({ f, editing, setEditing, act }: { f: ProfileFact; editing: Editing; setEditing: (e: Editing) => void; act: (p: Promise<unknown>) => Promise<void> }) {
  const [more, setMore] = useState(false);
  const isEditing = editing?.kind === "fact" && editing.key === f.key;
  const hashy = /^[0-9a-f]{16,}\b/i.test(f.value.trim());
  const long = f.value.length > 220;
  return (
    <li className="flex items-start gap-3 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="font-mono text-[11px] text-dim [overflow-wrap:anywhere]" title={f.key}>{f.key}</div>
        {isEditing ? (
          <textarea value={editing.text} rows={Math.min(6, Math.max(2, Math.ceil(editing.text.length / 70)))} autoFocus
            onChange={(e) => setEditing({ kind: "fact", key: f.key, text: e.target.value })}
            className="mt-1 w-full rounded-lg border border-line bg-panel px-2 py-1 text-[13px] outline-none focus:border-[#333]" />
        ) : (
          <div className={`mt-0.5 text-[13px] [overflow-wrap:anywhere] ${hashy ? "font-mono text-xs" : ""} ${f.disabled ? "text-dim line-through" : ""} ${long && !more ? "line-clamp-3" : ""}`}>{f.value}</div>
        )}
        {long && !isEditing && <button className="mt-0.5 text-[11px] text-dim hover:text-muted" onClick={() => setMore(!more)}>{more ? "Less" : "More"}</button>}
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-3">
        {isEditing
          ? <><button className={small} onClick={() => void act(api.editFact(f.key, { value: editing.text }))}>Save</button><button className={small} onClick={() => setEditing(null)}>Cancel</button></>
          : <button className={small} onClick={() => setEditing({ kind: "fact", key: f.key, text: f.value })}>Edit</button>}
        <button className={small} onClick={() => void act(api.editFact(f.key, { disabled: !f.disabled }))}>{f.disabled ? "Turn on" : "Turn off"}</button>
        <button className={`${small} hover:border-danger hover:text-danger`} onClick={() => void act(api.deleteFact(f.key))}>Delete</button>
      </div>
    </li>
  );
}

function SkillsTab({ onError }: { onError: (e: string | null) => void }) {
  const [list, setList] = useState<Skill[] | null>(null);
  const [disabled, setDisabled] = useState<string[]>([]);
  const load = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([api.skills(), api.getConfig()]);
      setList(s.sort((a, b) => a.name.localeCompare(b.name)));
      setDisabled(((c.config as { skills?: { disabled?: string[] } }).skills?.disabled) ?? []);
    } catch (e) { onError(errText(e)); setList([]); }
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  const toggle = async (name: string) => {
    onError(null);
    const next = disabled.includes(name) ? disabled.filter((n) => n !== name) : [...disabled, name];
    try { await api.patchConfig({ skills: { disabled: next } }); setDisabled(next); } catch (e) { onError(errText(e)); }
  };
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 px-6 py-6">
      <p className="text-sm text-muted">Skills the agent can load when a task calls for them. Turned-off skills stay installed. Changes apply to new turns.</p>
      {!list ? <p className="text-sm text-dim">Loading…</p> : (
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
          {list.map((s) => {
            const off = disabled.includes(s.name);
            return (
              <li key={s.name} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm"><span className={off ? "text-dim" : "font-medium"}>{s.name}</span><span className="text-[11px] text-dim">{s.source}</span>
                    {s.dangerous && <span className="rounded-full bg-[#2a1212] px-2 text-[10px] text-danger">runs commands</span>}</div>
                  <p className="text-xs text-muted">{s.description}</p>
                </div>
                <button role="switch" aria-checked={!off} aria-label={`Use ${s.name}`} onClick={() => void toggle(s.name)}
                  className={`mt-1 h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors ${!off ? "bg-accent-strong" : "bg-raised"}`}>
                  <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${!off ? "translate-x-4" : ""}`} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Saved prompts, used by typing `/name` in the message box. Kept on this machine. */
function PromptsTab() {
  const [list, setList] = useState<prefs.Snippet[]>(() => prefs.snippets());
  const save = (next: prefs.Snippet[]) => { setList(next); prefs.setSnippets(next); };
  const clean = (n: string) => n.toLowerCase().replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const taken = list.some((s) => s.name === clean(name));
  return (
    <div className="mx-auto max-w-3xl px-6 py-6">
      <p className="mb-4 text-sm text-muted">Type <span className="font-mono text-accent">/</span> at the start of the message box to pick one. Ctrl+= and Ctrl+- change the text size, Ctrl+0 resets it; Ctrl+F finds text in the open chat.</p>
      <div className="flex flex-col gap-2">
        {list.map((s, i) => (
          <div key={s.name} className="rounded-xl border border-line bg-panel p-3">
            <div className="mb-1.5 flex items-center gap-2">
              <span className="font-mono text-sm text-accent">/{s.name}</span>
              <button className={`${btn} ml-auto`} disabled={i === 0} onClick={() => { const n = [...list]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; save(n); }}>Up</button>
              <button className={btn} onClick={() => save(list.filter((x) => x.name !== s.name))}>Delete</button>
            </div>
            <textarea value={s.text} rows={2} onChange={(e) => save(list.map((x) => x.name === s.name ? { ...x, text: e.target.value } : x))}
              className="w-full resize-y rounded-lg border border-line bg-ink px-2.5 py-1.5 text-[13px] outline-none focus:border-[#333]" />
          </div>
        ))}
      </div>
      <form className="mt-5 rounded-xl border border-dashed border-line p-3" onSubmit={(e) => {
        e.preventDefault();
        if (!clean(name) || !text.trim() || taken) return;
        save([...list, { name: clean(name), text: text.trim() }]); setName(""); setText("");
      }}>
        <div className="mb-2 flex items-center gap-2">
          <span className="font-mono text-sm text-dim">/</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="name" aria-label="Prompt name"
            className="w-40 rounded-lg border border-line bg-ink px-2.5 py-1 font-mono text-sm outline-none focus:border-[#333]" />
          {taken && <span className="text-xs text-danger">That name is taken</span>}
          <button type="button" className={`${btn} ml-auto`} onClick={() => save(prefs.DEFAULT_SNIPPETS)}>Reset to the starting prompts</button>
        </div>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="The text it puts in the message box" aria-label="Prompt text"
          className="w-full resize-y rounded-lg border border-line bg-ink px-2.5 py-1.5 text-[13px] outline-none focus:border-[#333]" />
        <button type="submit" disabled={!clean(name) || !text.trim() || taken} className="mt-2 rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-ink disabled:bg-raised disabled:text-dim">Add prompt</button>
      </form>
    </div>
  );
}
