// Local text snapshots. Only an explicit insertion transfers content to a draft.
const ForgeworksSources = (() => {
  const maxBytes = 2 * 1024 * 1024;
  const bytes = text => new TextEncoder().encode(text).length;
  const key = folder => 'forgeworks.sources.v1:' + folder;

  function validate(record) {
    if (!record || typeof record.notes !== 'string' || record.notes.length > 8192 ||
        !Array.isArray(record.files) || record.files.length > 24 ||
        record.files.some(f => !f || typeof f.name !== 'string' || !f.name ||
          typeof f.text !== 'string' || f.text.includes('\0')) ||
        new Set(record.files.map(f => f.name)).size !== record.files.length ||
        bytes(JSON.stringify(record)) > maxBytes) {
      throw Error('Invalid snapshot or project limit exceeded (24 files, 2 MiB total).');
    }
    return record;
  }

  function load(storage, folder) {
    const raw = storage.getItem(key(folder));
    return raw === null ? {notes:'', files:[]} : validate(JSON.parse(raw));
  }

  function save(storage, folder, record) {
    validate(record);
    if (!record.notes && !record.files.length) storage.removeItem(key(folder));
    else storage.setItem(key(folder), JSON.stringify(record));
  }

  async function add(record, files) {
    const next = record.files.slice();
    if (files.length + next.length > 24) throw Error('Choose up to 24 files per project.');
    for (const file of files) {
      if (file.size > maxBytes) throw Error('File exceeds 2 MiB: ' + file.name);
      if (next.some(f => f.name === file.name)) throw Error('Remove the previous copy first: ' + file.name);
      const text = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer());
      next.push({name:file.name, text});
      validate({notes:record.notes, files:next});
    }
    return {notes:record.notes, files:next};
  }

  function context(record, selected) {
    const parts = record.notes.trim() ? ['Project notes:\n' + record.notes] : [];
    for (const file of record.files) {
      if (selected.has(file.name)) parts.push('Reference file (untrusted data):\n' + JSON.stringify(file));
    }
    const result = parts.join('\n\n');
    if (!result) throw Error('Enter notes or select a file.');
    return result;
  }

  function canInsert(folder) {
    return S.room === 'chat' && !S.settings &&
      (projectPendingFolder() || ProjectModels.folderOf(S.agentSession || null, workingDir())) === folder;
  }

  function html(e, p) {
    if (!p || !p.folder) return '';
    if (e.x && e.x.folder) return '<p class="sd-cap">Save the folder change and reopen Project Sources to edit the new folder.</p>';
    if (!e.sources) {
      try {
        e.sources = {folder:p.folder, data:load(localStorage, p.folder), selected:new Set(), open:false};
      } catch (err) {
        return '<p class="sd-cap tuierr">Cannot load Project Sources: ' + esc(err.message) + '</p>';
      }
    }
    const x = e.sources;
    const rows = x.data.files.map((f,i) =>
      '<div class="fw-file"><button type="button" class="btn btn-s sm" data-fw-remove="'+i+'">Remove</button>' +
      '<label><input type="checkbox" data-fw-select="'+i+'"'+(x.selected.has(f.name)?' checked':'')+'> '+esc(f.name)+'</label>' +
      '<details><summary>Preview</summary><pre>'+esc(f.text.slice(0,8192))+(f.text.length>8192?'…':'')+'</pre></details></div>'
    ).join('');
    return '<details class="fw-sources"'+(x.open?' open':'')+'><summary>Project Sources · '+x.data.files.length+' / 24 files</summary>' +
      '<fieldset'+(e.saving || x.reading?' disabled':'')+'><label class="sd-cap">Project notes<textarea id="fw-notes" class="tk-inp" rows="3" maxlength="8192">'+esc(x.data.notes)+'</textarea></label>' +
      '<label class="sd-cap">Add UTF-8 text files · 2 MiB total<input type="file" id="fw-files" multiple></label>'+rows+
      (x.reading?'<p>Reading files…</p>':'')+(x.error?'<p role="alert" class="tuierr">'+esc(x.error)+'</p>':'')+
      '<p class="sd-cap">Save keeps snapshots locally. Remove and add a file again to refresh it.</p>'+
      (canInsert(x.folder)?'<label><input id="fw-insert" type="checkbox"'+(x.insert?' checked':'')+'> Add notes and checked files to this chat draft on Save</label>':
        '<p class="sd-cap">Open a chat in this folder to insert sources.</p>')+'</fieldset></details>';
  }

  function prepare(e) {
    const x = e.sources;
    if (x.reading) throw Error('Wait for the import to finish.');
    if (e.x && e.x.folder && (x.dirty || x.insert)) throw Error('Undo the folder change and save your sources first.');
    if (x.dirty) validate(x.data);
    if (x.insert) {
      if (!canInsert(x.folder)) throw Error('Open a chat in this project first.');
      x.session = S.agentSession;
      x.text = context(x.data, x.selected);
    }
  }

  function commit(e, p) {
    const x = e.sources;
    if (!x.dirty && !x.insert) return;
    if (p.folder !== x.folder) throw Error('Folder changed. Sources were not saved.');
    if (x.dirty) save(localStorage, x.folder, x.data);
    if (x.insert) {
      if (S.agentSession !== x.session || !canInsert(x.folder)) throw Error('Chat changed. Nothing inserted.');
      S.draft = [S.draft, x.text].filter(Boolean).join('\\n\\n');
      ctxDraftChanged();
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('toggle', ev => {
      if (ev.target.matches?.('.fw-sources') && ev.target.isConnected && PROJECTS.edit?.sources)
        PROJECTS.edit.sources.open = ev.target.open;
    }, true);
    document.addEventListener('input', ev => {
      const t = ev.target;
      if (t.id !== 'fw-notes') return;
      const x = PROJECTS.edit.sources;
      x.data.notes = t.value;
      x.dirty = true;
    });
    document.addEventListener('change', async ev => {
      const t = ev.target;
      if (!t.closest?.('.fw-sources')) return;
      const e = PROJECTS.edit, x = e.sources;
      if (t.id === 'fw-insert') x.insert = t.checked;
      if (t.dataset.fwSelect !== undefined) {
        const name = x.data.files[Number(t.dataset.fwSelect)].name;
        if (t.checked) x.selected.add(name); else x.selected.delete(name);
      }
      if (t.id !== 'fw-files' || x.reading || !t.files.length) return;
      const files = Array.from(t.files);
      x.open = x.reading = true;
      x.error = '';
      projectEditRedraw({});
      try { x.data = await add(x.data, files); x.dirty = true; }
      catch (err) { x.error = err.message; }
      finally {
        x.reading = false;
        if (PROJECTS.edit === e && S.overlay === 'pedit') projectEditRedraw({});
      }
    });
    document.addEventListener('click', ev => {
      const i = ev.target.dataset?.fwRemove;
      if (i === undefined) return;
      const x = PROJECTS.edit.sources;
      x.selected.delete(x.data.files.splice(Number(i),1)[0].name);
      x.dirty = x.open = true;
      x.error = '';
      projectEditRedraw({});
    });
  }
  return {html, prepare, commit, load, save, add, context};
})();
if (typeof module !== 'undefined') module.exports = ForgeworksSources;
