/**
 * Whether a registry path names a Run key once PowerShell has resolved it
 * (ATO-2823 review). PowerShell's registry provider takes wildcards in any
 * segment (`...\CurrentVersion\Ru?`, `R[u]n`, `*`) and collapses `.` and
 * `..` (`...\Explorer\..\Run`), so a literal match on the key let both
 * through. Here the key is split into segments, `.` dropped and `..`
 * collapsed (never above the hive), and each segment is matched against
 * the Run key's own segment as a wildcard pattern: a segment that could
 * match it counts. Failing closed: a pattern this cannot read counts.
 *
 * The Run keys are the four leaves `Run`, `RunOnce`, `RunOnceEx` and
 * `Policies\Explorer\Run` below `HKCU` / `HKLM` (also under
 * `WOW6432Node`) or a user hive (`HKU\<sid>`), and anything below them.
 */

const HIVES: ReadonlySet<string> = new Set(["hkcu", "hklm", "hkey_current_user", "hkey_local_machine"]);
const USER_HIVES: ReadonlySet<string> = new Set(["hku", "hkey_users"]);
const BASES: readonly (readonly string[])[] = [
  ["software", "microsoft", "windows", "currentversion"],
  ["software", "wow6432node", "microsoft", "windows", "currentversion"],
];
const LEAVES: readonly (readonly string[])[] = [["run"], ["runonce"], ["runonceex"], ["policies", "explorer", "run"]];
/** Where a path-like token ends inside a line. */
const TOKEN_END = String.raw`\s'"\x60;|&(){}<>,`;
const CURRENT_VERSION_TOKEN = new RegExp(`[^${TOKEN_END}]*currentversion(?:\\\\[^${TOKEN_END}]*)?`, "g");

/** Lowercased, `/` as `\`, runs of `\` as one. */
export function foldRegistryText(text: string): string {
  return text.toLowerCase().replace(/\//g, "\\").replace(/\\{2,}/g, "\\");
}

/** Segments of a folded key, `.` dropped and `..` collapsed, never above the first one. */
function keySegments(key: string): string[] {
  const out: string[] = [];
  for (const segment of key.split("\\")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(segment);
  }
  return out;
}

/** A PowerShell wildcard pattern (`*`, `?`, `[a-z]`) as a regular expression source. */
function wildcardSource(pattern: string): string {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[" && pattern.indexOf("]", i + 1) !== -1) {
      const end = pattern.indexOf("]", i + 1);
      source += `[${pattern.slice(i + 1, end).replace(/[\\^\]]/g, "\\$&")}]`;
      i = end;
    } else source += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return source;
}

/** Whether `segment`, read as a wildcard pattern, could match `literal`. */
function couldMatch(segment: string, literal: string): boolean {
  if (!/[*?[]/.test(segment)) return segment === literal;
  try {
    return new RegExp(`^${wildcardSource(segment)}$`).test(literal);
  } catch {
    return true;
  }
}

function runKeyFrom(segments: readonly string[], at: number): boolean {
  const follows = (path: readonly string[]): boolean =>
    path.every((literal, k) => segments[at + k] !== undefined && couldMatch(segments[at + k]!, literal));
  return BASES.some((base) => LEAVES.some((leaf) => follows([...base, ...leaf])));
}

/** The folded key without a `-Path:` prefix, a `Registry::` provider or a `\\pc\` machine, and `HKCU:Software` as `HKCU:\Software`. */
function bareKey(word: string): string {
  return foldRegistryText(word)
    .replace(/^-[a-z]+:/, "")
    .replace(/^(?:microsoft\.powershell\.core\\)?registry::/, "")
    .replace(/^\\[^\\]+\\(?=hk)/, "")
    .replace(/^([a-z_]+):(?=[^\\])/, "$1:\\");
}

/** `HKCU\...\Run`, `HKCU:\...\Ru?`, `Registry::HKEY_CURRENT_USER\...\Explorer\..\Run`, `-Path:HKCU:\...\Run`. */
export function isRunKeyPath(word: string): boolean {
  const segments = keySegments(bareKey(word));
  const hive = segments[0]?.replace(/:$/, "");
  if (hive === undefined) return false;
  if (HIVES.has(hive)) return runKeyFrom(segments, 1);
  if (USER_HIVES.has(hive)) return runKeyFrom(segments, 2);
  return false;
}

/** An absolute registry path: a registry drive (`HKCU:`) or the `Registry::` provider. */
export function isRegistryPath(word: string): boolean {
  const text = foldRegistryText(word);
  return /^(?:microsoft\.powershell\.core\\)?registry::/.test(text) || /^(?:hkcu|hklm|hku|hkcr|hkcc):/.test(text);
}

/** `rel` resolved against the registry location `base`: a leading `\` starts at the drive's root. */
export function joinRegistryPath(base: string, rel: string): string {
  const folded = foldRegistryText(rel);
  if (!folded.startsWith("\\")) return `${base}\\${rel}`;
  const root = /^(?:(?:microsoft\.powershell\.core\\)?registry::[^\\]+|[a-z_]+:)/.exec(foldRegistryText(base));
  return `${root?.[0] ?? base}${folded}`;
}

/** The tail of a Run key anywhere in a line (`CurrentVersion\Run`, `CurrentVersion\Ru?`), for lines not read word by word. */
export function mentionsRunKey(line: string): boolean {
  for (const match of foldRegistryText(line).matchAll(CURRENT_VERSION_TOKEN)) {
    const tail = match[0].slice(match[0].indexOf("currentversion"));
    if (isRunKeyPath(`hkcu\\software\\microsoft\\windows\\${tail}`)) return true;
  }
  return false;
}
