// Small inline icons (stroke follows currentColor).
type P = { className?: string };
const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
export const IconPlus = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M12 5v14M5 12h14" /></svg>);
export const IconSidebar = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></svg>);
export const IconSend = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M12 19V5M6 11l6-6 6 6" /></svg>);
export const IconStop = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className}><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" /></svg>);
export const IconChevron = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M9 6l6 6-6 6" /></svg>);
export const IconCheck = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>);
export const IconX = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M6 6l12 12M18 6L6 18" /></svg>);
export const IconFile = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>);
export const IconArrowDown = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M12 5v14M6 13l6 6 6-6" /></svg>);
export const IconSearch = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4-4" /></svg>);
export const IconPanel = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16" /><path d="M17.5 9h1M17.5 12h1" /></svg>);
export const IconMore = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} fill="currentColor"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>);
export const IconPlug = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0zM12 16v5" /></svg>);
export const IconClip = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" /></svg>);
export const IconGrid = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></svg>);
export const IconGear = ({ className }: P) => (<svg viewBox="0 0 24 24" className={className} {...s}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>);
