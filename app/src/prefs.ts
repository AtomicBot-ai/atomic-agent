/** Small per-machine settings kept in the window's storage: pinned chats, zoom, saved prompts. */

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage can be unavailable */ }
}

export function pins(): string[] { return read<string[]>("fw.pins", []); }
export function setPins(ids: string[]): void { write("fw.pins", ids); }
export function togglePin(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [id, ...list];
}

export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6];
export function zoom(): number { const z = read<number>("fw.zoom", 1); return ZOOMS.includes(z) ? z : 1; }
export function stepZoom(current: number, dir: -1 | 0 | 1): number {
  if (dir === 0) return 1;
  const i = ZOOMS.indexOf(current);
  const at = i < 0 ? ZOOMS.indexOf(1) : i;
  return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + dir))];
}
export function applyZoom(z: number): void {
  write("fw.zoom", z);
  (document.body.style as CSSStyleDeclaration & { zoom: string }).zoom = String(z);
}

export type Snippet = { name: string; text: string };

/** Starting prompts for Factorio mod work; the user can change or remove them in Settings. */
export const DEFAULT_SNIPPETS: Snippet[] = [
  { name: "continue", text: "Continue the development from the last checkpoint. Keep Factorio 2.1 only, run the focused Lua tests and the full host suite, then build a new development ZIP." },
  { name: "review", text: "Review the mentioned files for Factorio 2.1 API problems, desyncs, and save/load issues. List each problem with file and line, and the fix." },
  { name: "tests", text: "Add focused Lua tests for the last change, run them and the full host suite, and report the results. Do not claim native or gameplay acceptance from host tests." },
  { name: "changelog", text: "Write the changelog.txt entry for this version in Factorio's changelog format, from the changes made in this chat." },
  { name: "explain", text: "Explain what this mod code does, step by step, and where it hooks into Factorio's events." },
];

export function snippets(): Snippet[] { return read<Snippet[]>("fw.snippets", DEFAULT_SNIPPETS); }
export function setSnippets(list: Snippet[]): void { write("fw.snippets", list); }

/** The `/word` typed as the whole composer so far, for the prompt list (null when none). */
export function slashAt(text: string): string | null {
  const m = /^\/([\w:.-]*)$/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export function matchSnippets(list: Snippet[], q: string): Snippet[] {
  return list.filter((s) => s.name.toLowerCase().startsWith(q)).concat(list.filter((s) => !s.name.toLowerCase().startsWith(q) && s.name.toLowerCase().includes(q)));
}

/** Messages sent from this machine, newest first, for Up in an empty box. */
export function sent(): string[] { return read<string[]>("fw.sent", []); }
export function remember(text: string): void {
  write("fw.sent", [text, ...sent().filter((x) => x !== text)].slice(0, 50));
}

/** Whether development turns in a project carry its native acceptance list (off unless turned on). */
export function sendAcceptance(projectId: string): boolean { return read<boolean>(`fw.accept.send.${projectId}`, false); }
export function setSendAcceptance(projectId: string, on: boolean): void { write(`fw.accept.send.${projectId}`, on); }

/** Whether development turns in a project carry its saved bridge checkpoint (on unless turned off). */
export function sendCheckpoint(projectId: string): boolean { return read<boolean>(`fw.checkpoint.send.${projectId}`, true); }
export function setSendCheckpoint(projectId: string, on: boolean): void { write(`fw.checkpoint.send.${projectId}`, on); }

/** Starters for a new chat in a project: a name and the first message (mode optional). */
export type Starter = { name: string; text: string; mode?: "default" | "plan" | "auto" };
export const DEFAULT_STARTERS: Starter[] = [
  { name: "Continue development", text: "cont" },
  { name: "New mod version", text: "Start the next version: bump info.json, add an empty changelog.txt block for it, keep Factorio 2.1 only, then continue from the open objectives." },
  { name: "Bug triage", text: "A player reports: \n\nReproduce it with a focused Lua host test first, then find the cause and fix it. Report in the Forgeworks layout.", mode: "default" },
  { name: "Plan a feature", text: "Plan this feature before changing anything: \n\nList the prototypes, control-stage changes, storage migrations, locale and tests it needs.", mode: "plan" },
  { name: "Compatibility check", text: "Check compatibility with the mod: \n\nFind where our prototypes or events overlap, list conflicts and the fixes." },
  { name: "STABLE release", text: "/release " },
];
export function starters(projectId: string): Starter[] { return read<Starter[]>(`fw.starters.${projectId}`, DEFAULT_STARTERS); }
export function setStarters(projectId: string, list: Starter[]): void { write(`fw.starters.${projectId}`, list); }

/** "> quoted\n> lines\n\n" for a selection quoted into the message box. */
export function quoteBlock(text: string): string {
  const lines = text.replace(/\r/g, "").trim().split("\n");
  return lines.map((l) => (l.trim() ? `> ${l}` : ">")).join("\n") + "\n\n";
}

/** The permission the Add custom MCP server form starts with ("" = the agent's default). */
export function defaultPermission(): string { return read<string>("fw.defaultPerm", ""); }
export function setDefaultPermission(v: string): void { write("fw.defaultPerm", v); }
