// Local text snapshots. Only an explicit insertion transfers content to a draft.
const ForgeworksSources = (() => {
  const maxBytes = 65536;
  const bytes = text => new TextEncoder().encode(text).length;
  const key = folder => 'forgeworks.sources.v1:' + folder;

  function validate(record) {
    if (!record || typeof record.notes !== 'string' || record.notes.length > 8192 ||
        !Array.isArray(record.files) || record.files.length > 24 ||
        record.files.some(f => !f || typeof f.name !== 'string' || !f.name ||
          typeof f.text !== 'string' || f.text.includes('\0')) ||
        new Set(record.files.map(f => f.name)).size !== record.files.length ||
        bytes(JSON.stringify(record)) > maxBytes) {
      throw Error('Invalid snapshot or project limit exceeded (24 files, 64 KiB total).');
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
      if (file.size > maxBytes) throw Error('File exceeds 64 KiB: ' + file.name);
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

  function open(folder, choose, insert) {
    const dialog = document.createElement('dialog');
    dialog.className = 'fw-sources';
    dialog.setAttribute('aria-label', 'Project Sources');
    dialog.innerHTML = `
      <h2>Project Sources</h2><strong></strong><button>Save and change folder…</button>
      <p>Notes and text snapshots stay in this desktop profile. Remove and re-add a file to refresh it.</p>
      <label>Project notes<textarea rows="4" maxlength="8192"></textarea></label>
      <p>Add UTF-8 files · 24 files, 64 KiB total</p><input type="file" multiple>
      <section></section><p role="alert"></p>
      <p>Inserting adds notes and checked files to the draft. Sending shares them with the selected model.</p>
      <button>Save</button><button>Save and insert</button><button>Cancel</button>`;
    const one = selector => dialog.querySelector(selector);
    const [change, persist, use, cancel] = dialog.querySelectorAll('button');
    const notes = one('textarea'), picker = one('input'), list = one('section');
    const error = one('[role=alert]');
    const selected = new Set();
    one('strong').textContent = folder;
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.onkeydown = event => event.stopPropagation();
    cancel.onclick = () => dialog.close();
    dialog.showModal();
    let record;
    try { record = load(localStorage, folder); }
    catch (err) {
      error.textContent = 'Cannot read project: ' + err.message;
      persist.disabled = use.disabled = picker.disabled = notes.disabled = true;
      return;
    }
    notes.value = record.notes;
    const snapshot = () => ({notes:notes.value, files:record.files});
    function draw() {
      list.replaceChildren();
      for (const file of record.files) {
        const row = document.createElement('div');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = selected.has(file.name);
        check.onchange = () => check.checked ? selected.add(file.name) : selected.delete(file.name);
        const label = document.createElement('label');
        label.append(check, ' ' + file.name);
        const remove = document.createElement('button');
        remove.textContent = 'Remove';
        remove.onclick = () => {
          selected.delete(file.name);
          record.files = record.files.filter(f => f !== file);
          draw();
        };
        const preview = document.createElement('details');
        const title = document.createElement('summary');
        title.textContent = 'Preview';
        const pre = document.createElement('pre');
        pre.textContent = file.text;
        preview.append(title, pre);
        row.append(label, remove, preview);
        list.append(row);
      }
    }
    draw();
    picker.onchange = async () => {
      error.textContent = '';
      list.inert = picker.disabled = persist.disabled = use.disabled = change.disabled = true;
      try { record = await add(snapshot(), Array.from(picker.files)); draw(); }
      catch (err) { error.textContent = err.message; }
      finally {
        picker.value = '';
        list.inert = picker.disabled = persist.disabled = use.disabled = change.disabled = false;
      }
    };
    function finish(action) {
      try {
        const data = snapshot();
        const text = action === use ? context(data, selected) : '';
        save(localStorage, folder, data);
        if (text) insert(text, folder);
        dialog.close();
        if (action === change) choose();
      } catch (err) { error.textContent = err.message; }
    }
    for (const button of [change, persist, use]) button.onclick = () => finish(button);
  }
  return {open, load, save, add, context};
})();
if (typeof module !== 'undefined') module.exports = ForgeworksSources;
