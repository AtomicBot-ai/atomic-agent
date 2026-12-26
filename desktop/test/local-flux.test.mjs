import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {GpuQueue,validatePreview} from '../out/main/gpu-workloads.js';
import {fleetState,withRadiance,verifyPng} from '../out/main/local-flux.js';
const p={prompt:'ore crusher',width:1024,height:512,seed:0,project:'a',chat:'b'};
const fleet=state=>({version:'2.9.0',models:[{id:'qwen4-35b',state,in_flight:0,waiting:0}]});
test('input bounds and pinned fleet identity',()=>{
  for(const bad of [{width:1},{height:128},{prompt:' '},{prompt:'a'.repeat(1601)},{seed:-1},{seed:2**32},{seed:1.2}])
    assert.throws(()=>validatePreview({...p,...bad}));
  assert.throws(()=>fleetState({...fleet('cold'),version:'2.8'}));
  const f=fleet('resident');f.models[0].waiting=1;
  assert.equal(fleetState(f),'busy');
});
test('waiting starts, FIFO, queued and active cancellation, no admission while tool finishes',async()=>{
  const seen=[];
  let unlock;
  const gate=new Promise(resolve=>{unlock=resolve});
  const q=new GpuQueue(()=>false,async(j,check)=>{seen.push(j.seed);await gate;check()});
  const leave=q.enter();
  const first=q.enqueue(p),second=q.enqueue({...p,seed:1});
  q.enqueue({...p,seed:2});
  assert.equal(q.enter(),null);
  q.cancel(second);
  assert.deepEqual(seen,[]);
  leave();
  await sleep(320);
  q.cancel(first);
  assert.deepEqual(seen,[0]); assert.equal(q.blocked,true);
  unlock();await sleep(10);
  assert.deepEqual(seen,[0,2]);
  assert.deepEqual(q.list('a').map(j=>j.phase),['Cancelled','Cancelled','Saved']);
  assert.equal(q.blocked,false);
});
test('verify cold, VRAM and external reactivation, restore on failure',async()=>{
  for(const mode of ['ok','fail','reactivated','probe']){
    let state='resident',ran=false;
    const calls=[];
    const api=async a=>{calls.push(a);if(a==='load')state='resident';if(a==='unload')state='cold';return fleet(state)};
    const operation=withRadiance({},()=>{},async()=>{ran=true;if(mode==='fail')throw Error('bridge')},api,async()=>{
      assert.equal(state,'cold');
      if(mode==='reactivated')state='resident';
      if(mode==='probe')throw Error('missing');
      return 12*2**30;
    });
    if(mode==='ok')await operation;else await assert.rejects(operation);
    assert.equal(ran,['ok','fail'].includes(mode));
    assert.deepEqual(calls.slice(-2),['load','fleet']);
    assert.equal(state,'resident');
  }
});
test('PNG integrity and requested dimensions',()=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const hash=createHash('sha256').update(png).digest('hex'),size={width:1,height:1};
  assert.equal(verifyPng(png,hash,size),png);
  assert.throws(()=>verifyPng(png,hash,p));
  assert.throws(()=>verifyPng(png,'bad',size));
});

test('MCP handshake, qualified generation, verified retrieval, project separation and history after restart',async t=>{
  const {localFlux}=await import('../out/main/local-flux.js');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {crc32,deflateSync}=await import('node:zlib');
  const dir=await mkdtemp(join(tmpdir(),'fw-mcp-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b};
  function chunk(name,data){
    const bytes=Buffer.concat([Buffer.from(name),data]);
    return Buffer.concat([u32(data.length),bytes,u32(crc32(bytes))]);
  }
  const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(p.width),u32(p.height),Buffer.from([8,0,0,0,0])])),
    chunk('IDAT',deflateSync(Buffer.alloc((p.width+1)*p.height))),chunk('IEND',Buffer.alloc(0))]);
  const hash=createHash('sha256').update(png).digest('hex');
  const seen=[];
  const job_id='a'.repeat(32);
  const text=o=>({content:[{type:'text',text:JSON.stringify(o)}]});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(String(url),'http://127.0.0.1:8001/mcp');
    if(options.method==='GET')return new Response(null,{status:405});
    const {id,method,params}=JSON.parse(options.body);
    if(method==='notifications/initialized')return new Response(null,{status:202});
    let result;
    if(method==='initialize')result={protocolVersion:params.protocolVersion,serverInfo:{name:'bridge',version:'0.10.0'},capabilities:{tools:{}}};
    else {
      seen.push(params.name);
      if(params.name==='comfyui_flux_status')result=text({status:'PASS',native_qualification:'private',model:{diffusion_models:'flux-2-klein-4b-fp8.safetensors',text_encoders:'qwen_3_4b.safetensors',vae:'flux2-vae.safetensors'}});
      else if(params.name==='comfyui_flux_generate'){
        assert.deepEqual(params.arguments,{width:p.width,height:p.height,prompt:p.prompt,seed:0});
        result=text({status:'PASS',job_id,image:{sha256:hash}});
      } else {
        assert.deepEqual(params.arguments,{job_id,expected_sha256:hash});
        result={content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]};
      }
    }
    return Response.json({jsonrpc:'2.0',id,result});
  });
  const create=()=>localFlux(dir,()=>false,id=>'/projects/'+id,b=>b.equals(png),(_j,_c,go)=>go(),async()=>{});
  const app=create();
  const id=await app.request('start',p);
  for(let n=0;n<200 && app.queue.blocked;n++)await sleep(10);
  const [job]=app.queue.list('a');
  assert.equal(job.phase,'Saved',job.error);
  assert.deepEqual(seen,['comfyui_flux_status','comfyui_flux_generate','comfyui_get_image']);
  const next=create();
  assert.equal((await next.request('history',p))[0].hash,hash);
  assert.equal((await next.request('history',{project:'b'})).length,0);
  assert.equal(await next.request('image',{...p,id}),'data:image/png;base64,'+png.toString('base64'));
  assert.deepEqual(await next.image(p.project,id),png);
  await assert.rejects(next.image("b",id));
  await assert.rejects(next.image(p.project,"../outside"));
});
