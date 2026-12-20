import {prepareStepDispatch} from "./step/step-evidence.js";
import {it, expect} from 'vitest';
import {factorioBridge} from './forgeworks-bridge.js';
import type {StepContext,StepDependencies} from './step/step-contract.js';
const cwd='/mnt/other/ChatGPT-Workspace', prefix='mcp.local-bridge-bridge.',source='Factorio-Mods/Tests/M',path=source+'/data.lua',sha256='a'.repeat(64);
function router(mode='auto',trusted=true,id=mode,prepare=false) {
  const list=[...(prepare?['factorio_native_prepare','factorio_campaign','forgeworks_reference','factorio_release_review']:[]),'factorio_checkpoint','factorio_regression','factorio_lua_tests','factorio_extract_mod','factorio_edit','factorio_mod_check','factorio_mod_build','workspace_read','workspace_list','factorio_smoke','factorio_find','workspace_write'].map(n=>({name:prefix+n,forgeworksLocal:trusted}));
  const ctx={session:{id:'run',workingDir:cwd},userMessage:'[Forgeworks local Factorio '+mode+']\ncont'};
  return factorioBridge(ctx as StepContext,{turnId:id,registry:{has:()=>true,list:()=>list}} as unknown as StepDependencies);
}
function batch(tool:string,args:Record<string,unknown>={}) {
  return {kind:'single' as const,calls:[{tool,args}]};
}
const reply=batch('reply',{text:'report'});
const edited={tool:prefix+'factorio_edit',status:'ok' as const,summary:'',truncated:false,details:{structuredContent:{source,path,sha256}}};
const zip='Factorio-Mods/Builds/'+'b'.repeat(20)+'/mod_1.0.0.zip';
const built={...edited,tool:prefix+'factorio_mod_build',details:{structuredContent:{ok:true,source,path:zip,absolute_path:cwd+'/'+zip,sha256}}};
it('requires the local endpoint and project preference',()=>{
  expect(router('auto',false)).toBeUndefined();
  expect(router('off')).toBeUndefined();
});
it('routes discovery and source reads and checks revisions before edits',()=>{
  const r=router()!;
  expect(r.route(batch('os.fs.list',{path:cwd+'/Factorio-Mods/Tests',pattern:'FOI*'})).calls[0]?.tool).toBe(prefix+'factorio_find');
  expect(r.route(batch('os.shell.run',{cmd:'cat '+path})).calls[0]?.tool).toBe(prefix+'workspace_read');
  expect(r.shellAlternative({cmd:'unzip Factorio-Mods/foo.zip'})).toBe(prefix+'factorio_extract_mod');
  const edit=batch('os.fs.edit',{path,oldString:'a',newString:'b'});
  expect(r.route(edit).calls[0]?.tool).toBe(prefix+'workspace_read');
  r.observe({...edited,tool:prefix+'workspace_read',details:{workspaceRevision:{path,sha256}}},{path});
  expect(r.route(edit).calls[0]?.args.expected_sha256).toBe(sha256);
  expect(r.route(batch('os.fs.read',{path:'/tmp/a'})).calls[0]?.tool).toBe('os.fs.read');
});
it('queues one build then delivers the checked workspace artifact without native launch',()=>{
  const r=router()!;
  r.observe(edited,{});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]?.args.attachments).toEqual([cwd+'/'+zip]);
  r.observe(edited,{});
  r.observe({...built,status:'error'},{path:source});
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
});
it('manual mode and smoke mode differ; a native request binds path and hash',()=>{
  const manual=router('manual')!;
  manual.observe(edited,{});
  expect(manual.route(reply)).toBe(reply);
  const r=router('smoke-space-age')!;
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]).toMatchObject({tool:prefix+'factorio_smoke',args:{mode:'space-age',mods:[{path:zip,sha256}]}});
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
});
it('checks an unedited recovery first and holds an audit reply only once',()=>{
  const r=router('auto',true,'recovery')!;
  const attempt=batch(prefix+'factorio_mod_build',{mod_folder_path:source});
  expect(r.route(attempt).calls[0]).toMatchObject({tool:prefix+'factorio_mod_check',args:{path:source}});
  expect(r.route(attempt)).toBe(attempt);
  r.observe(built,{path:source});
  expect(r.holdReply()).toMatch(/outstanding permitted task/);
  expect(r.holdReply()).toBeUndefined();
  expect(r.route(reply).calls[0]?.args.text).toContain('Build only');
  r.observe(edited,{});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]?.args.text).toBe('report');
});
it('leaves manual work, denials and edited turns alone',()=>{
  expect(router('manual',true,'manual-2')!.holdReply()).toBeUndefined();
  const denied=router('auto',true,'denied')!;
  denied.observe({...edited,status:'error',details:{approvalDenied:true}},{});
  expect(denied.holdReply()).toBeUndefined();
  const r=router('auto',true,'change')!;
  r.observe(edited,{});
  expect(r.holdReply()).toBeUndefined();
});
it('ends a failure streak with the first tool and a safe reason, never raw arguments',()=>{
  const r=router('auto',true,'streak')!;
  const error={...edited,status:'error' as const,summary:'MCP error -32602 secret123'};
  for(let i=0;i<4;i++)r.observe(error,{});
  const stopped=r.route(batch('os.shell.run',{cmd:'retry'})).calls[0]!;
  expect(stopped.tool).toBe('reply');
  expect(stopped.args.text).toContain('factorio_edit (invalid tool arguments)');
  expect(stopped.args.text).not.toContain('secret123');
  expect(r.holdReply()).toBeUndefined();
  r.observe(edited,{});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
});
it.each(['forgeworks-orbital-industry','another-mod'])('uses only the matching Core for %s in approved smoke mode',(name)=>{
  const kit='Factorio-Mods/Tests/FOI-recovery52-owner-work';
  const mod=kit+'/modsrc/'+name+'_0.15.0';
  const candidate={path:zip,sha256};
  const run=(mode:string,file:string)=>{
    const r=router(mode,true,mode+file)!;
    const core={path:file,sha256:'b'.repeat(64)};
    r.observe({...built,details:{structuredContent:{...built.details.structuredContent,source:mod,
      host_lua:{ok:true,candidate_sha256:sha256,core_zip:core},smoke_mods:[candidate,core]}}},{path:mod});
    return r.route(reply).calls[0]!;
  };
  const file=kit+'/mods/forgeworks-core_0.7.0.zip';
  expect(run('smoke-base',file).args.mods).toEqual([candidate,{path:file,sha256:'b'.repeat(64)}]);
  expect(run('auto',file).tool).toBe('reply');
  expect(run('smoke-base',file.replace('52','51')).tool).toBe('reply');
  expect(run('smoke-base',file.replace('mods/','mods/../')).tool).toBe('reply');
});
const suite=prefix+'factorio_lua_tests';
const pass={...edited,tool:suite,details:{structuredContent:{source,ok:true,total:50,passed:50,snapshot_sha256:sha256}}};
it('remembers an exact successful suite within a turn and invalidates on edit',()=>{
  const r=router('auto',true,'same-suite')!;
  const request=batch(suite,{path:source});
  r.observe(pass,{path:source});
  expect(router('auto',true,'same-suite')!.repeatNotice(request)).toContain('50/50');
  expect(router('auto',true,'other-turn')!.repeatNotice(request)).toBeUndefined();
  expect(r.repeatNotice(batch(suite,{path:source,tests:['test_one.lua']}))).toBeUndefined();
  r.observe(edited,{});
  expect(r.repeatNotice(request)).toBeUndefined();
  r.observe(pass,{path:source});
  expect(r.route(request)).toBe(request);
});
it('does not suppress failures, manual checks or partial passes',()=>{
  const request=batch(suite,{path:source});
  const manual=router('manual',true,'repeat-manual')!;
  manual.observe(pass,{path:source});
  expect(manual.repeatNotice(request)).toBeUndefined();
  const r=router('auto',true,'repeat-error')!;
  r.observe({...pass,status:'error'},{path:source});
  expect(r.repeatNotice(request)).toBeUndefined();
  r.observe({...pass,details:{structuredContent:{...pass.details.structuredContent,passed:49}}},{path:source});
  expect(r.repeatNotice(request)).toBeUndefined();
  r.observe(pass,{path:source});
  r.observe({...edited,tool:'os.shell.run'},{});
  expect(r.repeatNotice(request)).toBeUndefined();
});
it('withholds the duplicate at admission and sends a correction without pretending a fresh execution',()=>{
  const r=router('auto',true,'admission-pass')!;
  const request=batch(suite,{path:source});
  r.observe(pass,{path:source});
  const notes:string[]=[];
  const policy={fabricationOf:()=>null,progressNote:null,appendTrimNotice:(n:string)=>notes.push(n)};
  const dispatch=prepareStepDispatch({} as StepContext,{} as StepDependencies,request,
    {} as Parameters<typeof prepareStepDispatch>[3],policy as unknown as Parameters<typeof prepareStepDispatch>[4],
    r.holdReply,r.repeatNotice(request));
  expect(dispatch.calls).toHaveLength(0);
  expect(dispatch.suppressed?.call.tool).toBe(suite);
  expect(notes[0]).toContain('No fresh execution');
});
it('does not auto-deliver a comment edit or an extra unused result binding',()=>{
  const r=router('auto',true,'result-binding')!;
  r.observe({...edited,details:{structuredContent:{...edited.details.structuredContent,edit_kind:'comments or whitespace'}}},{});
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
  r.observe(edited,{oldString:'inspect(x)',newString:'-- explain\nlocal value, reason = inspect(x)'});
  expect(r.holdReply()).toContain('result binding');
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]?.args.attachments).toBeUndefined();
  expect(r.route(reply).calls[0]?.args.text).toContain('Functional change unconfirmed');
  r.observe(edited,{oldString:'return nil',newString:'return reason'});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
});
it('keeps a functional edit dirty when comments are edited later',()=>{
  const r=router('auto',true,'mixed')!;
  r.observe(edited,{oldString:'return 1',newString:'return 2'});
  r.observe(edited,{oldString:'-- a',newString:'-- b'});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
});
it('manual mode leaves documentation delivery available',()=>{
  const r=router('manual',true,'manual-docs')!;
  r.observe(edited,{oldString:'-- a',newString:'-- b'});
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]?.args.attachments).toEqual([cwd+'/'+zip]);
});

const change={...edited,details:{structuredContent:{...edited.details.structuredContent,edit_kind:'content changed',lua_warnings:['test']}}};
const buildRequest=batch(prefix+'factorio_mod_build',{path:source});
it('reviews an edited source once, then packages only its latest revision',()=>{
  const r=router('auto',true,'review')!;
  r.observe(change,{});
  const first=r.route(reply);
  expect(r.repeatNotice(first)).toContain('1 Lua findings');
  r.observe(change,{});
  const next=r.route(reply);
  expect(next.calls[0]?.tool).toBe(prefix+'factorio_mod_build');
  expect(r.repeatNotice(next)).toBeUndefined();
  r.observe(built,{path:source});
  expect(r.repeatNotice(buildRequest)).toContain('already exists');
  r.observe(change,{});
  expect(r.repeatNotice(buildRequest)).toBeUndefined();
  const replacement=cwd+'/'+zip.replace('bbbb','aaaa');
  r.observe({...built,details:{structuredContent:{...built.details.structuredContent,path:replacement.slice(cwd.length+1),absolute_path:replacement}}},{path:source});
  expect(r.route(batch('reply',{text:'done',attachments:[cwd+'/'+zip]})).calls[0]?.args.attachments).toEqual([replacement]);
});
it('excludes failed checks from delivery until a correction',()=>{
  const r=router('auto',true,'failed-check')!;
  r.observe(change,{});
  r.observe({...pass,details:{structuredContent:{source,ok:false}}},{path:source});
  expect(r.route(reply).calls[0]?.args.text).toContain('Delivery incomplete');
  expect(r.repeatNotice(buildRequest)).toContain('failed check');
  r.observe(change,{});
  expect(r.repeatNotice(buildRequest)).toContain('deferred once');
});
it('does not queue builds after denial or intervene in manual delivery',()=>{
  const r=router('auto',true,'denied-build')!;
  r.observe(change,{});
  r.observe({...edited,status:'error',details:{approvalDenied:true}},{});
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
  const m=router('manual',true,'manual-build')!;
  m.observe(change,{});
  expect(m.repeatNotice(buildRequest)).toBeUndefined();
  expect(m.route(reply)).toBe(reply);
});
it('stages only verified dependencies before native smoke and excludes failed candidates',()=>{
  const r=router('smoke-base',true,'staged',true)!;
  r.observe(built,{path:source});
  const prep=r.route(reply).calls[0]!;
  expect(prep.tool).toBe(prefix+'factorio_native_prepare');
  const dep={path:'Factorio-Mods/Tests/Dependencies-'+'c'.repeat(24)+'/ore_1.0.0.zip',sha256};
  const mods=[{path:zip,sha256},dep];
  r.observe({...edited,tool:prep.tool,details:{structuredContent:{mode:'base',mods,ok:true}}},prep.args);
  const smoke=r.route(reply).calls[0]!;
  expect(smoke).toMatchObject({tool:prefix+'factorio_smoke',args:{mods,mode:'base'}});
  r.observe({...edited,tool:smoke.tool,details:{structuredContent:{status:'FAIL',ok:false}}},smoke.args);
  expect(r.route(reply).calls[0]?.args.attachments).toEqual([]);
  expect(r.holdReply()).toContain('job logs');
  expect(r.holdReply()).toBeUndefined();
  r.observe(change,{});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
});
it('rejects substituted native pins without launching the game',()=>{
  const r=router('smoke-base',true,'substitution',true)!;
  r.observe(built,{path:source});
  const prep=r.route(reply).calls[0]!;
  r.observe({...edited,tool:prep.tool,details:{structuredContent:{mode:'base',mods:[{path:zip,sha256:'1'.repeat(64)}],ok:true}}},prep.args);
  expect(r.route(reply).calls[0]?.args.text).toContain('Delivery incomplete');
});
it('replays the failed selection after correction before a new build',()=>{
  const r=router('auto',true,'repair')!;
  const args={path:source,tests:['test_ore.lua']};
  r.observe(change,{});
  r.observe({...pass,details:{structuredContent:{source,ok:false,failed:'test_ore.lua'}}},args);
  expect(r.route(reply).calls[0]?.tool).toBe('reply');
  r.observe(change,{});
  expect(r.route(buildRequest).calls[0]).toMatchObject({tool:suite,args});
  r.observe(pass,args);
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
});
it('advertises reference paging and evidence review only when discovered',()=>{
  expect(router('auto',true,'old')!.notice).not.toContain('forgeworks_reference');
  const notice=router('auto',true,'records',true)!.notice;
  expect(notice).toContain('resume_offset');
  expect(notice).toContain('factorio_release_review');
});

it('a rejected regression request does not poison delivery or clear a genuine failure',()=>{
  const r=router('auto',true,'validation')!;
  const rejected={...pass,tool:prefix+'factorio_regression',status:'error' as const,
    details:{structuredContent:{source,ok:false,validation_error:true,executed:false}}};
  r.observe(change,{});
  r.observe(rejected,{path:source});
  r.observe(pass,{path:source});
  expect(r.route(reply).calls[0]?.tool).toBe(prefix+'factorio_mod_build');
  r.observe({...rejected,details:{structuredContent:{source,ok:false,failed:'case.lua'}}},{path:source});
  r.observe(rejected,{path:source});
  r.observe(pass,{path:source});
  expect(r.repeatNotice(buildRequest)).toContain('factorio_regression');
});
it('reuses only the matching campaign revision and refreshes after a checkpoint conflict',()=>{
  const r=router('auto',true,'checkpoint-cache',true)!;
  const tool=prefix+'factorio_campaign';
  r.observe({...pass,tool,details:{structuredContent:{project:source,checkpoint:{sha256}}}},{path:source});
  expect(r.repeatNotice(batch(tool,{path:source}))).toContain(sha256);
  expect(r.repeatNotice(batch(tool,{path:source+'2'}))).toBeUndefined();
  r.observe({...pass,tool:prefix+'factorio_checkpoint',status:'error'},{path:source});
  expect(r.repeatNotice(batch(tool,{path:source}))).toBeUndefined();
});

it('routes a single verified ZIP without inventing a Core dependency',()=>{
  for(const digest of [sha256,'c'.repeat(64)]){
    const r=router('smoke-base',true,'single-'+digest)!;
    const candidate={path:zip,sha256};
    r.observe({...built,details:{structuredContent:{...built.details.structuredContent,
      host_lua:{ok:true,candidate_sha256:digest},smoke_mods:[candidate]}}},{path:source});
    const call=r.route(reply).calls[0]!;
    if(digest===sha256)expect(call.args.mods).toEqual([candidate]);
    else expect(call.tool).toBe('reply');
  }
});
