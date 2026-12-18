import { lexShellLine } from "../shell-command-guard/shell-line-lexer.js";
import { splitCommandSegments } from "../shell-command-guard/command-segments.js";

/**
 * A heredoc fed to a command on a shell line, with its body as the
 * command will read it.
 */
export interface HeredocFeed {
  /** The words of the command the heredoc is stdin of (`python3 -`). */
  command: string[];
  /** The body, without the delimiter line. */
  body: string;
  /**
   * Whether the body is the text the command reads: a quoted delimiter
   * (`<<'EOF'`, `<<"EOF"`, `<<\EOF`) is never expanded, an unquoted one
   * only matters when the body has a `$` or a backtick. A body the outer
   * shell already expanded (`bash -c "… <<'EOF' … $X …"`) counts as
   * unquoted. Never true for a heredoc with no delimiter line.
   */
  readable: boolean;
}

/** `<<` and `<<-` with the blanks after them; `<<<` is a here-string. */
const HEREDOC_RE = /(?<!<)<<(?!<)(-?)[ \t]*/g;

/** Text the shell fills in when it runs: `$VAR`, `$(…)`, a backtick. */
const EXPANDED_RE = /[$`]/;

/**
 * Every heredoc on `line` whose command can be told: one heredoc on its
 * physical line, the text before it read cleanly by the shell lexer, on
 * that line and from the start of `line` (so the `<<` is outside quotes),
 * not a numbered descriptor (`3<<EOF`), and
 * no later `<` on the line taking stdin from it. Anything else is left
 * out, which leaves the command as unreadable as before.
 *
 * `outerExpanded`: the line itself came out of a double-quoted word the
 * outer shell expanded, so a quoted delimiter does not protect the body.
 */
export function heredocFeeds(line: string, outerExpanded: boolean): HeredocFeed[] {
  // Bash compares a delimiter line byte for byte, so `EOF\r` does not end
  // the body; a carriage return anywhere leaves every heredoc unread.
  if (line.includes("\r")) return [];
  const feeds: HeredocFeed[] = [];
  let pos = 0;
  while (pos < line.length) {
    const newline = line.indexOf("\n", pos);
    const end = newline === -1 ? line.length : newline;
    const physical = line.slice(pos, end);
    const lineStart = pos;
    pos = end + 1;
    const ops = [...physical.matchAll(HEREDOC_RE)].map((op) => ({
      index: op.index ?? 0,
      stripTabs: op[1] === "-",
      word: readHeredocDelimiter(physical, (op.index ?? 0) + op[0].length),
    }));
    if (ops.length === 0) continue;
    // A delimiter this cannot resolve as bash does leaves every body's end
    // unknown, so nothing on the line is read (ATO-3982 review).
    if (ops.some((op) => op.word === null)) return [];
    // Every body opened on this line is consumed, in order, as the shell does.
    const bodies = ops.map((op) => {
      const { stripTabs } = op;
      const delimiter = op.word!.delimiter;
      const lines: string[] = [];
      let terminated = false;
      while (pos < line.length) {
        const next = line.indexOf("\n", pos);
        const stop = next === -1 ? line.length : next;
        let text = line.slice(pos, stop);
        if (stripTabs) text = text.replace(/^\t+/, "");
        pos = stop + 1;
        if (text === delimiter) {
          terminated = true;
          break;
        }
        lines.push(text);
      }
      return { body: lines.join("\n"), terminated, quoted: op.word!.quoted };
    });
    if (ops.length !== 1) continue;
    const op = ops[0]!;
    const fed = bodies[0]!;
    const prefix = physical.slice(0, op.index);
    const rest = physical.slice(op.word!.end);
    if (/(?:^|\s)\d+$/.test(prefix) || rest.includes("<")) continue;
    // Read cleanly both from this physical line and from the start of the
    // whole line: a `<<` inside a quoted string spanning lines is not one.
    if (lexShellLine(prefix, "posix") === null) continue;
    if (lexShellLine(line.slice(0, lineStart + op.index), "posix") === null) continue;
    const command = splitCommandSegments(prefix).at(-1);
    if (command === undefined || /(?:&&|\|\||[;|&(])\s*$/.test(prefix)) continue;
    const expanded = EXPANDED_RE.test(fed.body);
    const readable = fed.terminated && ((fed.quoted && !outerExpanded) || !expanded);
    feeds.push({ command, body: fed.body, readable });
  }
  return feeds;
}

/**
 * The delimiter word starting at `at`, as bash resolves it: quote removal
 * over the whole word (`<<pass'X'` is `passX`, `<<E\OF` is `EOF`), quoted
 * when any part of it is. `null` for a word this does not resolve: empty,
 * unclosed, or with a `$` or backtick, which bash keeps literally only in
 * forms this does not model.
 */
function readHeredocDelimiter(
  physical: string,
  at: number,
): { delimiter: string; quoted: boolean; end: number } | null {
  let i = at;
  let delimiter = "";
  let quoted = false;
  while (i < physical.length && !/[\s;&|<>()]/.test(physical[i]!)) {
    const c = physical[i]!;
    if (c === "$" || c === "`") return null;
    if (c === "'") {
      const close = physical.indexOf("'", i + 1);
      if (close === -1) return null;
      delimiter += physical.slice(i + 1, close);
      quoted = true;
      i = close + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < physical.length && physical[j] !== '"') {
        if (physical[j] === "$" || physical[j] === "`") return null;
        if (physical[j] === "\\" && /[$`"\\]/.test(physical[j + 1] ?? "")) j += 1;
        delimiter += physical[j];
        j += 1;
      }
      if (j >= physical.length) return null;
      quoted = true;
      i = j + 1;
    } else if (c === "\\") {
      if (i + 1 >= physical.length) return null;
      delimiter += physical[i + 1];
      quoted = true;
      i += 2;
    } else {
      delimiter += c;
      i += 1;
    }
  }
  return delimiter === "" ? null : { delimiter, quoted, end: i };
}
