import { useEffect, useRef, useState } from "react";
import { IconSend, IconStop } from "../icons";
import type { ReasoningLevel } from "../api";

const LEVEL_LABEL: Record<ReasoningLevel, string> = { auto: "Auto", low: "Low", medium: "Medium", high: "High" };

/** Message box. While a turn runs, Enter steers it; the square button stops it. */
export function Composer({ busy, disabled, onSend, onSteer, onStop, hint, levels = [], level = "auto", onLevel }: {
  busy: boolean;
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
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 260) + "px";
  }, [text]);
  const submit = () => {
    const t = text.trim();
    if (!t || disabled) return;
    if (busy) onSteer(t); else onSend(t);
    setText("");
  };
  return (
    <div className="rounded-3xl border border-line bg-panel px-4 pt-3 pb-2 focus-within:border-[#2f2f2f]">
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
            <button aria-label="Send" title="Send" onClick={submit} disabled={!text.trim() || disabled}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim">
              <IconSend className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
