//! Forgeworks AI frontend: Tauri shell over the existing Forgeworks agent.
//!
//! The Rust side owns the agent process and every HTTP call to it, so the
//! agent's key never reaches the web view. The window talks to it through the
//! commands below and receives `agent-status`, `chat` and `approval` events.

mod acceptance;
mod agent;
mod attachments;
mod development;
mod graphics;
mod mentions;
mod plugins;
mod projects;
mod release;
mod sources;
mod zipcheck;

use agent::{Agent, Paths};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Serialize, Debug)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    Starting { step: String },
    Ready { port: u16, llama: Value },
    DesktopOpen { pid: i32 },
    Error { message: String },
}

#[derive(Default)]
struct Inner {
    agent: Option<Agent>,
    status: Option<Status>,
    /// Running turns: their completion id (for the agent's cancel route) and stream task.
    turns: HashMap<String, (Option<String>, tauri::async_runtime::JoinHandle<()>)>,
    events: Option<tauri::async_runtime::JoinHandle<()>>,
    /// When each live turn began (ms since the epoch), for the "made during this run" rule.
    started: HashMap<String, u128>,
    /// Archives that passed the checks, by the token the window holds for Save.
    verified: HashMap<String, zipcheck::Verified>,
    /// Which chat each running turn belongs to, so a reloaded window can follow it again.
    turn_sessions: HashMap<String, String>,
    /// Linked source text as a turn began, checkpointed when it ends if the turn changed it.
    before: HashMap<String, (projects::Project, Vec<(String, String)>)>,
    /// Plugin folders and ZIPs the person picked in this run; installs take only these.
    picked_plugins: Vec<std::path::PathBuf>,
}

#[derive(Clone, Default)]
struct App(Arc<Mutex<Inner>>);

impl App {
    fn conn(&self) -> Result<(String, String), String> {
        let inner = self.0.lock().unwrap();
        match &inner.agent {
            Some(a) => Ok((a.base(), a.key.clone())),
            None => Err("The agent is not running.".into()),
        }
    }
    fn set_status(&self, handle: &AppHandle, status: Status) {
        self.0.lock().unwrap().status = Some(status.clone());
        let _ = handle.emit("agent-status", status);
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().expect("http client")
}

async fn wait_healthy(base: &str, key: &str) -> Result<Value, String> {
    let c = client();
    for _ in 0..240 {
        if let Ok(res) = c.get(format!("{base}/health")).bearer_auth(key).timeout(Duration::from_secs(5)).send().await {
            if res.status().is_success() {
                return res.json::<Value>().await.map_err(|e| e.to_string());
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("The agent did not answer within two minutes.".into())
}

/// Start (or restart) the agent unless the desktop has the data folder open.
async fn boot(handle: AppHandle, app: App) {
    let paths = Paths::from_env();
    if let Some(pid) = agent::desktop_running(&paths) {
        app.set_status(&handle, Status::DesktopOpen { pid });
        return;
    }
    app.set_status(&handle, Status::Starting { step: "Preparing the agent".into() });
    let started = tauri::async_runtime::spawn_blocking({
        let paths = paths.clone();
        move || {
            agent::reap_orphan(&paths);
            let bin = agent::agent_binary(&paths)?;
            let log = paths.app_dir.join("agent.log");
            let _ = std::fs::create_dir_all(&paths.app_dir);
            Agent::start(&paths, &bin, Some(log))
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    let agent = match started {
        Ok(a) => a,
        Err(message) => return app.set_status(&handle, Status::Error { message }),
    };
    let (base, key, port) = (agent.base(), agent.key.clone(), agent.port);
    if let Some(mut old) = app.0.lock().unwrap().agent.replace(agent) {
        old.stop();
    }
    app.set_status(&handle, Status::Starting { step: "Waiting for the agent".into() });
    match wait_healthy(&base, &key).await {
        Ok(health) => {
            let llama = health.get("llama").cloned().unwrap_or(Value::Null);
            app.set_status(&handle, Status::Ready { port, llama });
            watch_events(handle.clone(), app.clone(), base, key);
        }
        Err(message) => app.set_status(&handle, Status::Error { message }),
    }
}

/// One SSE frame: `event:` name (default "message") and its `data:` lines.
#[derive(Default)]
struct Frame {
    event: Option<String>,
    data: String,
}

/// Feed raw bytes; returns complete frames, keeping a partial one buffered.
fn sse_frames(buf: &mut String, chunk: &str) -> Vec<Frame> {
    buf.push_str(&chunk.replace("\r\n", "\n"));
    let mut out = Vec::new();
    while let Some(end) = buf.find("\n\n") {
        let block: String = buf.drain(..end + 2).collect();
        let mut f = Frame::default();
        for line in block.lines() {
            if let Some(v) = line.strip_prefix("event:") {
                f.event = Some(v.trim().to_string());
            } else if let Some(v) = line.strip_prefix("data:") {
                if !f.data.is_empty() {
                    f.data.push('\n');
                }
                f.data.push_str(v.strip_prefix(' ').unwrap_or(v));
            }
        }
        if !f.data.is_empty() {
            out.push(f);
        }
    }
    out
}

/// Approval requests (and their replay on connect), forwarded to the window.
fn watch_events(handle: AppHandle, app: App, base: String, key: String) {
    let task = tauri::async_runtime::spawn(async move {
        let c = client();
        loop {
            if let Ok(res) = c.get(format!("{base}/api/events")).bearer_auth(&key).send().await {
                let mut stream = res.bytes_stream();
                let mut buf = String::new();
                while let Some(Ok(bytes)) = stream.next().await {
                    for f in sse_frames(&mut buf, &String::from_utf8_lossy(&bytes)) {
                        let data: Value = serde_json::from_str(&f.data).unwrap_or(Value::Null);
                        let _ = handle.emit("approval", json!({ "event": f.event.unwrap_or_default(), "data": data }));
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    if let Some(old) = app.0.lock().unwrap().events.replace(task) {
        old.abort();
    }
}

#[tauri::command]
fn agent_status(app: State<App>) -> Option<Status> {
    app.0.lock().unwrap().status.clone()
}

#[tauri::command]
async fn agent_restart(handle: AppHandle, app: State<'_, App>) -> Result<(), String> {
    let app = app.inner().clone();
    boot(handle, app).await;
    Ok(())
}

/// Read-only API calls the window may make.
#[tauri::command]
async fn api_get(path: String, app: State<'_, App>) -> Result<Value, String> {
    if !(path.starts_with("/api/") || path == "/health" || path.starts_with("/health?")) || path.contains("..") {
        return Err("path not allowed".into());
    }
    let (base, key) = app.conn()?;
    let res = client().get(format!("{base}{path}")).bearer_auth(key).timeout(Duration::from_secs(20)).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(body.pointer("/error/message").and_then(Value::as_str).map(str::to_string).unwrap_or(format!("HTTP {status}")));
    }
    Ok(body)
}

/// The writes the window may ask the agent for, beside chat, steer and approvals.
fn call_allowed(method: &str, path: &str) -> bool {
    if path.contains("..") || path.contains('?') { return false; }
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    match (method, parts.as_slice()) {
        ("PATCH", ["api", "config"]) => true,
        ("POST", ["api", "mcp", "servers", _, op]) => matches!(*op, "restart" | "enable" | "disable"),
        ("POST", ["api", "local-model", "recheck"]) | ("POST", ["api", "llm", "active"]) => true,
        ("PATCH", ["api", "sessions", _]) => true,
        ("POST", ["api", "sessions", _, "rewind"]) | ("POST", ["api", "sessions", _, "rewind", "preview"]) => true,
        ("POST", ["api", "sessions", _, op]) => matches!(*op, "archived" | "trashed" | "rollback-last-turn" | "fork" | "switch-version" | "restore-previous-reply" | "compact"),
        ("PATCH" | "DELETE", ["api", "memory", "notes", id]) => id.chars().all(|c| c.is_ascii_digit()) && !id.is_empty(),
        ("PATCH" | "DELETE", ["api", "memory", "profile", key]) => !key.is_empty(),
        ("POST", ["api", "mcp", "servers", _, "auth", "signout"]) => true,
        // The agent accepts only secret-shaped names (*_KEY, *_TOKEN, ...) and never reads one back.
        ("PUT", ["api", "secrets", name]) => name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') && !name.is_empty(),
        ("POST", ["api", "coding-mode"]) => true,
        // A slash command rendered to the message it sends; its shell lines ask through the normal approvals.
        ("POST", ["api", "commands", "render"]) => true,
        _ => false,
    }
}

/// A settings or chat-management call to the agent (see `call_allowed`).
#[tauri::command]
async fn api_call(method: String, path: String, body: Value, app: State<'_, App>) -> Result<Value, String> {
    if !call_allowed(&method, &path) { return Err("call not allowed".into()); }
    let (base, key) = app.conn()?;
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let res = client().request(m, format!("{base}{path}")).bearer_auth(key).json(&body).timeout(Duration::from_secs(60)).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let value: Value = res.json().await.unwrap_or(Value::Null);
    if status.is_success() { Ok(value) } else {
        Err(value.pointer("/error/message").and_then(Value::as_str).map(str::to_string).unwrap_or(format!("HTTP {status}")))
    }
}

/// Record a tool outcome in the project's Guard record (`guard6`), as the desktop does.
#[tauri::command]
fn guard_record(project: String, tool: String, status: String) -> Result<bool, String> {
    Ok(development::guard_record(&state_dir()?, &project, &tool, &status))
}

/// Save this chat's stop memo (`guard2`) after the Guard stopped a turn.
#[tauri::command]
fn guard_memo(project: String, session_id: String, factorio: bool, calls: u64, failures: u64) -> Result<bool, String> {
    Ok(development::guard_save_memo(&state_dir()?, &project, &session_id, factorio, calls, failures))
}

/// The Local Bridge: its user service and whether its MCP port answers.
#[tauri::command]
async fn bridge_status() -> Value {
    let service = tokio::process::Command::new("systemctl").args(["--user", "is-active", "forgeworks-grok-mcp.service"])
        .output().await.ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|s| !s.is_empty());
    let port = tokio::time::timeout(Duration::from_secs(2), tokio::net::TcpStream::connect("127.0.0.1:8001")).await.map(|r| r.is_ok()).unwrap_or(false);
    json!({ "service": service, "port": port, "url": "http://127.0.0.1:8001/mcp" })
}

/// Export a chat as Markdown to a file the person picks (a new file only).
#[tauri::command]
async fn export_chat(session_id: String, handle: AppHandle, app: State<'_, App>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (base, key) = app.conn()?;
    let file: Value = client().get(format!("{base}/api/sessions/{}/export?format=markdown", urlencode(&session_id))).bearer_auth(key)
        .timeout(Duration::from_secs(60)).send().await.map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let content = file.get("content").and_then(Value::as_str).ok_or("The agent sent no export.")?.to_string();
    if file.get("encoding").and_then(Value::as_str) != Some("utf8") { return Err("Unexpected export format.".into()); }
    let name = file.get("filename").and_then(Value::as_str).unwrap_or("chat.md").replace(['/', '\\'], "-");
    let mut dialog = handle.dialog().file().set_title("Export chat").set_file_name(&name).add_filter("Markdown", &["md"]);
    if let Some(dir) = save_dir(&handle) { dialog = dialog.set_directory(dir); }
    let Some(dest) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&dest)
        .map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { "A file with that name already exists. Choose a new name.".to_string() } else { e.to_string() })?;
    f.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AttachResult {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved: Option<attachments::Saved>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn attach_paths(paths: Vec<std::path::PathBuf>) -> Vec<AttachResult> {
    let state = match state_dir() { Ok(s) => s, Err(e) => return vec![AttachResult { name: String::new(), saved: None, error: Some(e) }] };
    paths.into_iter().take(20).map(|p| {
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match attachments::save(&state, &p) {
            Ok(s) => AttachResult { name, saved: Some(s), error: None },
            Err(e) => AttachResult { name, saved: None, error: Some(e) },
        }
    }).collect()
}

/// Pick files to attach; each is copied into the inbox as Forgeworks AI does.
#[tauri::command]
async fn attach_pick(handle: AppHandle) -> Result<Vec<AttachResult>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = handle.dialog().file().set_title("Attach files").blocking_pick_files().unwrap_or_default();
    let paths: Vec<_> = picked.into_iter().filter_map(|p| p.into_path().ok()).collect();
    Ok(tauri::async_runtime::spawn_blocking(move || attach_paths(paths)).await.map_err(|e| e.to_string())?)
}

/// A pasted or dropped image the window holds as bytes.
#[tauri::command]
async fn attach_bytes(name: String, bytes: Vec<u8>) -> Result<AttachResult, String> {
    let state = state_dir()?;
    let shown = name.clone();
    tauri::async_runtime::spawn_blocking(move || match attachments::save_bytes(&state, &name, &bytes) {
        Ok(s) => AttachResult { name: shown, saved: Some(s), error: None },
        Err(e) => AttachResult { name: shown, saved: None, error: Some(e) },
    }).await.map_err(|e| e.to_string())
}

/// The folder `@file` mentions use: the chat's project folder, else the chat's own folder.
async fn chat_folder(app: &App, session_id: Option<&str>, project_id: Option<&str>) -> Option<std::path::PathBuf> {
    let state = state_dir().ok()?;
    let data = projects::read(&state);
    let pid = session_id.and_then(|s| data.chats.get(s).cloned()).or(project_id.map(str::to_string));
    if let Some(p) = pid.and_then(|id| data.projects.into_iter().find(|p| p.id == id)) {
        return Some(std::path::PathBuf::from(p.folder)).filter(|f| f.is_dir());
    }
    let sid = session_id?;
    let (base, key) = app.conn().ok()?;
    let v: Value = client().get(format!("{base}/api/sessions/{}", urlencode(sid))).bearer_auth(key).timeout(Duration::from_secs(10))
        .send().await.ok()?.json().await.ok()?;
    v.get("workingDir").and_then(Value::as_str).map(std::path::PathBuf::from).filter(|f| f.is_dir())
}

/// Folders an image may be shown from: the chat's folder, its bridge workspace's
/// Factorio-Mods (kits, builds, renders) and the app's own attachment inbox.
async fn image_roots(app: &App, session_id: Option<&str>, project_id: Option<&str>) -> Vec<std::path::PathBuf> {
    let mut roots = vec![];
    if let Some(f) = chat_folder(app, session_id, project_id).await {
        if let Some(ws) = projects::workspace_for(&f) { roots.push(ws.join("Factorio-Mods")); }
        roots.insert(0, f);
    }
    roots.push(Paths::from_env().state_dir.join("inbox"));
    roots
}

/// An image as a data URL for the viewer (see graphics::load for the limits).
#[tauri::command]
async fn image_load(path: String, session_id: Option<String>, project_id: Option<String>, app: State<'_, App>) -> Result<graphics::Image, String> {
    let roots = image_roots(app.inner(), session_id.as_deref(), project_id.as_deref()).await;
    tauri::async_runtime::spawn_blocking(move || graphics::load(&path, &roots)).await.map_err(|e| e.to_string())?
}

/// PNGs under the project's graphics folders.
#[tauri::command]
async fn graphics_list(project_id: String) -> Result<Vec<graphics::Listed>, String> {
    let p = find_project(&Paths::from_env().state_dir, &project_id)?;
    tauri::async_runtime::spawn_blocking(move || graphics::list(std::path::Path::new(&p.folder))).await.map_err(|e| e.to_string())
}

/// Files for the composer's `@` list, ranked for `query`.
#[tauri::command]
async fn mention_list(session_id: Option<String>, project_id: Option<String>, query: String, app: State<'_, App>) -> Result<Vec<String>, String> {
    let Some(folder) = chat_folder(app.inner(), session_id.as_deref(), project_id.as_deref()).await else { return Ok(vec![]) };
    tauri::async_runtime::spawn_blocking(move || mentions::rank(&query, &mentions::list(&folder), 30)).await.map_err(|e| e.to_string())
}

/// The files a message's `@paths` name, read for the `<mentioned-files>` block.
#[tauri::command]
async fn mention_read(session_id: Option<String>, project_id: Option<String>, text: String, app: State<'_, App>) -> Result<Vec<mentions::Mentioned>, String> {
    if !text.contains('@') { return Ok(vec![]); }
    let Some(folder) = chat_folder(app.inner(), session_id.as_deref(), project_id.as_deref()).await else { return Ok(vec![]) };
    let state = state_dir()?;
    let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    tauri::async_runtime::spawn_blocking(move || mentions::read(&folder, &text, &state, &home)).await.map_err(|e| e.to_string())
}

/// An attached ZIP in a project chat: unpack it into the project when its sources have "extract" on.
#[tauri::command]
async fn attach_develop(project_id: String, path: String) -> Result<Option<sources::Imported>, String> {
    let state = state_dir()?;
    let p = find_project(&state, &project_id)?;
    let inbox = std::fs::canonicalize(attachments::inbox_dir(&state)).map_err(|e| e.to_string())?;
    let file = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    if !file.starts_with(&inbox) || !path.to_ascii_lowercase().ends_with(".zip") { return Err("Only an attached ZIP can be unpacked.".into()); }
    tauri::async_runtime::spawn_blocking(move || sources::import_attached_zip(&state, &p, &file)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn attach_discard(path: String) -> Result<bool, String> {
    Ok(attachments::discard(&state_dir()?, std::path::Path::new(&path)))
}

/// A project's sources record as stored (linked text empty), for editing.
#[tauri::command]
fn sources_get(project_id: String) -> Result<Value, String> {
    let state = state_dir()?;
    Ok(sources::stored(&state, &find_project(&state, &project_id)?))
}

#[tauri::command]
fn sources_save(project_id: String, data: Value) -> Result<Value, String> {
    let state = state_dir()?;
    sources::save(&state, &find_project(&state, &project_id)?, &data)
}

/// Pick files inside the project folder to link as sources.
#[tauri::command]
async fn sources_link(project_id: String, handle: AppHandle) -> Result<Vec<Value>, String> {
    use tauri_plugin_dialog::DialogExt;
    let state = state_dir()?;
    let p = find_project(&state, &project_id)?;
    let picked = handle.dialog().file().set_title("Link project files").set_directory(&p.folder).blocking_pick_files().unwrap_or_default();
    let paths: Vec<_> = picked.into_iter().filter_map(|x| x.into_path().ok()).collect();
    if paths.is_empty() { return Ok(vec![]); }
    tauri::async_runtime::spawn_blocking(move || sources::link_files(&p, &paths)).await.map_err(|e| e.to_string())?
}

/// Pick files from anywhere and put them where they belong in the project (None when cancelled).
#[tauri::command]
async fn sources_add(project_id: String, handle: AppHandle) -> Result<Option<sources::Added>, String> {
    use tauri_plugin_dialog::DialogExt;
    let state = state_dir()?;
    let p = find_project(&state, &project_id)?;
    let picked = handle.dialog().file().set_title("Add files to project").blocking_pick_files().unwrap_or_default();
    let paths: Vec<_> = picked.into_iter().filter_map(|x| x.into_path().ok()).collect();
    if paths.is_empty() { return Ok(None); }
    tauri::async_runtime::spawn_blocking(move || sources::add_files(&state, &p, &paths)).await.map_err(|e| e.to_string())?.map(Some)
}

/// The source editor: open, read a checkpoint, or save (a checkpoint of the old text first).
#[tauri::command]
fn source_edit(project_id: String, name: String, revision: Option<String>, text: Option<String>, checkpoint: Option<String>) -> Result<sources::EditState, String> {
    let state = state_dir()?;
    let p = find_project(&state, &project_id)?;
    sources::edit_linked(&state, &p, &name, revision.as_deref(), text.as_deref(), checkpoint.as_deref())
}

/// Browser sign-in for a remote MCP server: the agent gives the address, this opens it.
#[tauri::command]
async fn mcp_sign_in(name: String, app: State<'_, App>) -> Result<Value, String> {
    if !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { return Err("Bad server name.".into()); }
    let r = post(app.inner(), &format!("/api/mcp/servers/{name}/auth/start"), json!({})).await?;
    if let Some(url) = r.get("authUrl").and_then(Value::as_str) {
        if !(url.starts_with("https://") || url.starts_with("http://")) { return Err("The sign-in address is not a web address.".into()); }
        std::process::Command::new("xdg-open").arg(url).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).spawn().map_err(|e| format!("Could not open the browser: {e}"))?;
    }
    Ok(r)
}

fn model_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-:/".contains(c)) && !id.contains("..")
}

/// Run `atomic-agent <sub> <args…>` the way Forgeworks AI does (no shell, agent key not passed on).
async fn agent_cli(sub: &str, args: &[String], limit: u64) -> Result<Value, String> {
    let paths = Paths::from_env();
    if agent::desktop_running(&paths).is_some() { return Err("Forgeworks AI is open; quit it first.".into()); }
    let bin = tauri::async_runtime::spawn_blocking({ let p = Paths::from_env(); move || agent::agent_binary(&p) }).await.map_err(|e| e.to_string())??;
    let home = std::env::var_os("HOME").unwrap_or_default();
    let child = tokio::process::Command::new(bin).arg(sub).args(args).current_dir(home)
        .env("ATOMIC_AGENT_STATE_DIR", &paths.state_dir).env("FORGEWORKS_MANAGED_RELEASE", "1").env_remove("ATOMIC_AGENT_API_KEY")
        .stdin(std::process::Stdio::null()).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(limit), child).await.map_err(|_| "The command did not finish in time.".to_string())?.map_err(|e| e.to_string())?;
    let clip = |b: &[u8]| { let t = String::from_utf8_lossy(b); t.chars().take(200_000).collect::<String>() };
    Ok(json!({ "code": out.status.code(), "stdout": clip(&out.stdout), "stderr": clip(&out.stderr) }))
}

/// The agent's `plugin` command, limited to what the Plugins screen does (see plugins::allowed).
#[tauri::command]
async fn plugin_cli(args: Vec<String>) -> Result<Value, String> {
    let view: Vec<&str> = args.iter().map(String::as_str).collect();
    if !plugins::allowed(&view) { return Err("command not allowed".into()); }
    let limit = if matches!(view.first(), Some(&"install") | Some(&"update") | Some(&"marketplace")) { 300 } else { 60 };
    let mut out = agent_cli("plugin", &args, limit).await?;
    if view == ["marketplace", "list"] { out["markets"] = json!(plugins::parse_market_list(out["stdout"].as_str().unwrap_or(""))); }
    if view.len() == 3 && view[0] == "marketplace" && view[1] == "show" { out["plugins"] = json!(plugins::parse_market_show(out["stdout"].as_str().unwrap_or(""))); }
    Ok(out)
}

/// Pick a plugin folder (`folder`) or a plugin `.zip` (`zip`); remembered for plugin_install.
#[tauri::command]
// Async like every other dialog command: a synchronous command runs on the main thread, and a
// blocking dialog there deadlocks on Linux (GTK needs that thread to show the picker), freezing the app.
async fn plugin_pick(kind: String, handle: AppHandle, app: State<'_, App>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let d = handle.dialog().file().set_title(if kind == "zip" { "Plugin archive" } else { "Plugin folder" });
    let picked = if kind == "zip" { d.add_filter("Plugin archive", &["zip"]).blocking_pick_file() } else { d.blocking_pick_folder() };
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let mut inner = app.0.lock().unwrap();
    inner.picked_plugins.retain(|p| p != &path);
    inner.picked_plugins.push(path.clone());
    if inner.picked_plugins.len() > 20 { inner.picked_plugins.remove(0); }
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Install: `bundled` (Forgeworks Factorio), a picked folder or `.zip`, or `name@marketplace`.
#[tauri::command]
async fn plugin_install(source: String, accept_code: bool, acknowledge_risk: bool, force: bool, app: State<'_, App>) -> Result<Value, String> {
    let state = Paths::from_env().state_dir;
    let target: String = if source == "bundled" {
        let s = state.clone();
        tauri::async_runtime::spawn_blocking(move || plugins::write_bundled(&s)).await.map_err(|e| e.to_string())??.to_string_lossy().into_owned()
    } else if let Some(p) = source.strip_prefix("picked:") {
        let path = std::path::PathBuf::from(p);
        if !app.0.lock().unwrap().picked_plugins.contains(&path) { return Err("Pick the plugin again.".into()); }
        if path.is_file() {
            let s = state.clone();
            tauri::async_runtime::spawn_blocking(move || plugins::unpack_zip(&s, &path)).await.map_err(|e| e.to_string())??.to_string_lossy().into_owned()
        } else {
            plugins::plugin_root(&path).ok_or("That folder is not a plugin: it needs plugin.json, .claude-plugin/plugin.json, skills/ or commands/.")?.to_string_lossy().into_owned()
        }
    } else if plugins::install_name_ok(&source) { source.clone() } else { return Err("Unknown plugin source.".into()) };
    let mut args = vec!["install".to_string(), target, "--yes".to_string()];
    if acknowledge_risk { args.push("--acknowledge-risk".into()); }
    if accept_code { args.push("--accept-code".into()); }
    if force { args.push("--force".into()); }
    agent_cli("plugin", &args, 300).await
}

/// Version of the Forgeworks Factorio plugin this app carries.
#[tauri::command]
fn plugin_bundled_version() -> String { plugins::bundled_version() }

/// The agent's own `models` commands for the managed llama.cpp server, as Forgeworks AI runs them.
#[tauri::command]
async fn models_cli(args: Vec<String>) -> Result<Value, String> {
    let ok = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["list"] | ["status"] | ["start"] | ["stop"] | ["downloads"] => true,
        ["use", id] | ["pull", id, "--background"] => model_id_ok(id),
        _ => false,
    };
    if !ok { return Err("command not allowed".into()); }
    let paths = Paths::from_env();
    if agent::desktop_running(&paths).is_some() { return Err("Forgeworks AI is open; quit it first.".into()); }
    let bin = tauri::async_runtime::spawn_blocking({ let p = Paths::from_env(); move || agent::agent_binary(&p) }).await.map_err(|e| e.to_string())??;
    let limit = if args[0] == "start" { 900 } else { 120 };
    let home = std::env::var_os("HOME").unwrap_or_default();
    let child = tokio::process::Command::new(bin).arg("models").args(&args).current_dir(home)
        .env("ATOMIC_AGENT_STATE_DIR", &paths.state_dir).env("FORGEWORKS_MANAGED_RELEASE", "1").env_remove("ATOMIC_AGENT_API_KEY")
        .stdin(std::process::Stdio::null()).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(limit), child).await.map_err(|_| "The command did not finish in time.".to_string())?.map_err(|e| e.to_string())?;
    let clip = |b: &[u8]| { let t = String::from_utf8_lossy(b); t.chars().take(20_000).collect::<String>() };
    Ok(json!({ "code": out.status.code(), "stdout": clip(&out.stdout), "stderr": clip(&out.stderr) }))
}

/// Close the window even though a turn is running (after the person confirmed).
#[tauri::command]
fn quit_now(handle: AppHandle) {
    handle.exit(0);
}

async fn post(app: &App, path: &str, body: Value) -> Result<Value, String> {
    let (base, key) = app.conn()?;
    let res = client().post(format!("{base}{path}")).bearer_auth(key).json(&body).timeout(Duration::from_secs(15)).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let value: Value = res.json().await.unwrap_or(Value::Null);
    if status.is_success() { Ok(value) } else {
        Err(value.pointer("/error/message").and_then(Value::as_str).map(str::to_string).unwrap_or(format!("HTTP {status}")))
    }
}

#[tauri::command]
async fn steer(session_id: String, text: String, app: State<'_, App>) -> Result<Value, String> {
    post(app.inner(), &format!("/api/sessions/{}/steer", urlencode(&session_id)), json!({ "text": text })).await
}

#[tauri::command]
async fn resolve_approval(approval_id: String, decision: String, app: State<'_, App>) -> Result<Value, String> {
    if !["allow-once", "allow-in-chat", "deny"].contains(&decision.as_str()) {
        return Err("unknown decision".into());
    }
    post(app.inner(), "/api/approval/resolve", json!({ "approvalId": approval_id, "decision": decision })).await
}

fn urlencode(s: &str) -> String {
    s.bytes().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect()
}

/// Send one user message and stream the turn back as `chat` events:
/// `{turnId, event, data}` for every agent frame, then `done`, `aborted` or `error`.
/// The data folder, for the project commands. Refused while the desktop has it open.
fn state_dir() -> Result<std::path::PathBuf, String> {
    let paths = Paths::from_env();
    if agent::desktop_running(&paths).is_some() {
        return Err("Forgeworks AI is open; quit it before changing projects here.".into());
    }
    Ok(paths.state_dir)
}

fn find_project(state: &std::path::Path, id: &str) -> Result<projects::Project, String> {
    projects::read(state).projects.into_iter().find(|p| p.id == id).ok_or_else(|| "No such project.".into())
}

#[tauri::command]
fn projects_list() -> Result<projects::Projects, String> {
    Ok(projects::read(&state_dir()?))
}

#[tauri::command]
fn project_save(input: projects::ProjectInput) -> Result<projects::Project, String> {
    let state = state_dir()?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let (data, project) = projects::save(&projects::read(&state), &input, now)?;
    projects::write(&state, &data)?;
    Ok(project)
}

#[tauri::command]
fn project_delete(id: String) -> Result<(), String> {
    let state = state_dir()?;
    projects::write(&state, &projects::delete(&projects::read(&state), &id)?).map(|_| ())
}

#[tauri::command]
fn chat_assign(session_id: String, project_id: Option<String>) -> Result<(), String> {
    let state = state_dir()?;
    projects::write(&state, &projects::assign(&projects::read(&state), &session_id, project_id.as_deref())?).map(|_| ())
}

#[tauri::command]
fn project_sources(id: String) -> Result<projects::Sources, String> {
    let state = state_dir()?;
    Ok(projects::sources(&state, &find_project(&state, &id)?))
}

#[tauri::command]
fn project_source_text(id: String, name: String) -> Result<String, String> {
    let state = state_dir()?;
    projects::source_text(&state, &find_project(&state, &id)?, &name)
}

#[tauri::command]
fn project_objectives(id: String) -> Result<Vec<projects::Objectives>, String> {
    let state = state_dir()?;
    Ok(projects::objectives(&find_project(&state, &id)?))
}

#[tauri::command]
fn folder_exists(path: String) -> bool {
    path.starts_with('/') && std::path::Path::new(&path).is_dir()
}

/// What a turn takes from its chat's project: the agent's `project_instructions`
/// / `project_name` (null clears them for a chat in no project) and the folder.
/// A chat not stored in a project yet joins `new_project` before its first turn.
fn turn_project(session: &str, new_project: Option<&str>) -> Result<(Value, Option<String>), String> {
    let state = state_dir()?;
    let mut data = projects::read(&state);
    if !data.chats.contains_key(session) {
        if let Some(pid) = new_project.filter(|p| !p.is_empty()) {
            data = projects::write(&state, &projects::assign(&data, session, Some(pid))?)?;
        }
    }
    let project = data.chats.get(session).and_then(|pid| data.projects.iter().find(|p| &p.id == pid));
    let fields = match project {
        Some(p) if !p.instructions.trim().is_empty() => json!({ "project_instructions": p.instructions, "project_name": p.name }),
        _ => json!({ "project_instructions": null }),
    };
    let folder = project.map(|p| p.folder.clone()).filter(|f| std::path::Path::new(f).is_dir());
    Ok((fields, folder))
}

#[tauri::command]
async fn chat_send(turn_id: String, session_id: String, text: String, project_id: Option<String>, reasoning: Option<String>, incognito: Option<bool>, handle: AppHandle, app: State<'_, App>) -> Result<(), String> {
    let (base, key) = app.conn()?;
    let (project_fields, folder) = turn_project(&session_id, project_id.as_deref())?;
    let app = app.inner().clone();
    let emit = {
        let handle = handle.clone();
        let turn_id = turn_id.clone();
        move |event: &str, data: Value| { let _ = handle.emit("chat", json!({ "turnId": turn_id, "event": event, "data": data })); }
    };
    let mut body = json!({
        "model": "atomic-agent", "stream": true, "session_id": session_id,
        "messages": [{ "role": "user", "content": text }],
    });
    if let (Some(map), Some(extra)) = (body.as_object_mut(), project_fields.as_object()) {
        map.extend(extra.clone());
        if let Some(dir) = folder { map.insert("working_dir".into(), Value::String(dir)); }
    }
    // A private chat: the agent keeps it out of memory and the list (new chats only).
    if incognito == Some(true) { body["incognito"] = Value::Bool(true); }
    // The composer's level, as the desktop sends it; Auto sends nothing.
    if let Some(level) = reasoning.filter(|l| matches!(l.as_str(), "low" | "medium" | "high")) {
        body["reasoning_effort"] = Value::String(level);
    }
    let task_app = app.clone();
    let task_turn = turn_id.clone();
    let notify_handle = handle.clone();
    let task = tauri::async_runtime::spawn(async move {
        let res = client().post(format!("{base}/v1/chat/completions")).bearer_auth(&key)
            .header("x-atomic-extensions", "1").json(&body).send().await;
        let res = match res {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => { emit("error", json!({ "error": format!("HTTP {}", r.status()), "transport": true })); return; }
            Err(e) => { emit("error", json!({ "error": e.to_string(), "transport": true })); return; }
        };
        if let Some(cid) = res.headers().get("x-atomic-completion-id").and_then(|v| v.to_str().ok()) {
            if let Some(entry) = task_app.0.lock().unwrap().turns.get_mut(&task_turn) { entry.0 = Some(cid.to_string()); }
        }
        let mut stream = res.bytes_stream();
        let mut buf = String::new();
        while let Some(chunk) = stream.next().await {
            let bytes = match chunk { Ok(b) => b, Err(e) => { emit("error", json!({ "error": e.to_string(), "transport": true })); break; } };
            for f in sse_frames(&mut buf, &String::from_utf8_lossy(&bytes)) {
                if f.data == "[DONE]" { continue; }
                let data: Value = serde_json::from_str(&f.data).unwrap_or(Value::Null);
                let name = match f.event.as_deref() {
                    Some(n) if n != "message" => n.to_string(),
                    _ if data.get("object").and_then(Value::as_str) == Some("atomic.steer_applied") => "steer_applied".into(),
                    _ => "delta".into(),
                };
                emit(&name, data);
            }
        }
        { let mut i = task_app.0.lock().unwrap(); i.turns.remove(&task_turn); i.turn_sessions.remove(&task_turn); }
        finish_turn(&task_app, &task_turn);
        emit("done", Value::Null);
        notify_done(&notify_handle);
    });
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut inner = app.0.lock().unwrap();
    inner.started.insert(turn_id.clone(), now);
    if inner.started.len() > 200 { if let Some(k) = inner.started.keys().next().cloned() { inner.started.remove(&k); } }
    inner.turn_sessions.insert(turn_id.clone(), session_id.clone());
    inner.turns.insert(turn_id, (None, task));
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    token: String,
    #[serde(flatten)]
    file: zipcheck::Verified,
}

/// Check a ZIP a reply delivered. The root is the chat's working folder as the
/// agent recorded it; a live turn (`turn_id`) also requires the file to be new.
#[tauri::command]
async fn verify_zip(session_id: String, path: String, turn_id: Option<String>, app: State<'_, App>) -> Result<Delivery, String> {
    let (base, key) = app.conn()?;
    let session: Value = client().get(format!("{base}/api/sessions/{}", urlencode(&session_id))).bearer_auth(key)
        .timeout(Duration::from_secs(20)).send().await.map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let folder = std::path::PathBuf::from(session.get("workingDir").and_then(Value::as_str).ok_or("This chat has no working folder.")?);
    // The bridge's factorio_mod_build saves under <workspace>/Factorio-Mods/Builds, which may sit
    // outside a kit-level project folder: that folder is the root for its builds.
    let root = development::builds_root(&folder).filter(|b| std::path::Path::new(&path).starts_with(b)).unwrap_or(folder);
    let started = turn_id.and_then(|t| app.0.lock().unwrap().started.get(&t).copied()).unwrap_or(0);
    checked(app.inner(), root, path, started).await
}

/// A text record a run wrote (a continuation or build record), for the viewer: Markdown, JSON or text
/// under the chat's folder, or under its workspace's Factorio-Mods.
#[tauri::command]
async fn record_read(session_id: String, path: String, app: State<'_, App>) -> Result<String, String> {
    let folder = chat_folder(app.inner(), Some(&session_id), None).await.ok_or("This chat has no working folder.")?;
    tauri::async_runtime::spawn_blocking(move || development::record_text(&folder, std::path::Path::new(&path)))
        .await.map_err(|e| e.to_string())?
}

async fn checked(app: &App, root: std::path::PathBuf, path: String, started: u128) -> Result<Delivery, String> {
    let file = tauri::async_runtime::spawn_blocking(move || zipcheck::verify(&root, std::path::Path::new(&path), started))
        .await.map_err(|e| e.to_string())??;
    let token = new_id();
    let mut inner = app.0.lock().unwrap();
    if inner.verified.len() >= 100 { inner.verified.clear(); }
    inner.verified.insert(token.clone(), file.clone());
    Ok(Delivery { token, file })
}

/// Where save dialogs open: the desktop's Downloads folder, else ~/Downloads, else home.
fn save_dir(handle: &AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    [handle.path().download_dir().ok(), home.as_ref().map(|h| h.join("Downloads")), home]
        .into_iter().flatten().find(|d| d.is_dir())
}

/// SHA-256 of a file, to make sure a checked ZIP is still the same bytes.
fn file_sha256(path: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|_| "The ZIP is no longer there.".to_string())?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn checked_file(app: &App, token: &str) -> Result<zipcheck::Verified, String> {
    app.0.lock().unwrap().verified.get(token).cloned().ok_or_else(|| "This check has expired. Check the ZIP again.".into())
}

/// Release check of a ZIP that passed the integrity check (named by its token).
#[tauri::command]
async fn release_check(token: String, app: State<'_, App>) -> Result<release::Release, String> {
    let file = checked_file(app.inner(), &token)?;
    tauri::async_runtime::spawn_blocking(move || {
        let r = release::inspect(std::path::Path::new(&file.path))?;
        if file_sha256(&file.path)? != file.sha256 { return Err("The ZIP changed since it was checked. Check it again.".to_string()); }
        Ok(r)
    }).await.map_err(|e| e.to_string())?
}

/// Save a STABLE copy of a checked ZIP without its dev/test files; returns the new file's release check.
/// Null when the dialog was cancelled.
#[tauri::command]
async fn release_stable(token: String, handle: AppHandle, app: State<'_, App>) -> Result<Option<Value>, String> {
    use tauri_plugin_dialog::DialogExt;
    let file = checked_file(app.inner(), &token)?;
    let mut dialog = handle.dialog().file().set_title("Save STABLE copy").set_file_name(&file.name).add_filter("ZIP archive", &["zip"]);
    if let Some(dir) = save_dir(&handle) { dialog = dialog.set_directory(dir); }
    let Some(dest) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        if file_sha256(&file.path)? != file.sha256 { return Err("The ZIP changed since it was checked. Check it again.".to_string()); }
        let removed = release::strip(std::path::Path::new(&file.path), &dest)?;
        let check = release::inspect(&dest)?;
        Ok(Some(json!({ "path": dest.to_string_lossy(), "removed": removed, "release": check })))
    }).await.map_err(|e| e.to_string())?
}

/// The window label for a chat: `chat-` and the id's safe characters.
fn chat_label(id: &str) -> Option<String> {
    let clean: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(80).collect();
    (!clean.is_empty() && clean.len() == id.len()).then(|| format!("chat-{clean}"))
}

/// Open a chat in its own window (or bring its window forward).
#[tauri::command]
fn open_chat_window(session_id: String, title: String, handle: AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let label = chat_label(&session_id).ok_or("Bad chat id.")?;
    if let Some(w) = handle.get_webview_window(&label) { let _ = w.unminimize(); return w.set_focus().map_err(|e| e.to_string()); }
    let title: String = title.chars().filter(|c| !c.is_control()).take(120).collect();
    tauri::WebviewWindowBuilder::new(&handle, &label, tauri::WebviewUrl::App(format!("index.html?chat={session_id}").into()))
        .title(format!("{title} — Forgeworks AI Next")).inner_size(980.0, 820.0).min_inner_size(560.0, 420.0)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .build().map(|_| ()).map_err(|e| e.to_string())
}

/// changelog.txt files of a project's mods (inside its folder, or its kits' modsrc), for the changelog helper.
#[tauri::command]
fn changelog_targets(project_id: String) -> Result<Vec<String>, String> {
    let p = find_project(&Paths::from_env().state_dir, &project_id)?;
    Ok(development::changelog_files(std::path::Path::new(&p.folder)))
}

/// Put a new version block at the top of one of those changelog.txt files.
#[tauri::command]
fn changelog_insert(project_id: String, path: String, entry: String) -> Result<(), String> {
    let p = find_project(&Paths::from_env().state_dir, &project_id)?;
    let allowed = development::changelog_files(std::path::Path::new(&p.folder));
    if !allowed.contains(&path) { return Err("That changelog is not one of this project's mods.".into()); }
    development::changelog_prepend(std::path::Path::new(&path), &entry)
}

/// What changed between two checked ZIPs.
#[tauri::command]
async fn build_compare(older: String, newer: String, app: State<'_, App>) -> Result<release::Diff, String> {
    let (a, b) = (checked_file(app.inner(), &older)?, checked_file(app.inner(), &newer)?);
    tauri::async_runtime::spawn_blocking(move || {
        let d = release::compare(std::path::Path::new(&a.path), std::path::Path::new(&b.path))?;
        if file_sha256(&a.path)? != a.sha256 || file_sha256(&b.path)? != b.sha256 { return Err("A ZIP changed since it was checked. Check it again.".to_string()); }
        Ok(d)
    }).await.map_err(|e| e.to_string())?
}

/// The project's native acceptance list (kept by this app, not the agent).
#[tauri::command]
fn acceptance_get(project_id: String) -> Result<Vec<acceptance::Item>, String> {
    acceptance::read(&Paths::from_env().state_dir, &project_id)
}

#[tauri::command]
fn acceptance_save(project_id: String, items: Vec<acceptance::Item>) -> Result<Vec<acceptance::Item>, String> {
    acceptance::write(&Paths::from_env().state_dir, &project_id, items)
}

/// The newest release of this app on GitHub, if it is newer than this one.
#[tauri::command]
async fn update_check(handle: AppHandle) -> Result<Value, String> {
    let current = handle.package_info().version.to_string();
    let list: Value = client().get("https://api.github.com/repos/szentigrad3/forgeworks-ai/releases?per_page=30")
        .header("User-Agent", "forgeworks-ai-next").header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(15)).send().await.map_err(|e| format!("Could not reach GitHub: {e}"))?
        .error_for_status().map_err(|e| format!("GitHub said: {e}"))?.json().await.map_err(|e| e.to_string())?;
    let newest = list.as_array().into_iter().flatten()
        .filter(|r| r["draft"] != json!(true))
        .filter_map(|r| {
            let tag = r["tag_name"].as_str()?;
            let v = tag.strip_prefix("next-v").or_else(|| tag.strip_prefix("forgeworks-next-v"))?;
            Some((v.to_string(), r.clone()))
        })
        .max_by(|a, b| version_key(&a.0).cmp(&version_key(&b.0)));
    Ok(match newest {
        Some((v, r)) if version_key(&v) > version_key(&current) => json!({ "current": current, "latest": v, "url": r["html_url"], "notes": r["body"].as_str().unwrap_or("").chars().take(4000).collect::<String>() }),
        _ => json!({ "current": current, "latest": null }),
    })
}

fn xdg_open(target: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open").arg(target).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null()).spawn().map(|_| ()).map_err(|e| format!("Could not open it: {e}"))
}

/// Only the repository's GitHub pages; anything else is refused.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/szentigrad3/forgeworks-ai/") || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Only this app's GitHub pages open from here.".into());
    }
    xdg_open(&url)
}

/// Open the folder holding a build, when it sits in the project's bridge Builds folder.
#[tauri::command]
fn reveal_build(project_id: String, path: String) -> Result<(), String> {
    let state = Paths::from_env().state_dir;
    let p = find_project(&state, &project_id)?;
    let root = development::builds_root(std::path::Path::new(&p.folder)).ok_or("This project has no bridge builds folder.")?;
    let root = std::fs::canonicalize(root).map_err(|_| "The builds folder is not there.".to_string())?;
    let real = std::fs::canonicalize(&path).map_err(|_| "The build is no longer there.".to_string())?;
    let dir = real.parent().filter(|d| d.starts_with(&root)).ok_or("That file is not a build of this project.")?;
    xdg_open(&dir.to_string_lossy())
}

fn version_key(v: &str) -> Vec<u64> { v.split(['.', '-']).map(|p| p.parse().unwrap_or(0)).collect() }

/// Check a build listed in the Factorio panel; its root is the bridge's Builds folder.
#[tauri::command]
async fn verify_build(project_id: String, path: String, app: State<'_, App>) -> Result<Delivery, String> {
    let state = state_dir()?;
    let p = find_project(&state, &project_id)?;
    let root = development::builds_root(std::path::Path::new(&p.folder)).ok_or("This project has no bridge builds folder.")?;
    checked(app.inner(), root, path, 0).await
}

/// What a turn in this chat would carry: the project, its sources for this
/// turn, recent editor changes and the Guard's notes. The window decides from
/// the message whether it is a development continuation.
#[tauri::command]
fn turn_context(turn_id: String, session_id: Option<String>, project_id: Option<String>, app: State<'_, App>) -> Result<Value, String> {
    let state = state_dir()?;
    let data = projects::read(&state);
    let sid = session_id.unwrap_or_default();
    let pid = data.chats.get(&sid).cloned().or(project_id.filter(|p| !p.is_empty()));
    let project = pid.and_then(|id| data.projects.into_iter().find(|p| p.id == id));
    let guard_project = project.as_ref().map(|p| p.id.clone()).unwrap_or_else(|| "local".into());
    let knowledge = project.as_ref().filter(|p| std::path::Path::new(&p.folder).is_dir()).and_then(|p| development::turn_knowledge(&state, p));
    let edits = project.as_ref().map(|p| development::recent_edits(&state, p)).unwrap_or_default();
    if let (Some(p), Some(k)) = (&project, &knowledge) {
        // An empty turn id is a preview (the Development panel): nothing to checkpoint.
        if !turn_id.is_empty() && k["automatic"] == json!(true) && k["checkpoint"] == json!(true) {
            let before: Vec<(String, String)> = k["files"].as_array().map(|l| l.iter()
                .filter(|f| f["linked"] == json!(true) && f.get("unavailable").is_none())
                .filter_map(|f| Some((f["name"].as_str()?.to_string(), f["text"].as_str()?.to_string()))).collect()).unwrap_or_default();
            let mut inner = app.0.lock().unwrap();
            if inner.before.len() >= 20 { inner.before.clear(); }
            if !before.is_empty() { inner.before.insert(turn_id, (p.clone(), before)); }
        }
    }
    Ok(json!({
        "project": project.as_ref().map(|p| json!({ "id": p.id, "name": p.name, "folder": p.folder, "instructions": p.instructions })),
        "knowledge": knowledge,
        "edits": edits,
        "guardHistory": development::guard_history(&state, &guard_project),
        "guardMemo": if sid.is_empty() { String::new() } else { development::guard_memo(&state, &guard_project, &sid) },
        "inbox": state.join("inbox").join("desktop"),
    }))
}

/// A turn finished while the window was in the background: say so on the desktop.
fn notify_done(handle: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;
    let focused = handle.webview_windows().values().any(|w| w.is_focused().unwrap_or(false));
    if !focused {
        let _ = handle.notification().builder().title("Forgeworks AI Next").body("A reply is ready.").show();
    }
}

/// A turn ended (done or stopped): keep checkpoints of linked sources it changed.
fn finish_turn(app: &App, turn_id: &str) {
    let Some((p, before)) = app.0.lock().unwrap().before.remove(turn_id) else { return };
    let Ok(state) = state_dir() else { return };
    tauri::async_runtime::spawn_blocking(move || { development::checkpoint_changes(&state, &p, &before); });
}

#[tauri::command]
fn factorio_panel(project_id: String) -> Result<development::Panel, String> {
    let state = state_dir()?;
    Ok(development::panel(&find_project(&state, &project_id)?))
}

/// Save a verified ZIP: the person picks a new file name; the copy must hash the same.
/// Returns the saved path, or null when the dialog was cancelled.
#[tauri::command]
async fn save_zip(token: String, handle: AppHandle, app: State<'_, App>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let file = app.0.lock().unwrap().verified.get(&token).cloned().ok_or("This check has expired. Check the ZIP again.")?;
    let mut dialog = handle.dialog().file().set_title("Save ZIP").set_file_name(&file.name).add_filter("ZIP archive", &["zip"]);
    if let Some(dir) = save_dir(&handle) { dialog = dialog.set_directory(dir); }
    let picked = dialog.blocking_save_file();
    let Some(dest) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let to = dest.clone();
    tauri::async_runtime::spawn_blocking(move || zipcheck::save_copy(&file, &to)).await.map_err(|e| e.to_string())??;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

/// Stop a turn: ask the agent to end it by completion id, then drop the stream.
#[tauri::command]
async fn chat_cancel(turn_id: String, handle: AppHandle, app: State<'_, App>) -> Result<bool, String> {
    let entry = { let mut i = app.0.lock().unwrap(); i.turn_sessions.remove(&turn_id); i.turns.remove(&turn_id) };
    let Some((cid, task)) = entry else { return Ok(false) };
    if let Some(cid) = cid {
        let _ = post(app.inner(), &format!("/v1/chat/completions/{}/cancel", urlencode(&cid)), json!({})).await;
    }
    task.abort();
    finish_turn(app.inner(), &turn_id);
    let _ = handle.emit("chat", json!({ "turnId": turn_id, "event": "aborted", "data": null }));
    Ok(true)
}

/// This app's version and where it keeps things, for the About line.
#[tauri::command]
fn app_info(handle: AppHandle) -> Value {
    let paths = Paths::from_env();
    json!({ "version": handle.package_info().version.to_string(), "stateDir": paths.state_dir, "appDir": paths.app_dir,
            "agentOverride": paths.agent_override })
}

/// Turns still running (a reloaded window picks them up again): turn id → chat id.
#[tauri::command]
fn live_turns(app: State<'_, App>) -> HashMap<String, String> {
    app.0.lock().unwrap().turn_sessions.clone()
}

#[tauri::command]
fn new_id() -> String {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).expect("system random source");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

pub fn run() {
    let app = App::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(app.clone())
        .setup(move |a| {
            let handle = a.handle().clone();
            let app = app.clone();
            tauri::async_runtime::spawn(async move { boot(handle, app).await });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![agent_status, agent_restart, api_get, steer, resolve_approval, chat_send, chat_cancel, new_id,
            projects_list, project_save, project_delete, chat_assign, project_sources, project_source_text, project_objectives, folder_exists, record_read, verify_zip, save_zip,
            verify_build, turn_context, factorio_panel, api_call, guard_record, guard_memo, bridge_status, export_chat, quit_now,
            attach_pick, attach_develop, attach_discard, sources_get, sources_save, sources_link, sources_add, source_edit, mcp_sign_in, models_cli, live_turns, app_info, attach_bytes, mention_list, mention_read,
            release_check, build_compare, acceptance_get, acceptance_save, update_check, open_url, reveal_build, release_stable,
            open_chat_window, changelog_targets, changelog_insert,
            plugin_cli, plugin_pick, plugin_install, plugin_bundled_version,
            image_load, graphics_list])
        .build(tauri::generate_context!())
        .expect("error while building Forgeworks AI")
        .run(|handle, event| {
            // Closing the main window while a turn runs asks first: it shows the question and calls quit_now.
            // Chat windows close freely; their turns keep running in the app.
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } = &event {
                let busy = !handle.state::<App>().0.lock().unwrap().turns.is_empty();
                if label == "main" && busy {
                    api.prevent_close();
                    let _ = handle.emit_to("main", "close-requested", ());
                }
            }
            // The main window gone means the app is done, chat windows included.
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
                if label == "main" { handle.exit(0); }
            }
            // Files dropped on a window are attached to that window's message box.
            if let tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }), .. } = &event {
                let paths = paths.clone();
                let (h, label) = (handle.clone(), label.clone());
                tauri::async_runtime::spawn_blocking(move || { let _ = h.emit_to(label.as_str(), "attach-dropped", attach_paths(paths)); });
            }
            if let tauri::RunEvent::Exit = event {
                let app = handle.state::<App>();
                let mut inner = app.0.lock().unwrap();
                if let Some(mut a) = inner.agent.take() { a.stop(); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_settings_and_chat_management_writes_are_allowed() {
        for (m, p) in [("PATCH", "/api/config"), ("POST", "/api/mcp/servers/local-bridge/restart"), ("POST", "/api/mcp/servers/x/disable"),
            ("POST", "/api/local-model/recheck"), ("POST", "/api/llm/active"), ("PATCH", "/api/sessions/abc"), ("POST", "/api/sessions/abc/trashed"), ("POST", "/api/sessions/abc/rollback-last-turn"), ("POST", "/api/coding-mode"),
            ("POST", "/api/sessions/abc/rewind"), ("POST", "/api/sessions/abc/rewind/preview"), ("POST", "/api/sessions/abc/fork"),
            ("POST", "/api/sessions/abc/switch-version"), ("PUT", "/api/secrets/FW_CLOUD_API_KEY"), ("POST", "/api/mcp/servers/x/auth/signout"),
            ("POST", "/api/sessions/abc/compact"), ("PATCH", "/api/memory/notes/12"), ("DELETE", "/api/memory/profile/editor")] {
            assert!(call_allowed(m, p), "{m} {p}");
        }
        for (m, p) in [("PUT", "/api/config"), ("DELETE", "/api/sessions/abc"), ("POST", "/api/mcp/servers/x/auth/start"), ("POST", "/api/secrets/x"),
            ("PATCH", "/api/sessions/abc/../../config"), ("POST", "/api/sessions/abc/rewind/do"), ("PUT", "/api/secrets/path"), ("POST", "/v1/chat/completions"), ("PATCH", "/api/config?x=1")] {
            assert!(!call_allowed(m, p), "{m} {p}");
        }
    }

    #[test]
    fn sse_frames_split_across_chunks() {
        let mut buf = String::new();
        assert!(sse_frames(&mut buf, "event: session_id\ndata: {\"a\"").is_empty());
        let frames = sse_frames(&mut buf, ":1}\n\ndata: [DONE]\n\n: keepalive\n\n");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].event.as_deref(), Some("session_id"));
        assert_eq!(frames[0].data, "{\"a\":1}");
        assert_eq!(frames[1].data, "[DONE]");
        assert!(buf.is_empty());
    }

    #[test]
    fn crlf_frames_parse() {
        let mut buf = String::new();
        let f = sse_frames(&mut buf, "event: error\r\ndata: {\"error\":\"x\"}\r\n\r\n");
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].event.as_deref(), Some("error"));
    }

    #[test]
    fn ids_are_uuid_v4() {
        let id = new_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
    }

    #[test]
    fn urlencode_keeps_uuid() {
        assert_eq!(urlencode("a1-b2"), "a1-b2");
        assert_eq!(urlencode("a/b"), "a%2Fb");
    }
}
