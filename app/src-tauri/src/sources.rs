//! Changing a project's sources, in the desktop's format and with its rules
//! (desktop `main/project-knowledge.ts` validate/save, `project-import.ts`
//! linkFiles/developZip, `project-edits.ts` editLinked):
//! - the record `<state>/project-sources/<sha256(id)>.json` is checked as the
//!   desktop checks it and written through a temp file, mode 0600;
//! - linked files are paths inside the project folder, never hidden, build
//!   or secret folders, UTF-8 text, 16 MiB in all;
//! - an attached ZIP, when the project has "extract" on, is unpacked into a
//!   new `Imported-XXXXXX` folder and its text files linked;
//! - the source editor saves a checkpoint of the old text before writing.

use crate::development::{checkpoints_dir_pub, recent_edit_rows, uuid_pub};
use crate::projects::{safe_name, sha256_hex, Project};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};

const TEXT_LIMIT: usize = 16 * 1024 * 1024;
const EDIT_LIMIT: usize = 1024 * 1024;
const LESSON_KINDS: [&str; 4] = ["observation", "fix", "avoid", "convention"];

fn bytes_hex(b: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

/// The desktop's `cleanLessons`.
fn clean_lessons(input: Option<&Value>) -> Result<Vec<Value>, String> {
    let Some(v) = input.filter(|v| !v.is_null()) else { return Ok(vec![]) };
    let list = v.as_array().filter(|l| l.len() <= 100).ok_or("Save up to 100 lessons per project.")?;
    let mut seen = HashSet::new();
    let mut out = vec![];
    for e in list {
        let kind = e.get("kind").and_then(Value::as_str).filter(|k| LESSON_KINDS.contains(k));
        let text = e.get("text").and_then(Value::as_str);
        let (Some(kind), Some(text)) = (kind, text) else { return Err("Each lesson needs a category and up to 1,200 characters.".into()) };
        if text.trim().is_empty() || text.chars().count() > 1200 || text.contains('\0') { return Err("Each lesson needs a category and up to 1,200 characters.".into()); }
        let t = text.trim();
        let key = t.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        if !seen.insert(key) { return Err("Duplicate project lesson.".into()); }
        out.push(json!({ "kind": kind, "text": t, "enabled": e.get("enabled").and_then(Value::as_bool) == Some(true) }));
    }
    Ok(out)
}

/// The desktop's `validate`: the stored form of a sources record (linked text emptied).
pub fn validate(input: &Value) -> Result<Value, String> {
    let bad = || "Invalid project sources or limit exceeded (256 files, 16 MiB).".to_string();
    let notes = input.get("notes").and_then(Value::as_str).filter(|n| n.chars().count() <= 8192).ok_or_else(bad)?;
    let files = input.get("files").and_then(Value::as_array).filter(|f| f.len() <= 256).ok_or_else(bad)?;
    let mut names = HashSet::new();
    let mut out_files = vec![];
    for f in files {
        let name = f.get("name").and_then(Value::as_str).filter(|n| !n.is_empty() && n.chars().count() <= 1024).ok_or_else(bad)?;
        let text = f.get("text").and_then(Value::as_str).filter(|t| !t.contains('\0')).ok_or_else(bad)?;
        if !names.insert(name.to_string()) { return Err(bad()); }
        let mut row = Map::new();
        row.insert("name".into(), json!(name));
        if f.get("linked").and_then(Value::as_bool) == Some(true) { row.insert("text".into(), json!("")); row.insert("linked".into(), json!(true)); }
        else { row.insert("text".into(), json!(text)); }
        if f.get("pinned").and_then(Value::as_bool) == Some(true) { row.insert("pinned".into(), json!(true)); }
        out_files.push(Value::Object(row));
    }
    if serde_json::to_vec(input).map(|v| v.len()).unwrap_or(usize::MAX) > TEXT_LIMIT { return Err(bad()); }
    let lessons = clean_lessons(input.get("lessons"))?;
    let mut out = Map::new();
    if input.get("extract").and_then(Value::as_bool) == Some(true) { out.insert("extract".into(), json!(true)); }
    if input.get("checkpoint").and_then(Value::as_bool) == Some(true) { out.insert("checkpoint".into(), json!(true)); }
    if !lessons.is_empty() { out.insert("lessons".into(), Value::Array(lessons)); }
    out.insert("notes".into(), json!(notes));
    out.insert("files".into(), Value::Array(out_files));
    out.insert("automatic".into(), json!(input.get("automatic").and_then(Value::as_bool) == Some(true)));
    Ok(Value::Object(out))
}

fn record_path(state: &Path, p: &Project) -> PathBuf {
    state.join("project-sources").join(format!("{}.json", sha256_hex(&p.id)))
}

/// The stored record's data for editing (as stored: linked text empty), or an empty one.
pub fn stored(state: &Path, p: &Project) -> Value {
    crate::projects::stored_sources(state, p).and_then(|d| validate(&d).ok())
        .unwrap_or_else(|| json!({ "notes": "", "files": [], "automatic": false }))
}

/// Check and write a project's sources record (the desktop's `saveKnowledge`).
pub fn save(state: &Path, p: &Project, data: &Value) -> Result<Value, String> {
    let data = validate(data)?;
    let dir = state.join("project-sources");
    fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).map_err(|e| e.to_string())?;
    let path = record_path(state, p);
    let tmp = PathBuf::from(format!("{}.{}", path.display(), uuid_pub()));
    let body = json!({ "id": p.id, "folder": p.folder, "data": data }).to_string();
    let done = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)
        .and_then(|mut f| f.write_all(body.as_bytes())).and_then(|_| fs::rename(&tmp, &path));
    let _ = fs::remove_file(&tmp);
    done.map_err(|e| e.to_string())?;
    Ok(data)
}

/// A file's text if it is a regular UTF-8 file at most `max` bytes, opened without following links.
fn read_text(path: &Path, max: usize) -> Result<String, String> {
    let mut f = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).map_err(|_| "Could not open the file.".to_string())?;
    let meta = f.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() as usize > max { return Err("Not a regular file or import limit exceeded.".into()); }
    let mut b = Vec::with_capacity(meta.len() as usize);
    Read::by_ref(&mut f).take(max as u64 + 1).read_to_end(&mut b).map_err(|e| e.to_string())?;
    if b.len() > max || b.contains(&0) { return Err("Binary content".into()); }
    String::from_utf8(b).map_err(|_| "Not UTF-8 text.".into())
}

/// The desktop's `linkFiles`: absolute paths inside the project folder as linked sources.
pub fn link_files(p: &Project, paths: &[PathBuf]) -> Result<Vec<Value>, String> {
    if paths.len() > 256 { return Err("Select at most 256 files.".into()); }
    let root = fs::canonicalize(&p.folder).map_err(|_| "The project folder is missing.".to_string())?;
    let mut left = TEXT_LIMIT;
    let mut out = vec![];
    for path in paths {
        let err = || "Choose regular, non-hidden files inside this project.".to_string();
        let rel = path.strip_prefix(&root).map_err(|_| err())?;
        if !rel.components().all(|c| matches!(c, Component::Normal(_))) { return Err(err()); }
        let name = rel.to_string_lossy().into_owned();
        if !safe_name(&name) || fs::canonicalize(path).ok().as_deref() != Some(root.join(&name).as_path()) { return Err(err()); }
        let text = read_text(path, left).map_err(|e| format!("{name}: {e}"))?;
        left -= text.len();
        out.push(json!({ "name": name, "text": text, "linked": true }));
    }
    Ok(out)
}

const ALLOWED_EXT: &[&str] = &["md", "txt", "mdx", "rst", "json", "jsonc", "lua", "cfg", "ini", "toml", "yml", "yaml", "csv", "xml", "html", "htm", "css", "scss",
    "js", "jsx", "ts", "tsx", "mjs", "mts", "cjs", "cts", "mjsx", "cjsx", "mtsx", "ctsx", "py", "rs", "go", "java", "kt", "c", "cpp", "cs", "h", "hpp", "sh", "bash", "fish",
    "sql", "vue", "svelte", "rb", "php", "swift", "zig", "diff", "patch"];

fn allowed(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, e)| ALLOWED_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Imported { pub directory: String, pub added: usize }

fn random_suffix() -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut b = [0u8; 6];
    getrandom::getrandom(&mut b).expect("system random source");
    b.iter().map(|x| CHARS[*x as usize % CHARS.len()] as char).collect()
}

/// Where an unpacked ZIP belongs: `Factorio-Mods/` when the project has that folder and the ZIP holds mod
/// files (the bridge's Factorio tools only work in there), otherwise the project folder itself.
fn zip_home(zip: &Path, root: &Path) -> &'static str {
    if !fs::symlink_metadata(root.join("Factorio-Mods")).is_ok_and(|m| m.is_dir()) { return ""; }
    let Ok(f) = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(zip) else { return "" };
    let Ok(archive) = zip::ZipArchive::new(f) else { return "" };
    let modlike = archive.file_names().flatten().any(|n| n.ends_with(".lua") || n.rsplit('/').next() == Some("info.json"));
    if modlike { "Factorio-Mods/" } else { "" }
}

/// Unpack `zip` into a new `Imported-XXXXXX` folder of the project and return its text files as linked sources.
fn develop_zip(zip: &Path, folder: &Path) -> Result<(String, Vec<Value>), String> {
    let root = fs::canonicalize(folder).map_err(|_| "The project folder is missing.".to_string())?;
    let mut file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(zip).map_err(|_| "Could not open the ZIP.".to_string())?;
    let before = file.metadata().map_err(|e| e.to_string())?;
    if !before.is_file() || before.len() > 500 * 1024 * 1024 { return Err("Choose a regular ZIP up to 500 MiB.".into()); }
    let home = zip_home(zip, &root);
    let (dest, dir_name) = loop {
        let name = format!("{home}Imported-{}", random_suffix());
        let d = root.join(&name);
        match fs::DirBuilder::new().mode(0o700).create(&d) {
            Ok(()) => break (d, name),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    };
    let result = (|| -> Result<Vec<Value>, String> {
        let mut archive = zip::ZipArchive::new(&mut file).map_err(|_| "Not a readable ZIP archive.".to_string())?;
        if archive.len() > 10_000 { return Err("ZIP exceeds 10,000 entries.".into()); }
        let mut names = HashSet::new();
        let mut files = vec![];
        let (mut remaining, mut text_left) = (1024u64 * 1024 * 1024, TEXT_LIMIT as i64);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|_| "Damaged ZIP entry.".to_string())?;
            let name = entry.name().map_err(|_| "Unreadable entry name.".to_string())?.into_owned();
            if name.ends_with('/') { continue; }
            let kind = entry.unix_mode().map(|m| m & 0o170000).unwrap_or(0);
            if !safe_name(&name) || (kind != 0 && kind != 0o100000) || entry.encrypted() { continue; }
            if !names.insert(name.clone()) { return Err(format!("Duplicate ZIP path: {name}")); }
            if entry.size() > remaining { return Err("ZIP exceeds 1 GiB expanded.".into()); }
            let path = dest.join(&name);
            let parent = path.parent().ok_or("Unsafe extraction path.")?;
            fs::DirBuilder::new().recursive(true).mode(0o700).create(parent).map_err(|e| e.to_string())?;
            if fs::canonicalize(parent).ok().as_deref() != Some(parent) { return Err("Unsafe extraction path.".into()); }
            let mut out = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path).map_err(|e| e.to_string())?;
            let capture = allowed(&name) && files.len() < 256 && (entry.size() as i64) <= text_left;
            let mut kept = vec![];
            let mut buf = vec![0u8; 64 * 1024];
            let mut size = 0u64;
            loop {
                let n = entry.read(&mut buf).map_err(|_| format!("Damaged ZIP entry: {name}"))?;
                if n == 0 { break; }
                size += n as u64;
                if size > entry.size() || size > remaining { return Err("ZIP expansion limit exceeded.".into()); }
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                if capture { kept.extend_from_slice(&buf[..n]); }
            }
            remaining -= size;
            if size != entry.size() { return Err(format!("Damaged ZIP entry: {name}")); }
            if capture && !kept.contains(&0) {
                if let Ok(text) = String::from_utf8(kept) {
                    let source = json!({ "name": format!("{dir_name}/{name}"), "text": text, "linked": true });
                    let cost = serde_json::to_vec(&source).map(|v| v.len()).unwrap_or(usize::MAX) as i64 + 1;
                    if cost <= text_left - 65536 && source["name"].as_str().unwrap().chars().count() <= 1024 { files.push(source); text_left -= cost; }
                }
            }
        }
        if names.is_empty() { return Err("No supported UTF-8 source files in ZIP.".into()); }
        let after = fs::metadata(zip).map_err(|e| e.to_string())?;
        if after.len() != before.len() || after.modified().ok() != before.modified().ok() { return Err("Archive changed during import.".into()); }
        Ok(files)
    })();
    match result {
        Ok(files) => Ok((dir_name, files)),
        Err(e) => { let _ = fs::remove_dir_all(&dest); Err(e) }
    }
}

/// The desktop's `importAttachedZip`: only for a project with "extract" on.
pub fn import_attached_zip(state: &Path, p: &Project, zip: &Path) -> Result<Option<Imported>, String> {
    if stored(state, p)["extract"] != json!(true) { return Ok(None); }
    import_zip(state, p, zip).map(Some)
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Added { pub linked: usize, pub folders: Vec<String>, pub copied: Vec<String>, pub notes: Vec<String> }

/// Copy an outside file into the project folder. Never overwrites: the same bytes reuse the file that is
/// there, different bytes get `name (2).ext`. Returns the name inside the project.
fn copy_in(path: &Path, root: &Path) -> Result<(String, bool), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !safe_name(&name) { return Err(format!("{name}: hidden, credential and build-folder names are not added to projects.")); }
    let mut src = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(path).map_err(|e| format!("{name}: {e}"))?;
    let meta = src.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 500 * 1024 * 1024 { return Err(format!("{name}: choose a regular file up to 500 MiB.")); }
    let (stem, ext) = match name.rsplit_once('.') { Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")), _ => (name.clone(), String::new()) };
    for n in 1..=99 {
        let candidate = if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let dest = root.join(&candidate);
        match OpenOptions::new().write(true).create_new(true).mode(0o600).open(&dest) {
            Ok(mut out) => {
                let done = std::io::copy(&mut src, &mut out).and_then(|c| if c == meta.len() { out.sync_all() } else { Err(std::io::Error::other("the file changed while it was copied")) });
                if let Err(e) = done { let _ = fs::remove_file(&dest); return Err(format!("{name}: {e}")); }
                return Ok((candidate, true));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let same = fs::symlink_metadata(&dest).is_ok_and(|m| m.is_file() && m.len() == meta.len())
                    && fs::read(&dest).ok().zip(fs::read(path).ok()).is_some_and(|(a, b)| a == b);
                if same { return Ok((candidate, false)); }
            }
            Err(e) => return Err(format!("{name}: {e}")),
        }
    }
    Err(format!("{name}: too many copies of this name in the project."))
}

/// The Sources page's "Add files…": anything from anywhere, put where it belongs. ZIPs are unpacked, files
/// from outside the project are copied in, text files are linked. One bad file does not stop the others.
pub fn add_files(state: &Path, p: &Project, paths: &[PathBuf]) -> Result<Added, String> {
    if paths.len() > 256 { return Err("Select at most 256 files.".into()); }
    let root = fs::canonicalize(&p.folder).map_err(|_| "The project folder is missing.".to_string())?;
    let mut r = Added::default();
    for path in paths {
        let shown = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip")) {
            match import_zip(state, p, path) {
                Ok(i) => { r.linked += i.added; r.folders.push(i.directory); }
                Err(e) => r.notes.push(format!("{shown}: {e}")),
            }
            continue;
        }
        let inside = path.strip_prefix(&root).ok().map(|x| x.to_string_lossy().into_owned());
        let name = match inside {
            Some(n) => n,
            None => match copy_in(path, &root) {
                Ok((n, new)) => { if new { r.copied.push(n.clone()); } n }
                Err(e) => { r.notes.push(e); continue; }
            },
        };
        let mut data = stored(state, p);
        if data["files"].as_array().is_some_and(|l| l.iter().any(|f| f["name"] == json!(name))) { r.notes.push(format!("{name}: already in Sources.")); continue; }
        let linked = link_files(p, &[root.join(&name)]).and_then(|mut one| {
            let source = one.pop().ok_or("Nothing to link.")?;
            let left = TEXT_LIMIT as i64 - serde_json::to_vec(&data).map(|v| v.len() as i64).unwrap_or(0) - 4;
            let list = data["files"].as_array_mut().ok_or("Invalid project sources.")?;
            if list.len() >= 256 || serde_json::to_vec(&source).map(|v| v.len() as i64).unwrap_or(i64::MAX) + 1 > left { return Err("Sources are full.".to_string()); }
            list.push(source);
            save(state, p, &data)
        });
        match linked {
            Ok(_) => r.linked += 1,
            Err(e) if e.contains("Binary content") || e.contains("Not UTF-8") => r.notes.push(format!("{name}: in the project folder; not text, so it is not quoted in chats.")),
            Err(e) => r.notes.push(if e.starts_with(&name) { e } else { format!("{name}: {e}") }),
        }
    }
    Ok(r)
}

/// Unpack a ZIP into a new `Imported-XXXXXX` folder and link its text files.
pub fn import_zip(state: &Path, p: &Project, zip: &Path) -> Result<Imported, String> {
    let (directory, files) = develop_zip(zip, Path::new(&p.folder))?;
    let mut data = stored(state, p);
    let mut left = TEXT_LIMIT as i64 - serde_json::to_vec(&data).map(|v| v.len() as i64).unwrap_or(0) - 4;
    let list = data["files"].as_array_mut().ok_or("Invalid project sources.")?;
    let mut added = 0;
    for source in files {
        let cost = serde_json::to_vec(&source).map(|v| v.len() as i64).unwrap_or(i64::MAX) + 1;
        if cost > left || list.len() >= 256 { continue; }
        list.push(source);
        left -= cost;
        added += 1;
    }
    if added > 0 { save(state, p, &data)?; }
    Ok(Imported { directory, added })
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditRow { pub id: String, pub name: String, pub after: String, pub time: u64 }

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditState { pub text: String, pub revision: String, pub history: Vec<EditRow>, pub prior: Option<String> }

fn linked_target(p: &Project, name: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(&p.folder).map_err(|_| "The project folder is missing.".to_string())?;
    let path = root.join(name);
    let ok = safe_name(name) && Path::new(name).components().all(|c| matches!(c, Component::Normal(_)))
        && fs::canonicalize(&path).ok().as_deref() == Some(path.as_path());
    if ok { Ok(path) } else { Err("Invalid file path.".into()) }
}

/// The desktop's `editLinked`: read (with history), read a checkpoint's text, or save with a checkpoint first.
pub fn edit_linked(state: &Path, p: &Project, name: &str, revision: Option<&str>, text: Option<&str>, checkpoint: Option<&str>) -> Result<EditState, String> {
    let path = linked_target(p, name)?;
    let raw = read_text(&path, EDIT_LIMIT)?;
    let rev = bytes_hex(raw.as_bytes());
    let history: Vec<EditRow> = recent_edit_rows(state, p).into_iter().filter(|r| r.1 == name)
        .map(|(id, name, after)| EditRow { time: id[..13].parse().unwrap_or(0), id, name, after }).collect();
    if let Some(id) = checkpoint {
        let row = history.iter().find(|h| h.id == id).ok_or("Unknown checkpoint.")?;
        let prior = fs::read_to_string(checkpoints_dir_pub(state, p).join(&row.id).join("before")).map_err(|e| e.to_string())?;
        return Ok(EditState { text: raw, revision: rev, history, prior: Some(prior) });
    }
    let Some(new_text) = text else { return Ok(EditState { text: raw, revision: rev, history, prior: None }) };
    if revision != Some(rev.as_str()) { return Err("File changed on disk. Reopen it before saving.".into()); }
    if new_text.contains('\0') || new_text.len() > EDIT_LIMIT { return Err("Editor accepts UTF-8 text up to 1 MiB.".into()); }
    if new_text == raw { return Ok(EditState { text: raw, revision: rev, history, prior: None }); }
    let id = format!("{}-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0), uuid_pub());
    let ckpt = checkpoints_dir_pub(state, p).join(&id);
    let after = bytes_hex(new_text.as_bytes());
    let mode = fs::metadata(&path).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o644);
    let tmp = PathBuf::from(format!("{}.{}.tmp", path.display(), uuid_pub()));
    let result = (|| -> Result<(), String> {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&ckpt).map_err(|e| e.to_string())?;
        let w = |f: &Path, b: &[u8], m: u32| OpenOptions::new().write(true).create_new(true).mode(m).open(f).and_then(|mut o| o.write_all(b));
        w(&ckpt.join("before"), raw.as_bytes(), 0o600).map_err(|e| e.to_string())?;
        w(&ckpt.join("info.json"), json!({ "name": name, "after": after }).to_string().as_bytes(), 0o600).map_err(|e| e.to_string())?;
        w(&tmp, new_text.as_bytes(), mode).map_err(|e| e.to_string())?;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
        if fs::canonicalize(&path).ok().as_deref() != Some(path.as_path()) || bytes_hex(read_text(&path, EDIT_LIMIT)?.as_bytes()) != rev {
            return Err("File changed before commit.".into());
        }
        fs::rename(&tmp, &path).map_err(|e| e.to_string())
    })();
    let _ = fs::remove_file(&tmp);
    if let Err(e) = result { let _ = fs::remove_dir_all(&ckpt); return Err(e); }
    let mut history = history;
    history.insert(0, EditRow { time: id[..13].parse().unwrap_or(0), id, name: name.into(), after: after.clone() });
    Ok(EditState { text: new_text.to_string(), revision: after, history, prior: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fw-src-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn project(folder: &Path) -> Project {
        Project { id: "pabc123def456".into(), name: "Orbital".into(), folder: folder.to_string_lossy().into_owned(), instructions: String::new(), created_at: 1.0 }
    }

    #[test]
    fn validate_keeps_the_desktop_shape_and_refuses_what_it_refuses() {
        let v = validate(&json!({ "notes": "n", "automatic": true, "checkpoint": true, "extract": false, "files": [
            { "name": "a.lua", "text": "will be emptied", "linked": true, "pinned": true, "unavailable": true },
            { "name": "b.md", "text": "kept" } ], "lessons": [{ "kind": "fix", "text": "  Check both surfaces. ", "enabled": true }] })).unwrap();
        assert_eq!(v, json!({ "checkpoint": true, "lessons": [{ "kind": "fix", "text": "Check both surfaces.", "enabled": true }], "notes": "n",
            "files": [{ "name": "a.lua", "text": "", "linked": true, "pinned": true }, { "name": "b.md", "text": "kept" }], "automatic": true }));
        assert!(validate(&json!({ "notes": "", "automatic": false, "files": [{ "name": "a", "text": "" }, { "name": "a", "text": "" }] })).is_err());
        assert_eq!(validate(&json!({ "notes": "", "automatic": false, "files": [], "lessons": [{ "kind": "fix", "text": "a  b" }, { "kind": "avoid", "text": "A B" }] })).unwrap_err(), "Duplicate project lesson.");
        assert!(validate(&json!({ "notes": "", "automatic": false, "files": [], "lessons": [{ "kind": "rule", "text": "x" }] })).is_err());
    }

    #[test]
    fn linking_saving_and_editing_with_checkpoints() {
        let root = temp("edit");
        let (state, folder) = (root.join("state"), root.join("proj"));
        fs::create_dir_all(folder.join("scripts")).unwrap();
        fs::create_dir_all(folder.join(".git")).unwrap();
        fs::write(folder.join("scripts/a.lua"), "local a = 1\n").unwrap();
        fs::write(folder.join(".git/config"), "x").unwrap();
        let p = project(&folder);
        let canon = fs::canonicalize(&folder).unwrap();
        let linked = link_files(&p, &[canon.join("scripts/a.lua")]).unwrap();
        assert_eq!(linked, vec![json!({ "name": "scripts/a.lua", "text": "local a = 1\n", "linked": true })]);
        assert!(link_files(&p, &[canon.join(".git/config")]).is_err());
        assert!(link_files(&p, &[root.join("elsewhere.lua")]).is_err());
        save(&state, &p, &json!({ "notes": "", "automatic": true, "checkpoint": true, "files": linked })).unwrap();
        assert_eq!(stored(&state, &p)["files"][0]["text"], json!(""));

        let open = edit_linked(&state, &p, "scripts/a.lua", None, None, None).unwrap();
        assert!(open.history.is_empty());
        assert!(edit_linked(&state, &p, "scripts/a.lua", Some("stale"), Some("x"), None).is_err());
        let saved = edit_linked(&state, &p, "scripts/a.lua", Some(&open.revision), Some("local a = 2\n"), None).unwrap();
        assert_eq!(fs::read_to_string(folder.join("scripts/a.lua")).unwrap(), "local a = 2\n");
        assert_eq!(saved.history.len(), 1);
        let prior = edit_linked(&state, &p, "scripts/a.lua", None, None, Some(&saved.history[0].id)).unwrap();
        assert_eq!(prior.prior.as_deref(), Some("local a = 1\n"));
        assert!(edit_linked(&state, &p, "../x", None, None, None).is_err());
    }

    #[test]
    fn an_attached_zip_is_unpacked_and_linked_only_with_extract_on() {
        let root = temp("zip");
        let (state, folder) = (root.join("state"), root.join("proj"));
        fs::create_dir_all(&folder).unwrap();
        let p = project(&folder);
        let zip_path = root.join("mod.zip");
        {
            let f = fs::File::create(&zip_path).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let o: zip::write::SimpleFileOptions = Default::default();
            for (n, b) in [("mod/info.json", &b"{\"name\":\"mod\"}"[..]), ("mod/control.lua", b"-- c\n"), ("mod/graphics/icon.png", b"\x89PNG\r\n\x1a\nzz"), (".hidden/x.lua", b"x")] {
                z.start_file(n, o).unwrap();
                z.write_all(b).unwrap();
            }
            z.finish().unwrap();
        }
        save(&state, &p, &json!({ "notes": "", "automatic": true, "files": [] })).unwrap();
        assert!(import_attached_zip(&state, &p, &zip_path).unwrap().is_none(), "extract off");
        // the Sources page's Import ZIP… is an explicit choice: it works with "Unpack attached ZIPs" off
        let direct = import_zip(&state, &p, &zip_path).unwrap();
        assert_eq!(direct.added, 2);
        save(&state, &p, &json!({ "notes": "", "automatic": true, "extract": true, "files": [] })).unwrap();
        let got = import_attached_zip(&state, &p, &zip_path).unwrap().unwrap();
        assert!(got.directory.starts_with("Imported-") && got.directory.len() == 15, "{}", got.directory);
        assert_eq!(got.added, 2);
        let dir = folder.join(&got.directory);
        assert_eq!(fs::read(dir.join("mod/graphics/icon.png")).unwrap(), b"\x89PNG\r\n\x1a\nzz");
        assert!(!dir.join(".hidden").exists());
        let names: Vec<String> = stored(&state, &p)["files"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, vec![format!("{}/mod/info.json", got.directory), format!("{}/mod/control.lua", got.directory)]);
    }

    #[test]
    fn add_files_puts_anything_where_it_belongs() {
        let (root, state) = (temp("add"), temp("add-state"));
        let folder = root.join("ws");
        fs::create_dir_all(folder.join("Factorio-Mods")).unwrap();
        let folder = fs::canonicalize(&folder).unwrap();
        let p = project(&folder);
        save(&state, &p, &json!({ "notes": "", "automatic": true, "files": [] })).unwrap();
        let make = |name: &str, entries: &[(&str, &[u8])]| {
            let path = root.join(name);
            let mut z = zip::ZipWriter::new(fs::File::create(&path).unwrap());
            for (n, b) in entries { z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap(); z.write_all(b).unwrap(); }
            z.finish().unwrap();
            path
        };
        let modzip = make("m_1.0.0.ZIP", &[("m_1.0.0/info.json", b"{}"), ("m_1.0.0/control.lua", b"--")]);
        let docs = make("docs.zip", &[("docs/readme.md", b"hi")]);
        fs::write(root.join("note.md"), "one").unwrap();
        fs::write(root.join("pic.png"), b"\x89PNG\0").unwrap();
        fs::write(root.join(".env"), "SECRET=1").unwrap();
        fs::write(folder.join("here.txt"), "in project").unwrap();
        let r = add_files(&state, &p, &[modzip, docs, root.join("note.md"), root.join("pic.png"), root.join(".env"), folder.join("here.txt")]).unwrap();
        assert!(r.folders[0].starts_with("Factorio-Mods/Imported-"), "{:?}", r.folders);
        assert!(r.folders[1].starts_with("Imported-"), "{:?}", r.folders);
        assert!(folder.join(&r.folders[0]).join("m_1.0.0/control.lua").is_file());
        assert_eq!(r.copied, ["note.md", "pic.png"]);
        assert_eq!(r.linked, 5, "{r:?}");
        assert_eq!(r.notes.len(), 2, "{:?}", r.notes);
        assert!(!folder.join(".env").exists());
        // the same file again is not duplicated; a changed one is kept beside the first, never over it
        let again = add_files(&state, &p, &[root.join("note.md")]).unwrap();
        assert!(again.copied.is_empty() && again.notes[0].contains("already"), "{again:?}");
        fs::write(root.join("note.md"), "two").unwrap();
        assert_eq!(add_files(&state, &p, &[root.join("note.md")]).unwrap().copied, ["note (2).md"]);
        assert_eq!(fs::read_to_string(folder.join("note.md")).unwrap(), "one");
    }
}
