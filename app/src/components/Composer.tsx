import { useEffect, useRef, useState } from "react";
import { IconClip, IconFile, IconSend, IconStop, IconX } from "../icons";
import * as api from "../api";
import type { AttachResult, CodingMode, ReasoningLevel } from "../api";
import { composeMessage, type SavedAttachment } from "../attachments";
import { mentionAt } from "../mentions";
import * as prefs from "../prefs";

interface Chip { id: string; name: string; status: "saving" | "ready" | "error"; saved?: SavedAttachment; error?: string; devFolder?: string; note?: string }
const MODE_LABEL: Record<CodingMode, string> = { default: "Ask", plan: "Plan", auto: "Auto" };
const MODE_TITLE: Record<CodingMode, string> = {
  default: "Ask before changes, as set in the agent's approval level",
  plan: "Plan only: the agent reads and proposes, and makes no changes",
  auto: "Auto: the agent goes ahead with routine edits and commands",
};

const LEVEL_LABEL: Record<ReasoningLevel, string> = { auto: "Auto", low: "Low", medium: "Medium", high: "High" };

/** Message box. While a turn runs, Enter steers it; the square button stops it. */
export function Composer({ busy, disabled, onSend, onSteer, onStop, hint, levels = [], level = "auto", onLevel, projectId, mode = "default", onMode, prefill, sessionId, isPrivate = false, insert, onQueue, queued = [], onUnqueue }: {
  busy: boolean;
  /** Text added at the start of the box (a quote); a new `n` adds it again. */
  insert?: { text: string; n: number };
  /** While a turn runs: keep a message to send when it ends. */
  onQueue?: (text: string) => void;
  queued?: string[];
  onUnqueue?: (index: number) => void;
  /** A private chat keeps no draft and no message history on this machine. */
  isPrivate?: boolean;
  /** The chat, for the `@` file list (null for a new chat). */
  sessionId?: string | null;
  /** Text put back in the box (after a rewind); a new `n` puts it again. */
  prefill?: { text: string; n: number };
  /** The chat's project: an attached ZIP is unpacked into it when its sources say so. */
  projectId?: string | null;
  mode?: CodingMode;
  onMode?: (m: CodingMode) => void;
  /** Reasoning levels the active model takes; the switch shows only when there is a choice. */
  levels?: ReasoningLevel[];
  level?: ReasoningLevel;
  onLevel?: (l: ReasoningLevel) => void;
  /** A short line about how this draft will be sent, or null. */
  hint?: (text: string) => string | null;
  disabled: boolean;
  onSend: (text: string) => void;
  onSteer: (text: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  useEffect(() => { if (prefill) setText(prefill.text); }, [prefill?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!insert) return;
    setText((t) => insert.text + t);
    setTimeout(() => { const el = ref.current; el?.focus(); const end = el?.value.length ?? 0; el?.setSelectionRange(end, end); }, 0);
  }, [insert?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Each chat keeps its unsent draft; switching chats puts it back.
  const draftKey = `fw.draft.${sessionId ?? "new"}`;
  const loaded = useRef(draftKey);
  useEffect(() => {
    loaded.current = draftKey;
    try { setText(localStorage.getItem(draftKey) ?? ""); } catch { setText(""); }
  }, [draftKey]);
  useEffect(() => {
    if (loaded.current !== draftKey) return;
    try { if (text && !isPrivate) localStorage.setItem(draftKey, text); else localStorage.removeItem(draftKey); } catch { /* no storage */ }
  }, [text, draftKey]);
  // Up in an empty box brings back earlier messages, newest first.
  const recall = useRef(-1);
  // `/name` at the start of the box lists the saved prompts and the slash commands (own and plugins').
  type SlashItem = prefs.Snippet & { command?: api.CommandRow };
  const [slash, setSlash] = useState<{ list: SlashItem[]; active: number } | null>(null);
  const commands = useRef<{ key: string; at: number; rows: api.CommandRow[] }>({ key: "", at: 0, rows: [] });
  const loadCommands = async () => {
    const key = sessionId ?? "";
    if (commands.current.key === key && Date.now() - commands.current.at < 30_000) return commands.current.rows;
    const rows = await api.listCommands(sessionId ?? null).catch(() => [] as api.CommandRow[]);
    commands.current = { key, at: Date.now(), rows };
    return rows;
  };
  const updateSlash = (value: string) => {
    const q = prefs.slashAt(value);
    if (q === null) { setSlash(null); return; }
    const snips: SlashItem[] = prefs.matchSnippets(prefs.snippets(), q);
    const build = (rows: api.CommandRow[]) => {
      const cmd = rows.filter((c) => c.name.toLowerCase().includes(q) || c.command.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
        .map((c): SlashItem => ({ name: c.name, text: c.description || (c.source === "plugin" ? "Plugin command" : "Command"), command: c }));
      const list = [...snips, ...cmd].slice(0, 10);
      setSlash(list.length ? { list, active: 0 } : null);
    };
    build(commands.current.rows);
    void loadCommands().then((rows) => { if (prefs.slashAt(ref.current?.value ?? "") === q) build(rows); });
  };
  const insertSnippet = (sn: SlashItem) => {
    const next = sn.command ? `/${sn.name} ` : sn.text;
    setText(next);
    setSlash(null);
    setTimeout(() => { const el = ref.current; el?.focus(); el?.setSelectionRange(next.length, next.length); }, 0);
  };
  // A typed `/command args` is rendered by the agent and sent as its text.
  const [rendering, setRendering] = useState<string | null>(null);
  const sendCommand = async (t: string): Promise<boolean> => {
    const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(t);
    if (!m) return false;
    const rows = await loadCommands();
    const row = rows.find((c) => c.name === m[1]);
    if (!row) return false;
    setRendering(`Running /${row.name}…`);
    try {
      const out = await api.renderCommand(row.name, (m[2] ?? "").trim(), sessionId ?? null);
      setRendering(null);
      if (!isPrivate) prefs.remember(t);
      onSend(composeMessage(out.text, ready.map((c) => c.saved!), ready.flatMap((c) => (c.devFolder ? [c.devFolder] : []))));
      setText(""); setChips([]);
    } catch (e) { setRendering(`/${row.name}: ${e}`); }
    return true;
  };
  const project = useRef(projectId);
  project.current = projectId;
  const take = async (results: AttachResult[]) => {
    for (const r of results) {
      const id = `${Date.now()}-${Math.random()}`;
      if (!r.saved) { setChips((c) => [...c, { id, name: r.name, status: "error", error: r.error ?? "Not attached" }]); continue; }
      const chip: Chip = { id, name: r.saved.name.replace(/^\d{6}-/, ""), status: "ready", saved: r.saved };
      if (project.current && /\.zip$/i.test(r.saved.path)) {
        chip.status = "saving";
        setChips((c) => [...c, chip]);
        try {
          const dev = await api.attachDevelop(project.current, r.saved.path);
          setChips((c) => c.map((x) => x.id === id ? { ...x, status: "ready", devFolder: dev?.directory, note: dev ? `unpacked to ${dev.directory} · ${dev.added} sources` : undefined } : x));
        } catch (e) {
          setChips((c) => c.map((x) => x.id === id ? { ...x, status: "ready", note: `not unpacked: ${e}` } : x));
        }
      } else setChips((c) => [...c, chip]);
    }
  };
  useEffect(() => {
    const off = api.onAttachDropped((r) => void take(r));
    return () => { void off.then((f) => f()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = (chip: Chip) => {
    setChips((c) => c.filter((x) => x.id !== chip.id));
    if (chip.saved && !chip.devFolder) void api.attachDiscard(chip.saved.path).catch(() => {});
  };
  const ready = chips.filter((c) => c.status === "ready" && c.saved);
  // The `@` file list: files of the chat's folder matching the word at the caret.
  const [mention, setMention] = useState<{ start: number; query: string; files: string[]; active: number } | null>(null);
  const look = useRef(0);
  const updateMention = (value: string, caret: number) => {
    const at = mentionAt(value, caret);
    if (!at) { setMention(null); return; }
    const n = ++look.current;
    setTimeout(() => {
      if (n !== look.current) return;
      api.mentionList(sessionId ?? null, projectId ?? null, at.query)
        .then((files) => { if (n === look.current) setMention(files.length ? { ...at, files: files.slice(0, 8), active: 0 } : null); })
        .catch(() => setMention(null));
    }, 120);
  };
  const insertMention = (path: string) => {
    if (!mention) return;
    const el = ref.current;
    const caret = el?.selectionStart ?? text.length;
    const next = text.slice(0, mention.start) + "@" + path + " " + text.slice(caret);
    setText(next);
    setMention(null);
    const pos = mention.start + path.length + 2;
    setTimeout(() => { el?.focus(); el?.setSelectionRange(pos, pos); }, 0);
  };
  const paste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length || busy) return;
    e.preventDefault();
    for (const f of files.slice(0, 10)) {
      if (f.size > 20 * 1024 * 1024) { void take([{ name: f.name || "pasted file", error: "Files can be up to 20 MB" }]); continue; }
      const name = f.name && f.name !== "image.png" ? f.name : `pasted-${new Date().toISOString().replace(/[:.]/g, "-")}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`;
      try { void take([await api.attachBytes(name, new Uint8Array(await f.arrayBuffer()))]); }
      catch (err) { void take([{ name, error: String(err) }]); }
    }
  };
  const saving = chips.some((c) => c.status === "saving");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 260) + "px";
  }, [text]);
  const submit = () => {
    const t = text.trim();
    if (disabled || saving) return;
    if (busy) { if (t) { onSteer(t); setText(""); } return; }
    if (!t && !ready.length) return;
    if (t.startsWith("/")) {
      if (rendering?.startsWith("Running")) return;
      void sendCommand(t).then((handled) => { if (!handled) plainSend(t); });
      return;
    }
    plainSend(t);
  };
  const plainSend = (t: string) => {
    if (t && !isPrivate) prefs.remember(t);
    recall.current = -1;
    onSend(composeMessage(t, ready.map((c) => c.saved!), ready.flatMap((c) => (c.devFolder ? [c.devFolder] : []))));
    setText("");
    setChips([]);
  };
  return (
    <div className="relative rounded-3xl border border-line bg-panel px-4 pt-3 pb-2 focus-within:border-[#2f2f2f]">
      {queued.length > 0 && (
        <div className="mb-2 flex flex-col gap-1">
          {queued.map((q, i) => (
            <div key={i} className="flex items-center gap-2 rounded-lg border border-dashed border-line px-2.5 py-1 text-xs text-muted">
              <span className="shrink-0 text-[10px] tracking-wide text-dim uppercase">Queued {i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{q}</span>
              <button aria-label="Remove queued message" className="shrink-0 hover:text-danger" onClick={() => onUnqueue?.(i)}><IconX className="h-3 w-3" /></button>
            </div>
          ))}
        </div>
      )}
      {chips.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {chips.map((c) => (
            <span key={c.id} title={c.error ?? c.note ?? c.saved?.path}
              className={`flex max-w-[260px] items-center gap-1.5 rounded-lg border px-2 py-1 text-xs ${c.status === "error" ? "border-[#5a2323] text-danger" : "border-line text-muted"}`}>
              <IconFile className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{c.name}</span>
              {c.status === "saving" && <span className="fw-pulse h-1.5 w-1.5 rounded-full bg-accent" />}
              {c.status === "error" && <span className="truncate">· {c.error}</span>}
              {c.devFolder && <span className="shrink-0 text-accent">· {c.devFolder}</span>}
              <button aria-label={`Remove ${c.name}`} onClick={() => remove(c)} className="shrink-0 rounded hover:text-text"><IconX className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
      <textarea ref={ref} rows={1} value={text} disabled={disabled}
        placeholder={disabled ? "The agent is not ready" : busy ? "Send to steer this turn…" : "Message Forgeworks"}
        className="block max-h-[260px] w-full resize-none bg-transparent text-[15px] text-text placeholder:text-dim outline-none focus-visible:outline-none"
        onChange={(e) => { setText(e.target.value); recall.current = -1; if (rendering && !rendering.startsWith("Running")) setRendering(null); updateSlash(e.target.value); updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onPaste={(e) => void paste(e)}
        onKeyDown={(e) => {
          if (slash) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const d = e.key === "ArrowDown" ? 1 : -1;
              setSlash({ ...slash, active: (slash.active + d + slash.list.length) % slash.list.length });
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertSnippet(slash.list[slash.active]); return; }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSlash(null); return; }
          }
          if (!mention && (e.key === "ArrowUp" || e.key === "ArrowDown") && (text === "" || recall.current >= 0)) {
            const past = prefs.sent();
            const at = recall.current + (e.key === "ArrowUp" ? 1 : -1);
            if (e.key === "ArrowUp" && at >= past.length) return;
            e.preventDefault();
            recall.current = at;
            setText(at >= 0 ? past[at] : "");
            return;
          }
          if (mention) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const d = e.key === "ArrowDown" ? 1 : -1;
              setMention({ ...mention, active: (mention.active + d + mention.files.length) % mention.files.length });
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(mention.files[mention.active]); return; }
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMention(null); return; }
          }
          if (e.key === "Enter" && e.altKey && busy && onQueue && text.trim()) { e.preventDefault(); onQueue(text.trim()); setText(""); return; }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }} />
      {slash && (
        <ul role="listbox" aria-label="Saved prompts and commands" className="absolute bottom-full left-4 z-30 mb-2 w-[min(560px,90%)] rounded-xl border border-line bg-panel p-1 shadow-xl">
          {slash.list.map((sn, i) => (
            <li key={sn.name} role="option" aria-selected={i === slash.active} onMouseDown={(e) => { e.preventDefault(); insertSnippet(sn); }}
              onMouseEnter={() => setSlash({ ...slash, active: i })}
              className={`flex cursor-pointer gap-3 rounded-md px-2.5 py-1.5 text-[13px] ${i === slash.active ? "bg-raised text-text" : "text-muted"}`}>
              <span className="shrink-0 font-mono text-accent">/{sn.name}</span>
              {sn.command?.argumentHint && <span className="shrink-0 font-mono text-[11px] text-dim">{sn.command.argumentHint}</span>}
              <span className="truncate text-dim">{sn.text}</span>
              {sn.command && <span className="ml-auto shrink-0 rounded-full bg-raised px-1.5 text-[10px] text-dim">{sn.command.source === "plugin" ? "plugin" : "command"}</span>}
            </li>
          ))}
          <li className="px-2.5 pt-1 text-[10px] text-dim">Enter or Tab to use · prompts are edited in Settings → Prompts, commands come from plugins</li>
        </ul>
      )}
      {mention && (
        <ul role="listbox" aria-label="Files to mention" className="absolute bottom-full left-4 z-30 mb-2 w-[min(520px,90%)] rounded-xl border border-line bg-panel p-1 shadow-xl">
          {mention.files.map((f, i) => (
            <li key={f} role="option" aria-selected={i === mention.active} onMouseDown={(e) => { e.preventDefault(); insertMention(f); }}
              onMouseEnter={() => setMention({ ...mention, active: i })}
              className={`cursor-pointer truncate rounded-md px-2.5 py-1.5 font-mono text-[12px] ${i === mention.active ? "bg-raised text-text" : "text-muted"}`}>{f}</li>
          ))}
          <li className="px-2.5 pt-1 text-[10px] text-dim">Enter or Tab to insert · the file's text goes with the message</li>
        </ul>
      )}
      <div className="mt-2 flex items-center justify-between">
        {(() => {
          if (rendering) return <span className={`text-[11px] ${rendering.startsWith("Running") ? "text-accent" : "text-danger"}`}>{rendering}</span>;
          const h = hint?.(text.trim());
          return h ? <span className="flex items-center gap-1.5 text-[11px] text-accent"><span className="h-1.5 w-1.5 rounded-full bg-accent" />{h}</span>
            : <span className="text-[11px] text-dim">{busy ? "Enter steers the running turn · Alt+Enter queues it for after" : "Enter to send · Shift+Enter for a new line"}</span>;
        })()}
        <div className="flex items-center gap-2">
          {!busy && (
            <button aria-label="Attach files" title="Attach files (or drop them on the window)" disabled={disabled}
              onClick={() => { void api.attachPick().then(take).catch(() => {}); }}
              className="rounded-full p-1.5 text-muted hover:bg-raised hover:text-text disabled:opacity-50">
              <IconClip className="h-4 w-4" />
            </button>
          )}
          {onMode && (
            <div role="radiogroup" aria-label="Coding mode" className="flex rounded-full border border-line p-0.5">
              {(["default", "plan", "auto"] as const).map((m) => (
                <button key={m} role="radio" aria-checked={mode === m} title={MODE_TITLE[m]} disabled={busy} onClick={() => onMode(m)}
                  className={`rounded-full px-2.5 py-1 text-[11px] ${mode === m ? (m === "plan" ? "bg-[#1f2a44] text-[#9db8ff]" : "bg-raised text-text") : "text-dim hover:text-muted"} disabled:opacity-60`}>
                  {MODE_LABEL[m]}
                </button>
              ))}
            </div>
          )}
          {levels.length <= 1 && onLevel && (
            <span className="rounded-full border border-line px-2.5 py-1 text-[11px] whitespace-nowrap text-dim"
              title="Low / Medium / High show when the active model takes an effort level: a cloud reasoning model, or a local model that thinks before answering. This model doesn't, or the local model isn't reachable yet, so it runs on Auto.">
              Effort: Auto
            </span>
          )}
          {levels.length > 1 && onLevel && (
            <div role="radiogroup" aria-label="Reasoning effort" title="Reasoning effort for this chat" className="flex rounded-full border border-line p-0.5">
              {levels.map((l) => (
                <button key={l} role="radio" aria-checked={level === l} disabled={busy} onClick={() => onLevel(l)}
                  className={`rounded-full px-2.5 py-1 text-[11px] ${level === l ? "bg-raised text-text" : "text-dim hover:text-muted"} disabled:opacity-60`}>
                  {LEVEL_LABEL[l]}
                </button>
              ))}
            </div>
          )}
          {busy && text.trim() && onQueue && (
            <button className="rounded-full border border-line px-3 py-1.5 text-xs text-muted hover:text-text" title="Send this after the running turn ends (Alt+Enter)"
              onClick={() => { onQueue(text.trim()); setText(""); }}>Queue</button>
          )}
          {busy && text.trim() && (
            <button className="rounded-full border border-line px-3 py-1.5 text-xs text-muted hover:text-text" onClick={submit}>Steer</button>
          )}
          {busy ? (
            <button aria-label="Stop" title="Stop" onClick={onStop} className="flex h-9 w-9 items-center justify-center rounded-full bg-text text-ink hover:bg-white">
              <IconStop className="h-4 w-4" />
            </button>
          ) : (
            <button aria-label="Send" title="Send" onClick={submit} disabled={(!text.trim() && !ready.length) || disabled || saving}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim">
              <IconSend className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
