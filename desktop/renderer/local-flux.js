// Private preview cards stay outside the transcript sent to language models.
const LocalFlux = (() => {
  const drafts = new WeakMap();
  let dialog, timer, serial = 0;
  const match = text => visible() && /^(?:\/flux\s+\S|(?:generate|draw|create)\s+(?:(?:an?|the)\s+)?[^\n]{0,160}\b(?:icon|image|illustration|sprite|picture|artwork)\s*[.!]?$)/i.test(text);
  const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];
  function scope() {
    if (!drafts.has(S.log)) drafts.set(S.log, crypto.randomUUID());
    const project = PROJECTS.state.chats[S.agentSession] ||
      projectForFolder(PROJECTS.state,projectPendingFolder() || workingDir())?.id || '';
    return {project,chat:S.agentSession || drafts.get(S.log),draft:drafts.get(S.log)};
  }
  const visible = () => BR?.localFlux && !incognitoOn(S.agentSession);
  function inline() {
    if (!visible()) return '';
    queueMicrotask(()=>refresh());
    return '<section style="max-width:720px;margin:auto" data-morph-keep="flux-'+esc(JSON.stringify(scope()))+'" id="flux-inline" aria-live="polite"></section>';
  }
  function button() {
    return visible()?'<button class="btn btn-s sm" type="button" data-flux-open title="Private local FLUX previews and history">FLUX</button>':'';
  }
  const fail = e => toast('Local preview',e.message,'bad');
  async function refresh() {
    const host=document.getElementById('flux-inline');
    if(!host || !visible()) return;
    const ctx=scope(), token=++serial;
    clearTimeout(timer);
    try {
      const jobs=await BR.localFlux('jobs',ctx);
      if(token!==serial || !host.isConnected) return;
      const active=jobs.filter(j=>!j.done);
      if(active.length) timer=setTimeout(refresh,800);
      const mine=j=>j.chat===ctx.chat || j.chat===ctx.draft;
      const rows=jobs.filter(j=>mine(j)&&(!j.done||j.error)).slice(-5);
      const key=JSON.stringify([ctx,jobs.map(j=>[j.id,j.phase,j.hash])]);
      if(host.dataset.state===key) return;
      const history=await BR.localFlux('history',ctx);
      if(token!==serial || !host.isConnected) return;
      host.dataset.state=key;
      host.innerHTML=rows.map(j=>'<p>'+(j.hash?'':esc(j.prompt)+' · ')+esc(j.phase)+(j.error?' · '+esc(j.error):'')+
        (!j.hash&&!j.done&&!j.cancelled?' <button class="btn btn-s sm" data-flux-cancel="'+esc(j.id)+'">Cancel</button>':'')+'</p>').join('')+
        (active.some(j=>!mine(j))?'<p>GPU queue active · <button class="btn btn-s sm" data-flux-open>Manage</button></p>':'');
      for(const item of history.filter(mine).slice(0,5).reverse()) await card(host,item,ctx,jobs.find(j=>j.id===item.id)?.phase==='Saved');
      if(host.isConnected && host.children.length && (!S.log.length || S.stick)) host.scrollIntoView({block:'end'});
    } catch(e) { if(host.isConnected && host.children.length) host.textContent=e.message; }
  }
  async function card(host,item,ctx,restored=false) {
    const box=document.createElement('figure');
    box.style.cssText='margin:16px 0;overflow-wrap:anywhere';
    box.innerHTML='<figcaption>'+esc(item.prompt)+'</figcaption><img style="max-width:100%;width:384px;border-radius:12px" alt="Private preview"><p>Private preview · '+esc(item.width)+' × '+esc(item.height)+' · seed '+esc(item.seed)+' <button class="btn btn-s sm">Regenerate…</button> <button class="btn btn-s sm" data-view>Enlarge</button> <button class="btn btn-s sm" data-export>Save PNG…</button> <button class="btn btn-s sm" data-key>Remove magenta…</button></p>'+(restored?'<small>Qwen restoration confirmed</small>':'');
    box.querySelector('button').onclick=()=>open(item);
    const img=box.querySelector('img');
    const view=box.querySelector('[data-view]');
    view.disabled=true;
    view.onclick=()=>{
      const viewer=document.createElement('dialog');
      viewer.style.cssText='max-width:96vw;max-height:95vh;background:#222427;border:0;border-radius:12px;padding:12px';
      const full=img.cloneNode();
      full.style.cssText='display:block;max-width:90vw;max-height:80vh;object-fit:contain';
      const close=document.createElement('button');
      close.className='btn btn-s sm'; close.textContent='Close';
      close.onclick=()=>viewer.close();
      const compare=document.createElement('input');
      compare.type='file'; compare.accept='image/png,image/jpeg,image/webp';
      const label=document.createElement('label');
      label.textContent=' Compare locally only · ';
      label.append(compare);
      const images=document.createElement('section');
      images.style.cssText='display:flex;align-items:center;gap:8px';
      images.append(full);
      const ref=new Image();
      ref.style.cssText='max-width:43vw;max-height:76vh';
      compare.onchange=async()=>{
        const file=compare.files[0];
        if(!file) return;
        if(file.size>10*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(file.type)){
          fail(Error('Choose PNG, JPEG or WebP up to 10 MiB.'));return;
        }
        const reader=new FileReader();
        reader.onload=()=>{if(viewer.open){ref.src=reader.result;full.style.maxWidth='43vw';images.append(ref);}};
        reader.readAsDataURL(file);
      };
      viewer.onclose=()=>viewer.remove();
      viewer.append(close,label,images);
      document.body.append(viewer);
      viewer.showModal();
    };
    img.style.cursor='zoom-in';
    img.onclick=()=>view.click();
    const key=box.querySelector('[data-key]');
    key.onclick=async()=>{
      key.disabled=true;
      try{if(await BR.localFlux('transparent',{...ctx,id:item.id})) key.textContent='Keyed copy saved';}
      catch(e){fail(e);}
      finally{key.disabled=false;}
    };
    const save=box.querySelector('[data-export]');
    save.onclick=async()=>{
      save.disabled=true;
      try {
        if(await BR.localFlux('export',{...ctx,id:item.id})) save.textContent='Saved · Save again…';
      } catch(e){fail(e);}
      finally {save.disabled=false;}
    };
    host.append(box);
    try { img.src=await BR.localFlux('image',{...ctx,id:item.id}); view.disabled=false; }
    catch { box.querySelector('img').alt='Missing or damaged PNG'; }
  }
  async function start(p,ctx) {
    if(!visible() || scope().chat!==ctx.chat || scope().project!==ctx.project) throw Error('Reopen the preview in the current chat.');
    await BR.localFlux('start',{...p,...ctx});
    refresh();
  }
  async function submit(text,entry) {
    const ctx=scope();
    let prompt=text.replace(/^\/flux\s+/i,'');
    if(/factorio/i.test(prompt)&&/icon|sprite/i.test(prompt))
      prompt+=(/ore crusher/i.test(prompt)?' Wide open feed hopper with visible ore, two exposed toothed crushing rollers, side drive gears and a lower discharge chute.':'')+' Original industrial game asset, isometric view, readable mechanical silhouette, weathered metal, isolated on uniform magenta, no lettering.';
    try {
      await start({prompt,seed:seed(),width:1024,height:1024},ctx);
      if(entry?.isConnected && entry.value.trim()===text && scope().chat===ctx.chat) {
        S.draft=''; entry.value=''; autosize(entry); S.slash=false; ctxDraftChanged();
      }
    } catch(e) { fail(e); }
  }
  async function open(item) {
    if(!visible()) return;
    dialog?.close();
    const d=dialog=document.createElement('dialog'),ctx=scope();
    d.style.cssText='width:min(520px,90vw);max-height:80vh;background:#222427;color:#eee;border:1px solid #555;border-radius:16px;padding:22px;overflow:auto';
    const sizes=['512','768','1024'].map(n=>'<option>'+n+'</option>').join('');
    d.innerHTML='<button class="btn btn-s sm" style="float:right">Close</button><h2>Local FLUX</h2>'+
      '<p>Private previews · '+esc(PROJECTS.state.projects.find(p=>p.id===ctx.project)?.name||'Desktop profile')+'</p>'+
      '<p data-monitor role="status">Reading desktop workload…</p>'+
      '<form><label>Prompt<textarea rows="4" maxlength="1600" required style="display:block;width:100%"></textarea></label>'+
      '<p><label>Seed <input type="number" min="0" max="4294967295" required></label></p>'+
      '<label>Width <select>'+sizes+'</select></label> × <label>Height <select>'+sizes+'</select></label>'+
      '<p>Finish active turns, release Qwen memory, then restore Qwen. Keep other GPU clients idle. Cancellation waits for the running tool.</p>'+
      '<button class="btn btn-p">Generate preview</button><p role="alert"></p></form><section></section><h3>Preview history</h3><div></div>';
    document.body.append(d);
    d.onclose=()=>d.remove();
    d.querySelector('button').onclick=()=>d.close();
    const area=d.querySelector('textarea'),num=d.querySelector('input'),[w,h]=d.querySelectorAll('select');
    area.value=item?.prompt||'';
    num.value=item?.seed??seed();
    w.value=item?.width||1024; h.value=item?.height||1024;
    const err=d.querySelector('[role=alert]');
    d.querySelector('form').onsubmit=async ev=>{
      ev.preventDefault();
      ev.submitter.disabled=true;
      try { await start({prompt:area.value,seed:num.valueAsNumber,width:+w.value,height:+h.value},ctx); d.close(); }
      catch(e){ err.textContent=e.message; ev.submitter.disabled=false; }
    };
    d.showModal();
    try {
      async function monitor(){
        if(!d.open) return;
        try {
          const [status,jobs]=await Promise.all([BR.localFlux('monitor',ctx),BR.localFlux('jobs',ctx)]);
          if(!d.open) return;
          d.querySelector('[data-monitor]').textContent=status.phase+' · '+status.queued+' queued · '+
            (status.free===null?'VRAM unavailable':(status.free/2**30).toFixed(1)+' GiB free');
          const panel=d.querySelector('section');
          const html=jobs.filter(j=>!j.done).map(j=>'<p>'+esc(j.phase)+(j.hash||j.cancelled?'':' <button class="btn btn-s sm" data-flux-cancel="'+esc(j.id)+'">Cancel</button>')+'</p>').join('');
          if(panel.innerHTML!==html) panel.innerHTML=html;
        }catch(e){err.textContent=e.message;}
        if(d.open) setTimeout(monitor,1500);
      }
      void monitor();
      const rows=await BR.localFlux('history',ctx),list=d.querySelector('div');
      const more=document.createElement('button');
      more.className='btn btn-s sm'; more.textContent='Show older previews';
      more.onclick=async()=>{
        more.remove();
        for(const row of rows.splice(0,6)){ if(!d.open) return; await card(list,row,ctx); }
        if(rows.length) list.append(more);
      };
      more.click();
    } catch(e){err.textContent=e.message;}
  }
  document.addEventListener('click',ev=>{
    const data=ev.target.dataset;
    if(data?.fluxOpen!==undefined) open();
    if(data?.fluxCancel) {
      BR.localFlux('cancel',{...scope(),id:data.fluxCancel}).then(refresh).catch(fail);
      ev.target.disabled=true;
    }
  });
  return {button,inline,match,submit};
})();
