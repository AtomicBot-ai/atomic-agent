//! Settings › Plugins: the agent's own `plugin` command, as the desktop runs it.
//! The agent stays the only writer of `<state>/plugins/plugins.json`.
//!
//! The window may only run the argument lists `allowed` accepts. Installs take a
//! folder the person picked in this run, a `.zip` the person picked (unpacked
//! here first, safely), the bundled Forgeworks Factorio plugin, or
//! `name@marketplace`. Nothing here runs a shell.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

/// `PLUGIN_NAME_RE` in the agent: kebab-case, at most 64.
pub fn name_ok(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphanumeric() && b[b.len() - 1].is_ascii_alphanumeric()
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Part ids: `skill|mcp|hook|command|agent|monitor:<name>`.
pub fn part_ok(s: &str) -> bool {
    let Some((kind, rest)) = s.split_once(':') else { return false };
    ["skill", "mcp", "hook", "command", "agent", "monitor"].contains(&kind) && !rest.is_empty() && rest.len() <= 200
        && !rest.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// A marketplace source: `owner/repo`, an https git or marketplace.json URL.
pub fn market_source_ok(s: &str) -> bool {
    if s.len() > 300 || s.chars().any(|c| c.is_whitespace() || c.is_control()) || s.starts_with('-') { return false; }
    if s.starts_with("https://") { return true; }
    let parts: Vec<&str> = s.split('/').collect();
    parts.len() == 2 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))
}

fn ref_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
}

/// `name` or `name@marketplace`.
pub fn install_name_ok(s: &str) -> bool {
    match s.split_once('@') { Some((n, m)) => name_ok(n) && name_ok(m), None => name_ok(s) }
}

/// The argument lists (after `plugin`) the window may run, other than installs from a path.
pub fn allowed(args: &[&str]) -> bool {
    match args {
        ["list", "--json"] => true,
        ["show", n, "--json"] | ["update", n] => name_ok(n),
        ["enable" | "disable", n] => name_ok(n),
        ["enable" | "disable", n, "--part", p] => name_ok(n) && part_ok(p),
        ["allow-code" | "deny-code" | "remove", n] => name_ok(n),
        ["marketplace", "list"] | ["marketplace", "update"] => true,
        ["marketplace", "show" | "update" | "remove", n] => name_ok(n),
        ["marketplace", "add", src] => market_source_ok(src),
        ["marketplace", "add", src, "--ref", r] => market_source_ok(src) && ref_ok(r),
        ["install", n, flags @ ..] => install_name_ok(n) && install_flags_ok(flags),
        _ => false,
    }
}

pub fn install_flags_ok(flags: &[&str]) -> bool {
    flags.len() <= 4 && flags.iter().all(|f| ["--yes", "--acknowledge-risk", "--accept-code", "--force"].contains(f))
}

/// The bundled Forgeworks Factorio plugin, written out for the agent to install from.
const BUNDLED: &[(&str, &[u8])] = &[
    ("plugin.json", include_bytes!("../../plugins/forgeworks-factorio/plugin.json")),
    ("mcp.json", include_bytes!("../../plugins/forgeworks-factorio/mcp.json")),
    ("README.md", include_bytes!("../../plugins/forgeworks-factorio/README.md")),
    ("assets/logo.png", include_bytes!("../../plugins/forgeworks-factorio/assets/logo.png")),
    ("skills/factorio-2-1-modding/SKILL.md", include_bytes!("../../plugins/forgeworks-factorio/skills/factorio-2-1-modding/SKILL.md")),
    ("skills/forgeworks-continuation/SKILL.md", include_bytes!("../../plugins/forgeworks-factorio/skills/forgeworks-continuation/SKILL.md")),
    ("skills/factorio-release/SKILL.md", include_bytes!("../../plugins/forgeworks-factorio/skills/factorio-release/SKILL.md")),
    ("skills/factorio-graphics/SKILL.md", include_bytes!("../../plugins/forgeworks-factorio/skills/factorio-graphics/SKILL.md")),
    ("skills/factorio-graphics/references/render-pipeline.md", include_bytes!("../../plugins/forgeworks-factorio/skills/factorio-graphics/references/render-pipeline.md")),
    ("skills/factorio-graphics/scripts/factorio-post.sh", include_bytes!("../../plugins/forgeworks-factorio/skills/factorio-graphics/scripts/factorio-post.sh")),
    ("commands/cont.md", include_bytes!("../../plugins/forgeworks-factorio/commands/cont.md")),
    ("commands/review.md", include_bytes!("../../plugins/forgeworks-factorio/commands/review.md")),
    ("commands/release.md", include_bytes!("../../plugins/forgeworks-factorio/commands/release.md")),
    ("commands/sprite.md", include_bytes!("../../plugins/forgeworks-factorio/commands/sprite.md")),
    ("commands/icon.md", include_bytes!("../../plugins/forgeworks-factorio/commands/icon.md")),
    ("commands/changelog.md", include_bytes!("../../plugins/forgeworks-factorio/commands/changelog.md")),
    ("commands/fix-test.md", include_bytes!("../../plugins/forgeworks-factorio/commands/fix-test.md")),
];

fn work_dir(state: &Path, what: &str) -> Result<PathBuf, String> {
    let mut b = [0u8; 6];
    getrandom::getrandom(&mut b).map_err(|e| e.to_string())?;
    let id: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let d = state.join("forgeworks-next").join("plugin-staging").join(format!("{what}-{id}"));
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// Write the bundled plugin to a fresh folder and return it.
pub fn write_bundled(state: &Path) -> Result<PathBuf, String> {
    let root = work_dir(state, "bundled")?.join("forgeworks-factorio");
    for (rel, bytes) in BUNDLED {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
        fs::write(&p, bytes).map_err(|e| e.to_string())?;
        if rel.ends_with(".sh") {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
    }
    Ok(root)
}

/// The bundled plugin's version (from its manifest).
pub fn bundled_version() -> String {
    serde_json::from_slice::<serde_json::Value>(BUNDLED[0].1).ok()
        .and_then(|v| v.get("version").and_then(|x| x.as_str()).map(str::to_string)).unwrap_or_default()
}

/// Unpack a plugin `.zip` into a fresh folder and return the plugin root inside it
/// (the archive's root, or its single top folder). Refuses links, paths that leave
/// the folder, more than 2000 entries or 200 MiB unpacked.
pub fn unpack_zip(state: &Path, zip_path: &Path) -> Result<PathBuf, String> {
    let file = fs::File::open(zip_path).map_err(|_| "Could not open the ZIP.".to_string())?;
    if file.metadata().map(|m| m.len()).unwrap_or(0) > 200 * 1024 * 1024 { return Err("The ZIP is over 200 MiB.".into()); }
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "Not a readable ZIP archive.".to_string())?;
    if archive.len() > 2000 { return Err("The ZIP has too many files for a plugin.".into()); }
    let dest = work_dir(state, "zip")?;
    let mut left: u64 = 200 * 1024 * 1024;
    for i in 0..archive.len() {
        let mut e = archive.by_index(i).map_err(|_| "Damaged ZIP entry.".to_string())?;
        let name = e.name().map_err(|_| "Unreadable entry name.".to_string())?.into_owned();
        let rel = Path::new(&name);
        if rel.is_absolute() || rel.components().any(|c| !matches!(c, Component::Normal(_))) { return Err(format!("Unsafe path in the ZIP: {name}")); }
        let kind = e.unix_mode().map(|m| m & 0o170000).unwrap_or(0);
        if kind == 0o120000 { return Err(format!("The ZIP holds a link: {name}")); }
        let out = dest.join(rel);
        if name.ends_with('/') { fs::create_dir_all(&out).map_err(|e| e.to_string())?; continue; }
        if e.size() > left { return Err("The ZIP unpacks to more than 200 MiB.".into()); }
        fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(e.size() as usize);
        (&mut e).take(left + 1).read_to_end(&mut buf).map_err(|_| "ZIP integrity check failed.".to_string())?;
        if buf.len() as u64 > left { return Err("The ZIP unpacks to more than 200 MiB.".into()); }
        left -= buf.len() as u64;
        fs::write(&out, buf).map_err(|e| e.to_string())?;
    }
    plugin_root(&dest).ok_or_else(|| "No plugin in the ZIP: it needs plugin.json, .claude-plugin/plugin.json, skills/ or commands/ at its top.".into())
}

fn looks_like_plugin(d: &Path) -> bool {
    ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json", ".cursor-plugin/plugin.json", "SKILL.md", ".mcp.json"].iter().any(|f| d.join(f).is_file())
        || ["skills", "commands", "agents", "hooks"].iter().any(|f| d.join(f).is_dir())
}

/// The folder itself, or its only subfolder, when it looks like a plugin.
pub fn plugin_root(d: &Path) -> Option<PathBuf> {
    if looks_like_plugin(d) { return Some(d.to_path_buf()); }
    let subs: Vec<PathBuf> = fs::read_dir(d).ok()?.flatten().map(|e| e.path()).filter(|p| p.is_dir() && !p.file_name().unwrap().to_string_lossy().starts_with('.')).collect();
    if subs.len() == 1 && looks_like_plugin(&subs[0]) { Some(subs[0].clone()) } else { None }
}

/// `marketplace list` lines: `name  source[#ref][ @ sha]  N plugins  fetched <time>`.
pub fn parse_market_list(text: &str) -> Vec<serde_json::Value> {
    text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("No marketplaces")).filter_map(|l| {
        let cols: Vec<&str> = l.split("  ").map(str::trim).filter(|s| !s.is_empty()).collect();
        if cols.len() < 2 { return None; }
        Some(serde_json::json!({ "name": cols[0], "source": cols[1], "plugins": cols.get(2).copied().unwrap_or(""), "fetched": cols.get(3).map(|s| s.trim_start_matches("fetched ")).unwrap_or("") }))
    }).collect()
}

/// `marketplace show` lines: `[installed ]name[@version]  description[  (cannot install: why)]`.
pub fn parse_market_show(text: &str) -> Vec<serde_json::Value> {
    text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("note:")).filter_map(|l| {
        let installed = l.starts_with("installed ");
        let rest = l.trim_start_matches("installed ").trim_start();
        let (head, desc) = rest.split_once("  ").unwrap_or((rest, ""));
        let (name, version) = head.split_once('@').unwrap_or((head, ""));
        if !name_ok(name) { return None; }
        let (desc, blocked) = match desc.split_once("  (cannot install: ") { Some((d, b)) => (d, b.trim_end_matches(')')), None => (desc, "") };
        Some(serde_json::json!({ "name": name, "version": version, "description": desc.trim(), "installed": installed, "blocked": blocked }))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist() {
        for ok in [vec!["list", "--json"], vec!["enable", "forgeworks-factorio", "--part", "mcp:local-bridge"], vec!["remove", "x1"],
                   vec!["marketplace", "add", "anthropics/claude-plugins"], vec!["marketplace", "add", "https://github.com/a/b.git", "--ref", "v1.2"],
                   vec!["install", "tools@market", "--yes"], vec!["marketplace", "show", "market"]] {
            assert!(allowed(&ok), "{ok:?}");
        }
        for bad in [vec!["install", "/etc"], vec!["remove", "../x"], vec!["enable", "x", "--part", "evil part"], vec!["marketplace", "add", "--upload-pack=x"],
                    vec!["marketplace", "add", "file:///etc"], vec!["install", "x", "--exec"], vec!["foo"], vec!["list"]] {
            assert!(!allowed(&bad), "{bad:?}");
        }
    }

    #[test]
    fn bundled_plugin_writes_and_has_a_version() {
        let state = std::env::temp_dir().join(format!("fw-plug-{}", std::process::id()));
        let root = write_bundled(&state).unwrap();
        assert!(root.join("plugin.json").is_file() && root.join("skills/factorio-graphics/SKILL.md").is_file());
        assert!(!bundled_version().is_empty());
        assert_eq!(plugin_root(root.parent().unwrap()).as_deref(), Some(root.as_path()));
    }

    #[test]
    fn zip_unpacking() {
        use std::io::Write;
        let state = std::env::temp_dir().join(format!("fw-plugz-{}", std::process::id()));
        fs::create_dir_all(&state).unwrap();
        let p = state.join("p.zip");
        let mut w = zip::ZipWriter::new(fs::File::create(&p).unwrap());
        w.start_file("my-plugin/plugin.json", zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(br#"{"name":"my-plugin"}"#).unwrap();
        w.start_file("my-plugin/skills/a/SKILL.md", zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(b"---\nname: a\n---\n").unwrap();
        w.finish().unwrap();
        let root = unpack_zip(&state, &p).unwrap();
        assert!(root.ends_with("my-plugin"));
        let bad = state.join("bad.zip");
        let mut w = zip::ZipWriter::new(fs::File::create(&bad).unwrap());
        w.start_file("../evil.txt", zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(b"x").unwrap();
        w.finish().unwrap();
        assert!(unpack_zip(&state, &bad).unwrap_err().contains("Unsafe"));
    }

    #[test]
    fn market_parsing() {
        let l = parse_market_list("claude-plugins  anthropics/claude-plugins#main @ abcdef123456  12 plugins  fetched 2026-12-21T10:00:00Z\n");
        assert_eq!(l[0]["name"], "claude-plugins");
        let s = parse_market_show("installed tools@1.0.0  Handy tools\n          other  Something else  (cannot install: npm source)\nnote: x\n");
        assert_eq!(s.len(), 2);
        assert_eq!(s[0]["installed"], true);
        assert_eq!(s[1]["blocked"], "npm source");
    }
}
