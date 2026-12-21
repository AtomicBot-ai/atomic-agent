# Forgeworks AI Next (frontend 0.2.0)

A new desktop frontend for Forgeworks AI, built with Tauri 2, React, TypeScript
and Tailwind. It keeps the existing intelligence and execution layers: the
Forgeworks agent (`atomic-agent serve`), llama.cpp, the Local Bridge and MCP.

0.1.0 covers the chat: history sidebar with search, streaming replies,
Markdown with tables and highlighted code, collapsible tool activity with
failure counts, reply attachments, approvals (allow once, allow a command in
this chat, deny), Stop, steering a running turn, and auto-scroll that pauses
when you scroll up.

0.2.0 adds projects, read from and written to the same files Forgeworks AI
uses, so both apps show the same projects:
- `projects.json` (projects, instructions, which chat is in which project):
  create, rename, change folder, edit instructions, delete (chats stay), move a
  chat into or out of a project. Writes go through a temp file, mode 0600.
- A project page with Chats (search, sort by recent, oldest or name), Sources,
  Objectives and Instructions tabs.
- Sources (`project-sources/<sha256(id)>.json`) are shown read-only: each
  imported ZIP is one expandable group, linked files are grouped by folder and
  flagged when missing, and any file opens in a preview. Adding sources stays in
  Forgeworks AI for now.
- Objectives are the bridge's `factorio_checkpoint` records
  (`Factorio-Mods/Tests/Objective-<sha256(path)>.json`) for kits inside the
  project folder, read-only.
- A turn in a project chat sends the project's instructions and works in its
  folder, as Forgeworks AI does. A new chat started from a project joins it with
  its first message.

Not yet here: the Forgeworks development continuation (the Factorio routing
prefix, source excerpts and lessons that Forgeworks AI adds to a `cont`
message). Keep using Forgeworks AI for `cont` runs until that lands.

## How it runs beside Forgeworks AI

- It uses the agent from your installed Forgeworks AI
  (`~/.local/opt/forgeworks-ai/Forgeworks-AI.AppImage`). The agent is extracted
  once into `~/.local/share/forgeworks-app/agent` and again whenever that
  AppImage changes.
- It uses the same data folder (`~/.local/share/forgeworks-ai`), so your chats
  are shared. Only one app may run an agent on that folder at a time:
  - while Forgeworks AI is open (its `~/.config/forgeworks-ai/SingletonLock`
    names a live process) this app shows "Forgeworks AI is open" and starts
    nothing;
  - the agent this app starts is recorded in `serve.json`, the record
    Forgeworks AI reads at launch to end a leftover agent before starting its
    own.
- The agent listens on 127.0.0.1 only, on a free port, with a fresh key per
  launch passed on stdin. The key stays in the Rust process; the window never
  sees it and can only make the calls in `src-tauri/src/lib.rs`.
- Closing the window stops the agent and removes its record. If the app is
  killed, the agent exits with it and the next launch clears the stale record.

Environment overrides: `FORGEWORKS_APPIMAGE` (where Forgeworks AI is installed),
`FORGEWORKS_AGENT_BIN` (use this agent binary directly), `ATOMIC_AGENT_STATE_DIR`
(data folder).

## Build

Needs Node 20+, Rust 1.80+ and the WebKitGTK 4.1 development packages
(`libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev`).

    npm ci
    npm test                         # frontend logic
    (cd src-tauri && cargo test)     # agent manager and stream parsing
    npx tauri build                  # AppImage and .deb under src-tauri/target/release/bundle

Optional integration tests: `FORGEWORKS_TEST_AGENT=/path/to/atomic-agent` starts
and stops a real agent; `FORGEWORKS_TEST_APPIMAGE=/path/to/Forgeworks-AI.AppImage`
checks the agent extraction.

`scripts/fake-model.py PORT LOGFILE` is a stand-in OpenAI-compatible model for
UI tests: it streams a sample report, answers "tools please" with a failing
read and a command that needs approval, and holds "slow please" for 60 s so
Stop and steering can be tried. Point a test data folder's `llm` config at it.

## Next

0.2.0 projects, sources and history · 0.3.0 verified ZIP downloads ·
0.4.0 development and Factorio panels · 0.5.0 Guard integration and recovery.
