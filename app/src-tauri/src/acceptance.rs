//! The per-project native acceptance list: checks only a person can sign off
//! in game (cs2 default-off smoke, LTN dedicated up/down, …). Kept by this app
//! under `<data>/forgeworks-next/acceptance/<project id>.json`; the agent's
//! host tests never tick these.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_ITEMS: usize = 200;
const MAX_TEXT: usize = 500;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub text: String,
    /// "pending", "pass", "fail" or "skip".
    pub status: String,
    #[serde(default)]
    pub note: String,
    /// The mod version the status was set against, when known.
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub updated_at: u64,
}

fn file(state: &Path, project: &str) -> Result<PathBuf, String> {
    if project.is_empty() || project.len() > 64 || !project.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Bad project id.".into());
    }
    Ok(state.join("forgeworks-next").join("acceptance").join(format!("{project}.json")))
}

pub fn read(state: &Path, project: &str) -> Result<Vec<Item>, String> {
    let path = file(state, project)?;
    match fs::read_to_string(&path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_default()),
        Err(_) => Ok(vec![]),
    }
}

pub fn write(state: &Path, project: &str, items: Vec<Item>) -> Result<Vec<Item>, String> {
    let path = file(state, project)?;
    if items.len() > MAX_ITEMS { return Err(format!("Up to {MAX_ITEMS} checks per project.")); }
    let mut clean = vec![];
    for mut it in items {
        it.text = it.text.trim().chars().take(MAX_TEXT).collect();
        it.note = it.note.trim().chars().take(MAX_TEXT).collect();
        it.version = it.version.trim().chars().take(32).collect();
        if it.text.is_empty() { continue; }
        if !["pending", "pass", "fail", "skip"].contains(&it.status.as_str()) { it.status = "pending".into(); }
        if it.id.is_empty() || it.id.len() > 64 { return Err("Bad check id.".into()); }
        clean.push(it);
    }
    let dir = path.parent().ok_or("Bad path.")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".{project}.json.tmp"));
    fs::write(&tmp, serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_cleanup() {
        let state = std::env::temp_dir().join(format!("fw-acc-{}", std::process::id()));
        let items = vec![
            Item { id: "a".into(), text: "  cs2 default-off smoke ".into(), status: "pass".into(), note: "".into(), version: "0.15.0".into(), updated_at: 1 },
            Item { id: "b".into(), text: "".into(), status: "pending".into(), note: "".into(), version: "".into(), updated_at: 0 },
            Item { id: "c".into(), text: "LTN up/down".into(), status: "weird".into(), note: "".into(), version: "".into(), updated_at: 0 },
        ];
        let saved = write(&state, "pabc", items).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved[0].text, "cs2 default-off smoke");
        assert_eq!(saved[1].status, "pending");
        assert_eq!(read(&state, "pabc").unwrap(), saved);
        assert!(read(&state, "../x").is_err());
        assert_eq!(read(&state, "pnone").unwrap(), vec![]);
    }
}
