import { useMemo, useState } from "react";
import type { SessionRow } from "../api";
import { sessionTitle } from "../model";
import { IconPlus, IconSearch, IconSidebar } from "../icons";

function group(ts: number, now: number): string {
  const day = 86_400_000;
  const age = now - ts;
  if (age < day) return "Today";
  if (age < 2 * day) return "Yesterday";
  if (age < 7 * day) return "Previous 7 days";
  if (age < 30 * day) return "Previous 30 days";
  return "Older";
}

export function Sidebar({ sessions, current, running, onSelect, onNew, onCollapse }: {
  sessions: SessionRow[];
  current: string | null;
  running: Set<string>;
  onSelect: (id: string) => void;
  onNew: () => void;
  onCollapse: () => void;
}) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const now = Date.now();
    const q = query.trim().toLowerCase();
    const out = new Map<string, SessionRow[]>();
    for (const s of sessions) {
      if (s.archived) continue;
      if (q && !sessionTitle(s).toLowerCase().includes(q)) continue;
      const g = group(s.updatedAt, now);
      out.set(g, [...(out.get(g) ?? []), s]);
    }
    return [...out.entries()];
  }, [sessions, query]);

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
        <label className="mt-1 flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted focus-within:bg-raised">
          <IconSearch className="h-4.5 w-4.5" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats"
            className="w-full bg-transparent text-text placeholder:text-muted outline-none" />
        </label>
      </div>
      <nav className="mt-2 flex-1 overflow-y-auto px-2 pb-4">
        {groups.length === 0 && <p className="px-2.5 py-2 text-sm text-dim">{query ? "No matching chats" : "No chats yet"}</p>}
        {groups.map(([name, rows]) => (
          <div key={name} className="mb-3">
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-dim uppercase">{name}</div>
            {rows.map((s) => (
              <button key={s.id} onClick={() => onSelect(s.id)} title={sessionTitle(s)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${s.id === current ? "bg-raised text-text" : "text-[#cfcfcf] hover:bg-raised"}`}>
                <span className="truncate">{sessionTitle(s)}</span>
                {running.has(s.id) && <span className="fw-pulse ml-auto h-2 w-2 shrink-0 rounded-full bg-accent" />}
              </button>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
