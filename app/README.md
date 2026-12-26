# Forgeworks AI Next (frontend 0.8.0)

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

0.3.0 adds tool timers and verified downloads:
- Each running tool call shows a live timer, and the activity header shows how
  long the turn has been working. Calls still running when a turn is stopped
  are marked stopped (not passed, not failed) and their timers end.
- A ZIP the agent delivers with its reply gets a card. In a live turn it is
  checked straight away; in an older chat, "Check and save…" checks it. The
  check (in Rust, `src-tauri/src/zipcheck.rs`) requires that the file:
  - is inside the chat's working folder, with no links, hidden or `..` parts,
    and is a regular `.zip` file of at most 500 MiB;
  - in a live turn, was written during this run ("ZIP predates this run"
    otherwise);
  - holds 1 to 10 000 regular, unencrypted, uniquely named files, expanding to
    at most 1 GiB, each of which decompresses to its recorded size and CRC-32;
  - has local headers that name the same files as its central directory.
  The card then shows the file count, size and SHA-256.
- "Save ZIP…" asks where to save (starting in Downloads) and writes a new file
  only: an existing name is refused, never overwritten. The copy is hashed as
  it is written and removed if it does not match the checked SHA-256.
- Other attachments still show their path with Copy path.

The check proves the package is intact and from this run. It is not a test
result: native and gameplay acceptance still come only from Factorio itself.

0.4.0 brings the Forgeworks development continuation and the development and
Factorio panels, so `cont` runs can move here:
- A message sent in a project chat carries what Forgeworks AI adds:
  - excerpts from the project's sources (when automatic), with the project's
    lessons and notes, and recent editor changes for a continuation;
  - for a continuation (last line `cont`, `continue`, `resume`, `go`,
    `max batch`, or `cont <task>`, not marked read-only or plan only): the
    development instructions and report layout, the
    `[Forgeworks local Factorio <mode>]` route and Factorio 2.1 bridge
    guidance when the project uses the bridge, the Guard's recent tool record
    for the project, its stop memo for this chat, and earlier ZIP inputs from
    this chat.
  The text is the desktop's own: `src/development-desktop.ts` is copied from
  `desktop/main` and `src/development.test.ts` runs both on the same inputs
  (including the desktop reading the same project folder) and requires the
  same output. File access is in Rust (`src-tauri/src/development.rs`).
- When a continuation's sources have checkpoints on, a linked file the turn
  changed gets a checkpoint in `project-checkpoints`, as the desktop writes it,
  so Forgeworks AI's editor can show and restore the earlier text.
- The composer says when a draft will go as a development continuation.
- The Development panel (button at the right of the header) shows what the
  last message from this app carried, and previews what `cont` would carry now
  without sending anything, including the exact text added.
- The Factorio panel, also a tab on the project page, shows:
  - the bridge route, saved as the `Forgeworks bridge: <mode>` line the
    desktop reads (or taken from the project name, as the desktop does);
  - the test kits under `Factorio-Mods/Tests` for the project's folder, with
    mod versions, Lua test counts and source records;
  - the bridge's builds of those mods in `Factorio-Mods/Builds`, each with
    the 0.3.0 check and Save ZIP;
  - the checkpoint objectives, and this chat's Factorio tool calls.
- A ZIP a reply attaches from `Factorio-Mods/Builds` is checked with that
  folder as its root, so builds of a kit-level project are not refused as
  outside the chat's folder.

0.5.0 adds the Guard, connections, reasoning effort and chat management:
- The Guard watches every turn as Forgeworks AI does: it records Factorio and
  edit tool outcomes for the project (`guard6`), steers once with the
  recovery guidance when calls repeat, warns, and stops a cycle that goes on,
  saving the stop memo for the chat (`guard2`) that the next `cont` reads.
  `src/guard-desktop.ts` is copied from `desktop/main/guard.cjs` and
  `src/guard.test.ts` runs both on the same tool events; the files Rust
  writes are read back by `guard.cjs` (`cargo test guard_files_for_the_desktop
  -- --ignored` with `FW_GUARD_OUT` set). Long unattended `cont` runs no
  longer need Forgeworks AI.
- Connections (bottom of the sidebar), in the agent's own settings file:
  - Local Bridge: its user service, whether 127.0.0.1:8001 answers, whether
    it is one of the agent's MCP servers, and Reconnect after it changes;
  - MCP servers: add by pasting the JSON a server's README gives (read as
    the agent's own add box reads it, tested against it), reconnect with
    status and tool count, enable, disable, remove;
  - models: the local llama.cpp address with a reachability check, and which
    configured provider the agent uses. Providers, API keys and browser
    sign-ins are still added in Forgeworks AI.
- Reasoning effort beside the message box (Auto, Low, Medium, High), per
  chat, shown when the active model takes it; sent as the desktop sends it.
- Chat menu: rename, archive, export as Markdown, move to trash. Archived
  chats and the trash (with Restore) are at the foot of the sidebar.
- A desktop notification when a reply finishes while the window is in the
  background, and a question before closing while a turn is running.
- The agent only accepts these calls from the window: settings writes,
  MCP restart, enable and disable, model switch, and chat rename, archive and
  trash (`call_allowed` in `src-tauri/src/lib.rs`).

0.6.0 brings files, sources, plan mode and regenerate:
- Attach files with the paperclip or by dropping them on the window. They
  are copied into `inbox/desktop/<day>/<HHMMSS>-<name>` with Forgeworks AI's
  names, types and limits (`src-tauri/src/attachments.rs`, expectations taken
  from `desktop/main/attachments.ts`), and the message carries the same
  `[attachments]` block (`src/attachments.ts`, tested against the desktop's
  functions), so the agent reads them and a later `cont` finds them.
- In a project with "Unpack attached ZIPs" on, an attached ZIP is unpacked
  into a new `Imported-XXXXXX` folder, its text files are linked as sources,
  and the message names the folder ("Editable project subfolders"), as
  Forgeworks AI does.
- The Sources tab edits the sources record Forgeworks AI uses
  (`src-tauri/src/sources.rs`, the desktop's checks): use in chats, unpack
  ZIPs, checkpoints, notes, link files from the project folder, pin, remove,
  and lessons (add, edit, turn on or off, delete).
- Edit a linked file in place. Each save keeps the earlier text as a
  checkpoint; earlier versions can be viewed and restored. Forgeworks AI's
  editor sees the same checkpoints.
- Ask / Plan / Auto beside the message box, per chat, as the agent's coding
  mode. Plan turns, as on the desktop, carry no development continuation and
  the Guard keeps no records for them.
- Regenerate under the last answer takes back the question and its answer
  and asks again.

0.7.0 covers models, providers, sign-in, rewind and versions:
- Connections › Models: add a provider (OpenRouter, Gemini, AI/ML API or any
  OpenAI-compatible server) with its model and API key. The key goes to the
  agent's own key store (`PUT /api/secrets`, as `FW_<NAME>_API_KEY`) and is
  never shown again; removing the provider removes the key.
- Connections › Local models: the agent's managed llama.cpp server through
  its own `models` commands (list, status, use, start, stop, download in the
  background), as Forgeworks AI runs them.
- MCP servers that sign in through a browser: Sign in opens the agent's
  sign-in address and waits for it to finish; Sign out forgets it.
- Under each question (on hover): Edit (go back to it and send a new text;
  the old conversation is kept as a version), Rewind (a preview of what goes
  back, including files the agent changed, then chat and files, chat only or
  files only; the message returns to the box), and Fork (a new chat up to
  that answer, in the same project).
- A question with earlier versions shows "N versions": switch between them.
  After Regenerate, "Earlier answers" brings back a previous answer.
- Only these extra agent routes are open to the window: rewind, preview,
  fork, switch version, restore an answer, sign out of an MCP server, and
  saving a secret-shaped key; `models` runs only list, status, use, start,
  stop, downloads and a background download.

0.8.0 is polish and the installer:
- Dropdowns are drawn by the app (dark, keyboard-friendly) instead of the
  system's light list.
- Long chats draw their last 80 items; "Show N earlier items" brings the
  rest. Edit, rewind and versions still find the right question.
- Shortcuts: Ctrl+N new chat, Ctrl+K search, Ctrl+Shift+D development
  panel, Ctrl+, connections, Esc stops a running reply.
- The window remembers its size and place. A reloaded window picks up
  replies the app is still running.
- Build cards wrap in the narrow panel; the header makes room when the
  panel is open. Connections ends with the version, the shared data folder
  and the shortcuts.
- `packaging/install.sh` installs for the current user beside Forgeworks AI:
  `~/.local/opt/forgeworks-ai-next`, the `forgeworks-ai-next` command and a
  menu entry; `install.sh uninstall` removes it and keeps all data. Without
  FUSE the launcher runs the AppImage unpacked.

0.9.0 is the composer and finding things again:
- `@` in the message box lists files of the chat's folder (project or
  working folder); the picked files' text goes with the message in the
  desktop's `<mentioned-files>` block (8 files, 32 KiB each, 96 KiB in all;
  binary and protected agent files are left out). The question shows them
  as `@path` chips.
- `/` at the start of the box lists saved prompts (continue, review, tests,
  changelog, explain to start with); Settings → Prompts edits, orders, adds
  and removes them.
- Pasting images or files attaches them. Each chat keeps its unsent draft;
  Up in an empty box brings back earlier messages. Private chats keep
  neither.
- Answers show the model's plan as a checklist while it works, its thinking
  while it thinks, tokens in/out and speed when the model reports them, and
  Copy buttons on answers and code blocks.
- Settings has Memory (what the agent knows about you and its notes: edit,
  turn off, delete, filter), Skills (turn each on or off) and Prompts.
- Search in the sidebar also finds words inside chats ("In messages").
  Chats can be pinned to the top. Ctrl+F finds text in the open chat.
- Chat menu: Compact now. New chats can be private (incognito: no memory,
  no project knowledge, no Guard records, not listed).
- Ctrl+= / Ctrl+- / Ctrl+0 change the text size, remembered.
- The effort switch (Low / Medium / High) shows when the active model takes
  one: a cloud reasoning model, or a local model that thinks before it
  answers. Otherwise the box shows "Effort: Auto" and says why; it checks
  again when the local model comes up or settings change.

0.9.1 makes long tool lists readable: rows say what was done ("Factorio
find") with the server once on the right ("local bridge"), repeated calls
of one tool and repeated identical failures fold into one row with ×N
(click to open), the agent's untrusted-content markers are hidden from
tool output, and calls the Guard skipped as repeats count as "skipped",
not "failed".

0.10.0 adds release and acceptance tools to the Factorio panel:
- Release check on any checked ZIP (reply cards and Bridge builds): one mod
  folder, file name matches info.json's name_version, factorio_version 2.1,
  no dev or test payload (tests/, test_*.lua, editor files, backups), no Lua
  that requires a test module, a changelog entry for the version in
  Factorio's layout, thumbnail and locale. It reads the ZIP only and is
  re-hashed against the checked copy; it says nothing about gameplay.
- Bridge builds: "Changes since previous" compares a build with the older
  build of the same mod (added, changed, removed files, size, test files
  touched); "Folder" opens the build's folder.
- Native acceptance per project: checks you tick yourself after testing in
  game (pending, passed with the build's version, failed with a note, not
  needed). Items from the last answer's "Still open → Native acceptance: …"
  are offered with one click. Kept by this app in
  <data>/forgeworks-next/acceptance/; the agent never ticks them.
- "Bridge tools in this chat": calls, failures, Guard skips and the slowest
  time per bridge tool, with tools that failed after a long wait, fail
  often or run slow listed first.
- Settings → Connections: Check for updates (GitHub releases tagged
  next-vX.Y.Z).

0.11.0:
- Make STABLE copy (in the release check, when dev or test files are in
  the ZIP): saves a new ZIP without them, compressed data copied as is,
  every entry read back against its CRC, and the copy checked again. The
  build itself is not touched. Refused while Lua still requires a test
  module, since the copy would not load.
- Copy failure report (Bridge tools in this chat): every failed bridge call
  with its arguments and output as Markdown, Guard skips left out, for
  working on the bridge. Opened tool output shows the arguments and has a
  Copy button.
- Native acceptance → "Send this list with development turns": off unless
  turned on per project. A cont from this app then carries the list
  (PASSED with version, FAILED with note, PENDING) before "User request:",
  so reports stop copying PENDING forward. Forgeworks AI does not send it.
- Factorio panel tools see the whole chat, not only the last 80 items.

0.12.0:
- Lua test history (Factorio panel, Load): factorio_lua_tests results from
  the project's last 60 chats, per kit, oldest to newest, as pass/fail
  marks with the count, version and failing case on hover. Says when the
  current failing streak began and when the kit last passed; a mark opens
  its chat. Host Lua only.
- Changelog: "Draft from last answer" turns the answer's Changes into a
  changelog.txt block in Factorio's layout (99 dashes, Version, Date,
  categories in the game's order, two/four-space indents), leaving out
  test-only lines and file prefixes, with a guessed category per line to
  change. Copy it, or "Add to top" of a changelog.txt in the project's mod
  folders (refused if that version already has a block).
- Chat menu → Open in new window: the chat in its own window without the
  sidebar. Turns sent there show live in the main window too (and the
  other way round); the window that sends a turn runs its Guard. Closing a
  chat window leaves its turn running; closing the main window quits.
  Files dropped on a window go to that window's message box.
- Save dialogs open in Downloads (or ~/Downloads, or home).

0.13.0: plugins, graphics and chat:
- Settings → Plugins drives the agent's own plugin system (Claude Code,
  Codex, Cursor and Agent Plugins formats; shared with Forgeworks AI and the
  terminal): install from a folder, a .zip (unpacked safely first) or a
  marketplace; every install is security-scanned by the agent; turn a
  plugin or each skill, command, MCP server, hook or monitor on and off;
  allow or stop its code; update; remove. Marketplaces: add (owner/repo or
  https URL, optional branch or tag), browse and install, update, remove.
  "Restart agent" appears when new MCP servers need it.
- The Forgeworks Factorio plugin ships with the app (app/plugins/
  forgeworks-factorio, Agent Plugins format): skills factorio-2-1-modding,
  forgeworks-continuation, factorio-release, factorio-graphics; commands
  /cont, /review, /release, /sprite, /changelog, /fix-test; and the Local
  Bridge in mcp.json. When your own Local Bridge server is already set up,
  the plugin's copy is switched off (a plugin's server asks before every
  call; yours can allow all). `scripts/build-plugin.sh https://<tunnel>/mcp`
  builds the same plugin as a ChatGPT plugin archive.
- Connections: each MCP server gets a permission: ask every time, allow
  read-only (local servers), or allow all tools.
- The / list in the message box also holds slash commands (your own and
  plugins'); sending `/command args` has the agent render it first.
- Graphics: images an answer attaches or names show as thumbnails; the
  viewer shows the image (zoom, pixel-exact), icon mipmap levels, a sheet
  cut into frames with playback, and a frame on the tile grid (scale,
  shift) with a copyable animation table. The Factorio panel lists the
  project's graphics with 2.x checks (64 px icons and mipmap strips, 8192 px
  limit, leftover hr- files). The factorio-graphics skill defines the
  factorio_render tool the bridge should offer.
- Chat: Alt+Enter (or Queue) queues a message while a turn runs; it is sent
  when the turn ends. Selecting text in an answer offers Quote. A project's
  Starters tab sets the buttons a new chat in it shows (with a mode).

0.13.1: the Forgeworks Factorio plugin 0.2.0 adds the Factorio-style render
pipeline from Malcolm Riley's unused-renders wiki (orthographic Blender
camera, Cycles ~256 samples, transparent film, 1024 px renders, HDRI + edge
detection + ambient occlusion, command-line rendering, ImageMagick trim/fit/
centre, 8-bit output, optipng) as a reference and as
`scripts/factorio-post.sh` (icon + mipmap strip, frames to sheet, slim, gray;
a skill script, so it runs only after "Allow code"), a fuller factorio_render
contract, and /icon. The Graphics checks also flag 16-bit PNGs.

0.13.2: "Effort: Auto" is a button: it explains that the agent offers Low /
Medium / High only for a model that thinks (a cloud reasoning model, or a
local thinking family such as Qwen3, DeepSeek-R1, GPT-OSS or QwQ with
thinking not off), sets the local thinking switch (Auto / On / Off,
`localModels.thinking`, restarting the agent) and checks again.

0.14.0 takes its layout from ChatGPT's plugin and settings screens:
- Settings is a page with a menu on the left (searchable): App (General:
  text size, notifications, default permission for new MCP servers;
  Prompts; Keyboard), Agent (Models, Memory, Skills), Integrations
  (Plugins, MCP servers), Data (Archived chats, Storage, About).
- Plugins in the sidebar opens a directory: search, Add ▾ (install a plugin
  folder, upload a plugin archive, add a custom MCP server, marketplaces),
  Plugins | Skills, All | Installed, and cards with ⋯ menus (turn on/off,
  allow code, update, manage, remove) or + to install; marketplaces' plugins
  are listed under their names. Skills show as cards with switches.
- Add custom MCP server is a form: name, description, Server URL or local
  command, headers or environment as key/value rows, OAuth sign-in,
  permission, the risk note and an "I trust this server" tick. Pasting JSON
  is still there. The form builds the same JSON a paste would and goes
  through the same check.

0.14.1: Settings → Memory holds up with many long facts: each key sits on its
own line above its value, long values and hashes wrap (or fold behind
More), the buttons keep their size, facts are grouped by their key's first
word (foi_…) with counts and Turn all off / Delete all…, and one search box
covers facts and notes.

0.15.0: a running turn reads like ChatGPT's: the agent's progress notes are
text between its steps (placed above the tool calls they introduce; Guard
notes stay warnings); each run of tools is one plain line ("Ran 5 commands,
used Forgeworks Local Bridge, and explored files", failures and skips as
badges) that opens to the full list; while a tool runs, only it shows
underneath ("Reading README…", with a timer after 3 s); between steps a
"Thinking" line shows that the model is choosing the next step.

0.16.0: checkpoint auto-resume. Development turns (cont) carry the project's
newest saved bridge checkpoint (factorio_checkpoint objectives) with its
revision, so a new or compacted chat continues from the last agreed state and
can update it with the right expected_sha256. A new chat in a project with a
checkpoint shows a Resume card (objectives, age, one click to cont). Turn it
off per project in the Factorio panel under Objectives.

Not here, on purpose: the desktop's remote agent and messaging channels.

## Install

From the release folder holding `Forgeworks-AI-Next-<version>-x86_64.AppImage`,
`install.sh` and `forgeworks-ai-next.png`:

    ./install.sh             # install or update
    ./install.sh uninstall   # remove the app, keep chats and settings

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
Stop and steering can be tried. With `FAKE_ZIP_DIR` set to a chat's folder,
"zip please" writes a good ZIP and a corrupt one there and replies with both
(plus `older-build.zip` if present) attached, and "loop please" repeats one
failing read on every step, for the Guard. Each streamed request's
messages are also written to `LOGFILE.last.json`, to check what a turn sent. Point a test data folder's `llm` config at it.

## Next

1.0.0 once it has run as the daily app on the real machine (Local Bridge,
llama.cpp, Factorio kits) and what that turns up is fixed.
