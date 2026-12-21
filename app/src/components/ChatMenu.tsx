import { useEffect, useRef, useState } from "react";
import { IconMore } from "../icons";
import { Dialog } from "./ProjectPage";

type Action = "rename" | "archive" | "unarchive" | "trash" | "export" | "compact" | "pin" | "window";

/** The current chat's actions: rename, archive, export as Markdown, move to trash. */
export function ChatMenu({ title, archived, pinned, onAction }: { title: string; archived: boolean; pinned: boolean; onAction: (a: Action, title?: string) => void }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(title);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = "block w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-raised";
  const pick = (a: Action) => { setOpen(false); if (a === "rename") { setName(title); setRenaming(true); } else onAction(a); };
  return (
    <div ref={ref} className="relative">
      <button aria-label="Chat actions" title="Chat actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-text">
        <IconMore className="h-5 w-5" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-52 rounded-xl border border-line bg-panel p-1 shadow-xl">
          <button role="menuitem" className={item} onClick={() => pick("rename")}>Rename…</button>
          <button role="menuitem" className={item} onClick={() => pick("window")} title="Watch or work in this chat beside another one">Open in new window</button>
          <button role="menuitem" className={item} onClick={() => pick("pin")}>{pinned ? "Unpin" : "Pin to top"}</button>
          <button role="menuitem" className={item} onClick={() => pick(archived ? "unarchive" : "archive")}>{archived ? "Unarchive" : "Archive"}</button>
          <button role="menuitem" className={item} onClick={() => pick("export")}>Export as Markdown…</button>
          <button role="menuitem" className={item} title="Summarise the older part of the chat now, to free room for the next turns" onClick={() => pick("compact")}>Compact now</button>
          <div className="my-1 border-t border-line" />
          <button role="menuitem" className={`${item} text-danger`} onClick={() => pick("trash")}>Move to trash</button>
        </div>
      )}
      {renaming && (
        <Dialog title="Rename chat" onClose={() => setRenaming(false)}>
          <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onAction("rename", name.trim()); setRenaming(false); } }}>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200}
              className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm outline-none focus:border-[#333]" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg border border-line px-3.5 py-2 text-sm text-muted hover:text-text" onClick={() => setRenaming(false)}>Cancel</button>
              <button type="submit" disabled={!name.trim()} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim">Rename</button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
