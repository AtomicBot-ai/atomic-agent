import { IconChevron } from "../icons";

/** A dark select: the GTK web view draws native selects light, so the control is styled here. */
export function Select({ value, onChange, label, className = "", children }: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={`relative inline-flex ${className}`}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
        className="w-full cursor-pointer appearance-none truncate rounded-lg border border-line bg-panel py-1.5 pr-8 pl-3 text-text outline-none hover:border-[#333] focus:border-[#333]">
        {children}
      </select>
      <IconChevron className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 rotate-90 text-muted" />
    </span>
  );
}
