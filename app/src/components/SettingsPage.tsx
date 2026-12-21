import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import type { MemoryNote, ProfileFact, Skill } from "../api";
import { formatAgo } from "../projects";
import { Connections } from "./Connections";
import { PluginsTab } from "./PluginsTab";
import * as prefs from "../prefs";

type Tab = "connections" | "plugins" | "memory" | "skills" | "prompts";
const TABS: Array<{ id: Tab; label: string }> = [{ id: "connections", label: "Connections" }, { id: "plugins", label: "Plugins" }, { id: "memory", label: "Memory" }, { id: "skills", label: "Skills" }, { id: "prompts", label: "Prompts" }];
const btn = "rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

/** Settings: the agent's connections, its memory and its skills, all shared with Forgeworks AI. */
export function SettingsPage({ busy, onError }: { busy: boolean; onError: (e: string | null) => void }) {
  const [tab, setTab] = useState<Tab>("connections");
  return (
    <div>
      <div className="mx-auto flex max-w-3xl gap-1 border-b border-line px-6 pt-6" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3.5 py-2 text-sm ${tab === t.id ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}>{t.label}</button>
        ))}
      </div>
      {tab === "connections" && <Connections busy={busy} onError={onError} />}
      {tab === "plugins" && <PluginsTab onError={onError} />}
      {tab === "memory" && <MemoryTab onError={onError} />}
      {tab === "skills" && <SkillsTab onError={onError} />}
      {tab === "prompts" && <PromptsTab />}
    </div>
  );
}

function MemoryTab({ onError }: { onError: (e: string | null) => void }) {
  const [notes, setNotes] = useState<MemoryNote[] | null>(null);
  const [facts, setFacts] = useState<ProfileFact[]>([]);
  const [editing, setEditing] = useState<{ kind: "note"; id: number; text: string } | { kind: "fact"; key: string; text: string } | null>(null);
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
      <p className="text-sm text-muted">What the agent remembers between chats. Turning an entry off keeps it but stops the agent from using it.</p>
      <section>
        <h2 className="mb-2 text-[15px] font-medium">About you</h2>
        {facts.length === 0 ? <p className="text-sm text-dim">No profile facts.</p> : (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {facts.map((f) => (
              <li key={f.key} className="flex items-start gap-3 px-3 py-2 text-sm">
                <span className="w-40 shrink-0 font-mono text-xs text-dim">{f.key}</span>
                {editing?.kind === "fact" && editing.key === f.key ? (
                  <span className="flex flex-1 gap-2">
                    <input value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 py-1 text-sm outline-none" />
                    <button className={btn} onClick={() => void act(api.editFact(f.key, { value: editing.text }))}>Save</button>
                  </span>
                ) : <span className={`flex-1 ${f.disabled ? "text-dim line-through" : ""}`}>{f.value}</span>}
                <button className={btn} onClick={() => setEditing({ kind: "fact", key: f.key, text: f.value })}>Edit</button>
                <button className={btn} onClick={() => void act(api.editFact(f.key, { disabled: !f.disabled }))}>{f.disabled ? "Turn on" : "Turn off"}</button>
                <button className={`${btn} hover:text-danger`} onClick={() => void act(api.deleteFact(f.key))}>Delete</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <div className="mb-2 flex items-center gap-3">
          <h2 className="flex-1 text-[15px] font-medium">Notes {notes ? <span className="text-sm text-dim">· {notes.length}</span> : null}</h2>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter notes" className="w-56 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm outline-none focus:border-[#333]" />
        </div>
        {!notes ? <p className="text-sm text-dim">Loading…</p> : shown.length === 0 ? <p className="text-sm text-dim">No notes.</p> : (
          <ul className="flex flex-col gap-2">
            {shown.map((n) => (
              <li key={n.id} className="rounded-xl border border-line p-3">
                {editing?.kind === "note" && editing.id === n.id ? (
                  <textarea value={editing.text} rows={4} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                    className="w-full rounded-lg border border-line bg-panel p-2 text-[13px] outline-none" />
                ) : <p className={`text-[13px] whitespace-pre-wrap ${n.disabled ? "text-dim line-through" : ""}`}>{n.content}</p>}
                <div className="mt-2 flex items-center gap-2 text-[11px] text-dim">
                  <span className="flex-1">{n.source} · {formatAgo(n.updatedAt)}{n.tags.length ? ` · ${n.tags.join(", ")}` : ""}{n.workingDir ? ` · ${n.workingDir}` : ""}</span>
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
