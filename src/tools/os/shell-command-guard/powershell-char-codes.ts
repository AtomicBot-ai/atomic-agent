/**
 * PowerShell text spelled as character codes, turned back into the text
 * (ATO-2809): `-join [char[]](126,47,46,115,115,104)` is `~/.ssh`, and
 * so are `[char]126+[char]47+...` and `[Text.Encoding]::ASCII.GetString(
 * [byte[]](126,47,...))`. The line names no path until PowerShell runs
 * it, so the credential rule (`rules-credentials-windows.ts`) reads the
 * decoded line instead. Decoding only ever shows the rule more text: a
 * line with no codes comes back unchanged.
 *
 * Reads lowercased text and returns lowercased text. Each run of codes
 * becomes one single-quoted string, so the `'a'+'b'` joining the rule
 * does next sees it as a literal. Codes outside printable ASCII and the
 * characters that would end the literal or the command (`'`, `"`, `;`,
 * `|`, `&`, `<`, `>`) are dropped: they are not part of a path.
 */

const CODE = String.raw`(?:0x[0-9a-f]{1,4}|[0-9]{1,5})`;
const LIST = String.raw`${CODE}(?:\s*,\s*${CODE})*`;
/** `[char[]](126,47)`, `[char[]]@(126,47)`, `[byte[]] 126,47`. */
const CODE_ARRAY = new RegExp(
  String.raw`\[(?:char|byte)\[\]\]\s*(?:@?\(\s*(${LIST})\s*\)|(${LIST}))`,
  "g",
);
/** `[char]115`, `[char](115)`, `[char]0x73`. */
const ONE_CODE = new RegExp(String.raw`\[char\]\s*(?:\(\s*(${CODE})\s*\)|(${CODE}))`, "g");
const NOT_PATH_TEXT = /['";|&<>]/;

function textOf(codes: string): string {
  let text = "";
  for (const code of codes.split(",")) {
    const value = Number(code.trim());
    if (!Number.isInteger(value) || value < 0x20 || value > 0x7e) continue;
    const char = String.fromCharCode(value);
    if (!NOT_PATH_TEXT.test(char)) text += char.toLowerCase();
  }
  return `'${text}'`;
}

export function decodeCharCodes(line: string): string {
  if (!line.includes("[char") && !line.includes("[byte[]]")) return line;
  return line
    .replace(CODE_ARRAY, (_whole, inParens?: string, bare?: string) => textOf(inParens ?? bare ?? ""))
    .replace(ONE_CODE, (_whole, inParens?: string, bare?: string) => textOf(inParens ?? bare ?? ""));
}
