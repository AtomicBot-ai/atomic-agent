import {it, expect} from 'vitest';
import {factorioBridge} from './forgeworks-bridge.js';
import type {StepContext,StepDependencies} from './step/step-contract.js';
const cwd='/mnt/other/ChatGPT-Workspace', prefix='mcp.local-bridge-bridge.',source='Factorio-Mods/Tests/M',path=source+'/data.lua',sha256='a'.repeat(64);
function router(mode='auto',trusted=true,id=mode) {
  const list=['factorio_extract_mod','factorio_edit','factorio_mod_check','factorio_mod_build','workspace_read','workspace_list','factorio_smoke','factorio_find','workspace_write'].map(n=>({name:prefix+n,forgeworksLocal:trusted}));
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
  expect(r.route(reply)).toBe(reply);
  r.observe(built,{path:source});
  expect(r.route(reply).calls[0]?.args.attachments).toEqual([cwd+'/'+zip]);
  r.observe(edited,{});
  r.observe({...built,status:'error'},{path:source});
  expect(r.route(reply)).toBe(reply);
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
it('uses the matching recovery Core only for approved smoke mode',()=>{
  const kit='Factorio-Mods/Tests/FOI-recovery52-owner-work';
  const mod=kit+'/modsrc/forgeworks-orbital-industry_0.15.0';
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
