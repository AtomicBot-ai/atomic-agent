//! Starting and stopping the Forgeworks agent (`atomic-agent serve`).
//!
//! The app uses the same agent and the same data folder as the existing
//! Forgeworks AI desktop, so the two must never run an agent on that folder at
//! the same time:
//! - while the desktop is open (its Electron `SingletonLock` names a live pid)
//!   this app does not start an agent at all;
//! - the agent this app starts is written to `<state>/serve.json`, the record
//!   the desktop reads at launch to end a leftover agent before starting its
//!   own, so opening the desktop later stops this app's agent first.
//!
//! The key reaches the agent on stdin only (`--api-key-stdin`), as the desktop
//! does: never on the command line or in the environment.

use std::fs;
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Where things live on this computer. Built from the environment so tests
/// can point every path at a temporary folder.
#[derive(Clone, Debug)]
pub struct Paths {
    /// The agent's data: chats, projects, config (shared with the desktop).
    pub state_dir: PathBuf,
    /// The desktop's Electron preferences, holding its `SingletonLock`.
    pub desktop_prefs: PathBuf,
    /// This app's own folder: the extracted agent lives here.
    pub app_dir: PathBuf,
    /// The installed Forgeworks AI AppImage the agent is taken from.
    pub appimage: PathBuf,
    /// An explicit agent binary, bypassing extraction (development and tests).
    pub agent_override: Option<PathBuf>,
}

impl Paths {
    pub fn from_env() -> Paths {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
        let abs = |name: &str| {
            std::env::var_os(name)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
        };
        Paths {
            state_dir: abs("ATOMIC_AGENT_STATE_DIR").unwrap_or_else(|| home.join(".local/share/forgeworks-ai")),
            desktop_prefs: home.join(".config/forgeworks-ai"),
            app_dir: home.join(".local/share/forgeworks-app"),
            appimage: abs("FORGEWORKS_APPIMAGE")
                .unwrap_or_else(|| home.join(".local/opt/forgeworks-ai/Forgeworks-AI.AppImage")),
            agent_override: abs("FORGEWORKS_AGENT_BIN"),
        }
    }
}

/// The pid an Electron `SingletonLock` target names (`hostname-pid`).
pub fn lock_pid(target: &str) -> Option<i32> {
    target.rsplit_once('-').and_then(|(_, pid)| pid.parse::<i32>().ok()).filter(|p| *p > 0)
}

fn alive(pid: i32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

fn cmdline(pid: i32) -> Option<String> {
    let raw = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    Some(raw.split(|b| *b == 0).map(|s| String::from_utf8_lossy(s).into_owned()).collect::<Vec<_>>().join(" "))
}

/// The pid of a running Forgeworks AI desktop, if one holds its lock.
pub fn desktop_running(paths: &Paths) -> Option<i32> {
    let target = fs::read_link(paths.desktop_prefs.join("SingletonLock")).ok()?;
    let pid = lock_pid(&target.to_string_lossy())?;
    alive(pid).then_some(pid)
}

/// `serve.json`, as the desktop writes and reads it.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServeRecord {
    pub pid: i32,
    pub port: u16,
    pub started_at: u64,
}

/// Same test as the desktop's `looksLikeServeCommand`: an agent `serve` on that port.
pub fn looks_like_serve(cmd: &str, port: u16) -> bool {
    let words: Vec<&str> = cmd.split_whitespace().collect();
    words.contains(&"serve") && words.windows(2).any(|w| w[0] == "--port" && w[1] == port.to_string())
}

/// End an agent left behind in `serve.json` by a crash of either app.
/// A pid that is gone or now belongs to something else is never signalled.
pub fn reap_orphan(paths: &Paths) -> Option<i32> {
    let file = paths.state_dir.join("serve.json");
    let rec: ServeRecord = serde_json::from_slice(&fs::read(&file).ok()?).ok()?;
    let ours = cmdline(rec.pid).map(|c| looks_like_serve(&c, rec.port)).unwrap_or(false);
    if !ours {
        let _ = fs::remove_file(&file);
        return None;
    }
    unsafe { libc::kill(rec.pid, libc::SIGTERM) };
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(rec.pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    if alive(rec.pid) {
        unsafe { libc::kill(rec.pid, libc::SIGKILL) };
    }
    let _ = fs::remove_file(&file);
    Some(rec.pid)
}

fn stamp_of(appimage: &Path) -> Option<String> {
    let meta = fs::metadata(appimage).ok()?;
    let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(format!("{} {}", meta.len(), mtime))
}

/// The agent binary: an override, or the agent inside the installed AppImage,
/// extracted once into this app's folder and again whenever the AppImage changes.
pub fn agent_binary(paths: &Paths) -> Result<PathBuf, String> {
    if let Some(bin) = &paths.agent_override {
        return if bin.is_file() { Ok(bin.clone()) } else { Err(format!("FORGEWORKS_AGENT_BIN not found: {}", bin.display())) };
    }
    let dest = paths.app_dir.join("agent");
    let bin = dest.join("atomic-agent");
    let stamp_file = paths.app_dir.join("agent.stamp");
    let stamp = stamp_of(&paths.appimage).ok_or_else(|| {
        format!("Forgeworks AI is not installed at {}. Install it first; this app uses its agent.", paths.appimage.display())
    })?;
    if bin.is_file() && fs::read_to_string(&stamp_file).ok().as_deref() == Some(stamp.as_str()) {
        return Ok(bin);
    }
    fs::create_dir_all(&paths.app_dir).map_err(|e| e.to_string())?;
    let work = paths.app_dir.join(format!("extract-{}", std::process::id()));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let status = Command::new(&paths.appimage)
        .args(["--appimage-extract", "resources/agent/*"])
        .current_dir(&work)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("could not run {}: {e}", paths.appimage.display()))?;
    let extracted = work.join("squashfs-root/resources/agent");
    if !status.success() || !extracted.join("atomic-agent").is_file() {
        let _ = fs::remove_dir_all(&work);
        return Err("could not extract the agent from the Forgeworks AI AppImage".into());
    }
    let old = paths.app_dir.join("agent.old");
    let _ = fs::remove_dir_all(&old);
    if dest.exists() {
        fs::rename(&dest, &old).map_err(|e| e.to_string())?;
    }
    fs::rename(&extracted, &dest).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&work);
    let _ = fs::remove_dir_all(&old);
    fs::write(&stamp_file, stamp).map_err(|e| e.to_string())?;
    Ok(bin)
}

fn free_port() -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    Ok(l.local_addr().map_err(|e| e.to_string())?.port())
}

fn new_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("system random source");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A running agent this app started.
pub struct Agent {
    child: Child,
    pub port: u16,
    pub key: String,
    record: PathBuf,
}

impl Agent {
    pub fn base(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Start `serve` on loopback with a fresh key and record it in `serve.json`.
    pub fn start(paths: &Paths, bin: &Path, log: Option<PathBuf>) -> Result<Agent, String> {
        let port = free_port()?;
        let key = new_key();
        fs::create_dir_all(&paths.state_dir).map_err(|e| e.to_string())?;
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
        let (out, err) = match log.and_then(|p| fs::File::create(p).ok()) {
            Some(f) => (Stdio::from(f.try_clone().map_err(|e| e.to_string())?), Stdio::from(f)),
            None => (Stdio::null(), Stdio::null()),
        };
        let mut child = Command::new(bin)
            .args(["serve", "--host", "127.0.0.1", "--port", &port.to_string(), "--api-key-stdin"])
            .current_dir(home)
            .env_remove("ATOMIC_AGENT_API_KEY")
            .env("ATOMIC_AGENT_STATE_DIR", &paths.state_dir)
            .env("FORGEWORKS_MANAGED_RELEASE", "1")
            .stdin(Stdio::piped())
            .stdout(out)
            .stderr(err)
            .spawn()
            .map_err(|e| format!("could not start the agent: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = writeln!(stdin, "{key}");
        }
        let record = paths.state_dir.join("serve.json");
        let started_at = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let rec = ServeRecord { pid: child.id() as i32, port, started_at };
        fs::write(&record, serde_json::to_vec(&rec).unwrap_or_default()).map_err(|e| e.to_string())?;
        Ok(Agent { child, port, key, record })
    }

    /// Ended on its own (crash, killed by the desktop's reaper)?
    pub fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    /// End the agent: SIGTERM, a short wait, then SIGKILL; drop our record.
    pub fn stop(&mut self) {
        let pid = self.child.id() as i32;
        if !self.exited() {
            unsafe { libc::kill(pid, libc::SIGTERM) };
            let deadline = Instant::now() + Duration::from_secs(5);
            while !self.exited() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(100));
            }
            if !self.exited() {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
        // Only our own record: the desktop may have replaced it meanwhile.
        let mine = fs::read(&self.record)
            .ok()
            .and_then(|b| serde_json::from_slice::<ServeRecord>(&b).ok())
            .map(|r| r.pid == pid)
            .unwrap_or(false);
        if mine {
            let _ = fs::remove_file(&self.record);
        }
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fw-app-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn paths(root: &Path) -> Paths {
        Paths {
            state_dir: root.join("state"),
            desktop_prefs: root.join("prefs"),
            app_dir: root.join("app"),
            appimage: root.join("missing.AppImage"),
            agent_override: None,
        }
    }

    #[test]
    fn singleton_lock_names_a_pid() {
        assert_eq!(lock_pid("jason-12345"), Some(12345));
        assert_eq!(lock_pid("my-host-name-77"), Some(77));
        assert_eq!(lock_pid("nohyphen"), None);
        assert_eq!(lock_pid("host-0"), None);
    }

    #[test]
    fn desktop_lock_counts_only_a_live_pid() {
        let root = temp("lock");
        let p = paths(&root);
        fs::create_dir_all(&p.desktop_prefs).unwrap();
        assert_eq!(desktop_running(&p), None);
        let me = std::process::id() as i32;
        std::os::unix::fs::symlink(format!("host-{me}"), p.desktop_prefs.join("SingletonLock")).unwrap();
        assert_eq!(desktop_running(&p), Some(me));
        fs::remove_file(p.desktop_prefs.join("SingletonLock")).unwrap();
        std::os::unix::fs::symlink("host-999999999", p.desktop_prefs.join("SingletonLock")).unwrap();
        assert_eq!(desktop_running(&p), None);
    }

    #[test]
    fn serve_command_must_match_the_port() {
        assert!(looks_like_serve("/x/atomic-agent serve --host 127.0.0.1 --port 4100 --api-key-stdin", 4100));
        assert!(!looks_like_serve("/x/atomic-agent serve --port 41000", 4100));
        assert!(!looks_like_serve("/usr/bin/sleep 100 --port 4100", 4100));
    }

    #[test]
    fn a_stale_record_is_dropped_without_signalling_anyone() {
        let root = temp("reap");
        let p = paths(&root);
        fs::create_dir_all(&p.state_dir).unwrap();
        // Our own pid is alive but is not an agent serve: it must not be killed.
        let rec = ServeRecord { pid: std::process::id() as i32, port: 4100, started_at: 1 };
        fs::write(p.state_dir.join("serve.json"), serde_json::to_vec(&rec).unwrap()).unwrap();
        assert_eq!(reap_orphan(&p), None);
        assert!(!p.state_dir.join("serve.json").exists());
    }

    #[test]
    fn missing_install_is_explained() {
        let root = temp("missing");
        let err = agent_binary(&paths(&root)).unwrap_err();
        assert!(err.contains("not installed"), "{err}");
    }

    /// Runs only with FORGEWORKS_TEST_APPIMAGE=/path/to/Forgeworks-AI.AppImage.
    #[test]
    fn agent_is_extracted_once_from_the_installed_appimage() {
        let Some(image) = std::env::var_os("FORGEWORKS_TEST_APPIMAGE").map(PathBuf::from) else { return };
        let root = temp("extract");
        let mut p = paths(&root);
        p.appimage = image;
        let bin = agent_binary(&p).unwrap();
        assert!(bin.ends_with("agent/atomic-agent") && bin.is_file());
        assert!(root.join("app/agent/node_modules").is_dir());
        let before = fs::metadata(&bin).unwrap().modified().unwrap();
        assert_eq!(agent_binary(&p).unwrap(), bin);
        assert_eq!(fs::metadata(&bin).unwrap().modified().unwrap(), before, "a matching stamp reuses the extraction");
        assert!(fs::read_dir(root.join("app")).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().starts_with("extract-")));
    }

    /// Runs only with FORGEWORKS_TEST_AGENT=/path/to/atomic-agent.
    #[test]
    fn real_agent_starts_records_itself_and_stops() {
        let Some(bin) = std::env::var_os("FORGEWORKS_TEST_AGENT").map(PathBuf::from) else { return };
        let root = temp("real");
        let p = paths(&root);
        let mut agent = Agent::start(&p, &bin, Some(root.join("serve.log"))).unwrap();
        let rec: ServeRecord = serde_json::from_slice(&fs::read(p.state_dir.join("serve.json")).unwrap()).unwrap();
        assert_eq!(rec.port, agent.port);
        assert!(looks_like_serve(&cmdline(rec.pid).unwrap(), agent.port));
        let pid = rec.pid;
        agent.stop();
        assert!(!p.state_dir.join("serve.json").exists());
        std::thread::sleep(Duration::from_millis(200));
        assert!(cmdline(pid).map(|c| !looks_like_serve(&c, rec.port)).unwrap_or(true));
    }
}
