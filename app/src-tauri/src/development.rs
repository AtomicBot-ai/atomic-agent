//! Development turns and the Factorio panel, from the files Forgeworks AI
//! already keeps, so a `cont` sent here carries what the desktop would add.
//!
//! Read here, written by the desktop or the bridge:
//! - project sources with linked files read now (desktop
//!   `project-knowledge.ts` `readKnowledge(.., "turn")`, `refreshLinked`);
//! - editor checkpoints, `<state>/project-checkpoints/<sha256(json [id, folder])>/`
//!   (`project-edits.ts` `recentEdits`);
//! - the Guard's project record `<state>/guard6/<sha256(json id)>.json` and stop
//!   memo `<state>/guard2/<sha256(json [id, sid])>.json` (`guard.cjs`);
//! - kits under `<workspace>/Factorio-Mods/Tests` and builds under
//!   `<workspace>/Factorio-Mods/Builds/<job>/<mod>_<version>.zip`.
//!
//! Written here, as the desktop does after a turn: a checkpoint of each linked
//! source the turn changed (`project-edits.ts` `checkpointChanges`).

use crate::projects::{linked_path, sha256_hex, stored_sources, workspace_for, Project};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Total bytes of linked text one turn reads (desktop `limit`).
const SOURCE_LIMIT: u64 = 16 * 1024 * 1024;
/// A linked file larger than this is not checkpointed (desktop: 1 MiB).
const CHECKPOINT_MAX: usize = 1024 * 1024;
const DAY_MS: u128 = 86_400_000;

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// `JSON.stringify` of a string list, as the desktop hashes it.
fn json_digest(parts: &[&str]) -> String {
    sha256_hex(&serde_json::to_string(parts).unwrap_or_default())
}

/// A linked file's text now, if it is a regular UTF-8 text file inside the folder within `max` bytes.
fn read_linked(folder: &Path, name: &str, max: u64) -> Option<String> {
    let path = linked_path(folder, name)?;
    let mut file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > max { return None; }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    Read::by_ref(&mut file).take(max + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > max || bytes.contains(&0) { return None; }
    String::from_utf8(bytes).ok()
}

/// The project's sources for a turn: stored text, and linked files read from
/// the folder now (only when automatic, as the desktop does). `None` when the
/// project has no valid sources.
pub fn turn_knowledge(state: &Path, p: &Project) -> Option<Value> {
    let data = stored_sources(state, p)?;
    let automatic = data["automatic"].as_bool() == Some(true);
    let stored = data["files"].as_array()?;
    if stored.len() > 256 || !data["notes"].is_string() { return None; }
    let folder = Path::new(&p.folder);
    let mut remaining = SOURCE_LIMIT;
    let mut files = Vec::with_capacity(stored.len());
    for f in stored {
        let name = f.get("name")?.as_str()?;
        let pinned = f.get("pinned").and_then(Value::as_bool) == Some(true);
        let mut row = if f.get("linked").and_then(Value::as_bool) != Some(true) {
            json!({ "name": name, "text": f.get("text")?.as_str()? })
        } else if !automatic {
            json!({ "name": name, "text": "", "linked": true })
        } else {
            match read_linked(folder, name, remaining) {
                Some(text) => { remaining -= text.len() as u64; json!({ "name": name, "text": text, "linked": true }) }
                None => json!({ "name": name, "text": "", "linked": true, "unavailable": true }),
            }
        };
        if pinned { row["pinned"] = Value::Bool(true); }
        files.push(row);
    }
    Some(json!({
        "notes": data["notes"],
        "files": files,
        "automatic": automatic,
        "lessons": data.get("lessons").cloned().unwrap_or(Value::Null),
        "checkpoint": data["checkpoint"].as_bool() == Some(true),
    }))
}

fn checkpoints_dir(state: &Path, p: &Project) -> PathBuf {
    state.join("project-checkpoints").join(json_digest(&[&p.id, &p.folder]))
}

fn checkpoint_id(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() == 50 && b[..13].iter().all(u8::is_ascii_digit) && b[13] == b'-'
        && b[14..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c) || *c == b'-')
}

/// Editor checkpoints, newest first (up to 40): (id, file name, sha256 after).
pub fn recent_edit_rows(state: &Path, p: &Project) -> Vec<(String, String, String)> {
    let dir = checkpoints_dir(state, p);
    let Ok(entries) = fs::read_dir(&dir) else { return vec![] };
    let mut ids: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| checkpoint_id(n)).collect();
    ids.sort();
    ids.reverse();
    ids.into_iter().take(40).filter_map(|id| {
        let info: Value = serde_json::from_str(&fs::read_to_string(dir.join(&id).join("info.json")).ok()?).ok()?;
        let name = match &info["name"] { Value::String(s) => s.clone(), other => other.to_string() };
        let after = match &info["after"] { Value::String(s) => s.clone(), other => other.to_string() };
        Some((id, name, after))
    }).collect()
}

/// Names of linked files changed in the project editor, newest first.
pub fn recent_edits(state: &Path, p: &Project) -> Vec<String> {
    recent_edit_rows(state, p).into_iter().map(|r| r.1).collect()
}

pub fn checkpoints_dir_pub(state: &Path, p: &Project) -> PathBuf { checkpoints_dir(state, p) }
pub fn uuid_pub() -> String { uuid() }

fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(bytes)
}

fn uuid() -> String {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).expect("system random source");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// After a turn: keep the prior text of each linked source the turn changed,
/// so the desktop's editor can show and restore it. Returns how many were kept.
pub fn checkpoint_changes(state: &Path, p: &Project, before: &[(String, String)]) -> usize {
    // The desktop re-reads the stored record: checkpoints must still be on.
    let Some(data) = stored_sources(state, p) else { return 0 };
    if data["checkpoint"].as_bool() != Some(true) || data["automatic"].as_bool() != Some(true) { return 0; }
    let names: HashSet<&str> = data["files"].as_array().map(|l| l.iter()
        .filter(|f| f.get("linked").and_then(Value::as_bool) == Some(true))
        .filter_map(|f| f.get("name").and_then(Value::as_str)).collect()).unwrap_or_default();
    let folder = Path::new(&p.folder);
    let mut kept = 0;
    for (name, text) in before {
        if !names.contains(name.as_str()) || text.len() > CHECKPOINT_MAX { continue; }
        let Some(current) = read_linked(folder, name, SOURCE_LIMIT) else { continue };
        if &current == text { continue; }
        let target = checkpoints_dir(state, p).join(format!("{}-{}", now_ms(), uuid()));
        let ok = (|| -> std::io::Result<()> {
            fs::create_dir_all(target.parent().unwrap())?;
            fs::DirBuilder::new().mode(0o700).create(&target)?;
            write_new(&target.join("before"), text.as_bytes())?;
            write_new(&target.join("info.json"), json!({ "name": name, "after": sha256_hex(&current) }).to_string().as_bytes())
        })();
        if ok.is_ok() { kept += 1; } else { let _ = fs::remove_dir_all(&target); }
    }
    kept
}

const GUARD_CATEGORIES: [&str; 12] = [
    "factorio_regression", "factorio_fixture", "factorio_smoke", "factorio_native_prepare", "factorio_aio", "factorio_lua_tests",
    "factorio_mod_build", "factorio_checkpoint", "workspace_read", "workspace_write", "edit", "write",
];
const GUARD_GUIDANCE: &str = "Forgeworks automatic recovery. Preserve the original request and permissions. Reuse existing evidence. Do not repeat rejected or unchanged calls. For large text use workspace_source with start_line or symbol and follow next_line. A new range is progress. Advance a different pending step within scope, or reply with confirmed changes, tests and the specific blocker. No permission changes.";

/// The Guard's recent tool record for a project, as the line it adds to a development turn.
pub fn guard_history(state: &Path, project: &str) -> String {
    if project.is_empty() || project == "local" { return String::new(); }
    let file = state.join("guard6").join(format!("{}.json", sha256_hex(&serde_json::to_string(project).unwrap_or_default())));
    let Ok(old) = fs::read_to_string(&file).map(|t| serde_json::from_str::<Value>(&t).unwrap_or(Value::Null)) else { return String::new() };
    let now = now_ms();
    let mut rows: Vec<(&str, u128, &str)> = GUARD_CATEGORIES.iter().filter_map(|k| {
        let row = old.get(*k)?;
        let at = row.get("at")?.as_u64()? as u128;
        let status = row.get("status")?.as_str()?;
        (at <= now && now - at < DAY_MS && at < (1u128 << 53) && (status == "returned" || status == "error")).then_some((*k, at, status))
    }).collect();
    if rows.is_empty() { return String::new(); }
    rows.sort_by(|a, b| b.1.cmp(&a.1));
    let list: Vec<String> = rows.iter().take(6).map(|(k, _, s)| format!("{k} {s}")).collect();
    format!("Recent project tool activity (transport only, verify actual evidence): {}. Avoid unchanged retries. Checkpoints alone do not advance implementation.\n", list.join(", "))
}

/// The Guard's note that this chat's last local turn was stopped for repetition (within a day).
pub fn guard_memo(state: &Path, project: &str, session: &str) -> String {
    if project.is_empty() || session.is_empty() { return String::new(); }
    let file = state.join("guard2").join(format!("{}.json", json_digest(&[project, session])));
    let Some(m) = fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return String::new() };
    let Some(at) = m.get("at").and_then(Value::as_f64).filter(|a| a.is_finite()) else { return String::new() };
    let now = now_ms() as f64;
    if !(now - at < DAY_MS as f64 && now >= at) { return String::new(); }
    let factorio = m.get("factorio").and_then(Value::as_bool) == Some(true);
    format!("Previous local turn encountered repetition. Verify current state before continuing. {GUARD_GUIDANCE}{}\n", if factorio { " Read campaign at most once this turn." } else { "" })
}

fn write_atomic(folder: &Path, file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(folder)?;
    let tmp = PathBuf::from(format!("{}.{}", file.display(), uuid()));
    let done = write_new(&tmp, bytes).and_then(|_| fs::rename(&tmp, file));
    if done.is_err() { let _ = fs::remove_file(&tmp); }
    done
}

/// Record one tool outcome in the project's Guard record, as `guard.cjs`
/// `history(root, project, event)` does. Returns whether the file was written.
pub fn guard_record(state: &Path, project: &str, tool: &str, status: &str) -> bool {
    if project.is_empty() || project == "local" { return false; }
    let folder = state.join("guard6");
    let file = folder.join(format!("{}.json", sha256_hex(&serde_json::to_string(project).unwrap_or_default())));
    let old: Value = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let now = now_ms() as u64;
    let mut data = serde_json::Map::new();
    for k in GUARD_CATEGORIES {
        let Some(row) = old.get(k) else { continue };
        let (Some(at), Some(st)) = (row.get("at").and_then(Value::as_u64), row.get("status").and_then(Value::as_str)) else { continue };
        if at <= now && (now - at) < DAY_MS as u64 && at < (1u64 << 53) && (st == "returned" || st == "error") {
            data.insert(k.to_string(), json!({ "at": at, "status": st }));
        }
    }
    let key = tool.rsplit('.').next().unwrap_or(tool);
    if !GUARD_CATEGORIES.contains(&key) { return false; }
    let status = match status {
        "error" | "failed" | "denied" | "blocked" => "error",
        "ok" | "success" | "completed" => "returned",
        _ => return false,
    };
    if let Some(prev) = data.get(key) {
        if prev["status"] == status && now - prev["at"].as_u64().unwrap_or(0) < 60_000 { return false; }
    }
    data.insert(key.to_string(), json!({ "at": now, "status": status }));
    write_atomic(&folder, &file, Value::Object(data).to_string().as_bytes()).is_ok()
}

/// Save the stop memo for this chat, as `guard.cjs` `memo(root, project, sid, save)` does.
pub fn guard_save_memo(state: &Path, project: &str, session: &str, factorio: bool, calls: u64, failures: u64) -> bool {
    if project.is_empty() || session.is_empty() { return false; }
    let folder = state.join("guard2");
    let file = folder.join(format!("{}.json", json_digest(&[project, session])));
    let body = json!({ "at": now_ms() as u64, "factorio": factorio, "calls": calls, "failures": failures });
    write_atomic(&folder, &file, body.to_string().as_bytes()).is_ok()
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KitMod { pub folder: String, pub name: String, pub version: String, pub factorio_version: String }

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Kit {
    pub name: String,
    /// Bridge path, relative to the bridge workspace.
    pub path: String,
    pub mods: Vec<KitMod>,
    pub tests: usize,
    pub source_record: bool,
    pub updated_at: u64,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Build { pub name: String, pub path: String, pub bytes: u64, pub updated_at: u64 }

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    pub workspace: Option<String>,
    /// The project's `Forgeworks bridge: <mode>` line, or `auto`/`off` from its name as the desktop decides.
    pub bridge: String,
    pub bridge_explicit: bool,
    pub kits: Vec<Kit>,
    pub builds: Vec<Build>,
}

fn mtime_ms(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn small_json(path: &Path) -> Option<Value> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 256 * 1024 { return None; }
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// The bridge mode a project's turns use: the desktop reads `Forgeworks bridge: <mode>`
/// from its instructions, else turns it on for projects named after Factorio.
pub fn bridge_mode(p: &Project) -> (String, bool) {
    // JS `/^Forgeworks bridge: (off|...)$/im`: whole line, any case, `\r` not stripped.
    for line in p.instructions.split('\n') {
        let lower = line.to_ascii_lowercase();
        if let Some(m) = lower.strip_prefix("forgeworks bridge: ") {
            if ["off", "manual", "auto", "smoke-base", "smoke-space-age"].contains(&m) { return (m.to_string(), true); }
        }
    }
    (if p.name.to_ascii_lowercase().contains("factorio") { "auto" } else { "off" }.into(), false)
}

fn kit(ws: &Path, dir: &Path) -> Option<Kit> {
    let meta = fs::symlink_metadata(dir).ok()?;
    if !meta.is_dir() { return None; }
    let mut mods = vec![];
    if let Ok(list) = fs::read_dir(dir.join("modsrc")) {
        for e in list.flatten().take(64) {
            let Some(info) = small_json(&e.path().join("info.json")) else { continue };
            let s = |k: &str| info.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            mods.push(KitMod { folder: e.file_name().to_string_lossy().into_owned(), name: s("name"), version: s("version"), factorio_version: s("factorio_version") });
        }
    }
    mods.sort_by(|a, b| a.folder.cmp(&b.folder));
    let tests = fs::read_dir(dir.join("tests")).map(|l| l.flatten().take(4096).filter(|e| {
        let n = e.file_name().to_string_lossy().into_owned();
        n.ends_with(".lua") && !n.starts_with('.') && e.file_type().map(|t| t.is_file()).unwrap_or(false)
    }).count()).unwrap_or(0);
    let mut updated_at = mtime_ms(&meta);
    for sub in ["modsrc", "tests"] {
        if let Ok(m) = fs::metadata(dir.join(sub)) { updated_at = updated_at.max(mtime_ms(&m)); }
    }
    Some(Kit {
        name: dir.file_name()?.to_string_lossy().into_owned(),
        path: dir.strip_prefix(ws).ok()?.to_string_lossy().into_owned(),
        mods,
        tests,
        source_record: dir.join("SOURCE-RECORD.json").is_file(),
        updated_at,
    })
}

/// Kits that belong to the project (inside its folder, or holding it), and the
/// bridge's builds of their mods, newest first.
pub fn panel(p: &Project) -> Panel {
    let (bridge, bridge_explicit) = bridge_mode(p);
    let folder = Path::new(&p.folder);
    let Some(ws) = workspace_for(folder) else { return Panel { workspace: None, bridge, bridge_explicit, kits: vec![], builds: vec![] } };
    let tests = ws.join("Factorio-Mods/Tests");
    let mut kits: Vec<Kit> = fs::read_dir(&tests).map(|l| l.flatten().take(2000)
        .map(|e| e.path())
        .filter(|d| d.starts_with(folder) || folder.starts_with(d))
        .filter_map(|d| kit(&ws, &d)).collect()).unwrap_or_default();
    kits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    kits.truncate(200);

    // Builds of this project's mods; a project at the workspace or Factorio-Mods level sees all.
    let broad = ws.starts_with(folder) || folder == ws.join("Factorio-Mods");
    let mut names: HashSet<String> = kits.iter().flat_map(|k| k.mods.iter().map(|m| m.name.clone())).filter(|n| !n.is_empty()).collect();
    if let Some(info) = small_json(&folder.join("info.json")) {
        if let Some(n) = info.get("name").and_then(Value::as_str) { names.insert(n.to_string()); }
    }
    let mut builds = vec![];
    if let Ok(jobs) = fs::read_dir(ws.join("Factorio-Mods/Builds")) {
        for job in jobs.flatten().take(5000) {
            if !job.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
            let Ok(files) = fs::read_dir(job.path()) else { continue };
            for f in files.flatten().take(16) {
                let name = f.file_name().to_string_lossy().into_owned();
                let Ok(meta) = fs::symlink_metadata(f.path()) else { continue };
                if !meta.is_file() || !name.to_ascii_lowercase().ends_with(".zip") { continue; }
                let mod_name = name[..name.len() - 4].rsplit_once('_').map(|(m, _)| m).unwrap_or("");
                if !broad && !names.contains(mod_name) { continue; }
                builds.push(Build { name, path: f.path().to_string_lossy().into_owned(), bytes: meta.len(), updated_at: mtime_ms(&meta) });
            }
        }
    }
    builds.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    builds.truncate(30);
    Panel { workspace: Some(ws.to_string_lossy().into_owned()), bridge, bridge_explicit, kits, builds }
}

/// changelog.txt files of mods (folders with info.json) under `folder`, at most 4 levels down.
pub fn changelog_files(folder: &Path) -> Vec<String> {
    let mut out = vec![];
    let Ok(root) = fs::canonicalize(folder) else { return out };
    let mut queue = vec![(root, 0usize)];
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop() {
        seen += 1;
        if seen > 4000 || out.len() >= 50 { break; }
        let Ok(list) = fs::read_dir(&dir) else { continue };
        if dir.join("info.json").is_file() {
            let c = dir.join("changelog.txt");
            if fs::symlink_metadata(&c).map(|m| m.is_file()).unwrap_or(false) { out.push(c.to_string_lossy().into_owned()); }
        }
        if depth >= 4 { continue; }
        for e in list.flatten().take(500) {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || ["node_modules", "Builds", "graphics", "sounds", "locale", "__pycache__"].contains(&name.as_str()) { continue; }
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) { queue.push((e.path(), depth + 1)); }
        }
    }
    out.sort();
    out
}

/// Put `entry` (a block opening with 99 dashes and a `Version:` line) at the top of a changelog.txt.
/// Refused when that version already has a block.
pub fn changelog_prepend(path: &Path, entry: &str) -> Result<(), String> {
    let dashes = "-".repeat(99);
    let entry = entry.replace("\r\n", "\n");
    let mut lines = entry.lines();
    if lines.next().map(str::trim_end) != Some(dashes.as_str()) { return Err("The entry must start with a line of 99 dashes.".into()); }
    let version = lines.next().and_then(|l| l.trim().strip_prefix("Version:")).map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty()).ok_or("The second line must be \"Version: x.y.z\".")?;
    if entry.len() > 64 * 1024 { return Err("The entry is too long.".into()); }
    let meta = fs::symlink_metadata(path).map_err(|_| "The changelog is not there.".to_string())?;
    if !meta.is_file() || meta.len() > 2 * 1024 * 1024 { return Err("Not a changelog file this can change.".into()); }
    let old = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if old.lines().any(|l| l.trim().strip_prefix("Version:").is_some_and(|v| v.trim() == version)) {
        return Err(format!("changelog.txt already has a Version: {version} block; edit that one instead."));
    }
    let mut text = entry.trim_end().to_string();
    text.push('\n');
    text.push_str(&old);
    let tmp = path.with_file_name(".changelog.txt.forgeworks-tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::set_permissions(&tmp, meta.permissions()).ok();
    fs::rename(&tmp, path).map_err(|e| { let _ = fs::remove_file(&tmp); e.to_string() })
}

/// Where the bridge keeps finished builds for the workspace holding `folder`.
pub fn builds_root(folder: &Path) -> Option<PathBuf> {
    let dir = workspace_for(folder)?.join("Factorio-Mods/Builds");
    dir.is_dir().then_some(dir)
}

/// Reads a small text record below `folder` or its workspace's Factorio-Mods; links out of them are refused.
pub fn record_text(folder: &Path, path: &Path) -> Result<String, String> {
    const MAX: u64 = 2 * 1024 * 1024;
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["md", "json", "txt"].contains(&ext.as_str()) { return Err("Only Markdown, JSON and text records open here.".into()); }
    let full = std::fs::canonicalize(if path.is_absolute() { path.to_path_buf() } else { folder.join(path) }).map_err(|_| "The file is no longer there.".to_string())?;
    let roots = [Some(folder.to_path_buf()), workspace_for(folder).map(|w| w.join("Factorio-Mods"))];
    if !roots.into_iter().flatten().filter_map(|r| std::fs::canonicalize(r).ok()).any(|r| full.starts_with(r)) {
        return Err("That file is outside this chat's folder.".into());
    }
    let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX { return Err("That file is too large to show here.".into()); }
    String::from_utf8(std::fs::read(&full).map_err(|e| e.to_string())?).map_err(|_| "That file is not text.".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn records_open_only_inside_the_chat_folder() {
        let d = std::env::temp_dir().join(format!("fw-rec-{}", std::process::id()));
        std::fs::create_dir_all(d.join("kit")).unwrap();
        std::fs::write(d.join("kit/A.md"), "# hi").unwrap();
        std::fs::write(d.join("secret.md"), "no").unwrap();
        std::fs::write(d.join("kit/run.sh"), "no").unwrap();
        let kit = d.join("kit");
        assert_eq!(super::record_text(&kit, &kit.join("A.md")).unwrap(), "# hi");
        assert_eq!(super::record_text(&kit, std::path::Path::new("A.md")).unwrap(), "# hi");
        for bad in ["../secret.md", "run.sh", "missing.md"] { assert!(super::record_text(&kit, std::path::Path::new(bad)).is_err(), "{bad}"); }
        std::os::unix::fs::symlink(d.join("secret.md"), kit.join("link.md")).unwrap();
        assert!(super::record_text(&kit, std::path::Path::new("link.md")).is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn changelog_helpers() {
        let d = std::env::temp_dir().join(format!("fw-cl-{}", std::process::id()));
        let m = d.join("modsrc/foi_0.16.0");
        std::fs::create_dir_all(&m).unwrap();
        std::fs::write(m.join("info.json"), "{}").unwrap();
        let dashes = "-".repeat(99);
        std::fs::write(m.join("changelog.txt"), format!("{dashes}\nVersion: 0.15.0\nDate: 2026-12-20\n  Changes:\n    - Old.\n")).unwrap();
        let files = super::changelog_files(&d);
        assert_eq!(files.len(), 1);
        let path = std::path::Path::new(&files[0]);
        super::changelog_prepend(path, &format!("{dashes}\nVersion: 0.16.0\nDate: 2026-12-21\n  Bugfixes:\n    - New.\n")).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.starts_with(&format!("{dashes}\nVersion: 0.16.0")));
        assert!(text.contains("Version: 0.15.0"));
        assert!(super::changelog_prepend(path, &format!("{dashes}\nVersion: 0.16.0\n")).unwrap_err().contains("already"));
        assert!(super::changelog_prepend(path, "Version: 0.17.0\n").is_err());
    }

    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fw-dev-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn project(folder: &Path, name: &str, instructions: &str) -> Project {
        Project { id: "pabc123def456".into(), name: name.into(), folder: folder.to_string_lossy().into_owned(), instructions: instructions.into(), created_at: 1.0 }
    }

    fn store(state: &Path, p: &Project, data: Value) {
        let dir = state.join("project-sources");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{}.json", sha256_hex(&p.id))), json!({ "id": p.id, "folder": p.folder, "data": data }).to_string()).unwrap();
    }

    #[test]
    fn digests_match_the_desktop_json_forms() {
        // node -e 'crypto.createHash("sha256").update(JSON.stringify(["p1","/x"])).digest("hex")'
        assert_eq!(json_digest(&["p1", "/x"]), sha256_hex("[\"p1\",\"/x\"]"));
    }

    #[test]
    fn turn_knowledge_reads_linked_files_now_and_flags_missing_ones() {
        let root = temp("know");
        let (state, folder) = (root.join("state"), root.join("proj"));
        fs::create_dir_all(folder.join("scripts")).unwrap();
        fs::write(folder.join("scripts/a.lua"), "local a = 2\n").unwrap();
        let p = project(&folder, "Orbital", "");
        store(&state, &p, json!({ "notes": "n", "automatic": true, "checkpoint": true, "files": [
            { "name": "scripts/a.lua", "text": "", "linked": true, "pinned": true },
            { "name": "gone.lua", "text": "", "linked": true },
            { "name": "Imported-abc123/rules.md", "text": "rules" },
        ]}));
        let k = turn_knowledge(&state, &p).unwrap();
        assert_eq!(k["files"][0], json!({ "name": "scripts/a.lua", "text": "local a = 2\n", "linked": true, "pinned": true }));
        assert_eq!(k["files"][1]["unavailable"], json!(true));
        assert_eq!(k["files"][2]["text"], json!("rules"));
        assert_eq!(k["checkpoint"], json!(true));

        // Not automatic: linked text is not read.
        store(&state, &p, json!({ "notes": "", "automatic": false, "files": [{ "name": "scripts/a.lua", "text": "", "linked": true }] }));
        assert_eq!(turn_knowledge(&state, &p).unwrap()["files"][0]["text"], json!(""));
    }

    #[test]
    fn a_changed_linked_file_is_checkpointed_once_and_listed_as_a_recent_edit() {
        let root = temp("ckpt");
        let (state, folder) = (root.join("state"), root.join("proj"));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("a.lua"), "new").unwrap();
        fs::write(folder.join("b.lua"), "same").unwrap();
        let p = project(&folder, "Orbital", "");
        store(&state, &p, json!({ "notes": "", "automatic": true, "checkpoint": true, "files": [
            { "name": "a.lua", "text": "", "linked": true }, { "name": "b.lua", "text": "", "linked": true }] }));
        let before = vec![("a.lua".to_string(), "old".to_string()), ("b.lua".to_string(), "same".to_string()), ("c.lua".to_string(), "x".to_string())];
        assert_eq!(checkpoint_changes(&state, &p, &before), 1);
        let dir = checkpoints_dir(&state, &p);
        let id = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().file_name().to_string_lossy().into_owned();
        assert!(checkpoint_id(&id), "{id}");
        assert_eq!(fs::read_to_string(dir.join(&id).join("before")).unwrap(), "old");
        let info: Value = serde_json::from_str(&fs::read_to_string(dir.join(&id).join("info.json")).unwrap()).unwrap();
        assert_eq!(info, json!({ "name": "a.lua", "after": sha256_hex("new") }));
        assert_eq!(recent_edits(&state, &p), vec!["a.lua".to_string()]);

        // Checkpoints off in the stored record: nothing is written.
        store(&state, &p, json!({ "notes": "", "automatic": true, "files": [{ "name": "a.lua", "text": "", "linked": true }] }));
        assert_eq!(checkpoint_changes(&state, &p, &before), 0);
    }

    #[test]
    fn guard_lines_match_the_desktop_text() {
        let state = temp("guard");
        fs::create_dir_all(state.join("guard6")).unwrap();
        let now = now_ms() as u64;
        fs::write(state.join("guard6").join(format!("{}.json", sha256_hex("\"pabc\""))), json!({
            "factorio_lua_tests": { "at": now - 5000, "status": "error" },
            "factorio_mod_build": { "at": now - 1000, "status": "returned" },
            "edit": { "at": now - 2 * 86_400_000, "status": "returned" },
            "unknown": { "at": now, "status": "returned" },
        }).to_string()).unwrap();
        assert_eq!(guard_history(&state, "pabc"), "Recent project tool activity (transport only, verify actual evidence): factorio_mod_build returned, factorio_lua_tests error. Avoid unchanged retries. Checkpoints alone do not advance implementation.\n");
        assert_eq!(guard_history(&state, "local"), "");

        fs::create_dir_all(state.join("guard2")).unwrap();
        fs::write(state.join("guard2").join(format!("{}.json", sha256_hex("[\"pabc\",\"s1\"]"))), json!({ "at": now - 10, "factorio": true, "calls": 30, "failures": 9 }).to_string()).unwrap();
        let memo = guard_memo(&state, "pabc", "s1");
        // Same fixture through desktop/main/guard.cjs `memo` gives exactly this.
        assert_eq!(memo, "Previous local turn encountered repetition. Verify current state before continuing. Forgeworks automatic recovery. Preserve the original request and permissions. Reuse existing evidence. Do not repeat rejected or unchanged calls. For large text use workspace_source with start_line or symbol and follow next_line. A new range is progress. Advance a different pending step within scope, or reply with confirmed changes, tests and the specific blocker. No permission changes. Read campaign at most once this turn.\n");
        assert_eq!(guard_memo(&state, "pabc", "s2"), "");
    }

    #[test]
    fn guard_writes_are_read_back_as_the_desktop_reads_them() {
        let state = temp("guardw");
        assert!(guard_record(&state, "pabc", "mcp.local.factorio_lua_tests", "error"));
        assert!(!guard_record(&state, "pabc", "mcp.local.factorio_lua_tests", "error"), "same status within a minute");
        std::thread::sleep(std::time::Duration::from_millis(3));
        assert!(guard_record(&state, "pabc", "factorio_mod_build", "ok"));
        assert!(!guard_record(&state, "pabc", "os.fs.read", "ok"), "not a Guard category");
        assert!(!guard_record(&state, "pabc", "edit", "running"));
        assert!(!guard_record(&state, "local", "edit", "ok"));
        assert_eq!(guard_history(&state, "pabc"), "Recent project tool activity (transport only, verify actual evidence): factorio_mod_build returned, factorio_lua_tests error. Avoid unchanged retries. Checkpoints alone do not advance implementation.\n");
        assert!(guard_save_memo(&state, "pabc", "s1", true, 30, 9));
        assert!(guard_memo(&state, "pabc", "s1").ends_with("Read campaign at most once this turn.\n"));
    }

    #[test]
    fn bridge_mode_follows_the_instructions_line_then_the_name() {
        let f = Path::new("/x");
        assert_eq!(bridge_mode(&project(f, "Orbital", "Target 2.1\nForgeworks bridge: smoke-base\n")), ("smoke-base".into(), true));
        assert_eq!(bridge_mode(&project(f, "Factorio kits", "")), ("auto".into(), false));
        assert_eq!(bridge_mode(&project(f, "Notes", "forgeworks bridge: OFF")), ("off".into(), true));
        assert_eq!(bridge_mode(&project(f, "Notes", "Forgeworks bridge: sometimes")), ("off".into(), false));
    }

    #[test]
    fn panel_lists_the_projects_kits_and_their_builds() {
        let ws = temp("panel");
        let kit_dir = ws.join("Factorio-Mods/Tests/FOI-kit");
        fs::create_dir_all(kit_dir.join("modsrc/orbital-industry")).unwrap();
        fs::create_dir_all(kit_dir.join("tests")).unwrap();
        fs::create_dir_all(ws.join("Factorio-Mods/Tests/Other-kit")).unwrap();
        fs::write(kit_dir.join("modsrc/orbital-industry/info.json"), r#"{"name":"orbital-industry","version":"0.15.0","factorio_version":"2.1"}"#).unwrap();
        fs::write(kit_dir.join("tests/test_a.lua"), "").unwrap();
        fs::write(kit_dir.join("tests/test_b.lua"), "").unwrap();
        fs::write(kit_dir.join("tests/notes.txt"), "").unwrap();
        fs::write(kit_dir.join("SOURCE-RECORD.json"), "{}").unwrap();
        for (job, file) in [("aaa", "orbital-industry_0.15.0.zip"), ("bbb", "other-mod_1.0.0.zip")] {
            fs::create_dir_all(ws.join("Factorio-Mods/Builds").join(job)).unwrap();
            fs::write(ws.join("Factorio-Mods/Builds").join(job).join(file), "PK").unwrap();
        }
        let panel = panel(&project(&kit_dir, "Orbital", "Forgeworks bridge: manual"));
        assert_eq!(panel.bridge, "manual");
        assert_eq!(panel.kits.len(), 1);
        let k = &panel.kits[0];
        assert_eq!((k.name.as_str(), k.path.as_str(), k.tests, k.source_record), ("FOI-kit", "Factorio-Mods/Tests/FOI-kit", 2, true));
        assert_eq!(k.mods, vec![KitMod { folder: "orbital-industry".into(), name: "orbital-industry".into(), version: "0.15.0".into(), factorio_version: "2.1".into() }]);
        assert_eq!(panel.builds.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), vec!["orbital-industry_0.15.0.zip"]);

        // A project at the workspace level sees every kit and build.
        let all = super::panel(&project(&ws, "Factorio", ""));
        assert_eq!((all.kits.len(), all.builds.len(), all.bridge.as_str()), (2, 2, "auto"));
        assert_eq!(builds_root(&kit_dir), Some(ws.join("Factorio-Mods/Builds")));
    }
}

/// `FW_GUARD_OUT=<dir> cargo test guard_files_for_the_desktop -- --ignored` writes
/// Guard files for desktop/main/guard.cjs to read back (a manual parity check).
#[cfg(test)]
#[test]
#[ignore]
fn guard_files_for_the_desktop() {
    let dir = PathBuf::from(std::env::var("FW_GUARD_OUT").expect("FW_GUARD_OUT"));
    assert!(guard_record(&dir, "pabc", "mcp.local.factorio_regression", "failed"));
    assert!(guard_save_memo(&dir, "pabc", "s9", false, 12, 3));
}
