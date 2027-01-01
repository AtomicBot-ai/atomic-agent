import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Which files a session may edit in place but never replace — the
 * fan-out contract's `inputs` (F51), keyed by worker session.
 *
 * The same shape as `FanoutScopeRegistry`, for the same reason: a tool
 * sees only its `ToolContext`, so a fact about the session it runs in
 * has to be looked up by session id. The worker runner declares a
 * worker's inputs before its turn and clears them in the same `finally`
 * as its refuse policy; `os.fs.write` asks `inputsOf` before it
 * replaces anything (`fs-input-guard.ts`). An orchestrator or a plain
 * session never has an entry here, so the registry says nothing about
 * them — their inputs are the request's, checked by name.
 */
export class DeclaredInputsRegistry {
  private readonly outputs = new Map<string, readonly string[]>();
  private readonly bySession = new Map<string, readonly string[]>();

  /** Declare `paths` (absolute, already resolved) for `sessionId`; replaces any earlier list. */
  declare(sessionId: string, paths: readonly string[], outputs?: readonly string[]): void {
    this.outputs.delete(sessionId);
    if(outputs) this.outputs.set(sessionId, outputs.map(p=>resolve(p)));
    const absolute = [...new Set(paths.filter((path) => isAbsolute(path)))];
    if (absolute.length === 0) {
      this.bySession.delete(sessionId);
      return;
    }
    this.bySession.set(sessionId, absolute);
  }

  /** Drop a session's list. Safe to call when nothing was declared. */
  outputsOf(sessionId:string) { return this.outputs.get(sessionId); }

  clear(sessionId: string): void {
    this.outputs.delete(sessionId);
    this.bySession.delete(sessionId);
  }

  /** The absolute paths declared for `sessionId`; empty when none. */
  inputsOf(sessionId: string): readonly string[] {
    return this.bySession.get(sessionId) ?? [];
  }
}

/** Optional per-session restriction layered on top of normal approvals. */
export async function assertOutputPath(registry: {outputsOf?:(id:string)=>readonly string[]|undefined}|undefined,
  id:string, root:string, target:string) {
  const paths=registry?.outputsOf?.(id);
  if(!paths)return;
  const rel=relative(root,target);
  if(!rel || rel===".." || rel.startsWith(".."+sep) || isAbsolute(rel) ||
      !paths.some(p=>relative(p,target)===""))throw Error("DENIED: undeclared write in evidence task");
  for(let p=target; relative(root,p)!=="";p=dirname(p)){
    try{
      const st=await lstat(p);
      if(st.isSymbolicLink() || (p===target ? !st.isFile() || st.nlink!==1 : !st.isDirectory()))
        throw Error("DENIED: redirected evidence output");
    }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT") throw e;}
  }
}
