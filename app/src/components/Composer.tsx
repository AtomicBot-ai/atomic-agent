import { useEffect, useRef, useState } from "react";
import { IconClip, IconFile, IconSend, IconStop, IconX } from "../icons";
import * as api from "../api";
import type { AttachResult, CodingMode, ReasoningLevel } from "../api";
import { composeMessage, type SavedAttachment } from "../attachments";

interface Chip { id: string; name: string; status: "saving" | "ready" | "error"; saved?: SavedAttachment; error?: string; devFolder?: string; note?: string }
const MODE_LABEL: Record<CodingMode, string> = { default: "Ask", plan: "Plan", auto: "Auto" };
const MODE_TITLE: Record<CodingMode, string> = {
  default: "Ask before changes, as set in the agent's approval level",
  plan: "Plan only: the agent reads and proposes, and makes no changes",
  auto: "Auto: the agent goes ahead with routine edits and commands",
};

const LEVEL_LABEL: Record<ReasoningLevel, string> = { auto: "Auto", low: "Low", medium: "Medium", high: "High" };

/** Message box. While a turn runs, Enter steers it; the square button stops it. */
export function Composer({ busy, disabled, onSend, onSteer, onStop, hint, levels = [], level = "auto", onLevel, projectId, mode = "default", onMode, prefill }: {
  busy: boolean;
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
    onSend(composeMessage(t, ready.map((c) => c.saved!), ready.flatMap((c) => (c.devFolder ? [c.devFolder] : []))));
    setText("");
    setChips([]);
  };
  return (
    <div className="rounded-3xl border border-line bg-panel px-4 pt-3 pb-2 focus-within:border-[#2f2f2f]">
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
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
      <div className="mt-2 flex items-center justify-between">
        {(() => {
          const h = hint?.(text.trim());
          return h ? <span className="flex items-center gap-1.5 text-[11px] text-accent"><span className="h-1.5 w-1.5 rounded-full bg-accent" />{h}</span>
            : <span className="text-[11px] text-dim">{busy ? "Enter steers the running turn" : "Enter to send · Shift+Enter for a new line"}</span>;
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
