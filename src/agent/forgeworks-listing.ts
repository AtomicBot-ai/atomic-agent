import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ToolCallBatch } from "../llm/grammar/tool-call-grammar.js";
import type { ToolRegistry } from "../tools/tool-registry.js";

// Translate a complete, narrow listing request into a native tool call before
// admission. Never approve a shell command or feed any matched text to Bash.
export async function nativeListing(batch: ToolCallBatch, cwd: string, tools: Pick<ToolRegistry,"has">) {
  const call = batch.calls[0];
  if (batch.calls.length !== 1 || call?.tool !== "os.shell.run" ||
      !tools.has(call.tool) || !tools.has("os.fs.list") || !cwd || !isAbsolute(cwd)) return batch;
  const {cmd,args} = call.args;
  if (typeof cmd !== "string" || Object.keys(call.args).some(k => k !== "cmd" && k !== "args")) return batch;
  let line = cmd;
  if (cmd === "bash" && Array.isArray(args) && args.length === 2 &&
      (args[0] === "-lc" || args[0] === "-c") && typeof args[1] === "string") {
    line = args[1];
  } else {
    if (args !== undefined && (!Array.isArray(args) || args.length)) return batch;
    const wrapped = /^bash -l?c '([^']+)'$/.exec(cmd);
    if (wrapped) line = wrapped[1]!;
  }
  if (line.length > 4096 || /[\r\n]/.test(line)) return batch;
  const m = /^(?:set -e; +)?(?:cd +([A-Za-z0-9_./-]+) +&& +)?ls +-d +([A-Za-z0-9_][A-Za-z0-9_.-]{0,254}\*?)(?: +\| +sort)?$/.exec(line);
  if (!m || m[1]?.split("/").some(s => s.startsWith(".") || s.startsWith("-"))) return batch;
  const path = resolve(cwd,m[1] ?? ".");
  const rel = relative(cwd,path);
  if (isAbsolute(rel) || rel.split(sep)[0] === "..") return batch;
  try {
    if (await realpath(path) !== path) return batch;
  } catch { return batch; }
  return {...batch,calls:[{...call,tool:"os.fs.list",args:{path,pattern:m[2]!,sort:"name"}}]};
}
