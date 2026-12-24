import {validPrerequisites} from "./listing-prerequisites.js";
export {terminalFacts} from "./receipt-parser.js";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { maskSecrets } from "../../error-reporting/secret-detector.js";

type Presence = "PRESENT" | "ABSENT" | "UNKNOWN";
export type ListingProof = {
  complete: boolean;
  total: number | null;
  matched: number | null;
  shown: number | null;
  targets: { name: string; state: Presence }[];
  prerequisites?: {name:string;state:Presence;kind?:"file"|"dir"|"other"}[];
};

// Project output children separately from explicitly declared direct prerequisites.
// Derive evidence from this result, never a later readdir or a model claim.
export function listingProof(
  root: string, path: string, outputs: readonly string[], details: Record<string, unknown>, clipped: boolean,
  prerequisites:readonly string[]=[],
): ListingProof | undefined {
  if (!path || path === "-" || path === "[outside]") return;
  const folder = path === "." ? "" : path + "/";
  const targets = new Set<string>();
  for (const raw of outputs.slice(0, 64)) {
    const file = raw.replace(/\\/g, "/");
    if (!file.startsWith(folder) || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(file)
        || file.split("/").some(part => part.startsWith(".") || part.endsWith("."))) continue;
    const child = file.slice(folder.length).split("/")[0]!;
    if (child.length <= 96 && maskSecrets(child) === child &&
        !/token|secret|passwd|password|credential|private|api[_-]?key/i.test(child)) targets.add(child);
    if (targets.size === 16) break;
  }
  const declared=validPrerequisites(prerequisites,outputs)
    ? prerequisites.filter(p=>p.startsWith(folder) && !p.slice(folder.length).includes("/")).map(p=>p.slice(folder.length))
    : [];
  if (!targets.size && !declared.length) return;
  const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  const total = count(details.total), matched = count(details.matched), shown = count(details.shown);
  const observed = typeof details.path === "string" && isAbsolute(details.path)
    ? relative(root, details.path).split(sep).join("/") || "." : null;
  const filter = details.filter as Record<string, unknown> | undefined;
  const entries = details.entries;
  const names = new Set<string>();
  const kinds = new Map<string,"file"|"dir"|"other">();
  const fold = (s: string) => process.platform === "win32" ? s.toUpperCase() : s;
  const valid = observed === path && relative(resolve(root, path), String(details.path)) === "" &&
    total !== null && matched !== null && shown !== null && shown <= matched && matched <= total &&
    Array.isArray(entries) && shown === entries.length && shown <= 4096 &&
    entries.every(e => {
      if (!e || typeof e.name !== "string" || !e.name || /[\\/\x00]/.test(e.name) ||
          e.name === "." || e.name === ".." || names.has(fold(e.name))) return false;
      names.add(fold(e.name));
      if(e.kind==="file" || e.kind==="dir" || e.kind==="other")kinds.set(fold(e.name),e.kind);
      return true;
    });
  const complete = valid && !clipped && !!filter && typeof filter === "object" &&
    filter.pattern === null && filter.kind === null && filter.extensions === null &&
    matched === total && total === shown;
  const prerequisitesSeen:ListingProof["prerequisites"]=declared.map(name=>{
    if(!valid || !names.has(fold(name)))return {name,state:complete?"ABSENT":"UNKNOWN"};
    const kind=kinds.get(fold(name));
    return kind?{name,state:"PRESENT",kind}:{name,state:"UNKNOWN"};
  });
  return { complete, total, matched, shown,
    ...(declared.length?{prerequisites:prerequisitesSeen}:{}),
    targets: [...targets].map(name => ({ name,
      state: valid && names.has(fold(name)) ? "PRESENT" : complete ? "ABSENT" : "UNKNOWN" })) };
}
