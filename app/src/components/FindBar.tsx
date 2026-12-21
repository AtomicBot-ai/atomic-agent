import { useEffect, useRef, useState } from "react";

type Highlights = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const registry = (): Highlights | null => ((globalThis as unknown as { CSS?: { highlights?: Highlights } }).CSS?.highlights) ?? null;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

/** Every match of `needle` in the text under `root`, case-insensitive. */
function matches(root: HTMLElement, needle: string): Range[] {
  const out: Range[] = [];
  if (!needle) return out;
  const low = needle.toLowerCase();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = (n.nodeValue ?? "").toLowerCase();
    for (let i = text.indexOf(low); i >= 0; i = text.indexOf(low, i + low.length)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + low.length);
      out.push(r);
      if (out.length >= 2000) return out;
    }
  }
  return out;
}

function clear() { registry()?.delete("fw-find"); registry()?.delete("fw-find-current"); }

/** Ctrl+F inside the open chat: highlights every match in the shown messages and steps through them. */
export function FindBar({ root, onClose }: { root: React.RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); return clear; }, []);
  useEffect(() => {
    const list = root.current ? matches(root.current, q.trim()) : [];
    setFound(list);
    setAt(0);
  }, [q, root]);
  useEffect(() => {
    const reg = registry();
    if (!found.length) { clear(); return; }
    const cur = found[Math.min(at, found.length - 1)];
    if (reg && HighlightCtor) {
      reg.set("fw-find", new HighlightCtor(...found));
      reg.set("fw-find-current", new HighlightCtor(cur));
    } else {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(cur);
    }
    (cur.startContainer.parentElement)?.scrollIntoView({ block: "center" });
  }, [found, at]);
  const go = (d: 1 | -1) => { if (found.length) setAt((i) => (i + d + found.length) % found.length); };
  const close = () => { clear(); onClose(); };
  return (
    <div className="absolute top-14 right-6 z-30 flex items-center gap-1.5 rounded-xl border border-line bg-panel px-2 py-1.5 shadow-xl">
      <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find in chat" aria-label="Find in chat"
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
        }}
        className="w-48 bg-transparent px-1 text-sm outline-none placeholder:text-dim" />
      <span className="w-16 text-right text-[11px] text-dim">{q.trim() ? (found.length ? `${Math.min(at, found.length - 1) + 1} of ${found.length}` : "none") : ""}</span>
      <button title="Previous (Shift+Enter)" onClick={() => go(-1)} className="rounded px-1.5 text-muted hover:bg-raised hover:text-text">↑</button>
      <button title="Next (Enter)" onClick={() => go(1)} className="rounded px-1.5 text-muted hover:bg-raised hover:text-text">↓</button>
      <button title="Close (Esc)" onClick={close} className="rounded px-1.5 text-muted hover:bg-raised hover:text-text">✕</button>
    </div>
  );
}
