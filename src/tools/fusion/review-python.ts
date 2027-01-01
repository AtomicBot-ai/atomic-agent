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
  ocp?: "8.0.1.1";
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
        ["file", "functions", "imports", "maxLines", "allowFence", "tests", "ocp"].includes(k),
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
  if (p.ocp !== undefined)
    ensure(
      p.ocp === "8.0.1.1" && p.imports.includes("OCP") && p.tests?.length,
      "invalid OCP target or missing functional tests",
    );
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
// No candidate execution, imports from candidate input, shell or source in argv.
// The opt-in OCP profile probes a fixed set of trusted workstation bindings.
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
if req.get("ocp"):
 # Static profiles are intentionally narrow. Never import a name from t.
 bindings={}
 def path(n):
  if isinstance(n,ast.Name):return bindings.get(n.id,n.id)
  if isinstance(n,ast.Attribute):return path(n.value)+"."+n.attr
  return ""
 for node in ast.walk(t):
  if isinstance(node,(ast.ImportFrom,ast.Import)):
   for a in node.names:
    if isinstance(node,ast.ImportFrom):
     name=node.module+"."+a.name
     if name.startswith("OCP.") and a.name=="*":sys.exit(8)
     bindings[a.asname or a.name]=name
    elif a.asname:bindings[a.asname]=a.name
    if isinstance(node,ast.ImportFrom) and name in ("OCP.STEPControl.IFSelect_RetDone","OCP.OCP.STEPControl.IFSelect_RetDone"):sys.exit(9)
 def ocp(n):return path(n).replace("OCP.OCP.","OCP.",1)
 def box(n):
  return isinstance(n,ast.Call) and ocp(n.func)=="OCP.Bnd.Bnd_Box"
 def inspect_scope(scope):
  boxes=set()
  def visit(n):
   if isinstance(n,(ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef,ast.Lambda)):
    inspect_scope(n)
    return
   if isinstance(n,(ast.Assign,ast.AnnAssign)):
    targets=n.targets if isinstance(n,ast.Assign) else [n.target]
    for dest in targets:
     if path(dest):
      if box(n.value) or path(n.value) in boxes:boxes.add(path(dest))
      else:boxes.discard(path(dest))
   if isinstance(n,ast.Attribute):
    if ocp(n)=="OCP.STEPControl.IFSelect_RetDone":sys.exit(9)
    if n.attr=="Get" and (box(n.value) or path(n.value) in boxes or ocp(n.value)=="OCP.Bnd.Bnd_Box"):sys.exit(10)
    if ocp(n) in ("OCP.BRepBndLib.BRepBndLib.AddOptimal","OCP.BRepBndLib.BRepBndLib.Add","OCP.BRepGProp.BRepGProp.VolumeProperties","OCP.BRepGProp.BRepGProp.VolumePropertiesGK"):sys.exit(11)
   for child in ast.iter_child_nodes(n):visit(child)
  for n in ast.iter_child_nodes(scope):visit(n)
 inspect_scope(t)
 try:
  sys.path.append(req["ocpRoot"])
  import OCP
  if OCP.__version__!=req["ocp"]:sys.exit(12)
  from OCP.IFSelect import IFSelect_RetDone
  from OCP.STEPControl import STEPControl_Reader
  from OCP.BRepGProp import BRepGProp
  from OCP.BRepBndLib import BRepBndLib
  from OCP.Bnd import Bnd_Box
  from OCP.gp import gp_Pnt
  b=Bnd_Box()
  b.Add(gp_Pnt(1,2,3))
  b.Add(gp_Pnt(4,5,6))
  if b.CornerMin().Coord()!=(1,2,3) or b.CornerMax().Coord()!=(4,5,6):sys.exit(12)
  if not all(map(callable,[BRepBndLib.AddOptimal_s,BRepGProp.VolumeProperties_s,STEPControl_Reader])):sys.exit(12)
 except Exception:sys.exit(12)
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
  const ocpRoot = p.ocp ? process.env.ATOMIC_ADVISOR_OCP_ROOT : undefined;
  if (p.ocp) ensure(ocpRoot && isAbsolute(ocpRoot), "trusted OCP root not configured");
  const result = spawnSync(exe, ["-I", "-S", "-B", "-c", parser], {
    input: JSON.stringify({
      code: raw,
      ocp: p.ocp,
      ocpRoot,
      imports: p.imports,
      functions: partial ? {} : p.functions,
    }),
    encoding: "utf8",
    timeout: p.ocp ? 15000 : 5000,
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
    8: "Use explicit OCP imports.",
    9: "Import IFSelect_RetDone from OCP.IFSelect, not OCP.STEPControl.",
    10: "OCP 8 Bnd_Box.Get cannot return Limits here. Use CornerMin().Coord() and CornerMax().Coord().",
    11: "Use OCP static methods with the _s suffix, e.g. AddOptimal_s or VolumeProperties_s.",
    3: "Relative import forbidden.",
    4: "Duplicate top-level function.",
    5: "Unfinished function body (pass or ellipsis).",
    6: "Import outside the permitted dependencies.",
    7: "Missing function or wrong signature. Match every name and positional argument exactly.",
  };
  ensure(result.status !== 12, "OCP workstation probe failed");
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
    ...(p.ocp
      ? [
          "OCP 8: explicit imports, IFSelect_RetDone from OCP.IFSelect, Bnd_Box.CornerMin().Coord() and CornerMax().Coord(), static methods ending in _s.",
        ]
      : []),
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
