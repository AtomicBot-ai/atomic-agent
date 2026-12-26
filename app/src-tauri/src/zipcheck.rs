//! Checking a ZIP the agent delivered, and saving a verified copy.
//!
//! Same rules as the desktop's `inspectDelivery` (main/development-turn.ts):
//! the archive must sit inside the turn's working folder, not through a link or
//! a hidden folder; be a regular file up to 500 MiB written during the turn;
//! hold 1 to 10 000 regular entries, unencrypted and unique, expanding to at
//! most 1 GiB; and every entry must decompress to its recorded size and CRC-32.
//! The file's SHA-256 is taken last and the file must not change meanwhile.
//! The agent's wording is never evidence: only these checks are.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_ZIP: u64 = 500 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;
const MAX_EXPANDED: u64 = 1024 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Verified {
    pub name: String,
    pub path: String,
    pub count: usize,
    pub bytes: u64,
    pub sha256: String,
}

/// The archive's real path when it lies inside `root` with no link or hidden part on the way.
fn inside(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let base = fs::canonicalize(root).map_err(|_| "The working folder is not available.".to_string())?;
    let full = if path.is_absolute() { path.to_path_buf() } else { base.join(path) };
    if !full.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.to_ascii_lowercase().ends_with(".zip")) {
        return Err("Not a ZIP file.".into());
    }
    let rel = full.strip_prefix(&base).map_err(|_| "ZIP is outside the working folder.".to_string())?;
    if rel.components().any(|c| !matches!(c, Component::Normal(s) if !s.to_string_lossy().starts_with('.'))) {
        return Err("ZIP is outside the working folder or in a hidden folder.".into());
    }
    match fs::canonicalize(&full) {
        Ok(real) if real == full => Ok(full),
        Ok(_) => Err("ZIP is reached through a link.".into()),
        Err(_) => Err("ZIP not found.".into()),
    }
}

fn mtime_ms(meta: &fs::Metadata) -> u128 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0)
}

/// Check `path` (absolute, or relative to `root`). `started_ms` is when the turn
/// began; 0 checks an older reply's archive without the age rule.
pub fn verify(root: &Path, path: &Path, started_ms: u128) -> Result<Verified, String> {
    let file_path = inside(root, path)?;
    let mut file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&file_path)
        .map_err(|_| "Could not open the ZIP.".to_string())?;
    let before = file.metadata().map_err(|e| e.to_string())?;
    if !before.is_file() || before.len() > MAX_ZIP { return Err("Expected a regular ZIP up to 500 MiB.".into()); }
    if started_ms > 0 && mtime_ms(&before) + 1000 < started_ms { return Err("ZIP predates this run.".into()); }

    let mut archive = zip::ZipArchive::new(&mut file).map_err(|_| "Not a readable ZIP archive.".to_string())?;
    if archive.len() > MAX_ENTRIES { return Err("Too many entries to verify.".into()); }
    let mut seen = HashSet::new();
    let mut left = MAX_EXPANDED;
    let mut count = 0;
    let mut buf = vec![0u8; 64 * 1024];
    let mut headers: Vec<(u64, Vec<u8>)> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| "Unsupported or damaged ZIP entry.".to_string())?;
        let name = entry.name().map_err(|_| "Unreadable entry name.".to_string())?.into_owned();
        headers.push((entry.header_start(), entry.name_raw().to_vec()));
        if name.ends_with('/') { continue; }
        let kind = entry.unix_mode().map(|m| m & 0o170000).unwrap_or(0);
        if entry.encrypted() || !seen.insert(name) || (kind != 0 && kind != 0o100000) || entry.size() > left {
            return Err("Unsupported or oversized ZIP entry.".into());
        }
        let (want_crc, want_size) = (entry.crc32(), entry.size());
        let mut hasher = crc32fast::Hasher::new();
        let mut size = 0u64;
        loop {
            let n = entry.read(&mut buf).map_err(|_| "ZIP integrity check failed.".to_string())?;
            if n == 0 { break; }
            size += n as u64;
            if size > want_size || size > left { return Err("Expanded ZIP limit exceeded.".into()); }
            hasher.update(&buf[..n]);
        }
        if hasher.finalize() != want_crc || size != want_size { return Err("ZIP integrity check failed.".into()); }
        left -= size;
        count += 1;
    }
    drop(archive);
    if count == 0 { return Err("Empty ZIP.".into()); }
    // Each local header must name the same file as the central directory, or other
    // tools could unpack something different from what was checked here.
    for (at, raw) in &headers {
        let mut head = [0u8; 30];
        file.seek(SeekFrom::Start(*at)).map_err(|e| e.to_string())?;
        file.read_exact(&mut head).map_err(|_| "ZIP integrity check failed.".to_string())?;
        let len = u16::from_le_bytes([head[26], head[27]]) as usize;
        let mut local = vec![0u8; len];
        file.read_exact(&mut local).map_err(|_| "ZIP integrity check failed.".to_string())?;
        if head[..4] != [0x50, 0x4b, 0x03, 0x04] || &local != raw { return Err("ZIP integrity check failed.".into()); }
    }

    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut sha = Sha256::new();
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        sha.update(&buf[..n]);
        total += n as u64;
    }
    let after = file.metadata().map_err(|e| e.to_string())?;
    if total != before.len() || after.len() != before.len() || after.ctime() != before.ctime() || after.ctime_nsec() != before.ctime_nsec() {
        return Err("ZIP changed while verifying.".into());
    }
    Ok(Verified {
        name: file_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        path: file_path.to_string_lossy().into_owned(),
        count,
        bytes: before.len(),
        sha256: sha.finalize().iter().map(|b| format!("{b:02x}")).collect(),
    })
}

/// Copy a verified archive to `dest`, which must be a new `.zip`. The copy is
/// hashed as it is written and removed again if it does not match.
pub fn save_copy(v: &Verified, dest: &Path) -> Result<(), String> {
    if !dest.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.to_ascii_lowercase().ends_with(".zip")) {
        return Err("Choose a new ZIP filename.".into());
    }
    let mut input = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&v.path)
        .map_err(|_| "The package is no longer there.".to_string())?;
    let meta = input.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() != v.bytes { return Err("The package has changed.".into()); }
    let mut out = OpenOptions::new().write(true).create_new(true).mode(0o600).open(dest)
        .map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { "A file with that name already exists. Choose a new name.".into() } else { e.to_string() })?;
    let result = (|| {
        let mut sha = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        let mut copied = 0u64;
        loop {
            let n = input.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            copied += n as u64;
            if copied > v.bytes { return Err("The package has changed.".to_string()); }
            sha.update(&buf[..n]);
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        }
        out.sync_all().map_err(|e| e.to_string())?;
        let got: String = sha.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if got != v.sha256 { return Err("Package changed after verification.".into()); }
        Ok(())
    })();
    if result.is_err() { let _ = fs::remove_file(dest); }
    result
}

/// Write a small ZIP for the tests.
#[cfg(test)]
fn write_zip(path: &Path, files: &[(&str, &[u8])]) {
    let f = fs::File::create(path).unwrap();
    let mut z = zip::ZipWriter::new(f);
    for (name, data) in files {
        z.start_file(*name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fw-zip-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn a_good_zip_verifies_and_saves_once() {
        let root = temp("good");
        fs::create_dir_all(root.join("Builds")).unwrap();
        let zip = root.join("Builds/mod_0.1.0.zip");
        write_zip(&zip, &[("mod_0.1.0/info.json", b"{\"name\":\"mod\"}"), ("mod_0.1.0/data.lua", &b"-- x\n".repeat(5000))]);
        let v = verify(&root, Path::new("Builds/mod_0.1.0.zip"), 0).unwrap();
        assert_eq!((v.name.as_str(), v.count), ("mod_0.1.0.zip", 2));
        assert_eq!(v.bytes, fs::metadata(&zip).unwrap().len());
        assert_eq!(v, verify(&root, &zip, 1).unwrap(), "absolute and relative paths agree");
        let dest = root.join("copy.zip");
        save_copy(&v, &dest).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), fs::read(&zip).unwrap());
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&dest).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(save_copy(&v, &dest).unwrap_err().contains("already exists"), "never overwrites");
        assert!(save_copy(&v, &root.join("copy.txt")).is_err());
    }

    #[test]
    fn a_changed_package_is_not_saved() {
        let root = temp("changed");
        let zip = root.join("m.zip");
        write_zip(&zip, &[("a.txt", b"hello")]);
        let mut v = verify(&root, &zip, 0).unwrap();
        v.sha256 = "0".repeat(64);
        assert!(save_copy(&v, &root.join("out.zip")).unwrap_err().contains("changed"));
        assert!(!root.join("out.zip").exists(), "a failed copy is removed");
    }

    #[test]
    fn corrupt_and_misplaced_archives_are_refused() {
        let root = temp("bad");
        let zip = root.join("m.zip");
        write_zip(&zip, &[("a.txt", b"hello hello hello hello hello")]);
        // Flip a byte inside the compressed data: the CRC or inflate check fails.
        let mut bytes = fs::read(&zip).unwrap();
        let at = 30 + "a.txt".len() + 2;
        bytes[at] ^= 0xff;
        fs::write(root.join("bad.zip"), &bytes).unwrap();
        assert!(verify(&root, &root.join("bad.zip"), 0).is_err());
        fs::write(root.join("not.zip"), b"plain text").unwrap();
        assert_eq!(verify(&root, &root.join("not.zip"), 0).unwrap_err(), "Not a readable ZIP archive.");
        let outside = temp("outside").join("o.zip");
        write_zip(&outside, &[("a.txt", b"x")]);
        assert!(verify(&root, &outside, 0).unwrap_err().contains("outside"));
        std::os::unix::fs::symlink(&outside, root.join("link.zip")).unwrap();
        assert!(verify(&root, &root.join("link.zip"), 0).unwrap_err().contains("link"));
        fs::create_dir_all(root.join(".hidden")).unwrap();
        write_zip(&root.join(".hidden/h.zip"), &[("a.txt", b"x")]);
        assert!(verify(&root, &root.join(".hidden/h.zip"), 0).is_err());
        assert_eq!(verify(&root, &root.join("missing.zip"), 0).unwrap_err(), "ZIP not found.");
        assert_eq!(verify(&root, &root.join("a.txt"), 0).unwrap_err(), "Not a ZIP file.");
    }

    #[test]
    fn an_old_zip_does_not_count_for_a_new_run() {
        let root = temp("old");
        let zip = root.join("m.zip");
        write_zip(&zip, &[("a.txt", b"x")]);
        let now = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis();
        assert!(verify(&root, &zip, now).is_ok());
        assert_eq!(verify(&root, &zip, now + 60_000).unwrap_err(), "ZIP predates this run.");
    }

    #[test]
    fn a_local_header_that_names_another_file_is_refused() {
        let root = temp("names");
        let p = root.join("names.zip");
        write_zip(&p, &[("mod/info.json", b"{}"), ("mod/control.lua", b"-- c")]);
        let mut raw = std::fs::read(&p).unwrap();
        // First local header: name starts at byte 30. Change one letter.
        raw[31] = b'X';
        std::fs::write(&p, &raw).unwrap();
        assert_eq!(verify(&root, &p, 0).unwrap_err(), "ZIP integrity check failed.");
    }

    #[test]
    fn a_stored_entry_with_a_wrong_crc_is_refused() {
        let root = temp("crc");
        let zip = root.join("s.zip");
        let f = fs::File::create(&zip).unwrap();
        let mut z = zip::ZipWriter::new(f);
        z.start_file("a.txt", zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)).unwrap();
        z.write_all(b"FORGEWORKS-PAYLOAD").unwrap();
        z.finish().unwrap();
        let mut bytes = fs::read(&zip).unwrap();
        let at = bytes.windows(18).position(|w| w == b"FORGEWORKS-PAYLOAD").unwrap();
        bytes[at] = b'X';
        fs::write(&zip, &bytes).unwrap();
        assert_eq!(verify(&root, &zip, 0).unwrap_err(), "ZIP integrity check failed.");
    }

    #[test]
    fn an_empty_archive_is_refused() {
        let root = temp("empty");
        write_zip(&root.join("e.zip"), &[]);
        assert_eq!(verify(&root, &root.join("e.zip"), 0).unwrap_err(), "Empty ZIP.");
    }
}
