//! `@file` mentions, as Forgeworks AI reads them (desktop
//! `main/file-mentions.ts`, `file-mention-index.ts`): the chat folder's files
//! for the composer's list, and on send each `@path` that is a real file
//! inside the folder read within the desktop's limits. The window builds the
//! `<mentioned-files>` block from what this returns (`src/mentions.ts`).

use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const FILE_BYTES: usize = 32 * 1024;
const TOTAL_BYTES: usize = 96 * 1024;
const MAX_FILES: usize = 8;
const SNIFF: usize = 8 * 1024;
const LIST_CAP: usize = 20_000;
const SKIPPED_DIRS: &[&str] = &["node_modules", ".git", "dist", "build", "target", ".next", ".cache", "__pycache__", ".venv", "venv", ".idea", ".vscode", "coverage", "out"];

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mentioned {
    pub path: String,
    pub bytes: u64,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated_to: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
}

/// The distinct `@words` of `text`, in order: an `@` at the start or after
/// whitespace or an opening bracket or quote, so `me@site.com` is never one.
pub fn tokens(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut seen = Vec::<String>::new();
    for (i, c) in chars.iter().enumerate() {
        if *c != '@' { continue; }
        let ok = i == 0 || chars[i - 1].is_whitespace() || "([{\"'`".contains(chars[i - 1]);
        if !ok { continue; }
        let word: String = chars[i + 1..].iter().take_while(|c| !c.is_whitespace() && **c != '@').collect();
        if !word.is_empty() && !seen.contains(&word) { seen.push(word); }
    }
    seen
}

fn strip_trailing(word: &str) -> &str {
    word.trim_end_matches(|c: char| ".,;:!?)]}\"'`".contains(c))
}

/// The real path of `token` when it is a file inside `root` (a real path).
fn resolve(root: &Path, token: &str) -> Option<PathBuf> {
    let p = Path::new(token);
    if p.is_absolute() || token.is_empty() { return None; }
    let candidate = root.join(p);
    let normal: PathBuf = candidate.components().fold(PathBuf::new(), |mut acc, c| { match c { Component::ParentDir => { acc.pop(); } other => acc.push(other) } acc });
    if !normal.starts_with(root) || normal == root { return None; }
    let real = fs::canonicalize(&normal).ok()?;
    (real.starts_with(root) && real != root && real.is_file()).then_some(real)
}

/// The agent's own key and trust files are named but never inlined.
fn protected(state: &Path, home: &Path, real: &Path) -> bool {
    let files = ["config.json", ".env", "secrets-store.json", "secret-sources.json", "approval-rules.json", "hooks.json", "guard.md",
        "plugins/plugins.json", "plugins/marketplaces.json", "pr-autofix/state.json", "serve-api.key", "model-share.key",
        "atomic-mail/session.json", "http-devices.json", "http-tokens.json", "launch-client.key", "models/llama-server.key",
        "models/core/chat.json", "models/core/embedding.json"];
    let canon = |p: PathBuf| fs::canonicalize(&p).unwrap_or(p);
    files.iter().any(|f| canon(state.join(f)) == real)
        || [home.join(".curlrc"), home.join(".wgetrc")].into_iter().any(|p| canon(p) == real)
        || ["auth", "mcp-oauth", "whatsapp-auth"].iter().any(|d| real.starts_with(canon(state.join(d))))
}

/// The files `text` mentions, read within the desktop's limits (8 files, 32 KiB each, 96 KiB in all).
pub fn read(folder: &Path, text: &str, state: &Path, home: &Path) -> Vec<Mentioned> {
    let Ok(root) = fs::canonicalize(folder) else { return vec![] };
    let mut out = vec![];
    let mut done = HashSet::new();
    let mut budget = TOTAL_BYTES;
    for raw in tokens(text) {
        if out.len() >= MAX_FILES { break; }
        let token = if resolve(&root, &raw).is_some() { raw.as_str() } else { strip_trailing(&raw) };
        let Some(real) = resolve(&root, token) else { continue };
        if !done.insert(real.clone()) { continue; }
        if protected(state, home, &real) {
            out.push(Mentioned { path: token.into(), bytes: 0, content: String::new(), truncated_to: None, skipped: Some("the agent's own settings file is never inlined".into()) });
            continue;
        }
        let Ok(meta) = fs::metadata(&real) else { continue };
        let bytes = meta.len();
        let cap = FILE_BYTES.min(budget);
        if cap == 0 {
            out.push(Mentioned { path: token.into(), bytes, content: String::new(), truncated_to: None, skipped: Some("the message's file budget is used up".into()) });
            continue;
        }
        let mut head = Vec::new();
        let Ok(f) = fs::File::open(&real) else { continue };
        if f.take((bytes as usize).min(cap) as u64).read_to_end(&mut head).is_err() { continue; }
        if head[..head.len().min(SNIFF)].contains(&0) {
            out.push(Mentioned { path: token.into(), bytes, content: String::new(), truncated_to: None, skipped: Some("binary file".into()) });
            continue;
        }
        let content = String::from_utf8_lossy(&head).into_owned();
        budget = budget.saturating_sub(content.len());
        let truncated_to = ((head.len() as u64) < bytes).then_some(head.len());
        out.push(Mentioned { path: token.into(), bytes, content, truncated_to, skipped: None });
    }
    out
}

/// The folder's files as relative paths (breadth first, skipping dependency and build folders).
pub fn list(folder: &Path) -> Vec<String> {
    let Ok(root) = fs::canonicalize(folder) else { return vec![] };
    let mut out = vec![];
    let mut queue = VecDeque::from([root.clone()]);
    let started = std::time::Instant::now();
    while let Some(dir) = queue.pop_front() {
        if out.len() >= LIST_CAP || started.elapsed().as_millis() > 400 { break; }
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut rows: Vec<_> = entries.flatten().collect();
        rows.sort_by_key(|e| e.file_name());
        for e in rows {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                if !SKIPPED_DIRS.contains(&name.as_str()) && !name.starts_with('.') { queue.push_back(e.path()); }
            } else if t.is_file() {
                if let Ok(rel) = e.path().strip_prefix(&root) { out.push(rel.to_string_lossy().into_owned()); }
                if out.len() >= LIST_CAP { break; }
            }
        }
    }
    out
}

/// Fuzzy rank (letters in order; tighter and later-in-path matches first); an empty query gives the shallowest paths.
pub fn rank(query: &str, files: &[String], limit: usize) -> Vec<String> {
    let q: Vec<char> = query.trim().to_lowercase().chars().collect();
    if q.is_empty() {
        let mut f = files.to_vec();
        f.sort_by(|a, b| a.matches('/').count().cmp(&b.matches('/').count()).then(a.len().cmp(&b.len())).then(a.cmp(b)));
        f.truncate(limit);
        return f;
    }
    let mut scored: Vec<(i64, &String)> = files.iter().filter_map(|f| {
        let lower: Vec<char> = f.to_lowercase().chars().collect();
        let base_at = f.rfind('/').map(|i| f[..=i].chars().count()).unwrap_or(0);
        let (mut qi, mut score, mut last) = (0usize, 0i64, None::<usize>);
        for (i, c) in lower.iter().enumerate() {
            if qi < q.len() && *c == q[qi] {
                score += 10 + if last == Some(i.wrapping_sub(1)) { 15 } else { 0 } + if i >= base_at { 5 } else { 0 };
                last = Some(i);
                qi += 1;
            }
        }
        (qi == q.len()).then_some((score - lower.len() as i64 / 4, f))
    }).collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(b.1)));
    scored.into_iter().take(limit).map(|(_, f)| f.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_follow_the_desktop_rule() {
        assert_eq!(tokens("look at @scripts/a.lua, and me@site.com (@info.json) @scripts/a.lua @info.json)"), vec!["scripts/a.lua,", "info.json)", "scripts/a.lua"]);
        assert_eq!(strip_trailing("info.json)"), "info.json");
    }

    #[test]
    fn mentions_read_files_inside_the_folder_only() {
        let root = std::env::temp_dir().join(format!("fw-men-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let folder = root.join("kit");
        fs::create_dir_all(folder.join("scripts")).unwrap();
        fs::create_dir_all(folder.join("node_modules/x")).unwrap();
        fs::write(folder.join("scripts/a.lua"), "local a = 1\n").unwrap();
        fs::write(folder.join("big.txt"), "x".repeat(40_000)).unwrap();
        fs::write(folder.join("bin.dat"), [0u8, 1, 2]).unwrap();
        fs::write(folder.join("node_modules/x/i.js"), "").unwrap();
        fs::write(root.join("outside.txt"), "secret").unwrap();
        let state = root.join("state");
        let got = read(&folder, "see @scripts/a.lua, @big.txt @bin.dat @../outside.txt @missing.md", &state, &root);
        assert_eq!(got.len(), 3);
        assert_eq!((got[0].path.as_str(), got[0].content.as_str(), got[0].truncated_to), ("scripts/a.lua", "local a = 1\n", None));
        assert_eq!((got[1].bytes, got[1].truncated_to), (40_000, Some(32 * 1024)));
        assert_eq!(got[2].skipped.as_deref(), Some("binary file"));
        let files = list(&folder);
        assert!(files.contains(&"scripts/a.lua".to_string()) && !files.iter().any(|f| f.contains("node_modules")));
        assert_eq!(rank("", &files, 2), vec!["big.txt".to_string(), "bin.dat".to_string()]);
        assert_eq!(rank("alua", &files, 5), vec!["scripts/a.lua".to_string()]);
    }
}
