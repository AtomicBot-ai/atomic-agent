import { Children, isValidElement, useEffect, useId, useRef, useState } from "react";
import { IconCheck, IconChevron } from "../icons";

/**
 * A dark dropdown. The GTK web view draws a native select's list in the
 * system's light style, so the list is drawn here. Takes `<option>`
 * children like a select.
 */
export function Select({ value, onChange, label, className = "", children }: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  const options = Children.toArray(children).flatMap((c) =>
    isValidElement<{ value?: string; children?: React.ReactNode }>(c)
      ? [{ value: String(c.props.value ?? ""), label: Children.toArray(c.props.children).join("") }]
      : []);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLSpanElement>(null);
  const list = useId();
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (v: string) => { setOpen(false); if (v !== value) onChange(v); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (open && options[active]) pick(options[active].value); else setOpen(true);
    } else if (e.key === "Escape" && open) {
      e.preventDefault(); e.stopPropagation(); setOpen(false);
    }
  };

  return (
    <span ref={box} className={`relative inline-flex ${className}`}>
      <button type="button" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={list}
        onClick={() => setOpen(!open)} onKeyDown={key}
        className="flex w-full min-w-0 cursor-pointer items-center rounded-lg border border-line bg-panel py-1.5 pr-8 pl-3 text-left text-text outline-none hover:border-[#333] focus-visible:border-accent">
        <span className="truncate">{current?.label ?? ""}</span>
      </button>
      <IconChevron className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 rotate-90 text-muted" />
      {open && (
        <ul id={list} role="listbox" aria-label={label}
          className="absolute top-full right-0 left-0 z-40 mt-1 max-h-64 min-w-max overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-xl">
          {options.map((o, i) => (
            <li key={o.value} role="option" aria-selected={o.value === value}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(o.value); }}
              className={`flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 ${i === active ? "bg-raised text-text" : "text-muted"}`}>
              <span className="w-3.5 shrink-0">{o.value === value && <IconCheck className="h-3.5 w-3.5 text-accent" />}</span>
              <span className="whitespace-nowrap">{o.label}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
