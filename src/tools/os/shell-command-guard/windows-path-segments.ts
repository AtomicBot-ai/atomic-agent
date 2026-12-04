/**
 * Windows path segments the way Win32 reads them (GetFullPathName), for
 * the credential rule and its folder tracker (ATO-2811 review): a
 * trailing dot or space is dropped from a segment (`Users.` and `Users `
 * are `Users`), `.` is dropped, and `x\..` cancels out
 * (`alice\..\alice\.ssh` is `alice\.ssh`). Without this a path the guard
 * matches by its literal segments slips through by spelling one of them
 * differently.
 *
 * Reads lowercased text and takes `\` and `/` alike as a separator.
 */

/** `Users.` and `Users ` are `Users`; `.` and `..` keep their dots, and a segment of dots only is `.`. */
export function trimSegment(segment: string): string {
  if (segment === "." || segment === "..") return segment;
  const trimmed = segment.replace(/[. ]+$/, "");
  return trimmed.length === 0 && segment.length > 0 ? "." : trimmed;
}

/**
 * `segments` with `.` and empty ones dropped and `x\..` collapsed. A `..`
 * with nothing left before it stays when `keepAbove` (a relative path that
 * climbs out of where it starts) and is dropped otherwise (the drive root:
 * `C:\..` is `C:\`).
 */
export function collapseSegments(segments: readonly string[], keepAbove: boolean): string[] {
  const out: string[] = [];
  for (const raw of segments) {
    const segment = trimSegment(raw);
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") out.push(segment);
    else if (out.length > 0 && out.at(-1) !== "..") out.pop();
    else if (keepAbove) out.push("..");
  }
  return out;
}

/** A word with a separator in it, up to a quote, space or shell operator. */
const PATH_WORD = /[^\s"'|;&<>]*[/\\][^\s"'|;&<>]*/g;

/**
 * `command` with every path word collapsed: `alice\.\.ssh\id_rsa` and
 * `alice\..\alice\.ssh\id_rsa` both read `alice\.ssh\id_rsa`. A leading
 * separator stays; a `..` that climbs out of the word stays too.
 */
export function collapseDotSegments(command: string): string {
  return command.replace(PATH_WORD, (word) => {
    const lead = /^[/\\]+/.exec(word)?.[0] ?? "";
    const parts = collapseSegments(word.slice(lead.length).split(/[/\\]+/), true);
    return `${lead}${parts.join("\\")}`;
  });
}
