// The Forgeworks repetition Guard, as Forgeworks AI runs it on a local turn.
//
// `observe` is copied from desktop/main/guard.cjs (only its hash is a plain
// JSON string here: the key is compared, never stored); guard.test.ts runs
// both on the same tool events and requires the same warnings. The Guard's
// files (guard6 history, guard2 stop memo) are written by Rust
// (src-tauri/src/development.rs) in the desktop's format.
/* eslint-disable */
// @ts-nocheck -- verbatim copy; keep it diffable against guard.cjs.
const digest=(x: unknown)=>JSON.stringify(x);
export function observe(rec: any, kind: string, p: any): { redirect?: boolean; stop?: boolean; text: string } | undefined {
  if(!p || !p.tool || !['tool_progress','tool_result'].includes(kind)) return;
  const g=rec.loopWatch??={pending:new Map(),rows:[],warned:false,stopped:false};
  if(g.stopped)return;
  if(kind==='tool_progress'){
    if(g.pending.size>=128)g.pending.delete(g.pending.keys().next().value);
    if(p.call_id)g.pending.set(p.call_id,digest([p.tool,p.label]));
    return;
  }
  const input=g.pending.get(p.call_id);
  g.pending.delete(p.call_id);
  const tool=p.tool.split('.').pop();
  const failed=['error','denied','failed','blocked'].includes(p.status);
  g.calls=(g.calls||0)+1;
  // Calls the agent held back never ran; an edit answered NO CHANGE wrote nothing. Neither is a failure or an edit.
  const held=failed && /(^|\n)(Skipped (a|an|the) |Build deferred once for review\.|A ZIP already exists for this source this turn\.|Campaign already read this turn\.|not run: it came after `)/.test(String(p.summary||''));
  const unchanged=!failed && /NO CHANGE\. Nothing was written/.test(String(p.summary||''));
  g.failures=(g.failures||0)+Number(failed && !held);
  g.factorio ||= tool.startsWith('factorio_');
  if(!failed && !unchanged && /^(factorio_edit|workspace_write|write|edit|patch)$/.test(tool))g.edits=(g.edits||0)+1;
  // Bridge 3: the owner's graphics switch (rules §9) refused this call. Never retry graphics through the bridge.
  if(failed && /GRAPHICS_DISABLED|refused: bridge graphics are (off|development)/.test(String(p.summary||''))){
    g.graphicsRefusals=(g.graphicsRefusals||0)+1;
    if(g.graphicsRefusals>=2){
      g.stopped=true;
      return {stop:true,text:'Bridge graphics are switched off by the owner (Forgeworks rules §9) and graphics were requested again. Stopping this turn. Use a non-bridge artwork route or a standalone owner-PC kit.'};
    }
    return {stop:false,text:'Bridge graphics are switched off by the owner (Forgeworks rules §9). Do not retry, reroute or change configuration. Continue non-graphics work or use a non-bridge artwork route.'};
  }
  // Successful mutations and unknown successful operations start a new window.
  if(!failed && !unchanged && !/^(read|list|stat|search|grep|glob|find|forgeworks_status|workspace_(source|read|list|stat|search)|factorio_(campaign|find|regression|lua_tests|mod_check|mod_info|inventory|aio_inspect|dependencies|lookup|history|graphics|prototypes|stable_audit))$/.test(tool)){
    g.rows=[];g.warned=false;return;
  }
  const summary=String(p.summary||'').replace(/(UNTRUSTED EXTERNAL CONTENT )\w+/g,'$1');
  g.rows.push({key:digest([input,p.tool,p.status,summary,p.line]),failed,tool:p.tool});
  if(g.rows.length>24)g.rows.shift();
  const repeated=n=>{
    const r=g.rows.slice(-n);
    if(r.length<n)return false;
    const errors=r.filter(x=>x.failed);
    const keys=new Set(r.map(x=>x.key));
    return (keys.size<=n/3 && r.every(x=>r.some(y=>y!==x&&x.key===y.key))) ||
      (errors.length>=Math.ceil(n*.75) && new Set(errors.map(x=>x.tool)).size<=3);
  };
  const campaignRetries=g.rows.slice(-10).filter(x=>x.failed && x.tool.endsWith('.factorio_campaign')).length;
  if(!g.redirected && (campaignRetries>=3 || repeated(9))){
    g.redirected=true;
    g.redirectAt=g.calls;
    return {redirect:true,text:'Repeated operations detected. Reviewing the remaining work.'};
  }
  if(g.warned && g.rows.length>=g.stopAt && repeated(18)){
    g.stopped=true;
    return {stop:true,text:'Guard 9 TEST requested a stop after '+g.calls+' tool results, including '+g.failures+' failures. Successful edit calls observed: '+(g.edits||0)+'. '+(g.factorio?'Verify the working tree and pending native tests. ':'Review partial work. ')+'No rollback requested.'};
  }
  if(!g.warned && repeated(12)){
    g.warned=true;g.stopAt=Math.min(24,g.rows.length+6);
    return {stop:false,text:'Repeated calls detected. Forgeworks will stop this turn if the cycle continues. Check recent tool results.'};
  }
}

export const guidanceText='Forgeworks automatic recovery. Preserve the original request and permissions. Reuse existing evidence. Do not repeat rejected or unchanged calls. For large text use workspace_source with start_line or symbol and follow next_line. A new range is progress. Advance a different pending step within scope, or reply with confirmed changes, tests and the specific blocker. No permission changes.';
const factorio=' Reuse the campaign and checkpoint hash. Run existing kit tests with factorio_lua_tests using the mod folder and tests array. A rerouted test covers only its existing assertions. Use nested regression tables for data and sibling Lua tests for functions. Check prior_smoke_reports on native preparation and verify matching evidence. Separate historical errors from fresh failures. Do not rerun the same regression or campaign. Prefer the next authorized isolated native check when its inputs are verified. Never claim acceptance from smoke.';
export const guidance=(f?: boolean)=>guidanceText+(f?factorio:'');
export const label='Guard 9 TEST';
