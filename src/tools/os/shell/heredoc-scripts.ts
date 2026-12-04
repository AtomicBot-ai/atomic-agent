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

/** `<<`, `<<-` and the delimiter word after it; `<<<` is a here-string. */
const HEREDOC_RE =
  /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\([^\s;&|<>()'"\\]+)|([^\s;&|<>()'"\\]+))/g;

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
  const feeds: HeredocFeed[] = [];
  let pos = 0;
  while (pos < line.length) {
    const newline = line.indexOf("\n", pos);
    const end = newline === -1 ? line.length : newline;
    const physical = line.slice(pos, end);
    const lineStart = pos;
    pos = end + 1;
    const ops = [...physical.matchAll(HEREDOC_RE)];
    if (ops.length === 0) continue;
    // Every body opened on this line is consumed, in order, as the shell does.
    const bodies = ops.map((op) => {
      const stripTabs = op[1] === "-";
      const delimiter = op[2] ?? op[3] ?? op[4] ?? op[5] ?? "";
      const lines: string[] = [];
      let terminated = false;
      while (pos < line.length) {
        const next = line.indexOf("\n", pos);
        const stop = next === -1 ? line.length : next;
        let text = line.slice(pos, stop).replace(/\r$/, "");
        if (stripTabs) text = text.replace(/^\t+/, "");
        pos = stop + 1;
        if (text === delimiter) {
          terminated = true;
          break;
        }
        lines.push(text);
      }
      const quoted = op[5] === undefined;
      return { body: lines.join("\n"), terminated, quoted };
    });
    if (ops.length !== 1) continue;
    const op = ops[0]!;
    const fed = bodies[0]!;
    const prefix = physical.slice(0, op.index);
    const rest = physical.slice(op.index! + op[0].length);
    if (/(?:^|\s)\d+$/.test(prefix) || rest.includes("<")) continue;
    // Read cleanly both from this physical line and from the start of the
    // whole line: a `<<` inside a quoted string spanning lines is not one.
    if (lexShellLine(prefix, "posix") === null) continue;
    if (lexShellLine(line.slice(0, lineStart + op.index!), "posix") === null) continue;
    const command = splitCommandSegments(prefix).at(-1);
    if (command === undefined || /(?:&&|\|\||[;|&(])\s*$/.test(prefix)) continue;
    const expanded = EXPANDED_RE.test(fed.body);
    const readable = fed.terminated && ((fed.quoted && !outerExpanded) || !expanded);
    feeds.push({ command, body: fed.body, readable });
  }
  return feeds;
}
