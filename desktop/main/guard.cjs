const {createHash}=require('node:crypto');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
module.exports=function observe(rec,kind,p){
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
};

const fs=require('node:fs'),path=require('node:path');
const guidance='Forgeworks automatic recovery. Preserve the original request and permissions. Reuse existing evidence. Do not repeat rejected or unchanged calls. For large text use workspace_source with start_line or symbol and follow next_line. A new range is progress. Advance a different pending step within scope, or reply with confirmed changes, tests and the specific blocker. No permission changes.';
const factorio=' Reuse the campaign and checkpoint hash. Run existing kit tests with factorio_lua_tests using the mod folder and tests array. A rerouted test covers only its existing assertions. Use nested regression tables for data and sibling Lua tests for functions. Check prior_smoke_reports on native preparation and verify matching evidence. Separate historical errors from fresh failures. Do not rerun the same regression or campaign. Prefer the next authorized isolated native check when its inputs are verified. Never claim acceptance from smoke.';
module.exports.memo=function(root,project,sid,save){
  if(!root||!project||!sid)return '';
  try{
    const folder=path.join(root,'guard2');
    const file=path.join(folder,digest([project,sid])+'.json');
    if(save){
      fs.mkdirSync(folder,{recursive:true,mode:0o700});
      const tmp=file+'.'+require('node:crypto').randomUUID();
      fs.writeFileSync(tmp,JSON.stringify({at:Date.now(),factorio:!!save.factorio,calls:save.calls,failures:save.failures}),{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file);
    }else{
      const m=JSON.parse(fs.readFileSync(file,'utf8'));
      if(Number.isFinite(m.at)&&Date.now()-m.at<86400000&&Date.now()>=m.at)
        return 'Previous local turn encountered repetition. Verify current state before continuing. '+guidance+(m.factorio?' Read campaign at most once this turn.':'')+'\n';
    }
  }catch{}
  return '';
};
module.exports.guidance=f=>guidance+(f?factorio:'');
const categories=['factorio_regression','factorio_fixture','factorio_smoke','factorio_native_prepare','factorio_aio','factorio_lua_tests','factorio_mod_build','factorio_checkpoint','workspace_read','workspace_write','edit','write'];
module.exports.history=function(root,project,event){
 if(!root||!project||project==='local')return '';
 const folder=path.join(root,'guard6'),file=path.join(folder,digest(project)+'.json');
 try{
  let old={};
  try{old=JSON.parse(fs.readFileSync(file,'utf8'))}catch{}
  const now=Date.now(),data={};
  for(const k of categories){
    const row=old?.[k];
    if(row&&Number.isSafeInteger(row.at)&&now>=row.at&&now-row.at<86400000&&['returned','error'].includes(row.status))
      data[k]={at:row.at,status:row.status};
  }
  if(!event){
    const rows=Object.keys(data).sort((a,b)=>data[b].at-data[a].at).slice(0,6);
    return rows.length?'Recent project tool activity (transport only, verify actual evidence): '+rows.map(k=>k+' '+data[k].status).join(', ')+'. Avoid unchanged retries. Checkpoints alone do not advance implementation.\n':'';
  }
  const key=String(event.tool).split('.').pop();
  if(!categories.includes(key))return '';
  const status=['error','failed','denied','blocked'].includes(event.status)?'error':['ok','success','completed'].includes(event.status)?'returned':null;
  if(!status||(data[key]?.status===status&&now-data[key].at<60000))return '';
  data[key]={at:now,status};
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const tmp=file+'.'+require('node:crypto').randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
 }catch{}
 return '';
};
module.exports.label='Guard 9 TEST';
