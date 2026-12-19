// Agent prose and locally checked archives are independent. Never infer a
// successful build, test or native acceptance from the assistant's wording.
const DevelopmentDelivery=(()=>{
  function restore(log){
    const last=log.at(-1);
    if(last?.k!=='assistant'||last.placeholder||last.replyFiles?.some(f=>/\.zip$/i.test(f)))return;
    for(let i=log.length-2;i>=0;i--){
      const row=log[i];
      if(row.k!=='user'||row.steered)continue;
      const caption=String(row.text||'').split('\n\n[attachments]\n')[0].trim()
        .replace(/\nEditable project subfolders: Imported-[\w-]+(?:, Imported-[\w-]+)*$/,'');
      if(/(?:^|\n)cont(?:\s+[^?\n]{1,180})?$/i.test(caption) &&
         (/\.zip \(application\/zip,/i.test(row.text)||/read.only inspection|did not run|no changes (?:were )?made|no zip/i.test(last.text)))last.delivery=[];
      break;
    }
  }
  function html(item,escape){
    if(item.deliveryPending)return '<p role="status">Checking attached ZIPs…</p>';
    if(!Array.isArray(item.delivery)){
      if(!item.storedAt)return '';
      return (item.replyFiles||[]).filter(path=>/\.zip$/i.test(path)).map(path=>
        '<button class="btn btn-s sm" data-fw-recheck="'+escape(path)+'">Check and save '+escape(path.split('/').pop())+'…</button>').join(' ');
    }
    const rows=item.delivery.map((file,i)=>{
      if(file.error)return '<p>'+escape(file.name)+' · '+escape(file.error)+'</p>';
      return '<div class="fw-download"><button class="btn btn-p sm" data-fw-save="'+i+'" data-fw-turn="'+escape(item.turn)+'">Save ZIP…</button>'+
        '<strong>'+escape(file.name)+'</strong><br>'+file.count+' files · '+(file.bytes/1048576).toFixed(2)+' MiB · CRC checked'+
        '<details><summary>SHA-256</summary><code>'+escape(file.sha256)+'</code></details></div>';
    }).join('');
    if(item.delivery.some(f=>f.sha256))return rows;
    return rows+'<div class="fw-download"><strong>No verified ZIP delivered</strong><p>Check the blockers below before continuing.</p>'+
      '<button type="button" class="btn btn-s sm" data-fw-implement>Implement and package…</button></div>';
  }
  async function finish(item,id){
    if(!item.development||!BR?.delivery)return;
    item.deliveryPending=true;
    try{item.delivery=await BR.delivery(id)||[];}
    catch{item.delivery=[{name:'Verification unavailable',error:'Check the reply attachments.'}];}
    finally{item.deliveryPending=false;if(S.log.includes(item))render();}
  }
  if(typeof document!=='undefined')document.addEventListener('click',async ev=>{
    const button=ev.target.closest?.('button[data-fw-recheck],button[data-fw-save],button[data-fw-implement]');
    if(!button)return;
    if(button.hasAttribute('data-fw-implement')){
      const e=document.getElementById('entry');
      if(!e||S.busy||S.pending||e.value.trim()||S.draft?.trim()){
        toast('Keep your draft','Clear the composer or finish the current turn first.','bad');return;
      }
      e.value=S.draft='Use this chat’s latest working copy. Implement the next permitted change, run fresh tests and attach the verified development ZIP. Report actual changes, fresh test results and blockers.\ncont';
      e.dispatchEvent(new Event('input',{bubbles:true}));e.focus();return;
    }
    button.disabled=true;
    try{
      let id=button.dataset.fwTurn,index=Number(button.dataset.fwSave);
      if(button.dataset.fwRecheck){
        const sid=S.agentSession;
        const result=await BR.recheckZip(sid,button.dataset.fwRecheck);
        if(sid!==S.agentSession)return;
        if(!result.files?.[0]?.sha256)throw Error(result.files?.[0]?.error||'ZIP check failed.');
        id=result.id;index=0;
      }
      if(await BR.delivery(id,index))toast('ZIP saved','The copy matched the verified SHA-256.');
    }catch(e){toast('Could not save ZIP',e.message,'bad');}
    finally{button.disabled=false;}
  });
  return {html,finish,restore};
})();
if(typeof module!=='undefined')module.exports=DevelopmentDelivery;
