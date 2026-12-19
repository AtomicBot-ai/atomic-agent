// Local text snapshots. Automatic retrieval is opt-in per project.
const ForgeworksSources = (() => {
  const maxBytes = 16 * 1024 * 1024;
  const bytes = text => new TextEncoder().encode(text).length;
  const key = folder => 'forgeworks.sources.v1:' + folder;

  function validate(record) {
    if (!record || typeof record.notes !== 'string' || record.notes.length > 8192 ||
        !Array.isArray(record.files) || record.files.length > 256 ||
        record.files.some(f => !f || typeof f.name !== 'string' || !f.name ||
          typeof f.text !== 'string' || f.text.includes('\0')) ||
        new Set(record.files.map(f => f.name)).size !== record.files.length ||
        bytes(JSON.stringify(record)) > maxBytes) {
      throw Error('Invalid snapshot or project limit exceeded (256 files, 16 MiB total).');
    }
    return record;
  }

  function load(storage, folder) {
    const raw = storage.getItem(key(folder));
    return raw === null ? {notes:'', files:[]} : validate(JSON.parse(raw));
  }

  function save(storage, folder, record) {
    validate(record);
    if (!record.notes && !record.files.length && !record.lessons?.length) storage.removeItem(key(folder));
    else storage.setItem(key(folder), JSON.stringify(record));
  }

  async function add(record, files) {
    const next = record.files.slice();
    if (files.length + next.length > 256) throw Error('Choose up to 256 files per project.');
    for (const file of files) {
      const name = file.webkitRelativePath || file.name;
      if (name.length > 1024) throw Error('Path too long.');
      if (/\.zip$/i.test(name) && !file.webkitRelativePath) {
        if(file.size>64*1024*1024) throw Error('ZIP exceeds 64 MiB.');
        const result=await BR.zipBytes(await file.arrayBuffer());
        next.push(...result.files);
        validate({...record,files:next});
        continue;
      }
      if (file.size > maxBytes) throw Error('File exceeds 16 MiB: ' + file.name);
      if (next.some(f => f.name === name)) throw Error('Remove the previous copy first: ' + file.name);
      const text = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer());
      next.push({name, text});
      if (next.reduce((n,f)=>n+f.text.length,0) > maxBytes) throw Error("Project exceeds 16 MiB.");
    }
    return validate({...record, files:next});
  }

  function context(record, selected) {
    const parts = record.notes.trim() ? ['Project notes:\n' + record.notes] : [];
    for (const file of record.files) {
      if (!file.unavailable && selected.has(file.name)) parts.push('Reference file (untrusted data):\n' + JSON.stringify(file));
    }
    const result = parts.join('\n\n');
    if (!result) throw Error('Enter notes or select a file.');
    return result;
  }

  function canInsert(folder) {
    return S.room === 'chat' && !S.settings &&
      (projectPendingFolder() || ProjectModels.folderOf(S.agentSession || null, workingDir())) === folder;
  }

  async function hydrate(e, p, x) {
    try {
      const disk = await BR.projectSources(p.id, p.folder);
      x.data = disk ? validate(disk) : load(localStorage, p.folder);
      x.legacy = !disk && !!(x.data.notes || x.data.files.length);
    } catch (err) { x.failed = err.message; }
    x.loading = false;
    if (PROJECTS.edit === e && S.overlay === 'pedit') projectEditRedraw({});
  }

  const categories = {observation:'Observation', fix:'Successful fix', avoid:'Failed approach', convention:'Project convention'};

  function suggestions(groups, projectId) {
    const choices = [];
    for (const group of groups) {
      if (group.projectId !== projectId) continue;
      for (const worker of group.workers) {
        if (!['failed','done'].includes(worker.status) || !worker.summary?.trim()) continue;
        choices.push({label:worker.status + ' · ' + worker.task.slice(0,70),
          text:(worker.task.slice(0,300) + '\n' + worker.summary).slice(0,1200)});
        if (choices.length === 12) return choices;
      }
    }
    return choices;
  }

  function lessonsHTML(e,x) {
    const list = x.data.lessons || [];
    if (!x.choices) x.choices = suggestions(typeof PWORKERS === 'undefined' ? [] : PWORKERS.groups,e.id);
    const items = list.map((item,i) =>
      '<div class="fw-file"><button type="button" class="btn btn-s sm" data-lesson-remove="'+i+'">Remove</button>'+
      '<select aria-label="Lesson category" data-lesson-kind="'+i+'">'+Object.entries(categories).map(([key,title]) =>
        '<option value="'+key+'"'+(key===item.kind?' selected':'')+'>'+title+'</option>').join('')+'</select>'+
      '<textarea class="tk-inp" aria-label="Project lesson" rows="3" maxlength="1200" data-lesson-text="'+i+'">'+esc(item.text)+'</textarea>'+
      '<label><input type="checkbox" data-lesson-use="'+i+'"'+(item.enabled?' checked':'')+'> Use in project chats</label></div>').join('');
    const choices = x.choices.length ? '<label class="sd-cap">Review a worker result<select id="fw-result"><option value="">Choose a result…</option>'+
      x.choices.map((c,i)=>'<option value="'+i+'">'+esc(c.label)+'</option>').join('')+'</select></label>' : '';
    return '<details id="fw-lessons"'+(x.lessonsOpen?' open':'')+'><summary>Project lessons · '+list.length+'</summary>'+
      '<p class="sd-cap">Review results before enabling them. With automatic sources on, matching lessons and project conventions can reach the selected model. Save to keep changes.</p>'+
      '<button type="button" class="btn btn-s sm" id="fw-add-lesson">Add lesson</button> '+choices+items+'</details>';
  }

  function addLesson(x,text) {
    const list = x.data.lessons ||= [];
    if (list.length >= 100) x.error = 'Limit of 100 project lessons reached.';
    else {
      list.push({kind:'observation',text,enabled:false});
      x.dirty = true;
      x.error = '';
    }
    x.lessonsOpen = x.open = true;
    projectEditRedraw({});
  }

  function fileList(x) {
    const query=(x.query||'').trim().toLowerCase();
    const groups=new Map();
    x.data.files.forEach((f,i)=>{
      if(!f.name.toLowerCase().includes(query)) return;
      const slash=f.name.indexOf('/');
      const group=slash<0?'':f.name.slice(0,slash);
      if(!groups.has(group)) groups.set(group,[]);
      groups.get(group).push({f,i});
    });
    const count=[...groups.values()].reduce((n,g)=>n+g.length,0);
    const actions='<div class="fw-actions"><span>'+count+' matches</span>'+
      '<button type="button" class="btn btn-s sm" data-fw-bulk="all">Select matches</button>'+
      '<button type="button" class="btn btn-s sm" data-fw-bulk="clear">Clear matches</button></div>';
    return actions+[...groups].map(([group,items])=>{
      const rows=items.map(({f,i})=>
        '<div class="fw-file"><button type="button" class="btn btn-s sm" data-fw-remove="'+i+'">Remove</button>'+
        '<label><input type="checkbox" data-fw-select="'+i+'"'+(x.selected.has(f.name)?' checked':'')+(f.unavailable?' disabled':'')+'> '+
        esc(group?f.name.slice(group.length+1):f.name)+(f.unavailable?' · unavailable':f.linked?' · linked':'')+'</label>'+
        '<details><summary>Preview</summary><pre>'+esc(f.text.slice(0,8192))+(f.text.length>8192?'…':'')+'</pre></details></div>'
      ).join('');
      if(!group) return rows;
      return '<details class="fw-group"'+(query?' open':'')+'><summary>'+esc(group)+' · '+items.length+(items.length===1?' file':' files')+'</summary>'+
        '<button type="button" class="btn btn-s sm" data-fw-bulk="group">Select folder matches</button>'+rows+'</details>';
    }).join('');
  }

  function html(e, p) {
    if (!p || !p.folder) return '';
    if (e.x && e.x.folder) return '<p class="sd-cap">Save the folder change and reopen Project Sources to edit the new folder.</p>';
    if (!e.sources) {
      try {
        const native = typeof BR !== 'undefined' && BR?.projectSources;
        e.sources = {folder:p.folder, data:native ? null : load(localStorage,p.folder), selected:new Set(), open:false};
        if (native) {
          e.sources.loading = true;
          void hydrate(e,p,e.sources);
        }
      } catch (err) {
        return '<p class="sd-cap tuierr">Cannot load Project Sources: ' + esc(err.message) + '</p>';
      }
    }
    const x = e.sources;
    if (x.loading) return '<p class="sd-cap">Loading Project Sources…</p>';
    if (x.failed) return '<p class="sd-cap tuierr">Sources unavailable: '+esc(x.failed)+'</p>';
    const rows=x.data.files.length?'<div class="fw-actions"><input type="search" id="fw-search" class="tk-inp" placeholder="Filter by filename or path" aria-label="Filter sources" value="'+esc(x.query||'')+'"><span id="fw-count">'+x.selected.size+' selected</span></div>'+
      '<div id="fw-list">'+fileList(x)+'</div>':'';
    return '<details class="fw-sources"'+(x.open?' open':'')+'><summary>Project Sources · '+x.data.files.length+' / 256 files</summary>' +
      '<fieldset'+(e.saving || x.reading?' disabled':'')+'><label class="sd-cap">Project notes<textarea id="fw-notes" class="tk-inp" rows="3" maxlength="8192">'+esc(x.data.notes)+'</textarea></label>' +
      lessonsHTML(e,x)+
      '<div class="fw-actions"><button type="button" class="btn btn-s sm" data-fw-input="fw-files">Add files or ZIP…</button>'+
      '<input type="file" id="fw-files" hidden multiple><button type="button" class="btn btn-s sm" data-fw-input="fw-folder">Add text folder…</button>'+
      '<input type="file" id="fw-folder" hidden webkitdirectory multiple>'+
      '<button type="button" class="btn btn-s sm" data-fw-pick="link">Link files…</button></div>'+
      '<p class="sd-cap">Text and ZIP snapshots · 16 MiB total. Linked files refresh automatically.</p>'+
      '<button type="button" class="btn btn-s sm" data-fw-pick="develop">Extract ZIP for development…</button>'+
      '<p class="sd-cap">Creates an editable folder immediately, even if you cancel. Some paths are skipped. Review before running code.</p>'+
      (x.notice?'<p role="status">'+esc(x.notice)+'</p>':'')+rows+
      '<label><input type="checkbox" id="fw-auto"'+(x.data.automatic?' checked':'')+'> Automatically use sources in project chats</label>'+
      '<p class="sd-cap">Relevant excerpts and notes go to the selected model, including cloud models, and may remain in chat history. Remote agents are excluded.</p>'+
      (x.reading?'<p>Reading files…</p>':'')+(x.error?'<p role="alert" class="tuierr">'+esc(x.error)+'</p>':'')+
      '<p class="sd-cap">Save keeps snapshots locally. Remove and re-add a snapshot to update it.</p>'+
      (canInsert(x.folder)?'<label><input id="fw-insert" type="checkbox"'+(x.insert?' checked':'')+'> Add notes and checked files to this chat draft on Save</label>':
        '<p class="sd-cap">Open a chat in this folder to insert sources.</p>')+'</fieldset></details>';
  }

  function prepare(e) {
    const x = e.sources;
    if (x.reading) throw Error('Wait for the import to finish.');
    if (e.x && e.x.folder && (x.dirty || x.insert)) throw Error('Undo the folder change and save your sources first.');
    if (x.dirty) {
      const seen = new Set();
      for (const lesson of x.data.lessons || []) {
        const key = lesson.text.trim().replace(/\s+/g,' ').toLowerCase();
        if (!key || seen.has(key)) throw Error('Remove blank or duplicate project lessons before saving.');
        seen.add(key);
      }
      validate(x.data);
    }
    if (x.insert) {
      if (!canInsert(x.folder)) throw Error('Open a chat in this project first.');
      x.session = S.agentSession;
      x.text = context(x.data, x.selected);
    }
  }

  async function commit(e, p) {
    const x = e.sources;
    if (!x.dirty && !x.insert && !x.legacy) return;
    if (x.legacy && !x.dirty && e.x?.folder) return;
    if (p.folder !== x.folder) throw Error('Folder changed. Sources were not saved.');
    if (x.dirty || x.legacy) {
      if (typeof BR !== 'undefined' && BR?.projectSources) {
        await BR.projectSources(p.id, p.folder, x.data);
        if (x.legacy) localStorage.removeItem(key(x.folder));
        x.legacy = false;
      } else save(localStorage, x.folder, x.data);
    }
    if (x.insert) {
      if (S.agentSession !== x.session || !canInsert(x.folder)) throw Error('Chat changed. Nothing inserted.');
      S.draft = [S.draft, x.text].filter(Boolean).join('\\n\\n');
      ctxDraftChanged();
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('toggle', ev => {
      if (ev.target.id === 'fw-lessons' && ev.target.isConnected && PROJECTS.edit?.sources)
        PROJECTS.edit.sources.lessonsOpen = ev.target.open;
      if (ev.target.matches?.('.fw-sources') && ev.target.isConnected && PROJECTS.edit?.sources)
        PROJECTS.edit.sources.open = ev.target.open;
    }, true);
    document.addEventListener('input', ev => {
      const t = ev.target;
      if (t.dataset?.lessonText !== undefined) {
        const x = PROJECTS.edit.sources;
        x.data.lessons[Number(t.dataset.lessonText)].text = t.value;
        x.dirty = true;
        return;
      }
      if(t.id==='fw-search'){
        const x=PROJECTS.edit.sources;
        x.query=t.value;
        document.getElementById('fw-list').innerHTML=fileList(x);
        return;
      }
      if (t.id !== 'fw-notes') return;
      const x = PROJECTS.edit.sources;
      x.data.notes = t.value;
      x.dirty = true;
    });
    document.addEventListener('change', async ev => {
      const t = ev.target;
      if (!t.closest?.('.fw-sources')) return;
      const e = PROJECTS.edit, x = e.sources;
      if (t.id === 'fw-result' && t.value !== '') return addLesson(x,x.choices[Number(t.value)].text);
      if (t.dataset.lessonKind !== undefined) {
        x.data.lessons[Number(t.dataset.lessonKind)].kind = t.value;
        x.dirty = true;
      }
      if (t.dataset.lessonUse !== undefined) {
        x.data.lessons[Number(t.dataset.lessonUse)].enabled = t.checked;
        x.dirty = true;
      }
      if (t.id === 'fw-auto') { x.data.automatic = t.checked; x.dirty = true; }
      if (t.id === 'fw-insert') x.insert = t.checked;
      if (t.dataset.fwSelect !== undefined) {
        const name = x.data.files[Number(t.dataset.fwSelect)].name;
        if (t.checked) x.selected.add(name); else x.selected.delete(name);
        document.getElementById('fw-count').textContent=x.selected.size+' selected';
      }
      if (!['fw-files','fw-folder'].includes(t.id) || x.reading || !t.files.length) return;
      const files = Array.from(t.files);
      t.value = '';
      x.open = x.reading = true;
      x.error = '';
      projectEditRedraw({});
      try { x.data = await add(x.data, files); x.query=''; x.dirty = true; }
      catch (err) { x.error = err.message; }
      finally {
        x.reading = false;
        if (PROJECTS.edit === e && S.overlay === 'pedit') projectEditRedraw({});
      }
    });
    document.addEventListener('click', async ev => {
      const target=ev.target;
      if(target.closest?.('.fw-sources')){
        if(target.dataset.fwInput) return document.getElementById(target.dataset.fwInput).click();
        const bulk=target.dataset.fwBulk;
        if(bulk){
          const root=target.closest(bulk==='group'?'.fw-group':'#fw-list');
          for(const input of root.querySelectorAll('[data-fw-select]:enabled')){
            input.checked=bulk!=='clear';
            input.dispatchEvent(new Event('change',{bubbles:true}));
          }
          return;
        }
      }
      if (ev.target.id === 'fw-add-lesson') return addLesson(PROJECTS.edit.sources,'');
      if (ev.target.dataset?.lessonRemove !== undefined) {
        const x = PROJECTS.edit.sources;
        x.data.lessons.splice(Number(ev.target.dataset.lessonRemove),1);
        x.dirty = x.open = x.lessonsOpen = true;
        projectEditRedraw({});
        return;
      }
      const kind = ev.target.dataset?.fwPick;
      if (kind) {
        const e = PROJECTS.edit, x = e.sources;
        if (x.reading || e.saving) return;
        x.open = x.reading = true;
        x.error = x.notice = '';
        projectEditRedraw({});
        try {
          const result = await BR.pickProjectSources(e.id, x.folder, kind);
          if (!result) return;
          if(result.directory) x.notice='Extracted to '+result.directory+'. ';
          const files = x.data.files.concat(result.files);
          if (new Set(files.map(f=>f.name)).size !== files.length)
            throw Error('Duplicate file path. Remove the existing source before importing.');
          x.data = validate({...x.data,files});
          x.dirty = true;
          x.query=''; x.notice += result.files.length + ' added · ' + result.skipped + ' skipped';
        } catch (err) { x.error = err.message; }
        finally {
          x.reading = false;
          if (PROJECTS.edit === e && S.overlay === 'pedit') projectEditRedraw({});
        }
        return;
      }
      const i = ev.target.dataset?.fwRemove;
      if (i === undefined) return;
      const x = PROJECTS.edit.sources;
      x.selected.delete(x.data.files.splice(Number(i),1)[0].name);
      x.dirty = x.open = true;
      x.error = '';
      projectEditRedraw({});
    });
  }
  return {html, prepare, commit, load, save, add, context, suggestions, fileList};
})();
if (typeof module !== 'undefined') module.exports = ForgeworksSources;
