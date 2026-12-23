//! Projects, their sources and their Factorio objectives, in the formats the
//! Forgeworks AI desktop already uses, so both apps see the same data.
//!
//! - `<state>/projects.json`: `{version: 1, projects: [{id, name, folder,
//!   instructions, createdAt}], chats: {sessionId: projectId}}`, written whole
//!   through a temp file (desktop: `main/projects-store.ts`).
//! - `<state>/project-sources/<sha256(id)>.json`: `{id, folder, data: {notes,
//!   files: [{name, text, linked?, pinned?}], automatic, ...}}` (desktop:
//!   `main/project-knowledge.ts`). Read only here.
//! - `<workspace>/Factorio-Mods/Tests/Objective-<sha256(path)>.json`:
//!   `{project, objectives}`, written by the bridge's `factorio_checkpoint`.
//!   Read only here.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

pub const MAX_PROJECTS: usize = 500;
const MAX_CHATS: usize = 20_000;
pub const MAX_NAME: usize = 80;
pub const MAX_INSTRUCTIONS: usize = 16_000;
const MAX_PATH: usize = 4096;
const MAX_SESSION_ID: usize = 512;
/// Largest source text sent to the window for a preview.
const PREVIEW_BYTES: usize = 256 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub folder: String,
    pub instructions: String,
    pub created_at: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Projects {
    pub version: u32,
    pub projects: Vec<Project>,
    pub chats: BTreeMap<String, String>,
}

impl Default for Projects {
    fn default() -> Self {
        Projects { version: 1, projects: vec![], chats: BTreeMap::new() }
    }
}

fn valid_id(id: &str) -> bool {
    id.len() >= 7 && id.len() <= 25 && id.starts_with('p') && id[1..].bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn valid_session(sid: &str) -> bool {
    !sid.is_empty() && sid.len() <= MAX_SESSION_ID && !sid.contains(['\r', '\n', '\0'])
}

/// One line, at most 80 characters (never splitting a character).
pub fn clean_name(name: &str) -> String {
    let one = name.split_whitespace().collect::<Vec<_>>().join(" ");
    one.chars().take(MAX_NAME).collect()
}

/// Whatever was read, as a valid value: bad entries, duplicate ids and dangling chat links dropped.
pub fn coerce(raw: &Value) -> Projects {
    let mut out = Projects::default();
    let mut ids = std::collections::HashSet::new();
    if let Some(list) = raw.get("projects").and_then(Value::as_array) {
        for p in list.iter().take(MAX_PROJECTS) {
            let (Some(id), Some(folder)) = (p.get("id").and_then(Value::as_str), p.get("folder").and_then(Value::as_str)) else { continue };
            let name = clean_name(p.get("name").and_then(Value::as_str).unwrap_or(""));
            if !valid_id(id) || ids.contains(id) || name.is_empty() || folder.is_empty() || folder.len() > MAX_PATH || !folder.starts_with('/') {
                continue;
            }
            ids.insert(id.to_string());
            let instructions: String = p.get("instructions").and_then(Value::as_str).unwrap_or("").chars().take(MAX_INSTRUCTIONS).collect();
            let created_at = p.get("createdAt").and_then(Value::as_f64).filter(|n| n.is_finite()).unwrap_or(0.0);
            out.projects.push(Project { id: id.into(), name, folder: folder.into(), instructions, created_at });
        }
    }
    if let Some(chats) = raw.get("chats").and_then(Value::as_object) {
        for (sid, pid) in chats.iter() {
            if out.chats.len() >= MAX_CHATS { break; }
            if let Some(pid) = pid.as_str() {
                if valid_session(sid) && ids.contains(pid) { out.chats.insert(sid.clone(), pid.into()); }
            }
        }
    }
    out
}

pub fn projects_path(state: &Path) -> PathBuf {
    state.join("projects.json")
}

/// The projects on disk, or none. A file that does not parse is set aside, not overwritten.
pub fn read(state: &Path) -> Projects {
    let path = projects_path(state);
    let Ok(text) = fs::read_to_string(&path) else { return Projects::default() };
    match serde_json::from_str::<Value>(&text) {
        Ok(v) => coerce(&v),
        Err(_) => {
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
            let _ = fs::rename(&path, format!("{}.bad-{stamp}", path.display()));
            Projects::default()
        }
    }
}

/// Write the projects whole, via a temp file, mode 0600 (as the desktop does).
pub fn write(state: &Path, value: &Projects) -> Result<Projects, String> {
    let data = coerce(&serde_json::to_value(value).map_err(|e| e.to_string())?);
    fs::create_dir_all(state).map_err(|e| e.to_string())?;
    let path = projects_path(state);
    let tmp = state.join(format!("projects.json.{}.tmp", std::process::id()));
    let text = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())? + "\n";
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, &path).map_err(|e| { let _ = fs::remove_file(&tmp); e.to_string() })?;
    Ok(data)
}

fn new_id() -> String {
    let mut b = [0u8; 6];
    getrandom::getrandom(&mut b).expect("system random source");
    format!("p{}", b.iter().map(|x| format!("{x:02x}")).collect::<String>())
}

#[derive(Deserialize, Debug, Default)]
pub struct ProjectInput {
    pub id: Option<String>,
    pub name: Option<String>,
    pub folder: Option<String>,
    pub instructions: Option<String>,
}

/// Create (no id) or update (a known id) a project; an update changes only the fields it sends.
pub fn save(data: &Projects, input: &ProjectInput, now: f64) -> Result<(Projects, Project), String> {
    let existing = match input.id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => Some(data.projects.iter().find(|p| p.id == id).ok_or("no such project")?.clone()),
        None => None,
    };
    let mut folder = existing.as_ref().map(|p| p.folder.clone()).unwrap_or_default();
    if let Some(f) = &input.folder {
        let f = f.trim();
        if f.is_empty() { return Err("project folder required".into()); }
        if f.len() > MAX_PATH || !f.starts_with('/') { return Err("project folder must be an absolute path".into()); }
        folder = f.to_string();
    }
    if folder.is_empty() { return Err("project folder required".into()); }
    let mut name = existing.as_ref().map(|p| p.name.clone()).unwrap_or_default();
    if let Some(n) = &input.name { name = clean_name(n); }
    if name.is_empty() {
        name = clean_name(Path::new(folder.trim_end_matches('/')).file_name().and_then(|s| s.to_str()).unwrap_or(&folder));
    }
    if name.is_empty() { return Err("project name required".into()); }
    let mut instructions = existing.as_ref().map(|p| p.instructions.clone()).unwrap_or_default();
    if let Some(t) = &input.instructions {
        let t = t.trim();
        if t.chars().count() > MAX_INSTRUCTIONS {
            return Err(format!("project instructions are longer than {MAX_INSTRUCTIONS} characters"));
        }
        instructions = t.to_string();
    }
    let mut next = data.clone();
    if let Some(old) = existing {
        let project = Project { name, folder, instructions, ..old };
        for p in next.projects.iter_mut() { if p.id == project.id { *p = project.clone(); } }
        return Ok((next, project));
    }
    if data.projects.len() >= MAX_PROJECTS { return Err(format!("at most {MAX_PROJECTS} projects")); }
    let mut id = new_id();
    while data.projects.iter().any(|p| p.id == id) { id = new_id(); }
    let project = Project { id, name, folder, instructions, created_at: now };
    next.projects.insert(0, project.clone());
    Ok((next, project))
}

/// Remove a project; its chats leave it and are otherwise untouched.
pub fn delete(data: &Projects, id: &str) -> Result<Projects, String> {
    if !data.projects.iter().any(|p| p.id == id) { return Err("no such project".into()); }
    let mut next = data.clone();
    next.projects.retain(|p| p.id != id);
    next.chats.retain(|_, pid| pid != id);
    Ok(next)
}

/// Put a chat in a project, or (None) take it out of every project.
pub fn assign(data: &Projects, session: &str, project: Option<&str>) -> Result<Projects, String> {
    if !valid_session(session) { return Err("session id required".into()); }
    let mut next = data.clone();
    match project.filter(|p| !p.is_empty()) {
        None => { next.chats.remove(session); }
        Some(pid) => {
            if !data.projects.iter().any(|p| p.id == pid) { return Err("no such project".into()); }
            if !next.chats.contains_key(session) && next.chats.len() >= MAX_CHATS { return Err("too many chats in projects".into()); }
            next.chats.insert(session.into(), pid.into());
        }
    }
    Ok(next)
}

pub(crate) fn sha256_hex(s: &str) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// One source of a project, for listing (no text).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceRow {
    pub name: String,
    pub linked: bool,
    pub pinned: bool,
    /// A linked file that is gone or no longer readable from the project folder.
    pub unavailable: bool,
    pub bytes: u64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sources {
    pub automatic: bool,
    pub notes: String,
    pub files: Vec<SourceRow>,
    pub lessons: usize,
}

fn sources_file(state: &Path, p: &Project) -> PathBuf {
    state.join("project-sources").join(format!("{}.json", sha256_hex(&p.id)))
}

/// Same rule as the desktop's `safeName`: a relative, non-hidden path outside build and secret folders.
pub fn safe_name(name: &str) -> bool {
    name.len() <= 1024
        && !name.chars().any(|c| c == '\\' || c == ':' || (c as u32) < 0x20)
        && name.split('/').all(|part| {
            !part.is_empty() && !part.starts_with('.') && !matches!(part.to_ascii_lowercase().as_str(), "node_modules" | "__macosx" | "target" | "dist" | "build")
        })
        && !name.split('/').any(|part| {
            let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
            matches!(stem.as_str(), "credentials" | "secret" | "secrets" | "auth" | "service-account")
        })
}

/// A linked file's real path, only when it stays inside the project folder.
pub(crate) fn linked_path(folder: &Path, name: &str) -> Option<PathBuf> {
    if !safe_name(name) { return None; }
    let root = fs::canonicalize(folder).ok()?;
    let path = fs::canonicalize(root.join(name)).ok()?;
    (path.starts_with(&root) && path.is_file() && Path::new(name).components().all(|c| matches!(c, Component::Normal(_)))).then_some(path)
}

pub(crate) fn stored_sources(state: &Path, p: &Project) -> Option<Value> {
    let v: Value = serde_json::from_str(&fs::read_to_string(sources_file(state, p)).ok()?).ok()?;
    (v.get("id").and_then(Value::as_str) == Some(&p.id) && v.get("folder").and_then(Value::as_str) == Some(&p.folder)).then(|| v["data"].clone())
}

pub fn sources(state: &Path, p: &Project) -> Sources {
    let Some(data) = stored_sources(state, p) else {
        return Sources { automatic: false, notes: String::new(), files: vec![], lessons: 0 };
    };
    let folder = Path::new(&p.folder);
    let files = data["files"].as_array().map(|list| list.iter().filter_map(|f| {
        let name = f.get("name")?.as_str()?.to_string();
        let linked = f.get("linked").and_then(Value::as_bool) == Some(true);
        let pinned = f.get("pinned").and_then(Value::as_bool) == Some(true);
        let (unavailable, bytes) = if linked {
            match linked_path(folder, &name).and_then(|p| fs::metadata(p).ok()) {
                Some(m) => (false, m.len()),
                None => (true, 0),
            }
        } else {
            (false, f.get("text").and_then(Value::as_str).map(|t| t.len() as u64).unwrap_or(0))
        };
        Some(SourceRow { name, linked, pinned, unavailable, bytes })
    }).collect()).unwrap_or_default();
    Sources {
        automatic: data["automatic"].as_bool() == Some(true),
        notes: data["notes"].as_str().unwrap_or("").to_string(),
        files,
        lessons: data["lessons"].as_array().map(Vec::len).unwrap_or(0),
    }
}

/// The text of one source for a preview: a linked file is read from the project folder now.
pub fn source_text(state: &Path, p: &Project, name: &str) -> Result<String, String> {
    let data = stored_sources(state, p).ok_or("This project has no saved sources.")?;
    let file = data["files"].as_array().and_then(|l| l.iter().find(|f| f.get("name").and_then(Value::as_str) == Some(name))).ok_or("No such source.")?;
    let text = if file.get("linked").and_then(Value::as_bool) == Some(true) {
        let path = linked_path(Path::new(&p.folder), name).ok_or("This linked file is no longer in the project folder.")?;
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        if bytes.contains(&0) { return Err("Binary file.".into()); }
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        file.get("text").and_then(Value::as_str).unwrap_or("").to_string()
    };
    Ok(if text.len() > PREVIEW_BYTES {
        let mut end = PREVIEW_BYTES;
        while !text.is_char_boundary(end) { end -= 1; }
        format!("{}\n\n… (preview stops at 256 KiB)", &text[..end])
    } else { text })
}

/// A bridge objective record (`factorio_checkpoint`) for this project.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Objectives {
    /// The bridge path the record belongs to, relative to the bridge workspace.
    pub project: String,
    pub objectives: Vec<String>,
    pub updated_at: u64,
    /// SHA-256 of the record file: the bridge's checkpoint revision (`expected_sha256` for an update).
    pub sha256: String,
    /// Titles of the mods in that folder (its own info.json, or each modsrc mod), for `cont <title>`.
    pub mods: Vec<String>,
}

/// The title in a mod folder's info.json, or its name when it has no title.
fn mod_title(dir: &Path) -> Option<String> {
    let file = dir.join("info.json");
    if fs::metadata(&file).ok()?.len() > 256 * 1024 { return None; }
    let v: Value = serde_json::from_str(&fs::read_to_string(file).ok()?).ok()?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty());
    text("title").or_else(|| text("name"))
}

fn mod_titles(dir: &Path) -> Vec<String> {
    if let Some(t) = mod_title(dir) { return vec![t]; }
    let mut out: Vec<String> = fs::read_dir(dir.join("modsrc")).map(|e| e.flatten().take(50).filter_map(|e| mod_title(&e.path())).collect()).unwrap_or_default();
    out.sort();
    out.dedup();
    out
}

/// The bridge workspace holding this folder: the nearest ancestor (or itself) with `Factorio-Mods/Tests`.
pub fn workspace_for(folder: &Path) -> Option<PathBuf> {
    let mut at = Some(folder);
    while let Some(dir) = at {
        if dir.join("Factorio-Mods/Tests").is_dir() { return Some(dir.to_path_buf()); }
        at = dir.parent();
    }
    None
}

/// Objective records whose bridge path is this project folder or inside it.
pub fn objectives(p: &Project) -> Vec<Objectives> {
    let folder = Path::new(&p.folder);
    let Some(ws) = workspace_for(folder) else { return vec![] };
    let Ok(entries) = fs::read_dir(ws.join("Factorio-Mods/Tests")) else { return vec![] };
    let mut out = vec![];
    for e in entries.flatten().take(5000) {
        let name = e.file_name().to_string_lossy().into_owned();
        if !(name.starts_with("Objective-") && name.ends_with(".json")) { continue; }
        let Ok(meta) = e.metadata() else { continue };
        if meta.len() > 1024 * 1024 { continue; }
        let raw = fs::read_to_string(e.path()).unwrap_or_default();
        let Ok(v) = serde_json::from_str::<Value>(&raw) else { continue };
        let Some(project) = v.get("project").and_then(Value::as_str) else { continue };
        // The record names its file: a copied or renamed file is not trusted.
        if name != format!("Objective-{}.json", sha256_hex(project)) { continue; }
        if !ws.join(project).starts_with(folder) { continue; }
        let objectives = v["objectives"].as_array().map(|l| l.iter().filter_map(|o| o.as_str().map(str::to_string)).collect()).unwrap_or_default();
        let updated_at = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        out.push(Objectives { project: project.into(), objectives, updated_at, sha256: sha256_hex(&raw), mods: mod_titles(&ws.join(project)) });
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fw-proj-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn objectives_carry_the_bridge_revision() {
        let dir = temp("objrev");
        let tests = dir.join("Factorio-Mods/Tests");
        fs::create_dir_all(tests.join("kit")).unwrap();
        let body = r#"{"project": "Factorio-Mods/Tests/kit", "objectives": ["a", "b"]}"#;
        fs::write(tests.join(format!("Objective-{}.json", sha256_hex("Factorio-Mods/Tests/kit"))), body).unwrap();
        let p = Project { id: "p".into(), name: "x".into(), folder: tests.join("kit").to_string_lossy().into_owned(), instructions: String::new(), created_at: 0.0 };
        let got = objectives(&p);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].objectives, vec!["a", "b"]);
        assert_eq!(got[0].sha256, sha256_hex(body));
        assert!(got[0].mods.is_empty());
        let m = tests.join("kit/modsrc/foi_0.15.0");
        fs::create_dir_all(&m).unwrap();
        fs::write(m.join("info.json"), r#"{"name": "foi", "title": "Forgeworks:  Orbital Industry"}"#).unwrap();
        assert_eq!(objectives(&p)[0].mods, vec!["Forgeworks: Orbital Industry"]);
    }

    #[test]
    fn sha256_matches_known_digests() {
        assert_eq!(sha256_hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let long = "a".repeat(1000);
        assert_eq!(sha256_hex(&long), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
    }

    #[test]
    fn coerce_keeps_only_valid_projects_and_links() {
        let raw = json!({
            "version": 1,
            "projects": [
                {"id": "p1a2b3c4d5e6", "name": "  Factorio   Mods ", "folder": "/home/j/mods", "instructions": "x", "createdAt": 5},
                {"id": "p1a2b3c4d5e6", "name": "dup", "folder": "/x"},
                {"id": "bad", "name": "n", "folder": "/x"},
                {"id": "p999999", "name": "rel", "folder": "relative/path"}
            ],
            "chats": {"s1": "p1a2b3c4d5e6", "s2": "pmissing00"}
        });
        let p = coerce(&raw);
        assert_eq!(p.projects.len(), 1);
        assert_eq!(p.projects[0].name, "Factorio Mods");
        assert_eq!(p.chats.len(), 1);
    }

    #[test]
    fn save_assign_delete_round_trip_in_desktop_format() {
        let state = temp("roundtrip");
        let (data, p) = save(&read(&state), &ProjectInput { folder: Some("/home/j/Factorio-Mods/".into()), ..Default::default() }, 42.0).unwrap();
        assert_eq!(p.name, "Factorio-Mods");
        assert!(valid_id(&p.id));
        let data = assign(&data, "s-1", Some(&p.id)).unwrap();
        write(&state, &data).unwrap();
        let text = fs::read_to_string(projects_path(&state)).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["version"], 1);
        assert_eq!(v["projects"][0]["createdAt"], 42.0);
        assert_eq!(v["chats"]["s-1"], p.id.as_str());
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(projects_path(&state)).unwrap().permissions().mode() & 0o777, 0o600);
        let (data, edited) = save(&read(&state), &ProjectInput { id: Some(p.id.clone()), instructions: Some("  Target 2.1 ".into()), ..Default::default() }, 0.0).unwrap();
        assert_eq!((edited.instructions.as_str(), edited.folder.as_str()), ("Target 2.1", "/home/j/Factorio-Mods/"));
        assert!(save(&data, &ProjectInput { id: Some("pnope000".into()), ..Default::default() }, 0.0).is_err());
        assert!(save(&data, &ProjectInput { folder: Some("rel".into()), ..Default::default() }, 0.0).is_err());
        assert!(save(&data, &ProjectInput { id: Some(p.id.clone()), instructions: Some("x".repeat(16_001)), ..Default::default() }, 0.0).is_err());
        let data = delete(&data, &p.id).unwrap();
        assert!(data.projects.is_empty() && data.chats.is_empty());
        assert!(assign(&data, "s-2", Some(&p.id)).is_err());
    }

    #[test]
    fn a_broken_file_is_set_aside() {
        let state = temp("broken");
        fs::write(projects_path(&state), "{not json").unwrap();
        assert_eq!(read(&state), Projects::default());
        assert!(!projects_path(&state).exists());
        assert!(fs::read_dir(&state).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("projects.json.bad-")));
    }

    #[test]
    fn sources_list_snapshots_and_linked_files() {
        let root = temp("sources");
        let state = root.join("state");
        let folder = root.join("proj");
        fs::create_dir_all(folder.join("scripts")).unwrap();
        fs::write(folder.join("scripts/a.lua"), "return 1").unwrap();
        let p = Project { id: "pabc123456".into(), name: "P".into(), folder: folder.to_string_lossy().into(), instructions: String::new(), created_at: 0.0 };
        assert_eq!(sources(&state, &p).files.len(), 0);
        fs::create_dir_all(state.join("project-sources")).unwrap();
        let record = json!({"id": p.id, "folder": p.folder, "data": {"notes": "n", "automatic": true, "lessons": [{"kind": "fix"}], "files": [
            {"name": "Imported-AB12CD/mod/info.json", "text": "{}"},
            {"name": "scripts/a.lua", "text": "", "linked": true, "pinned": true},
            {"name": "scripts/gone.lua", "text": "", "linked": true},
            {"name": "../escape.lua", "text": "", "linked": true}
        ]}});
        fs::write(sources_file(&state, &p), record.to_string()).unwrap();
        let s = sources(&state, &p);
        assert!(s.automatic);
        assert_eq!(s.lessons, 1);
        assert_eq!(s.files[0], SourceRow { name: "Imported-AB12CD/mod/info.json".into(), linked: false, pinned: false, unavailable: false, bytes: 2 });
        assert_eq!((s.files[1].unavailable, s.files[1].bytes, s.files[1].pinned), (false, 8, true));
        assert!(s.files[2].unavailable && s.files[3].unavailable);
        assert_eq!(source_text(&state, &p, "scripts/a.lua").unwrap(), "return 1");
        assert!(source_text(&state, &p, "../escape.lua").is_err());
        // A record for another folder is not this project's.
        let moved = Project { folder: "/elsewhere".into(), ..p.clone() };
        assert!(sources(&state, &moved).files.is_empty());
    }

    #[test]
    fn objectives_come_from_bridge_records_inside_the_project() {
        let ws = temp("objectives");
        let tests = ws.join("Factorio-Mods/Tests");
        fs::create_dir_all(tests.join("FOI-kit")).unwrap();
        let mine = "Factorio-Mods/Tests/FOI-kit";
        fs::write(tests.join(format!("Objective-{}.json", sha256_hex(mine))), json!({"project": mine, "objectives": ["Integrate Core transaction"]}).to_string()).unwrap();
        let other = "Factorio-Mods/Tests/Other";
        fs::write(tests.join(format!("Objective-{}.json", sha256_hex(other))), json!({"project": other, "objectives": ["x"]}).to_string()).unwrap();
        fs::write(tests.join("Objective-forged.json"), json!({"project": mine, "objectives": ["forged"]}).to_string()).unwrap();
        let p = |folder: PathBuf| Project { id: "pabc123456".into(), name: "P".into(), folder: folder.to_string_lossy().into(), instructions: String::new(), created_at: 0.0 };
        let found = objectives(&p(tests.join("FOI-kit")));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].objectives, vec!["Integrate Core transaction".to_string()]);
        assert_eq!(objectives(&p(ws.join("Factorio-Mods"))).len(), 2);
        assert!(objectives(&p(temp("noworkspace"))).is_empty());
    }

    #[test]
    fn safe_names_match_the_desktop_rule() {
        assert!(safe_name("scripts/a.lua"));
        assert!(!safe_name(".git/config"));
        assert!(!safe_name("node_modules/x.js"));
        assert!(!safe_name("config/credentials.json"));
        assert!(!safe_name("a\\b"));
    }
}
