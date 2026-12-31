import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";

export type PythonContract = {
  file: string;
  functions: Record<string, string[]>;
  imports: string[];
  maxLines: number;
  allowFence?: boolean;
  tests?: string[];
};
function ensure(x: unknown, issue: string): asserts x {
  if (!x) throw Error("Evidence: " + issue);
}
const id = (s: unknown) => typeof s === "string" && /^[A-Za-z_]\w{0,95}$/.test(s);
export function verifyContract(p: PythonContract) {
  ensure(
    p &&
      typeof p === "object" &&
      !Array.isArray(p) &&
      Object.keys(p).every((k) =>
        ["file", "functions", "imports", "maxLines", "allowFence", "tests"].includes(k),
      ),
    "invalid Python contract",
  );
  ensure(
    typeof p.file === "string" && /^(?:[\w-]+\/)*[a-zA-Z_]\w*\.py$/.test(p.file) && p.file.length < 256,
    "invalid Python filename",
  );
  ensure(p.allowFence === undefined || typeof p.allowFence === "boolean", "invalid extraction option");
  ensure(Number.isSafeInteger(p.maxLines) && p.maxLines > 0 && p.maxLines <= 4096, "invalid line count");
  ensure(
    Array.isArray(p.imports) && p.imports.length <= 64 && p.imports.every(id),
    "invalid dependency list",
  );
  ensure(
    p.functions &&
      typeof p.functions === "object" &&
      !Array.isArray(p.functions) &&
      Object.keys(p.functions).length > 0 &&
      Object.keys(p.functions).length <= 64,
    "missing signatures",
  );
  for (const [name, args] of Object.entries(p.functions))
    ensure(id(name) && Array.isArray(args) && args.length <= 64 && args.every(id), "invalid signature");
  if (p.tests !== undefined)
    ensure(
      Array.isArray(p.tests) &&
        p.tests.length &&
        p.tests.length <= 512 &&
        p.tests.every((t) => typeof t === "string" && /^[\w.:-]{1,160}$/.test(t)) &&
        new Set(p.tests).size === p.tests.length,
      "invalid test IDs",
    );
}

// Only fixed diagnostics and bounded integer positions travel back to the model.
export class PythonFault extends Error {
  constructor(readonly diagnostic: string) {
    super("Evidence: Python validation failed: " + diagnostic);
  }
}
function lines(raw: string) {
  return raw.trimEnd().split(/\r\n?|\n/).length;
}
// The executable comes solely from the operator's process environment.
// No eval/exec, project imports, shell, files, bytecode writes or source in argv.
const parser = String.raw`import sys,json,ast
req=json.loads(sys.stdin.buffer.read())
s=req["code"]
try:
 t=ast.parse(s,filename="<candidate>")
 compile(t,"<candidate>","exec",dont_inherit=True)
except SyntaxError as e:
 print(e.lineno or 0, e.offset or 0)
 sys.exit(2)
except (ValueError,TypeError,OverflowError,RecursionError):sys.exit(2)
names={}
deps=set()
for v in ast.walk(t):
 if isinstance(v,ast.Import):deps.update(a.name.split(".")[0] for a in v.names)
 if isinstance(v,ast.ImportFrom):
  if v.level or not v.module:sys.exit(3)
  deps.add(v.module.split(".")[0])
for f in t.body:
 if isinstance(f,(ast.FunctionDef,ast.AsyncFunctionDef)):
  if f.name in names:sys.exit(4)
  stub=f.body[-1]
  if isinstance(stub,ast.Pass) or (isinstance(stub,ast.Expr) and isinstance(stub.value,ast.Constant) and stub.value.value is Ellipsis):sys.exit(5)
  a=f.args
  names[f.name]=None if isinstance(f,ast.AsyncFunctionDef) or a.vararg or a.kwarg or a.kwonlyargs else [arg.arg for arg in a.posonlyargs+a.args]
if not deps.issubset(req['imports']):sys.exit(6)
if not all(names.get(k)==a for k,a in req["functions"].items()):sys.exit(7)
print("VALID")`;

export function inspectPython(raw: string, p: PythonContract, partial = false) {
  verifyContract(p);
  ensure(Buffer.byteLength(raw) <= 131072 && !raw.includes("\0"), "invalid Python size");
  const used = lines(raw);
  if (!partial && used > p.maxLines)
    throw new PythonFault(
      "Python line limit: " +
        used +
        " lines, maximum " +
        p.maxLines +
        ". Rewrite the complete module more concisely.",
    );
  const exe = process.env.ATOMIC_ADVISOR_PYTHON;
  ensure(exe && isAbsolute(exe), "operator Python parser not configured");
  const result = spawnSync(exe, ["-I", "-S", "-B", "-c", parser], {
    input: JSON.stringify({ code: raw, imports: p.imports, functions: partial ? {} : p.functions }),
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    maxBuffer: 16384,
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
  });
  if (result.status === 2) {
    const pos = /^(\d{1,6}) (\d{1,6})$/.exec(result.stdout.trim());
    throw new PythonFault(
      "Python syntax or compilation error" +
        (pos ? " at line " + pos[1] + ", column " + pos[2] : "") +
        ". Return the complete corrected module.",
    );
  }
  const issues: Record<number, string> = {
    3: "Relative import forbidden.",
    4: "Duplicate top-level function.",
    5: "Unfinished function body (pass or ellipsis).",
    6: "Import outside the permitted dependencies.",
    7: "Missing function or wrong signature. Match every name and positional argument exactly.",
  };
  if (result.status !== null && Object.hasOwn(issues, result.status))
    throw new PythonFault(issues[result.status]!);
  ensure(result.status === 0 && result.stdout.trim() === "VALID", "Python validation failed");
}
export function unpack(raw: string, p: PythonContract) {
  const body = raw.replace(/\r\n/g, "\n");
  if (!body.includes("```")) return body;
  const match = /^\s*```(?:python|py)?[ \t]*\n([\s\S]*?)\n```\s*$/i.exec(body);
  ensure(p.allowFence && match && !match[1]!.includes("```"), "ambiguous code block");
  return match[1]! + "\n";
}
export function splitFragment(raw: string, p: PythonContract) {
  // Only resume a named, top-level definition. In particular never append to
  // a partial expression, nested function, decorator, class or string literal.
  if (Buffer.byteLength(raw) > 65536 || raw.includes("```")) return;
  const start = [...raw.matchAll(/^def ([A-Za-z_]\w*)\(/gm)].at(-1);
  if (
    !start ||
    !start.index ||
    !start[1] ||
    (!Object.hasOwn(p.functions, start[1]) && !/^_[A-Za-z]/.test(start[1]))
  )
    return;
  const prefix = raw.slice(0, start.index);
  // Blank separators are part of the prefix that will actually be concatenated.
  const used = prefix.split(/\r\n?|\n/).length - 1;
  if (!prefix.trim() || used >= p.maxLines) return;
  try {
    inspectPython(prefix, p, true);
  } catch {
    return;
  }
  return {
    prefix,
    used,
    remaining: p.maxLines - used,
    first: start[1],
    prefixSha: createHash("sha256").update(prefix).digest("hex"),
  };
}
export function instruction(p: PythonContract, cut?: ReturnType<typeof splitFragment>) {
  return [
    "Return only Python source. Never call tools, add prose or a file label.",
    "Output contract: " + JSON.stringify(p),
    ...(cut
      ? [
          "The previous answer ended early. The following complete prefix is already stored as data. Do not repeat it.",
          JSON.stringify(cut.prefix),
          "Stored lines: " +
            cut.used +
            ". Remaining lines: " +
            cut.remaining +
            " including blank lines. Total limit: " +
            p.maxLines +
            ".",
          "Return the remaining module starting exactly with def " +
            cut.first +
            "(. Include the entire unfinished function and all later definitions.",
        ]
      : []),
  ].join("\n");
}
export function combinePython(reply: string, p: PythonContract, cut?: ReturnType<typeof splitFragment>) {
  const code = unpack(reply, p);
  if (cut) ensure(code.startsWith("def " + cut.first + "("), "unexpected continuation");
  return (cut?.prefix ?? "") + code;
}
