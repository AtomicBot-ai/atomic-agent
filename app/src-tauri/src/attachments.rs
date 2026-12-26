//! Files attached to a message, saved where Forgeworks AI saves them, so the
//! agent reads them the same way and a later `cont` finds them:
//! `<state>/inbox/desktop/<yyyy-mm-dd>/<HHMMSS>-<name>` (desktop
//! `main/attachments.ts`). Names, types and limits follow that file; the
//! expectations in the tests were taken from it.
//!
//! The window never names a file to copy: files come from the open dialog or
//! a drop, both handled here.

use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

pub const IMAGE_MAX_BYTES: u64 = 10 * 1024 * 1024;
pub const ZIP_MAX_BYTES: u64 = 500 * 1024 * 1024;
pub const DOCUMENT_MAX_BYTES: u64 = 20 * 1024 * 1024;
const MAX_NAME_LENGTH: usize = 100;
const MAX_NAME_ATTEMPTS: u32 = 1000;
const SNIFF_BYTES: usize = 8192;

const EXT_BY_MIME: [(&str, &str); 20] = [
    ("image/jpeg", ".jpg"), ("image/png", ".png"), ("image/webp", ".webp"), ("image/gif", ".gif"), ("image/heic", ".heic"),
    ("video/mp4", ".mp4"), ("video/webm", ".webm"), ("video/quicktime", ".mov"), ("audio/ogg", ".ogg"), ("audio/mpeg", ".mp3"),
    ("audio/mp4", ".m4a"), ("audio/x-m4a", ".m4a"), ("audio/wav", ".wav"), ("application/pdf", ".pdf"), ("application/zip", ".zip"),
    ("application/json", ".json"), ("application/x-tgsticker", ".tgs"), ("text/plain", ".txt"), ("text/csv", ".csv"), ("text/markdown", ".md"),
];
const EXTRA_MIME_BY_EXT: [(&str, &str); 15] = [
    (".jpeg", "image/jpeg"),
    (".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    (".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    (".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    (".xls", "application/vnd.ms-excel"), (".ods", "application/vnd.oasis.opendocument.spreadsheet"),
    (".html", "text/html"), (".htm", "text/html"), (".xml", "application/xml"), (".yaml", "application/yaml"), (".yml", "application/yaml"),
    (".tar", "application/x-tar"), (".gz", "application/gzip"), (".tgz", "application/gzip"), (".jpeg", "image/jpeg"),
];

fn ext_by_mime(mime: &str) -> Option<&'static str> {
    EXT_BY_MIME.iter().find(|(m, _)| *m == mime).map(|(_, e)| *e)
}

/// The desktop's `MIME_BY_EXT`: the reverse of `EXT_BY_MIME` (the last entry wins, as in a JS Map), then the extras.
fn mime_by_ext(ext: &str) -> Option<&'static str> {
    if let Some((_, m)) = EXTRA_MIME_BY_EXT.iter().rev().find(|(e, _)| *e == ext) { return Some(m); }
    EXT_BY_MIME.iter().rev().find(|(_, e)| *e == ext).map(|(m, _)| *m)
}

/// `path.extname`: the last `.suffix` of the basename, not counting a leading dot.
fn extname(name: &str) -> &str {
    let base = name.rsplit('/').next().unwrap_or(name);
    match base.rfind('.') {
        Some(i) if i > 0 && base[..i].chars().any(|c| c != '.') => &base[i..],
        _ => "",
    }
}

/// The desktop's `sanitizeFilename`.
pub fn sanitize_filename(raw: &str) -> Option<String> {
    let name = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let name: String = name.chars().filter(|c| !((*c as u32) < 0x20 || *c as u32 == 0x7f)).collect();
    let name: String = name.chars().map(|c| if "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let mut out = String::new();
    let mut space = false;
    for c in name.trim().chars() {
        if c.is_whitespace() { if !space { out.push('_'); } space = true; } else { out.push(c); space = false; }
    }
    let name = out.trim_start_matches('.').to_string();
    if name.is_empty() { return None; }
    let chars: Vec<char> = name.chars().collect();
    if chars.len() > MAX_NAME_LENGTH {
        let ext = extname(&name).to_string();
        let keep = MAX_NAME_LENGTH.saturating_sub(ext.chars().count()).max(1);
        return Some(chars[..keep].iter().collect::<String>() + &ext);
    }
    Some(name)
}

pub fn sniff_mime(b: &[u8]) -> Option<&'static str> {
    let at = |sig: &[u8], i: usize| b.len() >= i + sig.len() && &b[i..i + sig.len()] == sig;
    if at(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0) { return Some("image/png"); }
    if at(&[0xff, 0xd8, 0xff], 0) { return Some("image/jpeg"); }
    if at(b"GIF87a", 0) || at(b"GIF89a", 0) { return Some("image/gif"); }
    if at(b"RIFF", 0) && at(b"WEBP", 8) { return Some("image/webp"); }
    if at(b"%PDF-", 0) { return Some("application/pdf"); }
    if at(&[0x50, 0x4b, 0x03, 0x04], 0) { return Some("application/zip"); }
    None
}

fn looks_like_text(b: &[u8]) -> bool {
    let head = &b[..b.len().min(SNIFF_BYTES)];
    if head.contains(&0) { return false; }
    let check = if head.len() == SNIFF_BYTES { &head[..SNIFF_BYTES - 4] } else { head };
    std::str::from_utf8(check).is_ok()
}

/// The desktop's `mimeFor`: the type from the bytes first.
pub fn mime_for(b: &[u8], name: &str) -> Option<&'static str> {
    let ext = extname(name).to_ascii_lowercase();
    let sniffed = sniff_mime(b);
    if sniffed == Some("application/zip") {
        return if [".docx", ".xlsx", ".pptx", ".ods"].contains(&ext.as_str()) { mime_by_ext(&ext) } else { sniffed };
    }
    if sniffed.is_some() { return sniffed; }
    let by_ext = mime_by_ext(&ext);
    if looks_like_text(b) {
        return match by_ext {
            Some(m) if m.starts_with("text/") || ["application/json", "application/xml", "application/yaml"].contains(&m) => Some(m),
            _ => Some("text/plain"),
        };
    }
    if let Some(m) = by_ext { if m.starts_with("image/") || m.starts_with("text/") { return None; } }
    by_ext
}

/// The desktop's `inboxBasename`.
pub fn inbox_basename(raw: &str, mime: Option<&str>) -> String {
    let stem = sanitize_filename(raw).unwrap_or_else(|| "file".into());
    let ext = extname(&stem).to_string();
    let want = mime.filter(|m| m.starts_with("image/")).and_then(ext_by_mime);
    if let Some(want) = want {
        let have = mime_by_ext(&ext.to_ascii_lowercase());
        if have == mime { return stem; }
        let base = if !ext.is_empty() && have.is_some_and(|h| h.starts_with("image/")) { stem[..stem.len() - ext.len()].to_string() } else { stem };
        return base + want;
    }
    if !ext.is_empty() { return stem; }
    match mime.and_then(ext_by_mime) { Some(e) => stem + e, None => stem }
}

/// `1.2 MB`, `14 KB`, `512 B`, as in the attachments block.
pub fn format_bytes(n: u64) -> String {
    if n < 1024 { format!("{n} B") } else if n < 1024 * 1024 { format!("{} KB", ((n as f64) / 1024.0).round() as u64) } else { format!("{:.1} MB", n as f64 / (1024.0 * 1024.0)) }
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub path: String,
    pub name: String,
    pub bytes: u64,
    pub mime_type: Option<String>,
    pub kind: String,
}

pub fn inbox_dir(state: &Path) -> PathBuf {
    state.join("inbox").join("desktop")
}

fn stamp() -> (String, String) {
    // Local time, as the desktop's Date getters use.
    let mut t: libc::time_t = 0;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::time(&mut t); libc::localtime_r(&t, &mut tm); }
    (format!("{:04}-{:02}-{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday), format!("{:02}{:02}{:02}", tm.tm_hour, tm.tm_min, tm.tm_sec))
}

fn with_suffix(base: &str, attempt: u32) -> String {
    let ext = extname(base);
    format!("{}-{attempt}{ext}", &base[..base.len() - ext.len()])
}

/// Copy `path` into the inbox. Errors are the desktop's sentences.
pub fn save(state: &Path, path: &Path) -> Result<Saved, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "The file could not be read".to_string())?;
    if !meta.is_file() { return Err("Only files can be attached, not folders or links".into()); }
    let raw_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let named_zip = extname(&raw_name).eq_ignore_ascii_case(".zip");
    if !named_zip && meta.len() > DOCUMENT_MAX_BYTES { return Err(format!("Files can be up to 20 MB; this one is {}", format_bytes(meta.len()))); }
    if named_zip && meta.len() > ZIP_MAX_BYTES { return Err(format!("ZIP files can be up to 500 MiB. This archive is {}", format_bytes(meta.len()))); }
    let mut src = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).map_err(|_| "The file could not be read".to_string())?;
    let mut head = vec![0u8; SNIFF_BYTES];
    let mut got = 0;
    while got < head.len() {
        let n = src.read(&mut head[got..]).map_err(|_| "The file could not be read".to_string())?;
        if n == 0 { break; }
        got += n;
    }
    head.truncate(got);
    let mime = mime_for(&head, &raw_name);
    let kind = if mime.is_some_and(|m| m.starts_with("image/")) { "image" } else { "document" };
    let image_name = { let e = extname(&raw_name).to_ascii_lowercase(); [".jpg", ".jpeg", ".png", ".webp", ".gif"].contains(&e.as_str()) };
    if kind == "document" && image_name { return Err("This file is named like an image, but it is not one".into()); }
    let zip = named_zip && sniff_mime(&head) == Some("application/zip");
    if named_zip && !zip { return Err("Missing ZIP signature. Check the archive before attaching it.".into()); }
    let cap = if kind == "image" { IMAGE_MAX_BYTES } else if zip { ZIP_MAX_BYTES } else { DOCUMENT_MAX_BYTES };
    if meta.len() > cap {
        return Err(if kind == "image" { format!("Images can be up to 10 MB; this one is {}", format_bytes(meta.len())) } else { format!("Files can be up to 20 MB; this one is {}", format_bytes(meta.len())) });
    }
    let (day, time) = stamp();
    let dir = inbox_dir(state).join(day);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = format!("{time}-{}", inbox_basename(&raw_name, mime));
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let name = if attempt == 1 { base.clone() } else { with_suffix(&base, attempt) };
        let dest = dir.join(&name);
        let mut out = match OpenOptions::new().write(true).create_new(true).mode(0o600).open(&dest) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        };
        let copied = (|| -> std::io::Result<u64> {
            out.write_all(&head)?;
            let mut total = head.len() as u64 + std::io::copy(&mut src, &mut out)?;
            out.flush()?;
            if total != meta.len() { total = u64::MAX; }
            Ok(total)
        })();
        match copied {
            Ok(n) if n == meta.len() => {
                return Ok(Saved { path: dest.to_string_lossy().into_owned(), name, bytes: n, mime_type: mime.map(str::to_string), kind: kind.into() });
            }
            _ => { let _ = fs::remove_file(&dest); return Err("Could not copy the file. Check disk space and that it has not changed.".into()); }
        }
    }
    Err(format!("No free name for {base}"))
}

/// Bytes the window holds (a pasted or dropped image): written to a private
/// temporary file under the given name, then saved like a picked file.
pub fn save_bytes(state: &Path, name: &str, bytes: &[u8]) -> Result<Saved, String> {
    if bytes.len() as u64 > DOCUMENT_MAX_BYTES { return Err(format!("Files can be up to 20 MB; this one is {}", format_bytes(bytes.len() as u64))); }
    let clean = sanitize_filename(name).unwrap_or_else(|| "pasted".into());
    let dir = std::env::temp_dir().join(format!("fw-paste-{}-{}", std::process::id(), {
        let mut b = [0u8; 8]; getrandom::getrandom(&mut b).expect("random"); b.iter().map(|x| format!("{x:02x}")).collect::<String>() }));
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(&clean);
    let result = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)
        .and_then(|mut f| f.write_all(bytes)).map_err(|e| e.to_string()).and_then(|_| save(state, &tmp));
    let _ = fs::remove_dir_all(&dir);
    result
}

/// A chip removed before its message went: delete its copy, only inside the inbox.
pub fn discard(state: &Path, path: &Path) -> bool {
    let (Ok(root), Ok(real)) = (fs::canonicalize(inbox_dir(state)), fs::canonicalize(path)) else { return false };
    real.starts_with(&root) && real != root && fs::symlink_metadata(&real).map(|m| m.is_file()).unwrap_or(false) && fs::remove_file(&real).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected values from desktop/main/attachments.ts on the same inputs.
    #[test]
    fn names_and_types_match_the_desktop() {
        assert_eq!(sanitize_filename("../../etc/pass wd.txt").as_deref(), Some("pass_wd.txt"));
        assert_eq!(sanitize_filename("C:\\Users\\me\\a<b>.lua").as_deref(), Some("a_b_.lua"));
        assert_eq!(sanitize_filename("...hidden").as_deref(), Some("hidden"));
        assert_eq!(sanitize_filename("  \u{1}  "), None);
        let long = format!("{}.zip", "a".repeat(150));
        assert_eq!(sanitize_filename(&long).unwrap(), format!("{}.zip", "a".repeat(96)));
        assert_eq!(mime_for(b"\x89PNG\r\n\x1a\nxxxx", "photo.jpg"), Some("image/png"));
        assert_eq!(inbox_basename("photo.jpg", Some("image/png")), "photo.png");
        assert_eq!(inbox_basename("shot", Some("image/jpeg")), "shot.jpg");
        assert_eq!(mime_for(b"PK\x03\x04rest", "mod_0.1.0.zip"), Some("application/zip"));
        assert_eq!(mime_for(b"PK\x03\x04rest", "doc.docx"), Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
        assert_eq!(mime_for(b"local a = 1\n", "control.lua"), Some("text/plain"));
        assert_eq!(mime_for(b"{\"a\":1}", "info.json"), Some("application/json"));
        assert_eq!(mime_for(b"# hi", "README.md"), Some("text/markdown"));
        assert_eq!(mime_for(b"\x00\x01\x02", "x.png"), None);
        assert_eq!(mime_for(b"\x00\x01\x02", "x.bin"), None);
        assert_eq!(mime_by_ext(".m4a"), Some("audio/x-m4a"));
        assert_eq!(inbox_basename("notes", Some("text/plain")), "notes.txt");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(14 * 1024 + 300), "14 KB");
        assert_eq!(format_bytes(1_258_291), "1.2 MB");
    }

    #[test]
    fn files_are_copied_under_a_dated_unique_name_and_discarded_only_in_the_inbox() {
        let root = std::env::temp_dir().join(format!("fw-att-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let src = root.join("handoff notes.md");
        fs::write(&src, "# Handoff\nnext: CS2\n").unwrap();
        let state = root.join("state");
        let a = save(&state, &src).unwrap();
        let b = save(&state, &src).unwrap();
        assert!(a.name.ends_with("-handoff_notes.md"), "{}", a.name);
        assert_ne!(a.path, b.path);
        assert!(b.name.ends_with("-handoff_notes-2.md") || b.name != a.name);
        assert_eq!((a.bytes, a.mime_type.as_deref(), a.kind.as_str()), (20, Some("text/markdown"), "document"));
        assert_eq!(fs::read_to_string(&a.path).unwrap(), "# Handoff\nnext: CS2\n");
        assert!(Path::new(&a.path).parent().unwrap().parent().unwrap().ends_with("inbox/desktop"));
        let fake_zip = root.join("bad.zip");
        fs::write(&fake_zip, "not a zip").unwrap();
        assert_eq!(save(&state, &fake_zip).unwrap_err(), "Missing ZIP signature. Check the archive before attaching it.");
        let fake_png = root.join("x.png");
        fs::write(&fake_png, [0u8, 1, 2]).unwrap();
        assert_eq!(save(&state, &fake_png).unwrap_err(), "This file is named like an image, but it is not one");
        assert!(save(&state, &root).is_err());
        let png = save_bytes(&state, "Screenshot from 2026-12-21.png", b"\x89PNG\r\n\x1a\n0000").unwrap();
        assert!(png.name.ends_with("-Screenshot_from_2026-12-21.png") && png.kind == "image", "{}", png.name);
        assert!(!discard(&state, &src), "outside the inbox");
        assert!(discard(&state, Path::new(&a.path)));
        assert!(!Path::new(&a.path).exists());
    }
}
