# Forgeworks AI Next (frontend 0.1.0)

A new desktop frontend for Forgeworks AI, built with Tauri 2, React, TypeScript
and Tailwind. It keeps the existing intelligence and execution layers: the
Forgeworks agent (`atomic-agent serve`), llama.cpp, the Local Bridge and MCP.

0.1.0 covers the chat: history sidebar with search, streaming replies,
Markdown with tables and highlighted code, collapsible tool activity with
failure counts, reply attachments, approvals (allow once, allow a command in
this chat, deny), Stop, steering a running turn, and auto-scroll that pauses
when you scroll up.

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
