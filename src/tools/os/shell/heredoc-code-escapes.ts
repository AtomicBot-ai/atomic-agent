/**
 * Ways a script reaches past what the egress scan reads: a process, a
 * socket, or code built at run time. A heredoc body that uses any of them
 * is not counted as a readable script, so it stays held as before
 * (ATO-3982 review). URLs and http / urllib / requests / fetch use are
 * left to the egress scan, which reads them as it reads `python3 -c`.
 */
const CODE_ESCAPE_RES: readonly RegExp[] = [
  // Python.
  /\bos\s*\.\s*(?:system|popen|exec\w*|spawn\w*|posix_spawn\w*|fork\w*)\b/,
  /\b(?:subprocess|pty|socket|ctypes|importlib|marshal|pickle|base64|codecs)\b/,
  /__import__|__builtins__/,
  /\bgetattr\s*\(/,
  /(?<![.\w])(?:exec|eval|compile)\s*\(/,
  // Node.
  /\bchild_process\b/,
  /\brequire\s*\(/,
  /\bimport\s*\(/,
  /\bspawn\w*\b/,
  /\bexec(?:Sync|File|FileSync)\b/,
  /\bFunction\s*\(/,
  // Perl, Ruby, PHP: a command run from the script.
  /\bsystem\b/,
  /\bqx\b/,
  /`/,
  /%x/,
  /\bpopen\b/,
  /\bopen\b[^\n]*\|/,
  /\b(?:shell_exec|passthru|proc_open|pcntl_exec)\b/,
];

/** Whether `body` runs a process, opens a socket or builds code at run time. */
export function heredocCodeEscapesScan(body: string): boolean {
  return CODE_ESCAPE_RES.some((re) => re.test(body));
}
