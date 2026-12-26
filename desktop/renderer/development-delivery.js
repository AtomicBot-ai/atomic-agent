// Agent prose and locally checked archives are independent. Never infer a
// successful build, test or native acceptance from the assistant's wording.
const DevelopmentDelivery=(()=>{
  const LABELS=[['changes','verification','still open','next implementation priority'],['summary','changes','tests','still open'],['package','changes','fresh tests','blockers']];
  const HEADS=[...new Set(LABELS.flat())];
  // Some providers stream a provisional report followed by the revised reply.
  // Keep both accessible when they differ. Never fold arbitrary Markdown.
  function report(item,text,render){
    if(!(item.development||item.replyFiles?.some(p=>/\.zip$/i.test(p)))||typeof text!=='string')
      return render(text);
    const heads=[];
    let fence=false,titleLine=null;
    for(const match of text.matchAll(/^.*$/gm)){
      const line=match[0].trim();
      if(/^(?:```|~~~)/.test(line))fence=!fence;
      if(fence)continue;
      // A streamed final answer can start directly after the last section.
      const joined=/(?:\*\*(?:Package|Summary):?\*\*|#{1,6}\s+(?:Package|Summary):?|(?<=[.!?])(?:Package|Summary):?)$/i.exec(match[0]);
      if(joined&&joined.index>0&&match[0].slice(0,joined.index).trim()&&['blockers','still open'].includes(heads.at(-1)?.[0])){
        heads.push([heads.at(-1)[0]==='blockers'?'package':'summary',match.index+joined.index]);
        continue;
      }
      const title=line.replace(/^#{1,6}\s+/,'').replace(/\*\*/g,'').replace(/:$/,'').trim().toLowerCase();
      // A report opens with a bold title line just above Summary; it belongs to that report.
      if(title==='summary'&&titleLine!==null)heads.push([title,titleLine]);
      else if(HEADS.includes(title))heads.push([title,match.index]);
      if(line)titleLine=/^\*\*[^*].*\*\*$/.test(line)&&!HEADS.includes(title)?match.index:null;
    }
    // Current reports use Summary, Changes, Tests, Still open; saved chats may hold the older set.
    const labels=LABELS.find(set=>heads[0]?.[0]===set[0]);
    if(!labels||heads.length<8||heads.length%4||heads.some(([h],i)=>h!==labels[i%4]))return render(text);
    const last=text.slice(heads.at(-4)[1]).trim();
    const previous=new Set();
    for(let i=0;i<heads.length-4;i+=4){
      const earlier=text.slice(heads[i][1],heads[i+4][1]).trim();
      if(earlier!==last)previous.add(earlier);
    }
    const before=text.slice(0,heads[0][1]).trim();
    const stale=/^(?:no new zip|no zip|packaging deferred)/i.test(before);
    if(stale)previous.add(before);
    return render([stale?'':before,last].filter(Boolean).join('\n\n'))+
      [...previous].map(first=>'<details><summary>Earlier report from this reply</summary>'+render(first)+'</details>').join('');
  }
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
    return rows+'<div class="fw-download"><strong>No verified ZIP delivered</strong><p>Check what is still open below before continuing.</p>'+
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
      e.value=S.draft='Use this chat’s latest working copy. Implement the next permitted change, run fresh tests and attach the verified development ZIP. Report actual changes, fresh test results and what is still open.\ncont';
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
  return {html,finish,restore,report};
})();
if(typeof module!=='undefined')module.exports=DevelopmentDelivery;
