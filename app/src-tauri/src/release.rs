//! Release checks and build comparison for a Factorio mod ZIP that already
//! passed `zipcheck::verify` (the window only names it by its check token).
//!
//! The release check reads the archive's entry list, `info.json` and
//! `changelog.txt`, and reports what would stop or embarrass a STABLE upload:
//! dev/test payload, a name or version that does not match, a Factorio
//! version other than 2.1, a missing changelog entry, Lua that requires test
//! modules. Nothing here runs the mod; passing says nothing about gameplay.

use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

/// Entries the release reads in full (info.json, changelog.txt, Lua for `require` scans).
const MAX_TEXT: u64 = 2 * 1024 * 1024;
const MAX_LUA_SCANNED: usize = 3000;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub id: String,
    pub label: String,
    /// "pass", "warn" or "fail".
    pub level: String,
    pub detail: String,
    /// Entries this check is about (up to 40).
    pub files: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub name: Option<String>,
    pub version: Option<String>,
    pub factorio_version: Option<String>,
    pub title: Option<String>,
    pub checks: Vec<Check>,
    /// "ready" (no fail, no warn), "warnings" or "blocked".
    pub verdict: String,
}

struct Entry { name: String, size: u64, crc: u32 }

fn entries(path: &Path) -> Result<(Vec<Entry>, zip::ZipArchive<File>), String> {
    let file = File::open(path).map_err(|_| "The ZIP is no longer there.".to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "Not a readable ZIP archive.".to_string())?;
    let mut out = vec![];
    for i in 0..archive.len() {
        let e = archive.by_index_raw(i).map_err(|_| "Unreadable ZIP entry.".to_string())?;
        let name = e.name().map_err(|_| "Unreadable entry name.".to_string())?.into_owned();
        if name.ends_with('/') { continue; }
        out.push(Entry { name, size: e.size(), crc: e.crc32() });
    }
    Ok((out, archive))
}

fn text(archive: &mut zip::ZipArchive<File>, name: &str) -> Option<String> {
    let mut e = archive.by_name(name).ok()?;
    if e.size() > MAX_TEXT { return None; }
    let mut s = String::new();
    e.read_to_string(&mut s).ok()?;
    Some(s)
}

/// Dev or editor leftovers that do not belong in a released mod.
pub fn dev_payload(entry: &str) -> bool {
    let lower = entry.to_ascii_lowercase();
    let parts: Vec<&str> = lower.split('/').collect();
    let file = parts.last().copied().unwrap_or("");
    let dirs = &parts[..parts.len().saturating_sub(1)];
    dirs.iter().any(|d| matches!(*d, "tests" | "test" | "spec" | "specs" | ".git" | ".vscode" | ".idea" | "__pycache__" | "node_modules" | ".github"))
        || (file.ends_with(".lua") && (file.starts_with("test_") || file.ends_with("_test.lua") || file.ends_with("_spec.lua")))
        || file.ends_with(".bak") || file.ends_with(".orig") || file.ends_with(".tmp") || file.ends_with(".swp") || file.ends_with('~')
        || matches!(file, ".ds_store" | "thumbs.db" | "desktop.ini" | ".gitignore" | ".gitattributes" | ".editorconfig" | ".luarc.json")
}

/// `changelog.txt` has a block whose `Version:` line names `version`.
pub fn changelog_has(text: &str, version: &str) -> bool {
    text.lines().any(|l| l.trim().strip_prefix("Version:").is_some_and(|v| v.trim() == version))
}

/// Problems with Factorio's changelog layout: each block opens with a line of 99 dashes.
pub fn changelog_layout(text: &str) -> Option<String> {
    let first = text.lines().find(|l| !l.trim().is_empty())?;
    if first.trim_end() != "-".repeat(99) {
        return Some("The first line should be 99 dashes, or Factorio will not show the changelog in game.".into());
    }
    for (i, l) in text.lines().enumerate() {
        if l.starts_with('\t') { return Some(format!("Line {} starts with a tab; Factorio wants spaces.", i + 1)); }
    }
    None
}

/// Lua that loads test code at runtime (`require("tests.x")`, `require "scripts.test_x"`).
pub fn requires_tests(lua: &str) -> Option<String> {
    for line in lua.lines() {
        let t = line.trim_start();
        if t.starts_with("--") { continue; }
        let Some(at) = t.find("require") else { continue };
        let rest = t[at + 7..].trim_start_matches(['(', ' ']);
        let q = rest.chars().next();
        if !matches!(q, Some('"') | Some('\'')) { continue; }
        let inner: String = rest[1..].chars().take_while(|c| Some(*c) != q).collect();
        let module = inner.to_ascii_lowercase().replace('.', "/");
        if module.split('/').any(|p| p == "tests" || p == "test" || p == "spec" || p.starts_with("test_") || p.ends_with("_test")) {
            return Some(inner);
        }
    }
    None
}

fn semver_ok(v: &str) -> bool {
    let parts: Vec<&str> = v.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.len() <= 5 && p.chars().all(|c| c.is_ascii_digit()) && p.parse::<u32>().is_ok_and(|n| n < 65536))
}

fn check(id: &str, label: &str, level: &str, detail: impl Into<String>, files: Vec<String>) -> Check {
    Check { id: id.into(), label: label.into(), level: level.into(), detail: detail.into(), files: files.into_iter().take(40).collect() }
}

/// The release check for the verified archive at `path`.
pub fn inspect(path: &Path) -> Result<Release, String> {
    let (list, mut archive) = entries(path)?;
    let mut checks = vec![];
    let zip_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();

    // One top folder, as the mod portal and Factorio expect.
    let tops: std::collections::BTreeSet<&str> = list.iter().map(|e| e.name.split('/').next().unwrap_or("")).collect();
    let nested = list.iter().all(|e| e.name.contains('/'));
    let top = if tops.len() == 1 && nested { tops.iter().next().map(|s| s.to_string()) } else { None };
    match &top {
        Some(t) => checks.push(check("layout", "One mod folder", "pass", format!("Everything is under {t}/."), vec![])),
        None => checks.push(check("layout", "One mod folder", "fail", "The ZIP must hold one folder with the mod inside it.", tops.iter().take(10).map(|s| s.to_string()).collect())),
    }
    let prefix = top.as_ref().map(|t| format!("{t}/")).unwrap_or_default();

    let info: Option<Value> = text(&mut archive, &format!("{prefix}info.json")).and_then(|t| serde_json::from_str(&t).ok());
    let get = |k: &str| info.as_ref().and_then(|i| i.get(k)).and_then(Value::as_str).map(str::to_string);
    let (name, version, factorio, title) = (get("name"), get("version"), get("factorio_version"), get("title"));
    match (&info, &name, &version) {
        (None, _, _) => checks.push(check("info", "info.json", "fail", "No readable info.json in the mod folder.", vec![])),
        (Some(_), Some(n), Some(v)) if semver_ok(v) => {
            let want = format!("{n}_{v}");
            // The portal goes by the file name; Factorio loads a folder named `name` or `name_version`.
            if zip_name != format!("{want}.zip") {
                checks.push(check("info", "Name and version", "fail", format!("info.json says {want}, but the file is {zip_name}."), vec![]));
            } else if top.as_deref().is_some_and(|t| t != want && t != n) {
                checks.push(check("info", "Name and version", "warn", format!("The folder inside is {}; {want} or {n} is expected.", top.clone().unwrap_or_default()), vec![]));
            } else {
                checks.push(check("info", "Name and version", "pass", format!("{want} matches the file name."), vec![]));
            }
        }
        (Some(_), _, Some(v)) if !semver_ok(v) => checks.push(check("info", "Name and version", "fail", format!("Version \"{v}\" is not three numbers like 1.2.3."), vec![])),
        _ => checks.push(check("info", "Name and version", "fail", "info.json needs \"name\" and \"version\".", vec![])),
    }
    match factorio.as_deref() {
        Some("2.1") => checks.push(check("factorio", "Factorio 2.1", "pass", "factorio_version is 2.1.", vec![])),
        Some(v) => checks.push(check("factorio", "Factorio 2.1", "fail", format!("factorio_version is {v}; these mods target 2.1 only."), vec![])),
        None if info.is_some() => checks.push(check("factorio", "Factorio 2.1", "fail", "info.json has no factorio_version.", vec![])),
        None => {}
    }

    let dev: Vec<String> = list.iter().map(|e| e.name.clone()).filter(|n| dev_payload(n)).collect();
    if dev.is_empty() { checks.push(check("dev", "No dev or test files", "pass", "No tests, editor files or backups.", vec![])); }
    else { checks.push(check("dev", "No dev or test files", "fail", format!("{} {} must be stripped before STABLE.", dev.len(), if dev.len() == 1 { "file" } else { "files" }), dev)); }

    let mut required = vec![];
    for e in list.iter().filter(|e| e.name.ends_with(".lua") && !dev_payload(&e.name)).take(MAX_LUA_SCANNED) {
        if let Some(src) = text(&mut archive, &e.name) {
            if let Some(m) = requires_tests(&src) { required.push(format!("{} → {m}", e.name)); }
        }
    }
    if required.is_empty() { checks.push(check("require", "No test code loaded", "pass", "No Lua file requires a test module.", vec![])); }
    else { checks.push(check("require", "No test code loaded", "fail", "These files load test modules; the mod breaks once the tests are stripped.", required)); }

    match text(&mut archive, &format!("{prefix}changelog.txt")) {
        None => checks.push(check("changelog", "Changelog", "warn", "No changelog.txt; players see no notes for this version.", vec![])),
        Some(t) => {
            let has = version.as_deref().is_some_and(|v| changelog_has(&t, v));
            match (has, changelog_layout(&t)) {
                (true, None) => checks.push(check("changelog", "Changelog", "pass", format!("Has an entry for {}.", version.clone().unwrap_or_default()), vec![])),
                (true, Some(p)) => checks.push(check("changelog", "Changelog", "warn", p, vec![])),
                (false, _) => checks.push(check("changelog", "Changelog", "warn", format!("No \"Version: {}\" entry.", version.clone().unwrap_or_else(|| "?".into())), vec![])),
            }
        }
    }
    if !list.iter().any(|e| e.name == format!("{prefix}thumbnail.png")) {
        checks.push(check("thumbnail", "Thumbnail", "warn", "No thumbnail.png (144×144) for the mod portal.", vec![]));
    }
    if !list.iter().any(|e| e.name.starts_with(&format!("{prefix}locale/"))) {
        checks.push(check("locale", "Locale", "warn", "No locale folder; names show as unknown keys in game.", vec![]));
    }
    let empty: Vec<String> = list.iter().filter(|e| e.size == 0 && e.name.ends_with(".lua")).map(|e| e.name.clone()).collect();
    if !empty.is_empty() { checks.push(check("empty", "Empty Lua files", "warn", "Empty Lua files are usually a mistake.", empty)); }

    let verdict = if checks.iter().any(|c| c.level == "fail") { "blocked" } else if checks.iter().any(|c| c.level == "warn") { "warnings" } else { "ready" };
    Ok(Release { name, version, factorio_version: factorio, title, checks, verdict: verdict.into() })
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Changed { pub name: String, pub before: u64, pub after: u64 }

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    pub older: String,
    pub newer: String,
    pub added: Vec<Changed>,
    pub removed: Vec<Changed>,
    pub changed: Vec<Changed>,
    pub unchanged: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
}

/// Entry names without the top `name_version/` folder, so two versions line up.
fn keyed(list: Vec<Entry>) -> BTreeMap<String, Entry> {
    list.into_iter().map(|e| {
        let key = match e.name.split_once('/') { Some((_, rest)) => rest.to_string(), None => e.name.clone() };
        (key, e)
    }).collect()
}

/// What changed from `older` to `newer` (both verified archives), by entry size and CRC.
pub fn compare(older: &Path, newer: &Path) -> Result<Diff, String> {
    let a = keyed(entries(older)?.0);
    let b = keyed(entries(newer)?.0);
    let mut d = Diff {
        older: older.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        newer: newer.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        added: vec![], removed: vec![], changed: vec![], unchanged: 0,
        bytes_before: a.values().map(|e| e.size).sum(), bytes_after: b.values().map(|e| e.size).sum(),
    };
    for (k, e) in &b {
        match a.get(k) {
            None => d.added.push(Changed { name: k.clone(), before: 0, after: e.size }),
            Some(o) if o.crc != e.crc || o.size != e.size => d.changed.push(Changed { name: k.clone(), before: o.size, after: e.size }),
            Some(_) => d.unchanged += 1,
        }
    }
    for (k, e) in &a {
        if !b.contains_key(k) { d.removed.push(Changed { name: k.clone(), before: e.size, after: 0 }); }
    }
    Ok(d)
}

/// Write `dest` as a copy of `src` without its dev/test entries (compressed data copied as is),
/// then read every entry of the copy back against its CRC. Returns the removed entry names.
/// Refused when a remaining Lua file requires a test module, since the copy would not load.
pub fn strip(src: &Path, dest: &Path) -> Result<Vec<String>, String> {
    if !dest.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.to_ascii_lowercase().ends_with(".zip")) {
        return Err("Choose a ZIP file name.".into());
    }
    if let (Ok(a), Ok(b)) = (std::fs::canonicalize(src), std::fs::canonicalize(dest)) {
        if a == b { return Err("Choose a different file than the build itself.".into()); }
    }
    let (list, mut archive) = entries(src)?;
    for e in list.iter().filter(|e| e.name.ends_with(".lua") && !dev_payload(&e.name)).take(MAX_LUA_SCANNED) {
        if let Some(code) = text(&mut archive, &e.name) {
            if let Some(m) = requires_tests(&code) { return Err(format!("{} requires {m}; fix that before making a STABLE copy.", e.name)); }
        }
    }
    let dir = dest.parent().ok_or("Bad destination.")?;
    let tmp = dir.join(format!(".{}.part", dest.file_name().unwrap().to_string_lossy()));
    let mut removed = vec![];
    let result = (|| -> Result<(), String> {
        let mut w = zip::ZipWriter::new(File::create(&tmp).map_err(|e| format!("Could not write there: {e}"))?);
        for i in 0..archive.len() {
            let e = archive.by_index_raw(i).map_err(|_| "Unreadable ZIP entry.".to_string())?;
            let name = e.name().map_err(|_| "Unreadable entry name.".to_string())?.into_owned();
            if !name.ends_with('/') && dev_payload(&name) { removed.push(name); continue; }
            w.raw_copy_file(e).map_err(|e| e.to_string())?;
        }
        w.finish().map_err(|e| e.to_string())?;
        // Read the copy back: every entry must decompress to its CRC.
        let mut check = zip::ZipArchive::new(File::open(&tmp).map_err(|e| e.to_string())?).map_err(|_| "The copy is not a readable ZIP.".to_string())?;
        let mut buf = vec![0u8; 64 * 1024];
        for i in 0..check.len() {
            let mut e = check.by_index(i).map_err(|_| "The copy has a damaged entry.".to_string())?;
            let want = e.crc32();
            let mut h = crc32fast::Hasher::new();
            loop { let n = e.read(&mut buf).map_err(|_| "The copy failed its CRC check.".to_string())?; if n == 0 { break; } h.update(&buf[..n]); }
            if h.finalize() != want { return Err("The copy failed its CRC check.".into()); }
        }
        std::fs::rename(&tmp, dest).map_err(|e| e.to_string())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result.map(|_| removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make(dir: &Path, name: &str, files: &[(&str, &str)]) -> std::path::PathBuf {
        let p = dir.join(name);
        let mut w = zip::ZipWriter::new(File::create(&p).unwrap());
        for (n, body) in files {
            w.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap();
        p
    }

    fn dir() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("fw-release-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    const INFO: &str = r#"{"name":"foi","version":"0.15.0","factorio_version":"2.1","title":"Orbital"}"#;
    fn changelog() -> String { format!("{}\nVersion: 0.15.0\nDate: 2026-12-21\n  Changes:\n    - Fix.\n", "-".repeat(99)) }

    #[test]
    fn a_clean_mod_is_ready() {
        let d = dir();
        let cl = changelog();
        let p = make(&d, "foi_0.15.0.zip", &[("foi_0.15.0/info.json", INFO), ("foi_0.15.0/control.lua", "require(\"scripts.ltn\")\n"), ("foi_0.15.0/changelog.txt", &cl),
            ("foi_0.15.0/thumbnail.png", "x"), ("foi_0.15.0/locale/en/foi.cfg", "[mod-name]\nfoi=Orbital\n")]);
        let r = inspect(&p).unwrap();
        assert_eq!(r.verdict, "ready", "{:?}", r.checks);
        assert_eq!(r.version.as_deref(), Some("0.15.0"));
    }

    #[test]
    fn dev_payload_and_test_requires_block() {
        let d = dir();
        let cl = changelog();
        let p = make(&d, "foi_0.15.0.zip", &[("foi_0.15.0/info.json", INFO), ("foi_0.15.0/control.lua", "-- require('tests.x')\nlocal t = require \"scripts.test_recovery53_corridor\"\n"),
            ("foi_0.15.0/scripts/test_recovery53_corridor.lua", "return {}"), ("foi_0.15.0/tests/run.lua", ""), ("foi_0.15.0/changelog.txt", &cl)]);
        let r = inspect(&p).unwrap();
        assert_eq!(r.verdict, "blocked");
        let dev = r.checks.iter().find(|c| c.id == "dev").unwrap();
        assert_eq!(dev.level, "fail");
        assert_eq!(dev.files.len(), 2);
        let req = r.checks.iter().find(|c| c.id == "require").unwrap();
        assert_eq!(req.level, "fail");
        assert!(req.files[0].contains("scripts.test_recovery53_corridor"));
        assert!(r.checks.iter().any(|c| c.id == "thumbnail" && c.level == "warn"));
    }

    #[test]
    fn mismatches_and_old_factorio_fail() {
        let d = dir();
        let p = make(&d, "foi_0.14.9.zip", &[("foi_0.15.0/info.json", r#"{"name":"foi","version":"0.15.0","factorio_version":"2.0"}"#)]);
        let r = inspect(&p).unwrap();
        assert_eq!(r.checks.iter().find(|c| c.id == "info").unwrap().level, "fail");
        assert_eq!(r.checks.iter().find(|c| c.id == "factorio").unwrap().level, "fail");
        assert_eq!(r.checks.iter().find(|c| c.id == "changelog").unwrap().level, "warn");
    }

    #[test]
    fn changelog_rules() {
        assert!(changelog_has("---\nVersion: 1.2.3\n", "1.2.3"));
        assert!(!changelog_has("Version: 1.2.30\n", "1.2.3"));
        assert!(changelog_layout("Version: 1\n").is_some());
        assert!(changelog_layout(&changelog()).is_none());
        assert!(changelog_layout(&format!("{}\n\t- x\n", "-".repeat(99))).is_some());
    }

    #[test]
    fn dev_payload_names() {
        assert!(dev_payload("m_1.0.0/tests/a.lua"));
        assert!(dev_payload("m_1.0.0/scripts/test_a.lua"));
        assert!(dev_payload("m_1.0.0/.vscode/settings.json"));
        assert!(dev_payload("m_1.0.0/control.lua.bak"));
        assert!(!dev_payload("m_1.0.0/scripts/attestation.lua"));
        assert!(!dev_payload("m_1.0.0/graphics/test-pattern.png"));
    }

    #[test]
    fn strip_makes_a_clean_copy() {
        let d = dir();
        let cl = changelog();
        let src = make(&d, "foi_0.15.0.zip", &[("foi_0.15.0/info.json", INFO), ("foi_0.15.0/control.lua", "require('scripts.ltn')\n"), ("foi_0.15.0/scripts/ltn.lua", "return {}"),
            ("foi_0.15.0/tests/run.lua", "x"), ("foi_0.15.0/scripts/test_a.lua", "y"), ("foi_0.15.0/changelog.txt", &cl)]);
        std::fs::create_dir_all(d.join("out")).unwrap();
        let dest = d.join("out/foi_0.15.0.zip");
        let removed = strip(&src, &dest).unwrap();
        assert_eq!(removed.len(), 2);
        let r = inspect(&dest).unwrap();
        assert_eq!(r.checks.iter().find(|c| c.id == "dev").unwrap().level, "pass");
        assert!(strip(&src, &src).is_err());
        let bad = make(&d, "foi_0.15.1.zip", &[("foi_0.15.1/control.lua", "require('tests.x')"), ("foi_0.15.1/tests/x.lua", "")]);
        assert!(strip(&bad, &d.join("out/foi_0.15.1.zip")).unwrap_err().contains("requires tests.x"));
    }

    #[test]
    fn compare_lines_up_versions() {
        let d = dir();
        let a = make(&d, "foi_0.14.0.zip", &[("foi_0.14.0/info.json", "a"), ("foi_0.14.0/control.lua", "x"), ("foi_0.14.0/old.lua", "o")]);
        let b = make(&d, "foi_0.15.0.zip", &[("foi_0.15.0/info.json", "b"), ("foi_0.15.0/control.lua", "x"), ("foi_0.15.0/new.lua", "nn")]);
        let r = compare(&a, &b).unwrap();
        assert_eq!(r.added.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["new.lua"]);
        assert_eq!(r.removed.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["old.lua"]);
        assert_eq!(r.changed.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["info.json"]);
        assert_eq!(r.unchanged, 1);
    }
}
