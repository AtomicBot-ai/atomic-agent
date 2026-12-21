const observe=require('./guard.cjs'),assert=require('node:assert/strict');
function call(rec,i,tool='os.fs.read',status='ok'){
 const p={tool,status,label:String(i),call_id:String(i),summary:'same'};
 observe(rec,'tool_progress',p);
 observe(rec,'compact',{});
 return observe(rec,'tool_result',p);
}
for(const failed of [false,true]){
 const rec={};
 for(let i=1;i<=30;i++){
 const res=failed?call(rec,i,'tool','error'):call(rec,i%4,['os.fs.read','mcp.local.factorio_campaign','mcp.local.factorio_regression'][i%3===2?2:i%4%2]);
 if(!failed)continue;
 assert.equal(res?.stop,i===12?false:i===18?true:undefined);
 }
}
const a={},b={};
for(let i=1;i<=60;i++){
 assert.equal(call(a,i%3,['os.fs.read','mcp.x.factorio_campaign','mcp.x.factorio_regression'][i%3])?.stop,i===12?false:i===18?true:undefined);
 assert.equal(call(b,i),undefined);
}
const c={};
for(let i=1;i<=60;i++)assert.equal(call(c,1,i%10?'os.fs.read':'mcp.x.factorio_edit')?.redirect,i===9?true:undefined);
console.log('Guard fixtures passed');
const d={};
for(let i=0;i<3;i++){
  assert.equal(call(d,i,'mcp.local.factorio_campaign','error')?.redirect,i===2?true:undefined);
  call(d,i,'os.fs.read');
}
const root=require('fs').mkdtempSync(require('path').join(require('os').tmpdir(),'guard-test-'));
observe.memo(root,'p','s',d.loopWatch);
assert.match(observe.memo(root,'p','s'),/campaign/);
assert.equal(observe.memo(root,'p','other'),'');
assert.equal(observe.memo(root,'other','s'),'');
console.log('Recovery fixtures passed');
observe.history(root,'p',{tool:'bridge.factorio_smoke',status:'error',summary:'secret'});
assert.match(observe.history(root,'p'),/smoke error/);
assert.equal(observe.history(root,'other'),'');
observe.history(root,'p',{tool:'bridge.factorio_smoke',status:'ok'});
assert.match(observe.history(root,'p'),/smoke returned/);
assert.equal(observe.history(root,'local'),'');
assert(!observe.history(root,'p').includes('secret'));
assert.match(observe.guidance(true),/workspace_source/);
assert.match(observe.guidance(false),/next_line/);
assert.match(observe.guidance(true),/factorio_lua_tests/);
