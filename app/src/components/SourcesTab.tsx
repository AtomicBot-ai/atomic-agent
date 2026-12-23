import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../api";
import type { EditState, StoredSources } from "../api";
import { formatAgo, formatBytes, groupSources, nameInGroup, type Project, type SourceGroup, type Sources } from "../projects";
import { IconChevron, IconFile, IconPlus, IconX } from "../icons";
import { Dialog } from "./ProjectPage";
import { Select } from "./Select";

type Lesson = NonNullable<StoredSources["lessons"]>[number];
const KINDS: Lesson["kind"][] = ["convention", "fix", "avoid", "observation"];
const btn = "rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

function Toggle({ on, label, help, onChange }: { on: boolean; label: string; help: string; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1.5">
      <button role="switch" aria-checked={on} onClick={() => onChange(!on)}
        className={`mt-0.5 h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors ${on ? "bg-accent-strong" : "bg-raised"}`}>
        <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${on ? "translate-x-4" : ""}`} />
      </button>
      <span className="text-sm"><span className="text-text">{label}</span><span className="block text-xs text-dim">{help}</span></span>
    </label>
  );
}

/** A project's sources, saved in the record Forgeworks AI uses, with the same rules. */
export function SourcesTab({ project }: { project: Project }) {
  const [list, setList] = useState<Sources | null>(null);
  const [data, setData] = useState<StoredSources | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [added, setAdded] = useState<api.AddedFiles | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [l, d] = await Promise.all([api.projectSources(project.id), api.sourcesGet(project.id)]);
      setList(l); setData(d); setNotes(d.notes); setLessons(d.lessons ?? []);
    } catch (e) { setError(errText(e)); }
  }, [project.id]);
  useEffect(() => { void load(); }, [load]);
  const groups = useMemo(() => (list ? groupSources(list.files) : []), [list]);

  const save = async (next: StoredSources, message = "Saved") => {
    setError(null);
    try {
      const d = await api.sourcesSave(project.id, next);
      setData(d); setLessons(d.lessons ?? []); setNotes(d.notes);
      setList(await api.projectSources(project.id));
      setSaved(message); setTimeout(() => setSaved(null), 1500);
    } catch (e) { setError(errText(e)); }
  };
  if (error && !data) return <p className="text-sm text-danger">{error}</p>;
  if (!list || !data) return <p className="text-sm text-dim">Loading sources…</p>;

  const add = async () => {
    setError(null); setAdded(null); setImporting(true);
    try {
      const r = await api.sourcesAdd(project.id);
      if (!r) return;
      const [l, d] = await Promise.all([api.projectSources(project.id), api.sourcesGet(project.id)]);
      setList(l); setData(d); setAdded(r);
    } catch (e) { setError(errText(e)); } finally { setImporting(false); }
  };
  const setFile = (name: string, change: "pin" | "unpin" | "remove") => {
    const files = change === "remove" ? data.files.filter((f) => f.name !== name)
      : data.files.map((f) => (f.name === name ? { ...f, pinned: change === "pin" } : f));
    void save({ ...data, files });
  };
  const removeGroup = (g: SourceGroup) => {
    const gone = new Set(g.files.map((f) => f.name));
    void save({ ...data, files: data.files.filter((f) => !gone.has(f.name)) }, `Removed ${g.label}`);
  };
  const show = (name: string) => api.sourceText(project.id, name).then((text) => setPreview({ name, text })).catch((e) => setError(errText(e)));
  const lessonsDirty = JSON.stringify(lessons) !== JSON.stringify(data.lessons ?? []);

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-line p-4">
        <Toggle on={data.automatic} label="Use in chats" help="Add matching excerpts, notes and lessons to this project's messages, as Forgeworks AI does."
          onChange={(v) => void save({ ...data, automatic: v })} />
        <Toggle on={!!data.extract} label="Unpack attached ZIPs" help="A ZIP attached in this project's chats is unpacked into a new Imported-XXXXXX folder and its text files linked."
          onChange={(v) => void save({ ...data, extract: v })} />
        <Toggle on={!!data.checkpoint} label="Checkpoint changed files" help="Keep the earlier text of a linked file a turn or the editor changes, so it can be restored."
          onChange={(v) => void save({ ...data, checkpoint: v })} />
      </section>

      <section>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Notes the agent sees with the excerpts</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={8192}
            className="rounded-xl border border-line bg-panel p-3 text-[13px] outline-none focus:border-[#333]" />
        </label>
        {notes !== data.notes && <button className={`${btn} mt-2`} onClick={() => void save({ ...data, notes })}>Save notes</button>}
      </section>

      <section>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-sm text-muted">{data.files.length} {data.files.length === 1 ? "file" : "files"}</h3>
          {saved && <span className="text-xs text-accent">{saved}</span>}
          <button className={btn} disabled={importing} onClick={() => void add()}>{importing ? "Adding…" : "Add files…"}</button>
        </div>
        {added && (
          <div role="status" className="mt-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-muted">
            {added.folders.map((f) => <p key={f}>Unpacked into <span className="font-mono text-fg">{f}</span></p>)}
            {added.copied.length > 0 && <p>Copied into the project: <span className="font-mono text-fg">{added.copied.join(", ")}</span></p>}
            <p>{added.linked} {added.linked === 1 ? "file" : "files"} added to Sources</p>
            {added.notes.map((n) => <p key={n} className="text-dim">{n}</p>)}
          </div>
        )}
        {groups.length === 0 && <p className="mt-4 text-center text-sm text-dim">No sources yet. Add files from anywhere: ZIPs are unpacked and other files are copied into the project.</p>}
        <div className="mt-3 flex flex-col gap-2">
          {groups.map((g) => (
            <Group key={g.key} group={g} expanded={open.has(g.key)} onShow={show} onEdit={setEditing} onFile={setFile} onRemove={() => removeGroup(g)}
              onToggle={() => setOpen((s) => { const n = new Set(s); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })} />
          ))}
        </div>
      </section>

      <section>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-sm text-muted">Lessons <span className="text-dim">· up to three that match go with each message; conventions always</span></h3>
          <button className={btn} disabled={lessons.length >= 100} onClick={() => setLessons([...lessons, { kind: "convention", text: "", enabled: true }])}>
            <IconPlus className="mr-1 inline h-3 w-3" />Add lesson
          </button>
        </div>
        <ul className="mt-2 flex flex-col gap-2">
          {lessons.map((l, i) => (
            <li key={i} className="flex items-start gap-2">
              <input type="checkbox" checked={l.enabled} aria-label="Use this lesson" className="mt-2.5 accent-[#22c55e]"
                onChange={(e) => setLessons(lessons.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))} />
              <Select label="Lesson kind" value={l.kind} onChange={(v) => setLessons(lessons.map((x, j) => (j === i ? { ...x, kind: v as Lesson["kind"] } : x)))} className="mt-0.5 w-32 text-xs">
                {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
              <textarea value={l.text} rows={2} maxLength={1200} onChange={(e) => setLessons(lessons.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-[13px] outline-none focus:border-[#333]" />
              <button aria-label="Delete lesson" className="mt-1.5 rounded p-1 text-dim hover:text-danger" onClick={() => setLessons(lessons.filter((_, j) => j !== i))}><IconX className="h-3.5 w-3.5" /></button>
            </li>
          ))}
          {lessons.length === 0 && <li className="text-sm text-dim">No lessons saved.</li>}
        </ul>
        {lessonsDirty && (
          <div className="mt-2 flex gap-2">
            <button className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-ink hover:bg-[#4ade80]"
              onClick={() => void save({ ...data, lessons: lessons.filter((l) => l.text.trim()) }, "Lessons saved")}>Save lessons</button>
            <button className={btn} onClick={() => setLessons(data.lessons ?? [])}>Discard changes</button>
          </div>
        )}
      </section>

      {error && <p className="text-sm text-danger">{error}</p>}
      {preview && (
        <Dialog title={preview.name} wide onClose={() => setPreview(null)}>
          <pre className="max-h-[65vh] overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted">{preview.text || "(empty)"}</pre>
        </Dialog>
      )}
      {editing && <Editor project={project} name={editing} onClose={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function Group({ group, expanded, onToggle, onShow, onEdit, onFile, onRemove }: {
  group: SourceGroup; expanded: boolean; onToggle: () => void; onShow: (name: string) => void; onEdit: (name: string) => void;
  onFile: (name: string, change: "pin" | "unpin" | "remove") => void; onRemove: () => void;
}) {
  const missing = group.files.filter((f) => f.unavailable).length;
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="rounded-xl border border-line">
      <div className="flex items-center gap-2 px-4 py-3 hover:bg-panel">
        <button onClick={onToggle} aria-expanded={expanded} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <IconChevron className={`h-4 w-4 text-muted transition-transform ${expanded ? "rotate-90" : ""}`} />
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${group.kind === "zip" ? "bg-accent-soft text-accent" : "bg-raised text-muted"}`}>
            {group.kind === "zip" ? "ZIP" : group.kind === "folder" ? "Folder" : "Files"}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm">{group.label}</span>
          {missing > 0 && <span className="text-xs text-warn">{missing} missing</span>}
          <span className="shrink-0 text-xs text-dim">{group.files.length} · {formatBytes(group.bytes)}</span>
        </button>
        {confirm ? (
          <span className="flex shrink-0 items-center gap-1 text-xs">
            <button className="rounded px-1.5 py-0.5 text-danger hover:bg-raised" onClick={onRemove}>Remove {group.files.length}</button>
            <button className="rounded px-1.5 py-0.5 text-muted hover:bg-raised" onClick={() => setConfirm(false)}>Keep</button>
          </span>
        ) : <button title="Remove this group from the sources (files stay on disk)" className="shrink-0 rounded p-1 text-dim hover:text-danger" onClick={() => setConfirm(true)}><IconX className="h-3.5 w-3.5" /></button>}
      </div>
      {expanded && (
        <ul className="max-h-80 overflow-y-auto border-t border-line py-1">
          {group.files.map((f) => (
            <li key={f.name} className="group flex items-center gap-2 px-4 py-1 text-[13px] hover:bg-panel">
              <IconFile className="h-3.5 w-3.5 shrink-0 text-dim" />
              <button onClick={() => onShow(f.name)} disabled={f.unavailable} title={f.name} className="min-w-0 flex-1 truncate text-left font-mono disabled:opacity-60">{nameInGroup(f, group)}</button>
              {f.linked && !f.unavailable && <button className="rounded px-1.5 text-[11px] text-muted hover:bg-raised hover:text-text" onClick={() => onEdit(f.name)}>Edit</button>}
              <button className={`rounded px-1.5 text-[11px] hover:bg-raised ${f.pinned ? "text-accent" : "text-dim hover:text-text"}`} title="Pinned files always go with this project's messages"
                onClick={() => onFile(f.name, f.pinned ? "unpin" : "pin")}>{f.pinned ? "pinned" : "pin"}</button>
              {f.linked && <span className="text-[11px] text-muted">{f.unavailable ? "missing" : "linked"}</span>}
              <span className="w-14 shrink-0 text-right text-[11px] text-dim">{f.unavailable ? "" : formatBytes(f.bytes)}</span>
              <button aria-label={`Remove ${f.name}`} className="rounded p-0.5 text-dim opacity-0 group-hover:opacity-100 hover:text-danger" onClick={() => onFile(f.name, "remove")}><IconX className="h-3 w-3" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Edit a linked file; every save keeps the earlier text as a checkpoint (shared with Forgeworks AI's editor). */
function Editor({ project, name, onClose }: { project: Project; name: string; onClose: () => void }) {
  const [st, setSt] = useState<EditState | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.sourceEdit(project.id, name).then((s) => { setSt(s); setText(s.text); }).catch((e) => setError(errText(e)));
  }, [project.id, name]);
  const save = async () => {
    if (!st) return;
    setSaving(true); setError(null);
    try { const s = await api.sourceEdit(project.id, name, { revision: st.revision, text }); setSt(s); setText(s.text); }
    catch (e) { setError(errText(e)); }
    setSaving(false);
  };
  const view = async (id: string) => {
    try { const s = await api.sourceEdit(project.id, name, { checkpoint: id }); setViewing({ id, text: s.prior ?? "" }); }
    catch (e) { setError(errText(e)); }
  };
  return (
    <Dialog title={name} wide onClose={onClose}>
      {!st ? <p className="text-sm text-dim">{error ?? "Opening…"}</p> : (
        <div className="flex gap-4">
          <div className="min-w-0 flex-1">
            {viewing ? (
              <>
                <div className="mb-2 flex items-center gap-2 text-xs text-muted">
                  <span className="flex-1">Earlier text from {formatAgo(Number(viewing.id.slice(0, 13)))} (read-only)</span>
                  <button className={btn} onClick={() => { setText(viewing.text); setViewing(null); }}>Restore into editor</button>
                  <button className={btn} onClick={() => setViewing(null)}>Back</button>
                </div>
                <pre className="h-[58vh] overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted">{viewing.text}</pre>
              </>
            ) : (
              <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
                className="h-[62vh] w-full resize-none rounded-lg border border-line bg-ink p-3 font-mono text-[12px] leading-relaxed outline-none focus:border-[#333]" />
            )}
            {error && <p className="mt-2 text-xs text-danger">{error}</p>}
            {!viewing && (
              <div className="mt-3 flex items-center gap-2">
                <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim"
                  disabled={saving || text === st.text} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
                <span className="text-xs text-dim">The earlier text is kept as a checkpoint.</span>
              </div>
            )}
          </div>
          <aside className="w-52 shrink-0">
            <h4 className="mb-2 text-xs font-medium text-dim uppercase">Checkpoints</h4>
            {st.history.length === 0 ? <p className="text-xs text-dim">None yet.</p> : (
              <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
                {st.history.map((h) => (
                  <li key={h.id}>
                    <button onClick={() => void view(h.id)} className={`w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-raised ${viewing?.id === h.id ? "bg-raised text-text" : "text-muted"}`}>
                      Before the change {formatAgo(h.time)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}
    </Dialog>
  );
}
