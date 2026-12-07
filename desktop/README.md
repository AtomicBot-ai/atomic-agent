# Atomic Agent Desktop

An Electron client for atomic-agent. It supervises one `atag serve` process on
loopback and drives it from a native macOS window: menu bar, sidebar of
destinations, streaming transcript with tool cards, inline approval prompts, a
command palette, and a settings window.

```bash
cd desktop
npm install
npm start
```

`npm start` builds and launches. `npm run dev` adds detached DevTools.
`npm run smoke` runs the whole thing headlessly and asserts it works (below).

## How it talks to the agent

One child process, one transport. The main process spawns

```
atag serve --host 127.0.0.1 --port <ephemeral> --api-key-stdin   # stdin: <random per launch key>
```

with `cwd` set to the chosen workspace, waits for `/health`, and speaks HTTP to
it. The port is ephemeral, the bind is loopback-only, and the bearer token is
generated per launch, so nothing outside this app can reach the agent. The
token goes to the child as one line on its stdin, then the pipe is closed: it
is neither on its command line, which any program can read with `ps`
(ATO-1705), nor in its environment, which any program of the same user can
read with `ps eww` or `/proc/<pid>/environ` (ATO-2538,
[serve-launch.ts](main/serve-launch.ts)).

**Connect phone (ATO-2493).** Settings › Connections › Connect phone opens
the agent's web panel on a phone without typing the key. Off by default, as
above. Its switch "Allow phones on this Wi-Fi" (like LM Studio's "Serve on
Local Network") restarts the agent on `--host 0.0.0.0` and the fixed port
19193 while it is on (a free port when 19193 is taken), so a phone's saved
address keeps working; the per-launch key still guards every route, and a
phone gets in only with a one-time QR link or short code made on this card
(`POST /api/devices/pairing`), as a member that cannot change settings. The
card lists paired phones with when each was last seen (`GET /api/devices`)
and signs one out (`DELETE /api/devices/{id}`). The setting is
`desktop-phone-access.json` in the state directory
([phone-access.ts](main/phone-access.ts), [phone-ipc.ts](main/phone-ipc.ts),
[renderer/phone-connect.js](renderer/phone-connect.js)). Reaching the phone
away from this network (a tunnel) is not part of it yet.

**Folder trust (ATO-1250).** A folder's own skills and instruction files
(`AGENTS.md`, `.atomic-agent/skills`, …) load only after the person trusts
that folder. Whenever the chat's folder changes, the window reads
`GET /api/project-trust` and, when the agent has a question, shows it once
with Trust / Don't trust (Escape: not now, until the next start). The agent
remembers the answer per folder and asks again only about new items.
Settings › Skills shows where the folder stands and changes an earlier
answer (`scope: "all"`). An agent without the route shows nothing
(`renderer/project-trust.js`).

Choosing another workspace restarts the agent in it, so it never happens
under a running turn: the window keeps the picker shut while one of its chats
is answering, and main checks again once the picker closes (a turn may have
begun meanwhile in another chat, a scheduled task or a Telegram reply,
`main/workspace-busy.ts`, ATO-733). Then the folder stays as it was and the
window shows "Not while a turn is running".

| Surface | Route |
|---|---|
| Liveness, llama-server reachability | `GET /health` |
| Paths, tool inventory, agent config | `GET /api/capabilities` |
| The user config file, verbatim | `GET /api/config` |
| Installed skills | `GET /api/skills` |
| Durable tasks | `GET /api/tasks` |
| Persisted sessions | `GET /api/sessions` |
| Deleting one session | `DELETE /api/sessions/{id}` |
| Renaming one session | `PATCH /api/sessions/{id}` |
| Exporting one chat (Markdown / Word / HTML; PDF printed from the HTML) | `GET /api/sessions/{id}/export` |
| One turn of the agent loop | `POST /v1/chat/completions` (SSE) |
| Approval requests | `GET /api/events` (SSE) |
| Approval verdicts | `POST /api/approval/resolve` |
| Steering the turn already running | `POST /api/sessions/{id}/steer` |
| What a turn accepted but never read | `GET` / `DELETE /api/sessions/{id}/steer` |
| Compacting a chat's context now | `POST /api/sessions/{id}/compact` |
| `/btw`, a side question answered in a card and never saved to the chat (ATO-1152; an agent without the route says to update) | `POST /api/btw` |
| `/council`, the model council in a card: final answer on top, agree / disagree, peer ranking, the answers side by side; cost forecast and stage while it runs, Stop aborts it; never saved to the chat (ATO-2432; an agent without the route says to update) | `POST /api/council` (SSE) |
| An incognito chat (ATO-586): `incognito: true` on every turn, deleted when it is left (once it has a sent message, leaving asks first: ATO-2748) | `POST /v1/chat/completions`, `DELETE /api/sessions/{id}` |
| "Trust this folder?" and Settings › Skills' folder-trust switch (ATO-1250) | `GET` / `POST /api/project-trust` |
| "Local model is set as your last-resort fallback. Keep it?", asked once (ATO-1461; hidden on an agent without the route) | `GET` / `POST /api/fallback/local-question` |
| One line under a good answer: "Repeat this at [09:00]" (an hour select, local time, then Every day / Weekdays / Mondays create a scheduled task) or "Get results like this in Telegram?" (opens Settings › Telegram and starts pairing); "No thanks" is never offered again, ✕ is not now (ATO-4569, ATO-4570; the rules are the agent's, `renderer/post-reply-offer.js`; hidden on an agent without the route) | `POST /api/offers/post-reply`, `POST /api/offers/post-reply/answer` |
| The grey next-step suggestion in the empty composer, Tab takes it (ATO-1094; only while Settings › General › Suggest a next step, `tui.nextStepSuggestions`, is on; hidden on an agent without the route) | `GET /api/sessions/{id}/next-step` |
| The agent's shell jobs under the chat (ATO-2485): a tab per job, its output, Take over to type into an interactive one (a password prompt hides the typing by itself, and never takes the caret from the composer: the chip asks), Stop job, and a native terminal follows the panel's size; the typed text goes to the job only, never to the chat, and with Hide typing on it is sent as `secret`, so the agent masks an echo of it for the model (a toast says when the value is too short or plain to mask); a password the agent itself asks for (`shell_secret_input`, ATO-2486) gets a chat card whose Type it opens the job's tab, and Send there answers the request; hidden on an agent without the routes (`renderer/agent-jobs.js`, `renderer/shell-secret-card.js`, `main/agent-jobs-ipc.ts`) | `GET /api/sessions/{id}/shell-jobs`, `GET …/{jobId}/output`, `POST …/{jobId}/input` (`secret`), `POST …/{jobId}/resize`, `POST …/{jobId}/stop`, `POST /api/shell/secret` |

The turn stream is sent with `X-Atomic-Extensions: 1`, which upgrades it from
plain OpenAI chunks to atomic's named frames — `session_id`,
`reasoning_progress`, `tool_progress`, `tool_update` (a long call's progress,
`video.generate`), `steer_undelivered`, and the error frame — so the transcript can draw real tool cards and a reasoning disclosure
instead of a wall of text. Every one of those exists *only* because of that
header; a second streaming caller that forgot it would get silence with no
error to debug. One extension frame arrives **unnamed** and has to be matched
on its body instead: `{"object":"atomic.steer_applied", …}`.

**Mid-turn steering.** A message typed while a turn is running is offered to
that turn over `POST /api/sessions/{id}/steer`, and the route's answer is the
only fact consulted — not the window's own busy flag, which an approval and an
abort both clear while the agent is still working. Accepted, it is announced
in the TUI's words (`steering the running turn — the agent reads it at the
next step`) and appears in the transcript. Refused, it is parked *ahead of*
ordinary backlog (the TUI's `steeredAhead` watermark) and says so; with 20
already parked it is handed back to the editor rather than eaten. A message
the turn accepted and then never read comes back on `steer_undelivered`, is
pushed to the front of the queue and acked with the DELETE, because `steer`
already answered "yes" to it and dropping it would lose something the user
watched being accepted. That frame only reaches a window that was attached
to the turn, so opening a session also runs the **GET** leg once — a
reconnect, an agent restart or a session opened after the fact would
otherwise leave those messages parked on the server forever. It is skipped
for a turn this window is streaming, where the frame will carry them, so the
two paths cannot both queue the same message.

**The context gauge is the agent's own.** `GET /api/sessions/{id}` carries
`contextUsage` — the last turn's whole window occupancy: every section, both
conversation caps, the per-pair costs and the physical window — so the panel
reads it instead of scanning the trace, and can say which limit is trimming
the transcript (`conversationBoundBy`) instead of guessing. The pre-message
preview (`POST /api/context-preview`), the trace scan and the projection stay
behind it, for a session that has never finished a turn and for agents that
persist no such field. That order matters now that the desktop prefers a
locally built agent: the preview builds the next prompt *before recall*, so
it reads low against what the last turn really occupied — 7.4k where the
session's own record said 10.0k — and the smaller number is the projection,
not the occupancy. The snapshot is committed only past the refresh's
staleness guard, so a slow refresh for the session the user just left cannot
draw its trimming verdict over the numbers of the session they are on. A
prompt-derived window is released when the active `<providerId> <chatModel>`
changes, so the gauge never draws a new model against the old model's scale.

**Cost and plan limit (ATO-569).** Beside the ring, a plain-text chip says
what the chat has spent and how much of the account's limit is left
(`$0.31 · 17% left`), with the breakdown and the reset time in its tooltip.
The agent counts both ([usage-meter.js](renderer/usage-meter.js) only reads
them): `GET /api/sessions/{id}` carries `sessionUsage`, read in the same
refresh as `contextUsage`, and the stream's `usage_updated` frame updates it
live while a turn runs. An unknown price is shown as `cost n/a`, never `$0`;
local models say `local`, subscriptions say `plan`. An agent older than the
field sends neither, and no chip is drawn.

**Context compaction (ATO-259, ATO-295).** When the agent summarizes older
history inside a turn, the stream carries `compaction_started`,
`compaction_progress` and `compaction_completed` / `compaction_failed`; the
chat shows a spinning "Compacting the conversation…" line that becomes
"Conversation compacted: ~30k → ~9k tokens" (or a plain failure line). When
the agent could not compact and left older history out, `history_trimmed`
adds one line saying so and pointing at `/compact`. `/compact` in the composer
and "Compact now" in the context popover call the compact route through main
(`agent:compactSession`); both are off while a turn runs, while a compaction
is going, and before the chat is saved. `/compact <what to keep>` (ATO-661)
sends the text as `instructions`, so the summary keeps it (at most 2000
characters). Words and rules:
[context-compaction.js](renderer/context-compaction.js). The route answers
only when the summary is written, which can take longer than five minutes on
a local model, so main sends it over `node:http` and not `fetch`: Node's fetch
gives up on headers after 300 s with a bare `fetch failed`, and the dropped
request cancels the compaction on the agent's side.

**What each context row is made of (ATO-2453).** The context popover lists
the agent's own `parts` under each row (prompt scaffold sections, built-in
tools, one row per MCP server, the native tool schemas by server), read from
the session row's `contextUsage` or the `/api/context-preview` reply. A click
on an MCP server's row lists its tools, biggest first (8 shown, the rest in one
"+N more" row). On a window of 64k or less, a server (or the built-in tools
while tool search is off) over 10% of it gets one tip, the same rule as the
terminal's `/context`. Layout and words:
[context-parts.js](renderer/context-parts.js).

**The session's model stamp.** The same row carries `metadata.llm` — the
provider and model that session last ran on. It is reported and never applied:
`atag serve` pins its provider at boot, so switching costs a config write plus
a child restart, and a restart aborts every turn this process is streaming,
including ones in chats the user is not looking at. The offer is refused
outright while anything is running. When the stamped provider is gone the
window says so in plain words and keeps the current model. The comparison
is the agent's own: the FULL model id against the provider entry's
`defaultChatModel ?? model`, the pair 0.5.5's `planModelRestore` tests — not
the chip's display label and not the basename, which would read
`openai/gpt-4.1` and `azure/gpt-4.1` as the same model.

**A project's own cloud model (ATO-1148).** A project is a chat's working
folder. On a cloud route, a cloud model picked in the composer's switcher is
remembered for that folder (`<userData>/project-models.json`,
[project-model.ts](main/project-model.ts)) instead of switching the agent:
every turn of a chat in that folder, new chats included, sends
`provider_id` + `provider_model` and the agent runs that turn on it without
touching its config or active model, so other chats keep theirs and nothing
waits or restarts. The chip and the chosen row show the project's model
([project-model.js](renderer/project-model.js)). Local, Custom and Fusion
stay one per agent, and the local model rows say "Local model is shared by
all projects". A remote agent keeps one model for every chat.

**Desktop pet (ATO-2391).** View › Desktop Pet › Show Pet puts a small atom
on the screen, above every app, that shows what the agent is doing: idle,
resting, thinking, working (a tool call), done, failed, or waiting for you.
Off by default; the choice, Do Not Disturb and the spot it was dragged to
live in `<userData>/pet.json`, never in the agent's config. It reads the
frames the main window already gets (`chat`, `approval`) and calls nothing,
so it costs no tokens ([pet-events.ts](main/pet-events.ts),
[pet-state.ts](main/pet-state.ts): priorities, at least 0.7 s per state,
done and failed go back to idle, resting after two quiet minutes). The
window takes clicks only over the sprite and its bubble
([pet-window.ts](main/pet-window.ts)). A waiting request opens a bubble
with the action (the preview's first line, e.g. the command; the gate's reason
on a second line) and Allow once and Deny; the click is handed to the main window, which
answers it with its own card (`answerLive`, [pet-relay.js](renderer/pet-relay.js)),
and only when no page holds the card does main answer through
`agent:approve`'s own function ([pet-answer-relay.ts](main/pet-answer-relay.ts)). Never
Always allow, and never Allow for a question, a high risk verdict, a request
held after outside content (its note shows in the risk line), one with no
preview or a preview the bubble cannot show whole (more than one line, or clipped),
or the categories kept for the full card (`PET_WINDOW_ONLY_CATEGORIES`): those offer
Review. Do Not Disturb hides the bubble and the done / failed flashes.
Settings › General › Desktop pet and the palette's Show / Hide desktop pet
row (ATO-2741, [pet-settings.js](renderer/pet-settings.js)) use the same
toggle as the menu (`pet:setEnabled`), and main sends every change back
(`pet:prefsChanged`), so the switch, the row and the menu checkbox agree;
Windows may have no menu bar. The bubble asks in the card's words ("Allow it
to run a command?", [approval-words.js](renderer/approval-words.js)) and
follows the theme picked in the app, not only the system's.

**"Needs your OK" notifications (ATO-2755).** A chat that stops on an
approval card (or an ask_user question) raises a native notification,
"Atomic Agent needs your OK", with the chat's title and the card's own
question in plain text, and the same words go to the phone push when
Settings › Connections › Phone push is on. One per request id however often
the events stream replays it, none for a request that came while the window
was focused on its chat, and it closes when the request is answered here.
The page describes the card it drew ([approval-notify.js](renderer/approval-notify.js));
main decides ([approval-notify.ts](main/approval-notify.ts),
[approval-notify-ipc.ts](main/approval-notify-ipc.ts)). With no main window
(closed to the tray or the Dock) main words it from the request itself. A
click brings the window up and opens that chat on its card. The switch is
the turn-end one, `tui.notify.enabled`; there is no key of its own.

**Desktop pet, part 2 (ATO-2513).** Turns the desktop did not start (a cron
task, a Telegram message, the terminal on the same agent) show too: while the
pet is up it reads the 25 newest session rows every 5 s (`GET /api/sessions`:
`running` while a turn is in flight, then the status it ended on), skipping
the sessions this window's own turns run in
([pet-outside.ts](main/pet-outside.ts), [pet-outside-poll.ts](main/pet-outside-poll.ts)).
A click on the bubble lets the pet take the keyboard: Tab between the
buttons, Enter is Allow once, Esc is Deny (Hide for a question), with a ring
on the focused button and the keys named under them; it gives the keyboard
back when focus leaves or the bubble goes ([pet-window.ts](main/pet-window.ts)
`keyboard`). Keys answer only the request that was shown when the person
clicked, after it has been on screen half a second, never from a held key;
mouse clicks on Allow and Deny follow the same rule, and the second click of
a double-click never answers;
when the shown request changes the keyboard is dropped and the next one needs
its own click, and main refuses an answer for any request but the one its last
view showed (`petKeyArmed` in renderer/pet.js, `shownId` in main/pet-ipc.ts). View › Desktop Pet › Make Your Own Pet… (also in the pet's
right-click menu, under Pet) makes four pictures from a description with
Studio's image generation, the same Core jobs `image.generate` runs: a
downloaded local model is free, a cloud one shows its price on the Make
button before anything runs ([pet-maker.js](renderer/pet-maker.js),
[pet-maker-logic.js](renderer/pet-maker-logic.js)). They are kept in
`<userData>/pets/<id>/`, the one that shows in `<userData>/pets/selected.json`
([pet-skins.ts](main/pet-skins.ts), [pet-skins-ipc.ts](main/pet-skins-ipc.ts));
Pet in the right-click menu and the dialog switch between them, Delete moves
one to the Trash. The state machine is kept in step with the terminal's
(`src/tui/pet/pet-machine.ts`, `/pet`) by one shared table of cases
(`src/tui/pet/pet-machine.fixture.json`, [pet-fixture.test.mjs](test/pet-fixture.test.mjs)).

**Why not the NDJSON sidecar.** `dist/sidecar/main.js` exists only in a source
checkout, and the shipped single-file binary has no `sidecar` subcommand. A
desktop app has to work against what people installed. The sidecar also has no
config, tasks, sessions or models commands, so it could not fill the window on
its own — and running a sidecar *and* a server over one state directory would
start two task schedulers against the same cron jobs.

## Process model

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- The renderer gets exactly one global, `window.atomic`, built in
  `preload/preload.ts`. No `ipcRenderer`, no `require`.
- CSP: `default-src 'none'`, `script-src 'self'`, `connect-src 'none'` — the
  renderer cannot reach the network at all; every byte arrives over IPC.
  `style-src` allows inline styles because the renderer composes HTML strings;
  all interpolated values go through `esc()`.
- An agent that exits on its own while running is started again
  (`main/agent-auto-restart.ts`, ATO-767): up to three attempts within five
  minutes, after 1 s, 5 s and 20 s, each through `AgentClient.start()`, which
  reaps a previous run's orphan first and never spawns beside a live child.
  The count is forgotten after ten minutes of normal running. A deliberate
  stop (quit, folder change, model switch, Restart Agent Runtime) cancels a
  waiting attempt. A restart that brought it back adds "The agent stopped
  unexpectedly and was restarted." to the chat, and the chat on screen is read
  again: when the agent recorded its last turn as cut off, the ATO-448 Continue
  row goes under it (`renderer/resume-after-restart.js`, ATO-2768; a click, never
  sent by itself). After the third failure the
  chat offers a Restart agent button. Analytics `agent_restarted` with
  `trigger: auto`; the next exit report carries `auto_restart_attempt`. Off in
  a smoke run; `--smoke --smoke-task=767` arms it and kills the agent four times.
- `will-navigate` is cancelled and window-open requests are handed to the
  system browser.
- `before-quit` stops the child and waits for it, escalating to `SIGKILL`,
  so quitting never leaves an orphan holding the port.
- A window whose page crashes (`render-process-gone`, not a clean exit) is
  reloaded by main (`main/render-recovery.ts`, ATO-765): the agent and its
  turns live in main, and the reloaded page takes them back itself
  (`agent:liveTurns`, `agent:replayApprovals`). At most two reloads a minute
  per window; a third crash in that minute asks instead ("The window keeps
  crashing": Reload or Quit). Smoke task 765 crashes the page on purpose.
- A right-click on text the page does not handle itself opens the ordinary
  edit menu (`main/edit-context-menu.ts`, ATO-668): Cut, Copy, Paste and
  Select All in a field, Copy on selected text, and spelling suggestions plus
  Add to Dictionary on a misspelled word. The chat row, file chip and mic menus
  cancel the event in the page, so main never sees those right-clicks.
  Spellcheck is on (system spellchecker) on macOS and Windows and off on Linux,
  where Chromium would download Hunspell dictionaries; fields for keys, URLs
  and paths carry `spellcheck="false"`.
- View has Actual Size, Zoom In and Zoom Out (`menu.ts zoomItems`, ATO-544):
  ⌘ = and ⌘ + zoom in, ⌘ - zooms out, and ⌘ 0 (Ctrl+0, or Numpad 0) is
  Actual Size, as in every Mac app and browser (ATO-900). Toggle Sidebar is
  `⌘ \` (`Ctrl+\`), the page also matching it by the physical key on a
  non-Latin layout. The zoom level is Chromium's own and is not saved by the
  app.

## What is real and what is not

Real, driven by the running agent:

- connection state and working directory
- the file preview panel beside the chat (`renderer/file-preview.js`, main reads every byte in
  `main/file-preview.ts` inside the preview roots). ATO-2445 added: a Parquet file as a sortable
  table of its first 1,000 rows (`main/parquet-preview.ts`, hyparquet; `renderer/parquet-table.js`);
  `src/api.py:42`, `path:42:7`, `path#L42` and `C:\x\y.ts:10` in a reply open the panel on that line
  (`renderer/reply-line-links.js`, `main/line-path.ts`: absolute, `~/`, relative to the chat's folder,
  or the shallowest file in its @-mention listing ending so; `renderer/file-preview-line.js`); **Open in
  VS Code / Cursor / Zed** at that line when one is installed (`main/editor-detect.ts`: PATH, the app
  bundles on macOS, `%LOCALAPPDATA%\Programs` and `%ProgramFiles%` on Windows, the package folders on
  Linux; `-g file:line` for VS Code and Cursor, `file:line` for Zed; `renderer/file-preview-editor.js`);
  and **Compare** next to Reload from disk / Overwrite when the file changed on disk while it was
  edited (`renderer/line-diff.js` makes the diff, `diff-lines.js` draws it;
  `renderer/file-preview-compare.js`). The Files list has **This chat / Project**: Project is the
  tree of the chat's working folder, one folder read when it is opened (`files:tree`,
  `main/project-tree.ts`), without what .gitignore leaves out (`git check-ignore`) or, outside a
  checkout, the mention walk's skipped folders; git marks M / A / R / U / C on files and a dot on
  folders with changes (`main/project-tree-git.ts`); only inside the preview roots, never out of
  the folder by `..` or a link (`renderer/project-tree.js`). A .pptx deck shows its slides as
  pictures (ATO-2410, ATO-2517; `main/slide-render.ts`): LibreOffice's PDF, else Quick Look on
  macOS or PowerPoint on Windows, else (and on a Mac for a deck with charts, which Quick Look
  drops) the app's own pure-JS drawing from the deck's XML (`main/pptx-deck.ts`: shapes, text,
  pictures, tables, charts), marked "Approximate rendering". **Show text** gives the text cards.
- the transcript: your message in a bubble on the right — text-width, capped
  at 480px, with the outgoing-tail corner, the way a chat app draws your own
  side — then the streamed reply, reasoning, and tool cards on the left with no
  glyph beside them. Neither side carries a per-message marker any more; the
  agent's mark appears once, at the end of a turn that has finished, on the
  reply that closes it. A turn is the span from one of your messages to the
  next, and the mark is withheld while the window is streaming, while a turn
  waits on an approval, and for a turn that ends in an abort or a failure.
  Not every system row counts as that ending: the session model stamp, the
  parked-steer recovery and the `steer_undelivered` notice are notes about the
  session appended after a turn that really did finish, they carry `note:true`,
  and the mark steps over them — otherwise reopening a session with a model
  stamp deleted the full stop of the last turn in it, which is the one turn you
  are looking at. A
  turn running under some other origin has no stream here and therefore no
  mark — 0.5.5 exposes no turn controller, the same limit the pulsating sidebar
  dot carries. The visible cost of dropping the per-message glyph is that the
  gap between a turn starting and its first delta is now an empty row: what
  says the agent has begun is the composer's status strip (`Thinking`, the
  elapsed timer and the Stop button), not a mark in the transcript.
  Tool cards, reasoning blocks and approvals keep their own
  check/warn/running glyphs: those describe a call's result, not a message.
  A tool card's args come off the stream (`tool_progress.label`); its result and
  status are filled in from `GET /api/sessions/{id}` once the turn has been
  saved — the stream never carries results, the session store does. The
  duration is the agent's own: the trace row a tool writes when it finishes
  (`tool_invocation.ts`) minus the model completion of that step
  (`llm_completion.ts`), which is the same interval the TUI's live card
  shows. While a call is running the card shows the wall time this window
  observes and the tooltip says so; a session without a trace shows no number
  rather than a zero (the TUI prints 0ms for a reopened session — the store
  stamps one `at` on a call and its result). Durations print as `<n>ms`,
  as the TUI does — also in the inspector's Steps tab, which used to print
  `1.9s` and now prints `1922ms`, and shows the same empty cell (with the
  same tooltip) as the card for a finished call with no trace row, never
  `…`. Long args, summaries and results wrap inside the card;
  nothing widens the transcript. Three or more consecutive calls to the same
  tool fold into one line.
- `/status` (ATO-965, `renderer/status-snapshot.js`) prints a snapshot of
  the turn running in the chat on screen as a system row: what runs now, the
  last result (tool name and how it ended, never its output), whether an
  approval waits on you, time since the send and tool calls so far. Same
  wording as the terminal's and Telegram's `/status`.
- a finished turn folds its steps (ATO-464, `renderer/turn-summary.js`):
  while a turn runs, its reasoning rows, tool calls and approvals are drawn
  live, one by one. Once it has finished, the reasoning rows, the calls and
  the approvals the person answered fold into one quiet line above the reply,
  `Used 4 tools · 12 s` (`Reasoned in 3 steps` when it only thought), with
  the failed calls counted in red (a denied call or one the turn never ran
  is not counted as failed). A click opens the steps under the line,
  which stays where it was; the View menu's Expand / Collapse all tool cards
  open and fold these lines too, and the inspector's Steps opens the turn of
  the card it jumps to. Progress notes, system rows, an approval still asking
  and one the run left unanswered are never folded, and one reasoning row
  alone stays as it is. The time is the turn's wall time as this window saw
  it, or for a reopened chat the steps' measured times added up, and nothing
  when none was measured. Settings › General › Always show steps (off by
  default, kept per window profile like the theme) leaves every finished
  turn open, as before.
- a running turn folds too (ATO-3935, `renderer/live-fold.js`), like Claude
  Desktop and Claude Code: once two of its steps have finished they are one
  line with a summary by kind, `Ran 6 commands, edited 2 files, searched the
  web`, and the step still going is drawn live under it. The line opens in
  place and stays open, also after the turn ends (finished lines use the same
  words). A failure that needs the person and an approval still asking stay
  in sight outside the line. A reasoning row between two calls of one tool no
  longer breaks the `Ran commands · 3 times` fold; it is inside the run and
  drawn when the run is opened. Always show steps turns all of this off.
- file paths and URLs in replies: files are chips that open in the default
  app, with a right-click menu (Open · Show in Finder · Copy Path · Save As…);
  URLs open in the browser. A mentioned path only becomes a chip when it
  carries a 1–6 character extension, so a bare `/path/to/Makefile` or a
  directory stays plain text
- files a turn actually wrote — `os.fs.write`, `os.fs.edit`, `os.fs.patch`
  with `apply: true`, `os.fs.archive.extract`, and the Office writers
  `os.fs.docx`, `os.fs.xlsx` (not `op: read`), `os.fs.write_pptx` (ATO-2409:
  the `path` of the call; they also get a "created"/"updated" row on the
  "Changed files" card, and a bare `sales.docx` in a reply is their chip;
  ATO-2518: an agent that sends `office_file: {path, change}` on the
  `tool_result` frame names the file and the badge itself, and the call's
  clipped label is only the fallback for an older agent) —
  are attached under the reply as a `Saved to <path>` line per file plus a
  chip. The paths come from the
  session store: the call's own args and the tool's own result line (`wrote N
  bytes to …`, the patch report's `✓ <file>` lines, `extracted … to <dir>`),
  each confirmed with `fs.stat` before it is drawn, so a chip is never shown
  for a file that is not there. The strip is cached per turn by the set of
  paths it collected, and a later `os.fs.trash` naming one of them expires that
  cache — a file deleted after the chips were drawn stops being called saved
  instead of keeping a line for something the filesystem no longer holds. A
  card whose status reconciliation never learned (the store did not describe it
  within ~6 s, so the window marked it finished-but-unknown) is never a source
  for the strip: `fs.stat` only proves the file is there now, not that this
  turn wrote it. Nothing else feeds the strip: a path the reply
  merely mentions is an inline chip, not a saved file, and shell redirects are
  not inferred — `os.shell.run` and `skill.run_script` name nothing they wrote,
  so guessing from a command string is out. (`os.fs.trash` deletes and never
  attaches; `memory.*` writes the agent's own store, and `os.git.*` on this
  agent is blame/branch/diff/log/show/status only — those four are the whole
  list of file-producing tools.)
- a deck being built (ATO-2444): each slide `os.fs.write_pptx` lays out
  arrives as a `tool_update` with `slide`, and the running card draws it as a
  small 16:9 sketch in the deck's theme (title, bullets, the layout's shape,
  a box where the picture, table or chart goes), before the approval card;
  `renderer/slide-thumbs.js`. An older agent sends none and the card reads as before;
  a reopened chat draws the strip again from the call's stored arguments (ATO-3039)
- approval prompts, resolved over `/api/approval/resolve`
- installed skills, durable tasks, and sessions — named by their first
  message and opened in full from the sidebar
- **The sidebar is two lists: Tasks, then Chats.** No nav rows, no group
  headers, no "N turns" second line. Tasks is every task the agent holds,
  ordered as the TUI's rail orders it (running, queued, blocked, failed,
  cancelled, completed, then newest first) with `N running` counted over the
  whole list; Chats is the sessions in this workspace with at least one saved
  turn, pinned first and newest first. Both lists ask the agent for its whole
  ceiling — `?limit=200` on sessions, `?limit=500` on tasks — so **Load more**
  pages over the real list rather than over a page the server already cut
  (without a limit `GET /api/sessions` serves 25). A workspace with more than
  200 sessions is cut by the route, not by this window. Each list shows 15
  rows and then a **Load more** button; the lists keep their scroll position
  across renders, so paging does not scroll the new rows away. Each row is one
  line with a dot on the left: *pulsating* = a turn is running there (driven
  by the turn stream's own frames, so an approval or an abort cannot make a
  live turn look finished); *filled* = it wants you — an approval is waiting,
  its last turn failed or stalled, or it has changed since you last opened it;
  *empty* = executed and read. Opening a row marks it read. A waiting approval
  keeps filling its row across a chat switch or a new session — the card
  leaves this view, but the agent is still blocked on the gate; only a verdict
  or the turn's own end clears it. A queued task that has not run yet is drawn
  empty and its tooltip says so — it has not executed, so there is nothing to
  have read. An empty Chats list says `(no sessions yet)`, the TUI's own
  string; an empty Tasks list says `(no tasks yet)` rather than the TUI's
  `(no active tasks)`, because this list is every task the agent holds and not
  the rail's running/pending/recurring projection — "no active tasks" would be
  a claim about a different list. Each chat row has a **…** button (on hover, keyboard
  focus and on the open chat's row) and the same menu on a right-click: Pin / Unpin,
  Mark as read / Mark as unread, Delete… Pinned chats stand in a **Pinned** section above
  Chats, the last pinned on top, and are not repeated below. Pin and read state live in
  Electron's `prefs.json`, not in the agent. **Delete… moves the chat to Trash** (ATO-2332,
  after a confirm; `renderer/chat-trash.js`, `main/chat-trash-ipc.ts`): the chat stays in the
  agent's store, stamped `metadata.trashed` (`POST /api/sessions/{id}/trashed`, so the agent's
  session search leaves it out; Restore clears it), `userData/chat-trash.json` lists it, and it is on no list but the folded
  **Trash** section at the bottom of the sidebar, with Restore, Delete forever and Empty Trash.
  Delete forever is the real `DELETE /api/sessions/{id}`; main runs it on its own only for a chat
  that has been in Trash for 30 days. Deleting the open chat leaves an empty new one.
  The Trash entry keeps where the chat sat (pinned, archived, its chat folder), and Restore, or
  **Undo** on the "Moved to Trash" toast, puts it back there (ATO-2747; a folder deleted
  meanwhile is skipped). Empty Trash says "Deleted 7 of 9 chats" when the agent took only some;
  Trash errors are plain words, with the agent's message logged by main.
  The agent owns the mark (ATO-2474, `main/chat-trash-sync.ts`, `renderer/chat-trash-view.js`):
  its lists, the terminal included, leave a chat in Trash out, and `GET /api/sessions` says
  `trashed` on each row, so a chat restored in the terminal (`/sessions --restore`) leaves this
  Trash on the next refresh. On the first start with this, every chat already in
  `chat-trash.json` is stamped on the agent (`userData/chat-trash-agent.json` records the run).
  A chat's title in the Trash section opens it read only: the composer is one line with Restore.
  Each list header carries a **+** on its own line: the one on Chats starts a
  new chat, the one on Scheduled tasks opens Settings › Scheduled tasks on a new task,
  and on the Scheduled tasks header `N running` sits to the left of it. The head row,
  the lockup and the workspace chip, carries no plus at all; the user asked
  for it there and nowhere else. The dot on a row is a 6px ring seated on the
  label's optical centre rather than on its line box.
  Pinning and the read stamps live in Electron's `userData/prefs.json` — per
  machine, per viewer — because the agent has no route and no store field for
  either, and its `config.json` is the operator's file. On a machine that has
  never run this window every historical chat is therefore unread until it is
  opened; that is honest, not a bug. Under New chat stand two section rows,
  **Scheduled tasks** and **Skills** (ATO-457, the owner's call on U-24): the places
  ⌘ 2 and ⌘ 3 lead to, drawn whether or not any task exists. They open
  Settings › Scheduled tasks and Settings › Skills, the same verbs as the chords, the
  palette and View › Scheduled tasks / Skills, and the row whose tab is open is lit
  (`renderer/sidebar-nav.js`, unit-tested in `test/sidebar-nav.test.mjs`).
  Collapsed — Setup › Hide or show the sidebar, or a window narrower
  than 1000px — the two lists stay as a column of small discs, each holding
  the first letter (or emoji) of the row's title with the status dot as its
  badge (ATO-538), so rows differ at a glance; the tooltip still names
  the row, so the rail is still a way back into a chat. The rail draws no
  text at all (ATO-900): every row, New chat, Tasks, Skills, Images, Video and
  each chat, is the same 32px cell on the rail's centre line; Studio's header
  word gives way to the hairline the lists use between them; a list header
  with a **+** (Tasks) keeps just that plus, and one without (Chats, Pinned)
  folds away. Smoke `chromeTest` reads `window.__railFit()` on both the
  collapsed and the narrow-window rail: nothing past the 52px edge, no label
  on screen, one cell size on one centre.
  Expanded, the sidebar reaches up into the 52px title band (the Atomic Chat
  layout): its top row (`.sb-top`) has the macOS traffic lights on the left
  and two 32px icon buttons on the right, Search (the palette, ⌘ K) and the
  sidebar toggle; the row is the drag handle, the buttons are not, and the
  toolbar starts past the sidebar (`#toolbar.sb-open`). Collapsed, both
  buttons stand in the toolbar next to the lights; there is no Search pill.
  Smoke task 114 covers the layout. The sidebar button glows in the accent
  (`.iconbtn.on`, the same treatment the Inspector and Console buttons use)
  while the sidebar is expanded, and *expanded* is the conjunction of both facts — the flag and the
  breakpoint — so the glow cannot lie on a narrow window. Below 1000px the
  media query pins the 52px rail whatever the flag says; there the button and
  ⌘ \ open the full sidebar as a **drawer** over the content (ATO-538; it used
  to be disabled, which left a 940-1000px window with no chat list at all).
  The drawer keeps the rail's 52px in the layout, so the content does not
  move, lights the button while it is up, and closes on a pick inside it, a
  click outside it, Escape, ⌘ \ again or the window growing past 1000px; the
  collapse kept for a wide window is left as it was. The tooltips in that
  corner are `Hide sidebar (⌘ \)` and `Console (⇧ ⌘ Y)` — the spellings the
  shortcuts sheet ships, because a toolbar where one chord reads `⌘ \` and its
  neighbour *Ctrl+Shift+Y* is worse than either spelling alone.
- **What the sidebar cannot know on 0.5.4.** `GET /api/sessions` never
  reports `running`: the store is written only when a turn ends, and no route
  exposes the turn controller. So the pulsating dot means "a turn started in
  *this window* is streaming", and a turn running for some other origin (a
  scheduled task, Telegram, another HTTP client) shows only when it raises an
  approval — which fills the row. Nothing is invented to cover the gap.
- **The transcript holds its pixel scroll position across renders**, which is
  a deliberate divergence from the TUI's bottom-anchored offset: the user
  asked for the scroll not to move when a card is folded or a re-render lands,
  so the desktop restores `scrollTop` instead of re-anchoring to the bottom.
  The sidebar's two lists are restored the same way and for the same reason.
- the model selector: backend, provider and model chips, each opening one
  pane, with the TUI's rows (cloud → local, `N providers ready` /
  `llama.cpp managed here`, provider rows `model` / `default model` /
  `no API key`, then the TUI's trailing rows — `Add a new provider · opens
  the wizard` and, on the local model pane, `Download more models… · opens
  the local models pane`). The model chip reads `download model` whenever
  the local route has nothing on disk, before it names the managed model,
  as the TUI's does. Switching backend, provider or model is the TUI's own
  decision logic (`activateCloud` / `activateLocal` / `selectChatModel` /
  `triggerLocalChatModel`) ported into `desktop/main/backend-switch.ts`:
  the same whole-file config writes as `src/tui/persist-llm-provider.ts`
  and `persist-user-local-models-config.ts`, the same daemon side effects
  (`atag models start|stop`; a switch to cloud stops only the chat server with `models stop --chat-only` and keeps the embedding server and hybrid recall, ATO-377, while an older agent without that flag stops both and hybrid recall goes off), the same
  `runtime_info` lines in the transcript — followed by an `atag serve`
  restart, because the running agent pins its provider at boot and 0.5.4
  has no reload route. A switch is refused while a turn is running (the
  restart would abort it). Picking a cloud model applies and closes before
  the write confirms; picking a local model keeps the popup open until the
  daemon has answered.
  On the local and cloud routes (not Fusion, not the custom server) the model
  pane is grouped (ATO-730): the current route's group first with its rows as
  before, then `On this computer` (downloaded local models) and one group per
  cloud provider with a working key. Each cloud group loads its catalogue when
  the list opens and shows its own `loading…` or `could not load` line, so one
  slow or refused provider never holds up the others; the search filters every
  group. A cloud row is written to its own provider (`row.provider`), never to
  the active one.
- the TUI's pre-turn gate for the managed local route: with no local model
  selected, or one that is not on disk, the turn is refused with the TUI's
  text and the message goes back into the editor (`… (message returned to
  the editor)`); a message drained from the queue is dropped with a preview
  instead, as the TUI does; with a fallback chain the turn runs under the
  TUI's notice; a pull in flight shows its percent and bytes from the CLI's
  own progress line. When the disk snapshot itself cannot be read (`atag
  models list` failed) the turn is sent and the transcript says so — the
  TUI stats the disk directly and never has that case.
- first-run setup (cloud provider or local model, the TUI's two writes and
  copy). One desktop addition: choosing **Local models** on an install that
  already has a cloud `llm` block moves `llm.activeTextProvider` to
  `local-llama` (the pick goes through `selectLocalModel`, which is where the
  route moves and the daemon starts). The TUI's onboarding never calls
  `setActiveText` — its route lands on `local-llama` only because a fresh
  install has no `llm` block — so on the TUI the same choice on such an
  install leaves the cloud route active until the composer chip is used.
- the choose screen has three cards that do not mix (ATO-816): **Local
  models** downloads a model, **Cloud models** lists API keys and
  subscriptions only, and **Custom** lists what you already run: the apps on
  this Mac (Atomic Chat, Ollama, LM Studio), a **llama.cpp server** (the URL
  step, `custom_chat_url`) and any OpenAI-compatible URL. Both lists are the
  same provider step (`cloud`); Back from the URL step returns to the Custom
  list. A click scenario that wants Ollama clicks **Custom**, not
  **Cloud models**. The terminal's own wizard is unchanged.
- model servers already running here (ATO-2489, `renderer/local-servers.js`
  for Settings, `renderer/local-servers-setup.js` for the setup step,
  `main/local-servers-ipc.ts`): the app runs `atag local-servers --json`, the
  core's own probe (Ollama on 11434, LM Studio on 1234, the Llama app or a
  llama-server on 9931, 800 ms each). When one answers, the Custom card says
  `Found running here: Llama app, Ollama.`, the cursor starts on it, and
  Custom opens the `found_server` step: every server found (a choice when
  several run) with its models and what is loaded, then **Something else**
  for the full Custom list. A pick goes the usual way: Ollama and LM Studio
  open their preset row on the Custom list and check it at once (no key),
  the Llama app opens the llama.cpp address step with its address filled in.
  The closing line then says `Ollama connected`. Settings › Local lists the
  same servers under **Running on this Mac** with Use / Switch to it / In
  use and Check again. An agent without the command, or an app connected to
  an agent on another computer, shows nothing.
  Manage on an Ollama or LM Studio row (ATO-2490): see "Ollama and LM
  Studio models, managed and used here" below.
- the add-provider wizard: the TUI's kind list (nothing preselected) → key /
  base URL → verification by listing the provider's models under that key →
  saved, activated, and a default model picked
- the context gauge, measured from the agent's trace after each turn, with
  the TUI's one control: tasks per turn (`agent.conversationMaxPairs`, 1–100)
- the context BEFORE the first message. The TUI shows nothing until the loop
  emits `prompt_built` (its panel says "context · not measured yet"); the
  desktop instead draws a labelled projection from data the installed agent
  already produces: the turn-0 `prompt_captured.tokens.stablePrefix` of the
  newest trace built in this workspace, the draft counted with a port of the
  runtime's own `estimateTokens`, the window from the provider catalogue
  (`atag models search --json`) or llama-server `/props`, and
  `localModels.completionMaxTokens` as the reply reservation. The chip keeps
  a `~`, a hatched gauge and the word "projected", and the panel names the
  baseline session and its age, until the first turn's trace (or the branch
  route below) replaces it. No trace on the machine → the TUI's own
  "not measured yet" copy, chip hidden; no catalogue answer → "window
  unknown" — never 128k, never the 6000-token sanity constant.
- coding modes default / plan / auto / bypass, applied live through
  `/api/coding-mode` exactly as the TUI's `onCodingModeChanged` does — the
  runtime's ladder and plan flag move, `config.json` is untouched. The Privacy
  pane shows the persisted baseline read-only; the chip is the one approval
  surface, as in the TUI since PR #303. The route holds the chosen stance in
  the closure its GET and POST share, because `resolveCodingMode` is not
  injective and the live switches cannot be read back as the mode that set
  them. Inference survives as the boot seed only, so an agent started with
  `--no-approval` opens honestly — with the consequence that **at
  `agent.approvalLevel: 5` the seed reports `bypass`, so the chip opens red
  until a mode is chosen.** At that base `default`, `auto` and `bypass` are
  also behaviourally identical (the ladder is already at maximum and only
  `plan` changes anything), which the popover says in as many words; lower
  `agent.approvalLevel` to make the modes differ.
- **the plan hand-off bar**, a port of `src/tui/components/plan-handoff.tsx`.
  A plan-mode turn that finishes with a reply ends in three controls under that
  reply — `▶ run it · auto`, `▶ run it · bypass permissions`, and a quiet
  `✕ dismiss plan` — plus the TUI's own sentence saying the third option is
  still to type. Enforcement itself is the agent's and needed nothing here:
  `runPlanModeGate` refuses every mutating tool before dispatch, which is why a
  plan turn ends in a proposal rather than a run of commands. The two run
  buttons **await** the mode change and send only once the agent has confirmed
  it — stricter than the TUI, which dispatches both in one tick — and the
  message then goes through the ordinary submit path, so the bubble, the
  history, the busy gate and steering all behave. Dismiss deliberately stays in
  plan mode: rejecting a plan rejects that plan, not the act of planning, and
  dropping out of plan mode there would hand the agent its tools back at the
  moment you said no. The offer is retired by the next turn, by any mode change
  away from `plan`, by dismiss — and, unlike the TUI (whose `session_switched`
  reducer forgets to, so its bar re-attaches to another thread's transcript),
  by a session switch — including a switch made *while* a run button's mode
  POST is still in flight, which cancels the send and says which stance the
  ladder ended on. At `agent.approvalLevel: 5` the two run buttons resolve to
  the same stance, and the bar says so where the choice is made.
- **a message typed under an open approval is a message, not the verdict**
  (ATO-227, a deliberate divergence from the TUI's `src/tui/submit-handler.ts`,
  which denies the call with the typed words): Enter steers it into the running
  turn, or queues it as the next turn when the turn cannot take it, and the card
  keeps waiting for Allow once / Deny (⌘↩ / ⌘.). The agent reads a steer at its
  next step, which comes once the call is answered. A verdict never carries
  words. The card's footer and a toast say so on screen.

Honestly degraded, and labelled as such in the UI:

- **Coding modes need an agent that has `/api/coding-mode`.** That route is
  added in this branch (`src/http/route-coding-mode.ts`); a binary without it
  answers 404 and the chip prints `mode —` rather than naming a stance the
  agent does not have. The same blank stands before the first GET has come
  back, and after one that failed: `default` is the seed this window starts
  on, not an answer, and at `agent.approvalLevel: 5` the live stance is
  really `bypass` — so the chip names a mode only once the route has
  confirmed one. The desktop prefers `~/atag-agent/bin/atag` for
  exactly this reason (see *Packaging* below). The plan hand-off rides on the
  same route, so a binary without it draws no bar at all: with no plan mode
  there is nothing to hand off from.
- **No session-wide approval grants, and no target-path retargeting.** The TUI
  offers both (`[s]` allow-category, `[a]` allow-shape, `edit target path…`)
  because it reaches the gate in process. On the wire, `ResolveBody` in
  `src/http/route-approval.ts` is `{approvalId, decision, reason}` and
  `parseDecision` maps the decision to a bare boolean — nothing can carry a
  grant scope or a `pathOverride`. So the card draws Approve / Deny / Abort and
  says why, rather than a button it cannot honour; the `s` and `a` keys that
  used to fire a grant-shaped verdict were removed for the same reason. Loosen
  the standing stance with the mode control in the composer instead.
- **Where the approval surface still diverges from the TUI's, field by field.**
  Three differences remain after the parity work above, none of them accidental:
  (a) the desktop's Category row adds which mode would run the request
  unasked (`in Auto mode this runs without asking` for level 2,
  `runs without asking only in Bypass mode` above it), which the TUI's modal
  has no counterpart for. It names the mode, not the level, because the
  composer's mode control is the only stance the desktop shows; the agent's
  level number stays in the row's tooltip.
  (b) the TUI closes its modal with a muted `esc abort run · ctrl+c stop
  everything` line; the desktop draws an **Abort run** button with an `⎋` keycap
  instead, and has no ctrl+c equivalent — there is no run to interrupt from a
  window that is not a terminal. (c) deny is `n` here and `ctrl+d` in the TUI.
  Both are guarded (the desktop's letter keys are dead inside any text field),
  and `n` is what the card's own keycap prints, so the key and the label agree.
- **The plan chords are dead inside the composer.** `ctrl+y` / `ctrl+b` /
  `ctrl+d` fire the bar's three verbs everywhere else, as in the TUI, but not in
  a text field: macOS binds all three inside a Chromium textarea (back a
  character, yank, delete forward), and a run in bypass-permissions mode is not
  something an ordinary editing keystroke may start. This is a deliberate
  divergence from the TUI, where Ink has no such bindings.
- **The plan hand-off is live-turn only.** It is raised off the turn's own
  terminal frame, so a plan-mode turn that finished in another chat, or under a
  scheduled task, leaves nothing to hang it on: the store records no "this turn
  ran in plan mode" fact (plan mode is process state, deliberately not
  persisted), and inferring one from the reply text would be fabrication. It
  therefore disappears on reload; the mode chip and a typed instruction are the
  fallback, exactly as before.
- **The exact pre-message breakdown needs `POST /api/context-preview`,** a
  route added in this branch (`src/http/route-context-preview.ts`): the
  runtime builds — never runs, never persists — the prompt the next turn
  would open with and reports it through the TUI's own
  `contextUsageFromPrompt`. The installed 0.5.4 answers 404, which the
  desktop caches per connection and falls back to the trace projection.
- **Telegram pairing in the app needs `/api/telegram/pairing`** (ATO-859,
  `src/http/route-telegram-pairing.ts`). An agent without it answers 404; the
  Telegram tab asks once per visit and then shows `TG_PAIRING_NOTE` (update the
  agent, or quit the app and pair under Integrations › Telegram in `atag tui`)
  instead of a Pair button.
- **Session grants.** The card offers Allow once and Deny, plus Allow in this
  chat (ATO-473) for a shell command the agent names a shape for (the binary,
  `git`; never `bash -c`). That sends `allow-in-chat`, the agent's shape grant
  for the rest of the chat, and is drawn only when `/api/capabilities` lists
  it in `agent.approvalDecisions`. An agent that answers it with a 400 gets
  `allow-once` instead, and the card says the chat part did not happen.
- **An outdated Claude Code / Codex CLI is said in the chat.** The agent
  sends `event: cli_outdated` once per session when the CLI is older than it
  supports (core ATO-2523); `renderer/cli-outdated-line.js` puts one line
  before the reply with the update command as code (no Homebrew on Windows).
- **Subscription-CLI providers** (`claude-cli`, `codex-cli`) are in Add
  provider with the TUI's labels. They have no key screen: the step says the
  signed-in CLI runs on the user's plan, warns when `ANTHROPIC_API_KEY` /
  `OPENAI_API_KEY` is set (the CLI may then bill per token), and saves the
  entry the TUI writes (`kind: "subscription-cli"`, `subscriptionCli.cli`,
  Claude's default `sonnet`, no model for Codex). Their model list never goes
  to the network: main answers it from `main/subscription-cli-models.ts`, a
  copy of the agent's Claude list. Installed and signed in come from the
  CLI's login file (`main/subscription-cli-detect.ts`, ATO-756), and then,
  once per pick and kept for the app's session, from the CLI itself
  (`main/subscription-cli-live-check.ts`, ATO-1684): `claude auth status` or
  `codex login status`, and one tiny one-turn `claude -p` only for a Claude
  Code too old to have the status command. A dead login shows the Sign in
  step right away; a check that fails or hangs never blocks the step.
  Switching the chat to a saved one in the composer's model menu asks the
  same kept check (`renderer/subscription-switch-check.js`, ATO-2463): a dead
  login opens the same step in the menu (Sign in, the command with Copy),
  or a toast with the command when the menu has closed. Signing in there
  closes the step without rewriting the saved entry.
- **The palette search forgives.** ⌘ K ranks commands, Settings sections,
  chats, tasks and skills with `renderer/fuzzy-match.js` (ATO-669): exact,
  prefix, word prefix or slash alias, substring and context matches keep
  their old order, then a subsequence match scored by fuzzysort ("mdl" finds
  Models, "prvcy" Privacy), then a one-typo match ("modles"). fuzzysort is
  vendored in `renderer/vendor/` because the renderer loads plain scripts.
  The chats still fold to five plus an "N more chats" row.
- **Formulas and diagrams in replies.** `$…$`, `$$…$$`, `\(…\)` and `\[…\]`
  are drawn with KaTeX and a closed ```mermaid fence with Mermaid
  (`renderer/rich-blocks.js`, ATO-1140). Prices stay text: on Pandoc's rules
  there is no space just inside either `$` and the closing one is not followed
  by a digit or a letter. Both libraries are npm dependencies copied into
  `out/renderer/vendor/` at build (`scripts/vendor-math.mjs`) and loaded the
  first time a reply needs them; a drawn block is kept across stream frames by
  its `data-morph-keep` key, and an open fence stays code until it closes.
- **Settings is the TUI menu.** The bottom-left gear (and ⌘ , and Escape with
  nothing else on screen) opens the menu tree from
  `src/tui/menu/menu-registry.ts` with the Manage tabs on the right — minus the
  `Go` group and its `Observe` submenu, which the user asked to remove.
  Manage's eight children are a top-level `Manage` group instead, keeping their
  labels and chords, so the group list is Manage · Session · Model · Run ·
  Setup · Help · Danger zone. Nothing became unreachable (Run is ⌘1 and the
  palette; Feed/World/Reasoning are the inspector button, the palette and the
  slash verbs; Logs, LLM logs and the debug pane are ⌘⇧Y and the console's own
  Agent/LLM segment) — the smoke asserts each of those routes and each of the
  eight surviving chords rather than leaving it a claim — but six `ctrl+g`
  chords — r, f, w, e, o, L — are dead and silent. Escape is the LAST branch of
  the key handler: scroll-to-bottom, abort, the toast pop and every
  overlay/palette/slash/approval/per-tab Escape still outrank it, and a
  half-written composer draft is left alone. During first-run onboarding
  Escape is deliberately inert: the wizard has no cancel, so the key neither
  dismisses it nor stacks the menu on top of it.
  Menu verbs the desktop cannot do (new terminal window, mouse, debug
  bundle, queued messages, uninstall) keep their TUI label with a
  "not available in the desktop" note; `Steer the running turn` is live and
  puts the caret in the composer, which is where steering happens. The
  `ctrl+g <key>` chords in the menu
  column are bound: ctrl+g arms the prefix for 1.5 s, the next key runs that
  node. The diagnostics line prints the TUI's
  null form (`llm — · step —`, `kv —`) for the process metrics this window
  does not have; the tool counters come from the open session's store rows.
  The Privacy tab shows the effective `analytics.enabled` (the schema default
  when `config.json` has no key, read with `atag config get`), as the TUI does.
  Under Privacy Shield, a names row (ATO-2527,
  [privacy-names.js](renderer/privacy-names.js)) switches
  `privacy.shield.localNames` through `POST /api/privacy-shield` and says which
  model on this computer reads the text; with none set up it says only emails,
  phones, cards and keys are hidden and links to Models › Local models. An
  agent without the switch gets a disabled row that asks for an update.
- **Scheduled tasks** (one name in Settings, the sidebar, the View menu, the
  palette and Import, ATO-2743; the palette still finds it by "cron", "jobs",
  "schedule", "automation" and "webhook", and has a Webhooks row for the
  section's Webhooks pane) start in plain words (ATO-519): New task asks one sentence, such
  as "every weekday at 9, send me a summary", and sends it as the first message
  of a new chat, where the agent schedules it with its own `tasks.cron` /
  `tasks.schedule` tools ([task-ask.js](renderer/task-ask.js)). **Set up
  manually** opens the cron / interval / at form, which creates through
  `atag task create` (POST /api/tasks on 0.5.4 takes no schedule). Cancel goes
  through `DELETE /api/tasks/{id}` and run-now through
  `POST /api/tasks/{id}/run`; the form's Next runs preview is the agent's own
  cron-parser. With no tasks at all the list hides its filters and search.
  The firings feed is not exposed by the HTTP API, so the task page has no
  Recent firings section.
- **Skills** in cloud mode read the selected session's live workspace catalog
  through HTTP, including `.agents`, `.claude`, `.cursor` and `.pi` skills,
  disabled reasons and the chosen source directory. Before the first message
  the API previews an unsaved session in the startup workspace. Late catalog
  or detail responses cannot replace a newer session's view. Choosing another
  startup folder in cloud mode opens a new chat; existing conversations keep
  their original working directory. Enabled skills
  appear in slash completion and the command palette; submitting `/skill-name`
  rechecks availability before sending the normal `skill.view` instruction.
  The Skills detail offers workspace and global controls (`e` toggles the
  workspace, `g` the global setting); `p` and the toolbar button toggle all
  project sources. Cloud settings apply on the next request without restart.
  Local mode retains `atag skill list`, global toggles and restart semantics.
  Project skills are read in place. Remove project copies from the source
  directory shown in the detail. Global uninstall and Skills Hub behavior
  retain their existing HTTP/CLI paths.
- **Show once** (ATO-2401, macOS, local agent only) is the Record card above
  To review (the learned-drafts group, called Pending review before ATO-2499). Nothing listens until Record is clicked; while it records,
  the card turns red and a menu bar item says "● Recording steps" (one click
  stops and saves, its right-click menu also discards). It stops on its own
  after 10 minutes or 200 steps, and on quit without saving. Clicks (the
  app, the window and the Accessibility name of the control), shortcuts and
  action keys are kept; typed characters never are (a run of typing is one
  "type the text here" step), nor anything in protected apps (the agent's
  screen guard list plus password managers by name), nor control labels in
  browsers. No screenshots unless switched on (below). Stop compiles the steps into a SKILL.md
  (`main/show-once-skill.ts`, replayed with the os.screen tools) and saves it
  as a learned-skill draft in `<stateDir>/skills-pending/<id>/`, where
  To review shows, approves or discards (deletes) it through the
  agent's own `atag skill learned`. Needs Accessibility for Atomic Agent;
  the listener is uiohook-napi, whose macOS prebuilds ship for this. The
  saved note offers Show in Finder for the draft's folder (its path only on
  hover); an empty recording points at Privacy & Security › Input
  Monitoring (ATO-2744).
  ATO-2499: what was under each click and key comes from one resident
  Accessibility helper, `native/atomic-show-once.swift` (built with the Fn
  watcher by `scripts/build-speech-helper.mjs`, skipped with the speech
  helper under `ATOMIC_SKIP_SPEECH_HELPER=1`; `Resources/native` when
  packaged). Its AXObserver on the frontmost app adds menu commands
  (File > Export To > PDF, replacing the clicks that opened the menu) and
  window titles (where a step happened, what came to the front after it;
  never in browsers). Without the helper each event asks osascript once,
  as before, with no menu commands or titles.
  Two switches under Record (`userData/show-once.json`): **Tidy the draft**
  (on) sends the step lines as text to the chat model through the agent's
  `POST /api/complete` once after Stop (`main/show-once-tidy.ts`,
  `show-once-finish.ts`); it writes the title, description, a summary and
  what to ask the user for, never the steps, and on any failure the draft
  stays as recorded. **Save a picture of the window after each step** (off)
  takes a `screencapture` of the window by its window id, never a screen
  rectangle, so only with the helper (Screen Recording needed; never
  browsers or protected apps) into the draft's `snapshots/`, shown in its
  preview under To review and deleted with the draft
  (`main/show-once-snapshots.ts`, `renderer/show-once-draft.js`).
  Replay check: each step of the SKILL.md ends with a "Check:" line (the
  window that should be in front after it, from the recorded titles), and
  the replay rules stop at the first step that does not match and say
  "Replay stopped at step N of M: expected ..., saw ...". **Test skill** in a
  recorded draft's preview opens a new chat whose first message is a dry run
  of the draft (it is not installed yet, so its text goes along).
  Windows and Linux (ATO-2499): the same uiohook-napi listener (its Linux
  prebuilds now ship), and the tray icon instead of the menu bar item.
  Windows asks one resident Windows PowerShell (`main/show-once-win.ts`,
  same line protocol as the helper) for the window under a click or in
  front (user32), its title, and the UI Automation control there (type,
  name, password or not; never its value). Linux on X11 asks `xdotool`
  per event (`main/show-once-linux.ts`) for the window in front, its title
  and process, with no control names. Wayland, or no `xdotool`, shows why
  in place of the Record button (`main/show-once-platform.ts`). No step
  pictures off macOS. Off macOS the os.screen tools only capture, so the
  SKILL.md tells the agent to walk the user through each step and check a
  capture after it.
- **Memory** reads `<stateDir>/memory.sqlite` read-only (`sqlite3`, falling
  back to `node:sqlite`) with the stores' own statements, named and
  parameterised in the main process — the agent has no memory route.
- **MCP** rows come from `mcp.servers` in `config.json` plus the
  `mcp.<name>.*` tools registered with the agent; there is no MCP status
  route, so an enabled server's state reads `—` (never an inferred up/down)
  and resources/prompts say they are not exposed. Add and remove rewrite
  `mcp.servers` through the whole-file `atag config set` and offer a restart.
  The Add box takes JSON, a command line (`npx -y @scope/server-x ~/Docs`,
  `KEY=value` prefixes become `env`, `claude mcp add …` lines too) or an
  http(s) address (`/sse` paths are SSE, others streamable HTTP), shows what
  it understood with an editable name, and writes the same entry either way
  ([mcp-smart-add.js](renderer/mcp-smart-add.js), ATO-510).
  Above the box, the built-in server catalog by shelf fills it with a
  server's config and names the `<your ...>` values to replace
  ([mcp-catalog.js](renderer/mcp-catalog.js), a copy of
  `src/mcp/mcp-catalog-data.ts` checked by its test, ATO-1131).
  An address, a command or JSON typed into the catalog search shows one card
  above the results: the catalog's own card when it is a catalog server, else
  "Add <host>", which opens the custom step with the text already in the box
  ([mcp-catalog-search.js](renderer/mcp-catalog-search.js), ATO-3916).
- **LLM** is the TUI's four panes. Local rows come from `atag models list`
  minus the ids `models list-embeddings` lists (the chat route never picks an
  embedding model, and which models those are is a fact the CLI publishes —
  the desktop no longer guesses it from vendor words in the id) plus
  `models list-embeddings` itself for the embedding block, the route card's daemon line from
  `atag models status` (the local route's model too — the desktop has no
  `/props`); Enter downloads / selects / starts through `models pull`,
  `models use`, `models start|stop`, `s`/`d`/`E`/`B`/`U`/`G` through the
  matching `models` subcommands and `localModels.managed.autoUpdate`, `L`
  tails `<dataDir>/llama-server.log`.
- **The memory model's card** (Settings › Models › Embedding models,
  ATO-900) says what a click did on the card itself, not only in the status
  line at the top: Starting… with a spinner while the step runs or the server
  loads, Running with the selected radio once its server answers, Not
  running / Off / Not downloaded for a picked model that waits on the row's
  Start / Turn on / Download, Failed with the reason and Retry when the step
  did not go through, and Engine not ready with Download again when the local
  engine failed. The mapping is [memory-model-card.js](renderer/memory-model-card.js);
  after a step the list is read again for up to 30 s while the server loads.
- **Start on the local model** (Settings › Models › Cloud › Advanced ›
  Fallback chain, under "Use local models as the last resort"; ATO-2434)
  is `llm.fallback.localFirst` (default off; the agent side is
  `src/llm/docs/fallback.md`). On, a chat turn whose active provider is a
  cloud one starts on the local model and goes to the cloud only when the
  local one fails. It writes the whole `llm.fallback` object through the
  same `config set` as the chain, so the chain and the last-resort switch are
  kept, and says the change applies after Restart Agent Runtime (serve keeps
  the config it booted with). It is off and disabled, with the reason under
  it, when no local model is set up (no `llama-server` provider, or a managed
  engine with no model chosen) or no cloud provider is configured; a switch
  that is already on can always be turned off. A failed write says "Could not
  save this setting" with the agent's words behind Details
  ([local-first-switch.js](renderer/local-first-switch.js)).
- **The local-model recommendation** ranks that catalogue against the machine
  it is running on, in the first-run picker and in Settings › LLM › Local, off
  the same two functions (`fitFor` / `orderModelsByFit` in `renderer.js`) so
  the two surfaces cannot disagree. `atag models list` prints no description
  and no RAM figures and has no `--json`, so `desktop/main/model-catalog.ts`
  vendors `description` / `minRamGb` / `recommendedRamGb` / `fileSizeGb` /
  `supportsVision` / `recommendRank` / `tag` / `uncensored` from `src/local-llm/catalog/models-catalog.ts`
  and `modelsList()` joins them on by id. `app:hostRam` (`os.totalmem()`) is
  the other input. A model whose `recommendedRamGb` the machine meets runs
  comfortably; between `minRamGb` and `recommendedRamGb` it is a tight fit and
  says so; under `minRamGb` it is shown as out of reach with the RAM it wants
  and is NOT offered as a choice in the wizard — no cursor position, no tab
  stop, nothing to click. The best fit — the best-ranked model in the
  catalogue's `recommendRank` order (the agent's `recommendedModelFor`,
  ATO-817) that runs comfortably, never a reduced-refusal one — carries
  `★ best fit for this machine`. A reduced-refusal model stays in the list, last in its fit band,
  with a "Fewer refusals" badge whose tooltip says in plain words that it
  gives fewer safety refusals (ATO-449). A model in the catalogue's 4B class (`recommendedRamGb ≤ 8`) says
  plainly that it is small and will get more wrong, which on a weak machine is
  exactly the model being recommended. An id the vendored table does not know
  — every `custom-…` model added from Hugging Face — renders with no blurb and
  with its RAM figure labelled an estimate (the agent's own size rule,
  `ramEstimateFromSize`); nothing is invented for it, and
  the smoke asserts the two id lists agree so the copy cannot rot in silence.
  ATO-1410: a bare "Needs N GB" is always `recommendedRamGb`, the figure the
  terminal prints too, and a model is named by its catalogue name without
  the "GGUF" tail in both clients. Those rules are
  `main/model-memory-words.ts`, a byte-for-byte copy of the agent's
  `src/local-llm/catalog/model-memory-words.ts`;
  `test/model-catalog-drift.test.mjs` compares that copy and every vendored
  field (names and both RAM figures included) with the agent's source, and the
  smoke compares names and RAM figures with `atag models recommend --json`.
  Driven on three machine sizes by `npm run drive:models` (68 GB real, 8 GB
  and 4 GB simulated with the test-only `--fake-ram`).
- **A model under `minRamGb` asks first** (ATO-337, `modelRamWarning` in
  `renderer.js`). Settings › LLM › Local still lists and downloads it (an
  operator may provision for another machine), but Download, select or Start
  on it opens "Not enough memory for this model" with the memory it needs,
  the memory here and the best model that runs here: Cancel, Use that model,
  or Download / Run anyway. The composer's picker (it lists such a model only
  once it is on disk) warns in a toast on the first pick and runs it on the
  second. "Anyway" holds for that model for the session. Only catalogue
  figures warn, never a size-based estimate.
- **`a add from hugging face`** is live. The installed agent exposes no way
  to add one — `atag models --help` has no `add`, there is no HTTP route,
  and the agent's own `resolveHuggingFaceGgufChoices` has callers only
  inside `src/tui` — so `desktop/main/huggingface.ts` is a vendored port of
  `src/local-llm/huggingface-{ref,api,fit,model-def,resolve}.ts` plus a trim
  of `download-file.ts`, with the source paths in its header. It is a copy
  because the desktop is a separate CommonJS project that compiles only its
  own two directories; it will drift when the agent's copies change, and the
  smoke's verbatim copy assertions are the only alarm. The reference is
  parsed and the repo listed in the MAIN process (the renderer's CSP is
  `connect-src 'none'`), the chosen file becomes a `LocalModelDef` from the
  ported `buildCustomModelDef` and is spliced into `localModels.customModels`
  with the whole-file `atag config set`, and the weights then come down
  through the existing `atag models pull <custom-id>` → `cli:pull` banner
  unchanged. Errors from the parser and from huggingface.co are shown
  verbatim, because they are written for this screen. The RAM line warns and
  nothing more: weights larger than physical memory still start, mapped from
  disk. `atag models pull` fetches **weights only**, so the projector of a
  vision repo is downloaded by this window afterwards, on the same banner
  with the TUI's `<name> (mmproj)` phase label, and auto-activation waits for
  it — `models start` appends `--mmproj` only when the file is already on
  disk, so starting the daemon first would give a silently text-only daemon.
  If the projector download fails or is cancelled the model is **not**
  activated at all: the weights are on disk and the pane says so, rather than
  starting a daemon that would serve a vision model text-only.
  Catalogue vision models take the other route (ATO-1331): main adds
  `--mmproj` to every `models pull` of one (`pull-projector.ts`), so weights
  and projector share one bar and one Cancel.
  **Hugging Face mirror.** The listing and the projector honour the same
  endpoint as `atag models pull`: `HF_ENDPOINT` in the environment, then
  `HF_ENDPOINT` in `<stateDir>/.env`, then `localModels.download.hfEndpoint`
  in config.json, then huggingface.co (`main/hf-mirror.ts`, with the port of
  `huggingface-endpoint.ts` in `huggingface.ts`). Stored definitions keep
  canonical huggingface.co URLs; only the request is rewritten. The Hugging
  Face card and the wizard's Hugging Face step both carry a "Hugging Face
  mirror" field that writes the config key through the whole-file `config
  set`, refusing anything that is not an http(s) origin; empty writes the
  default. An unreachable huggingface.co says where that field is.
  **Per-quant badges (ATO-450).** Main rates every listed quant with
  `main/quant-fit.ts`, a port of the agent's `quant-fit.ts`: Fits well /
  Tight fit / Too big, a speed line labelled "estimate" (Apple Silicon only,
  from the chip's published memory bandwidth; off a Mac this process cannot
  see the GPU, so the fit goes by RAM and no speed is shown), and the pick:
  the most precise 4-bit-or-more quant that fits and answers at 20 tok/s or
  more, moved to the front so both pick lists open on it as "Recommended".
  **Experts in RAM (ATO-2455).** The agent sees the GPU, so main reads its
  `models recommend --json` once in the background (`main/moe-fit.ts`): a
  mixture-of-experts model that overflows a GPU with memory of its own, or on
  a Mac the share of RAM the GPU may use while RAM still holds it all
  (ATO-3939, core #2206), gets "Fits, experts in RAM" on its Local models row (with the
  agent's speed estimate in the tooltip) and on its Hugging Face quants
  (`withDedicatedGpu`, the agent's rule copied). Advanced › Engine has
  "Experts on CPU: Auto / Off / 8 / 16 / 32" (`renderer/local-cpu-moe.js`,
  `localModels.managed.cpuMoe`), shown for a mixture-of-experts model or a
  setting that is not Auto; a change restarts a running model server, and Off
  takes the badges away.
  The pick list follows the TUI's `MouseListRow` contract rather than the
  Local pane's model rows: the first click on a file selects it, a second
  click on the selected one starts the download — the rows above it activate
  on the first click, and a file list is the one place where that would be an
  expensive misclick.
  Removal needs nothing new: `atag models remove <custom-id>` deletes the
  files and drops the config entry, so the pane's `d` is the whole undo. The
  first-run wizard's step 2 carries the TUI's own pinned row,
  `Add a model from Hugging Face…`, which opens this same branch in
  Settings — one implementation, not two. Gated repos: the listing and the
  projector download send `HF_TOKEN` (then `HUGGING_FACE_HUB_TOKEN`) the way
  the agent reads it, from this app's environment or else `<stateDir>/.env`
  (main/hf-token.ts, ATO-853), so a repo that downloads with `atag models
  pull` also lists here.
- **Ollama and LM Studio models, managed and used here (ATO-2490).** The
  agent drives them through `atag local-servers <action>` (core
  `src/local-llm/external-servers/`): Ollama through its own API, LM Studio
  through its `lms` tool. Settings › Local's **Manage** on a running Ollama
  or LM Studio row (`renderer/local-servers-manage.js`) lists its models
  with Load / Unload (Ollama's `keep_alive: 0`; which models are loaded
  comes from Ollama's `/api/ps` and LM Studio's `/api/v0/models`),
  **Free memory**, a Download field with progress and
  Stop, Delete (Ollama only, asked twice) and **Use here**; the section
  offers **Start Ollama** / **Start LM Studio** for an app that did not
  answer. Use here adds the model's file to the local models with no new
  download and switches to it through the usual model pick. The three
  reasons this used to be refused are handled in the core: Ollama's blob is
  hard-linked (a link that `ollama rm` does not break, no second copy), a
  GGUF without a chat template inside is refused in words, and the entry is
  the same `file://` local entry "Use a .gguf file I already have" writes.
  A blob that is not GGUF is refused too. Errors are a sentence, the app's
  own words behind Details. Cloud rows read `llm.providers` and show `key ok` /
  `missing key` from the key NAMES present in this process's env ∪
  `<stateDir>/.env` (never values); the text-model list is the provider's
  `atag models search --json` (no pricing in it, so the `price:` facet stays
  at `all`). Enter on a provider row and picking a text model move the route
  through the same `activateProvider` / `selectCloudModel` the composer chip
  and the wizard use (`desktop/main/backend-switch.ts`: whole-file `llm`
  write, key check, daemon stop on a cloud route, then the `atag serve`
  restart), so the tab reports the switch and never asks for a restart;
  a switch is refused while a turn is running. The embedding provider,
  removing a provider and every Fallback edit are whole-file writes of
  `llm.*` (0.5.4 has no `llm` leaf) and say the running agent needs a
  restart — `atag serve` keeps its boot-time registry, the TUI hot-reloads
  its own. The External pane probes the URL from the main process
  (`/health`, `/props`, `/v1/models`, the TUI's verdict lines and its
  Ollama/OpenAI-compatible steer) before it writes `localModels.url` +
  `mode`; when that moves the route to `local-llama` the same
  `activateProvider` restart applies. Fallover events are not on the HTTP
  API, so the Fallback status line says so instead of "on primary".
- **Telegram** shows config + `.env` facts only: `telegram.enabled`, the
  owner, and whether `TELEGRAM_BOT_TOKEN` is set. The Connect card says what
  the bot is for, lists the three steps and opens @BotFather
  (`renderer/telegram-token.js`, ATO-426). The token prompt shows the token's
  shape as its placeholder, has a Show / Hide eye, keeps Save disabled until
  there is text, refuses a value that is not shaped like a token, and asks
  Telegram's `getMe` once through main (`main/telegram-token-check.ts`, IPC
  `telegram:checkToken`): a token Telegram rejects is never written, one
  that could not be checked (offline) is written with a warning, and a good
  one is confirmed as `@my_bot`. The write goes through a port of
  `src/config/dotenv-writer.ts` (atomic rename, 0600, quoting for
  whitespace/shell characters). The `e` key flips `telegram.enabled`;
  removing the token or the owner is a button that takes a second click, and
  no single key does either (the former `T`/`O` are gone). Every change
  carries the restart note. Every line in the tab that asks for a restart (that note, the
  "Waiting for a restart" status and the pairing card's "Telegram is not
  running") has a primary Restart agent beside it and says the app stays
  open; the Restart the bot row's own Restart does the same (ATO-900 item 6,
  `renderer/telegram-restart.js`): it restarts the agent in place
  (`agent_restarted` trigger `telegram`), shows Restarting…, then the
  result in the same place (connected, what is still missing, or why the
  agent did not start), and is refused in place while a reply is running.
  Pairing (ATO-859, `renderer/telegram-pairing.js`,
  `main/telegram-pairing.ts`) goes through the agent's
  `/api/telegram/pairing`: Pair shows the 6-digit one-time code and the
  agent's instruction (`/start <code>` to the bot, 5 minutes), the tab polls
  every 2 s until the code is claimed, and the claim shows as
  "Paired: @username is now the owner." A paired owner is replaced only from
  the Owner row's Replace, which takes a second click. The code lives in
  memory while its window is open and is never logged. ATO-516: the waiting
  card also shows the code as a `t.me/<bot>?start=<code>` deep link (the
  agent's `link`, or built from `botUsername` on an older agent) with Copy
  link and Open in Telegram, and how long the code has left, ticked each
  second while the tab is on screen.
- **Discord** (Settings › Connections, after Telegram; ATO-516,
  `renderer/discord-settings.js`) sets up the agent's Discord channel
  (`src/channels/discord/discord-settings.ts`): the bot token goes to
  `<stateDir>/.env` as `DISCORD_BOT_TOKEN` through `app:dotenvSet` (main
  checks it is one run of printable characters, 20 to 200 long), and
  `discord.enabled` and `discord.ownerUserIds` (the Discord accounts the bot
  answers, 15 to 25 digit user ids) through `configSetPath`. Discord has no
  pairing step, so the owner's id is typed in. The first owner added with a
  token in place (or a token saved with an owner in place) turns Discord on
  too. Every change owes a restart; the tab's Restart agent works as on the
  Telegram tab (an `agent_restarted` `manual` trigger). The token never
  reaches state, markup or a message.
- **Linear** (Settings › Connections, after Discord; ATO-2464,
  `renderer/linear-settings.js` for the state, `linear-pane.js` for the
  markup, `linear-tab.js` for the glue, loaded after `renderer.js`) does what
  `atag connect linear` does for the agent's Linear channel
  (`src/channels/linear`). The API key is checked first with one `viewer`
  query from main (`linear:checkKey`, `main/linear-key-check.ts`); a key
  Linear refuses or that could not be checked is not saved. A good key goes
  to the key store as `LINEAR_API_KEY` through `app:dotenvSet`, and the
  whole `channels.linear` block (`enabled`, `ownerIds`, `options.mode`,
  `options.mention`, other options kept) goes in one `configSetPath`. The
  key's own user becomes the owner when there is none, and the mode defaults
  to polling, so no tunnel is needed. Webhook asks for
  `LINEAR_WEBHOOK_SECRET` first and switches once it is saved; removing the
  secret goes back to polling. Installing the agent as a Linear app (OAuth)
  stays in the CLI (`atag connect linear --app`). Every change owes a
  restart, as on the Discord tab. Errors are the tab's own words: no key,
  secret or server text reaches state, markup or a message.
- **Composio** (Settings › Connections, beside MCP servers and Telegram; the
  palette's Composio row) is the TUI Integrations tab's Composio row
  (`src/integrations/composio-integration.ts`, its setup walkthrough and
  copy). Without a key it is one card: what Composio is (1,500+ apps, each
  app's sign-in handled by Composio, requests going through Composio's
  servers), the TUI's four setup steps, "Get an API key" (composio.dev in the
  system browser) and a password field. Save goes to main
  (`composio:saveKey`, `main/composio-key.ts`), which checks the key with the
  core's own call (`POST /tool_router/session` with the install's
  `composio.userId`, workbench off: `src/composio/composio-api.ts`; the agent
  has no CLI verb or route for it). A key Composio refuses (401/403) is never
  written. Otherwise it goes to `<stateDir>/.env` as `COMPOSIO_API_KEY`
  (the dotenv writer, 0600) and `composio.userId` / `sessionId` / `mcpUrl`
  are written together (`configSetPaths`): the new session when the check
  passed, nulls when Composio could not be reached (the old session belonged
  to the old key, as `applyComposio` drops it; nulls too when
  `COMPOSIO_API_KEY` is set in the app's own environment, which the agent
  loads instead, and the pane says so). The key must be letters, digits and
  `_ - . : + / =`: a quote, `#` or backslash would be rewritten by the dotenv
  writer in a way the agent's loader does not undo. Remove key deletes the line
  and the session and keeps the user id, which connected accounts hang off.
  "Check again" re-runs the check on the key the agent would load (this
  app's environment first, then `.env`) and caches a fresh session. The
  "Use Composio" switch is `composio.enabled`. The agent mounts Composio
  when it starts, so each change says so and offers Restart Agent Runtime
  once no reply is running. Connected means the running agent offers
  `mcp.composio.COMPOSIO_SEARCH_TOOLS` (GET /api/capabilities); a key with no
  such tool reads "the connection failed" with Check again for the real
  error. Apps are connected in the chat: the agent answers "connect my
  Gmail" with a sign-in link. The key never comes back to the window, and
  no message, log or analytics event (`composio_setup`: step and outcome)
  carries it. `app:dotenvSet` writes only the Telegram token and `EXA_API_KEY`.
  **Accounts** (ATO-1494, `renderer/composio-accounts.js`,
  `main/composio-accounts.ts`, `main/composio-accounts-ipc.ts`) is the card
  under the rows once a key is saved: every account Composio has signed in
  for this install (`GET /connected_accounts`), a short name for the ones
  you keep, and one default per app that every call for that app goes
  through, as the Claude and ChatGPT connectors and Raycast list accounts.
  `composio:listAccounts` / `addAccount` / `removeAccount` / `setDefault`
  read `composio.accounts`, apply the core's rules (ATO-548) and write the
  whole list in one config write; the first named account of an app becomes
  its default. The agent pins the defaults when it starts, so each change
  owes a restart. Save and Check again pin the same defaults on the session
  they cache and write its `sessionPins` stamp, so the agent reuses that
  session only while the defaults are unchanged.
- **Web search key (Exa)** (ATO-328). When a search ran without a key and
  Exa could not serve it, the agent's `event: tool_result` frame carries
  `key_required` (`provider`, `reason`: `rate_limited` / `unreachable` /
  `missing`, `getKeyUrl`, `envVar`). The chat then shows one card per
  conversation, under the newest such call (the field repeats on every
  search while Exa is parked, and comes with status `ok` too when another
  provider answered): a plain line for the reason, "Get a free Exa key"
  (the system browser), a password field and Save. Settings › General has
  the same field; an empty Save keeps the saved key. Save writes
  `EXA_API_KEY` to `<stateDir>/.env` through the same writer and IPC as the
  Telegram token (`app:dotenvSet`, which accepts only those two names and
  a one-line key). `atag serve` loads `.env` when it starts, so a save owes
  a restart: the card offers Restart Agent Runtime once no reply is
  running. The session store does not keep the field, so a reopened chat
  has no card; an agent without the field changes nothing. The desktop
  always writes `EXA_API_KEY`: a custom `web.search.exa.apiKeyEnv` (the
  frame's `envVar`) is not supported from the card or Settings, and such an
  agent keeps asking until that variable is set by hand. `app:dotenvSet`
  refuses a line break or NUL in any value.
- **Keys in the OS keychain** (ATO-1639). When the agent keeps saved keys in
  the OS keychain (`atag config secrets keychain`, opt-in since ATO-474;
  `.env` stays the default), the app goes through the agent for every key
  and never opens the keychain itself ([keychain-keys.ts](main/keychain-keys.ts)).
  Which store is on, and the NAMES the keychain holds, come from the agent's
  `<stateDir>/secrets-store.json`, so Settings counts those keys as saved. A
  provider key typed in the window is saved under
  `ATOMIC_AGENT_PROVIDER_<ID>_API_KEY` and the entry names that variable
  instead of holding the key; bot tokens, the Exa key and the Composio key
  (`app:dotenvSet`, `composio:*`) are saved and removed the same way. The
  save is `PUT /api/secrets/{name}` while `atag serve` runs on this computer
  (the running agent uses the key at once), else `atag config secrets set
  <NAME>` with the value on stdin. A value the app needs (the key check, the
  OpenRouter catalog, Studio's prompt help, Composio's Check) is read with
  `atag config secrets get <NAME>` and kept for a minute. If the keychain
  refuses a provider key, or the agent is older than these commands, the
  key stays in config.json as before. With the default `.env` store none of
  this runs.
- **Where a key comes from** (ATO-2530). A provider row with "Key saved"
  adds "from 1Password", "from Bitwarden", "from Vault", "from your
  command" for a key saved as a reference (`op://`, `bw://`, `vault://`,
  `cmd://`), or "in Keychain" / "in Credential Manager" / "in the system
  keyring" for one the agent keeps in the OS keychain. Main reads only the
  scheme from `.env` and the keychain NAMES from `secrets-store.json`
  ([secret-source-labels.ts](main/secret-source-labels.ts), `sources` on
  `app:dotenvKeys`); the renderer words are in
  [secret-source.js](renderer/secret-source.js). A plain `.env` key gets no
  label. A command, web request (`os.http.request`) or skill script that
  uses a tool secret asks as `shell_secret` ("command · uses a secret"),
  shown in the full card like `shell_dangerous`; the plain words say "use a
  saved secret in a command, web request or script".
- **Import** is the TUI's Hermes/OpenClaw form over `atag import <source>
  … --dry-run` (preview) and `… --yes` (apply) — always exactly one of the
  two, never a bare run (which exits 0 on a non-TTY having written nothing).
  The CLI's report lines are parsed into the TUI's rows; "Nothing to import."
  is its own state. Runs are refused while a turn is running.
- Writing config goes through `atag config set`, never `PATCH /api/config`,
  which re-defaults every block it does not merge. Leaf keys use the dotted
  form; **`llm.*` has no dotted spelling in 0.5.4** (the CLI's key table is
  derived from defaults that carry no `llm` block, so
  `config set llm.activeTextProvider` fails with `unknown key`), so the
  backend, provider and model switches are whole-file writes
  (`atag config set '<json>'`) that mirror the TUI's persist helpers. The
  desktop's `configSet` refuses `llm.*` outright so the dead path cannot
  return.
- **Context policy follows the agent's `modelMode`**, independently of the
  local/cloud/Fusion route. Cloud policy keeps full tool results in its
  conversation journal and compacts near the model window; local policy
  keeps the bounded prompt. The agent's v75 migration initializes existing
  connections. New connections saved by the desktop use the same initial
  classification as the TUI: known cloud services use cloud policy, local
  and unknown/custom endpoints use local policy. New provider imports from
  pre-v75 terminal configs receive the same cloud migration; importing a
  current-format entry preserves its saved policy, including `inherit`.
  Editing keys or selecting
  a model preserves provider defaults, exact-model overrides and an absent
  default (`inherit`). There is no desktop policy picker yet; manual
  overrides use the [agent's config contract](../src/llm/docs/model-mode.md).
- **Switching backend/provider/model restarts `atag serve`** — the running
  agent pins its provider at boot and 0.5.4 has no reload route; a switch is
  refused while a turn is running. The restart also happens when the file
  already names the chosen route but the agent booted on another one (the
  TUI or a hand edit moved the file while the window was open): main
  remembers the route each `atag serve` came up on and compares.
- **The `custom` (external llama.cpp URL) backend** is a state the composer
  can be in but not a switch it offers. `local` and `custom` are the same
  provider entry (`local-llama`); `localModels.mode` tells them apart, so an
  external route reads as `custom` on the chip and draws the third backend row
  active — with no model control, because on that route the model is whatever
  the operator's own server has loaded and this window has not probed
  `/props`. Choosing that row opens Settings › LLM › External rather than
  writing anything: pointing the route at somebody else's server means probing
  the URL first, and the External pane is the desktop's editor for it (it
  writes mode `external`, `localModels.url` and the `local-llama` provider url
  in ONE whole-file write, the port of the TUI's `persistUserLocalLlmUrl` —
  two leaf writes would leave the provider url, and so the address the runtime
  actually calls, on the old server). The first-run setup still offers two
  choices, not the TUI's three. Choosing `local` from an external route
  converts it to managed, exactly as the TUI's own local row does.
- **Voice input is Apple's on-device speech, and nothing else.** The
  microphone button sits in the composer, left of Send. Press it and speak;
  the words appear in a strip above the composer while you are still
  talking, and land in the draft at your caret when you stop. "While you are
  still talking" is Apple's cadence, not an instant one: measured on this Mac,
  the first partial lands about four seconds into the take and the text then
  grows in roughly four-second bursts, so anything shorter than that appears
  only when you stop. (Verified with an independently structured helper as
  well — it is SpeechAnalyzer's cadence, not this code's. What IS this code's
  is that the helper reads stdin on a thread of its own: read inline it starved
  the results consumer on a narrow cooperative pool and emitted nothing at all
  until stdin closed.) Hold the
  button and release to stop, or tap it once and click again to stop —
  both work, because "unclick" reads either way. Escape throws the take
  away, and it is tested first in the keydown handler so that a pending
  approval, the palette, the slash popover or an open overlay cannot
  swallow it and leave the microphone hot. It does *not* clear a voice
  error strip: nothing else clears that state, so an Escape branch on it
  would outrank whatever modal you were actually looking at for the rest of
  the session — the error strip carries its own × instead.
  Enter and the Send button stop the recording and insert the text
  rather than sending: sending would post the draft as it stood before you
  spoke and lose the transcript, so a second Enter is what sends. That holds
  through the finalize window too — for the up-to-2.5 s while the helper is
  still emitting its last segment the strip says `inserting what you said —
  Enter and Send wait for it`, and they do wait; falling through there would
  have sent the pre-dictation draft and dropped the transcript into an empty
  composer a moment later.
  The audio goes renderer → main → `out/native/atomic-speech`, a small
  Swift helper running `SpeechAnalyzer` with a `SpeechTranscriber` (or a
  `DictationTranscriber` for the languages the first one has no model for).
  It never touches the network, is never written to disk, and never reaches
  the agent — 0.5.5 has no audio route, no transcription tool and no config
  key, so this feature makes no HTTP call, writes nothing to
  the state directory's `config.json` and never restarts `atag serve`. The chosen
  languages live in Electron's `userData/voice.json`.
  Until this feature there was no `setPermissionRequestHandler` at all and
  Electron's default granted everything; both handlers now go in and deny
  by default. What gets through is an audio-only `media` request while a
  voice session you started is armed, plus both clipboard permissions. That
  second exception is not cosmetic and it took a probe to get right: the
  composer's "copy session id" is a `navigator.clipboard.writeText` whose
  rejection is swallowed, so a denial breaks the copy while the toast still
  claims success — and which permission Chromium asks for depends on
  transient user activation. With a gesture behind it the request is
  `clipboard-sanitized-write`; without one (an IPC-driven or timer-driven
  copy) it is `clipboard-read`, and allowing only the first still denied the
  write. Both handlers call the one `voicePermissionVerdict()`, and the
  smoke asserts that function rather than a second copy of its body — and
  asserts the verdicts directly as well as through a live write, because the
  live write is refused before it ever reaches the gate when the window is
  not focused, which let a real denial survive two green runs.
  The strip's `On-device — the audio never leaves this Mac` was measured
  before it shipped, not taken from documentation: a Russian dictation fed
  at real time through both an `en-US` and a `ru-RU` analyzer, watched with
  `nettop -P -x -L 6 -p <helper pid>`, produced no row at all for the helper
  — the per-process capture is headers and nothing else — and the
  all-process capture taken in the same window carries 612 rows, none of
  them `corespeechd`, `com.apple.siri.embeddedspeech` or any other speech
  daemon, while recording other processes moving hundreds of megabytes.
  The Web Speech API is not an option here and was not guessed at: in
  Electron 44 on-device reports `unavailable`, `install()` returns `false`
  (no component updater), and a real recognition attempt ends
  `["start","audiostart","audioend","error code=network","end"]` because
  Electron ships without the Google key the network engine needs. Cloud
  transcription was refused on purpose — every AIMLAPI speech model is a
  submit-and-poll job, so it could only ever produce text after you stop,
  never while you speak, and it would send your voice to a third party.
- **An audio file can be transcribed on this Mac (ATO-1074).** Drop an
  audio file on the composer (or pick it with `+` → Files, which has an
  `Audio to transcribe` filter on macOS) and its chip carries a `Transcribe`
  button instead of the old `Audio files are not supported yet`. The same
  helper runs in file mode, `atomic-speech --file <path> <locale>`: it opens
  the file with `AVAudioFile`, runs the same on-device `SpeechAnalyzer`, and
  prints NDJSON `file-ready`, then a `segment` `{start, end, text}` (seconds
  into the file, from each result's `range`) and a `progress` `{fraction}` per
  finalized phrase, then `done`. Main (`main/transcribe-file.ts`, IPC
  `speech:fileAvailable` / `speech:transcribeFile` / `speech:transcribeCancel`,
  progress on `app:transcribe`) runs one file at a time, kills the child on
  cancel or when the chip is removed, and answers with the segments and a
  `[HH:MM:SS] text` transcript; the chip then becomes `<name> transcript.txt`,
  saved to the inbox like any typed file, and the audio itself is never sent.
  The language is the first voice-input language whose model is installed
  (else en-US, else any installed one). Where the helper cannot run the chip
  says why (`Transcribing audio needs macOS 26 or later`, no helper, no
  language downloaded yet) and off macOS nothing changes. The engine sits
  behind a small `TranscribeEngine` interface so a Windows whisper.cpp engine
  (ATO-1076) can plug in without touching the IPC or the renderer.
- **Record a meeting (ATO-2333).** `+` → `Record meeting` or File →
  `Record Meeting` opens the microphone (audio only, through the same
  permission gate as voice input: `voicePermissionVerdict` reads
  `meeting.armed`). A red `Recording` pill with a clock and `Stop` stays at
  the top of the window while anything is heard; the panel under it shows the
  transcript as it comes. The renderer sends 100 ms frames
  (`voice-worklet.js`) on `meeting:audio`; main (`main/meeting-recorder.ts`)
  appends each to `<userData>/meetings/<id>/chunk-NNNN.pcm` at once, closes a
  chunk at the first half-second pause after 20 s (at 40 s at the latest,
  `meeting-plan.ts`), seals it into a WAV and runs it through the same
  `TranscribeEngine` as the composer's Transcribe, one chunk at a time; the
  chunk's WAV is deleted as soon as its text is kept. `Make notes` saves
  `Meeting <date> transcript.txt` (speaker turns guessed from pauses,
  `meeting-transcript.ts`) into `Documents/Atomic Agent/Meetings`, adds that
  folder to My files, deletes the meeting's audio, and opens a new chat that
  sends the transcript to the `meeting-notes` skill (summary, decisions,
  action items with owners, and a question before anything is scheduled).
  `Delete recording` asks first, then removes the folder; a delete that
  failed says so in a red toast and the recording is offered again
  (ATO-2749). A microphone that was refused shows a card with the
  platform's own path (`System Settings › Privacy & Security › Microphone`,
  Windows `Settings › Privacy & security › Microphone`, plain words on
  Linux) and `Open Settings` on macOS and Windows (`app:openMicSettings`,
  `main/mic-settings.ts`). Quitting while a meeting is recorded is named in
  the quit question (`main/quit-question.ts`). A recording a crash or a closed
  window cut short is offered again at the next start.
- **Me and Them (ATO-2514).** Once the microphone is open the call's sound
  on this computer is recorded as a second channel, so the transcript reads
  `Me` / `Them` like Granola's. macOS: `native/atomic-system-audio.swift`
  (ScreenCaptureKit, 16 kHz mono, the app's own sound excluded by bundle id;
  compiled by `build-speech-helper.mjs` for macOS 14 and shipped beside
  `atomic-speech`), run by `main/meeting-system-ipc.ts`; its stdout is cut
  into the microphone's 100 ms frames (`meeting-system-audio.ts`). Without
  the Screen and System Audio Recording permission the panel says
  `Microphone only` with `Open Settings`. Windows: the page asks
  `getDisplayMedia`, main answers with the screen and WASAPI `loopback` audio
  only while a meeting records (`display-capture` is allowed only then), and
  the video track is stopped at once. Linux: the PulseAudio / PipeWire
  `Monitor of …` input when it is listed; otherwise microphone only. The
  recorder keeps the call's chunks in `<id>/them/`, its clock starting
  `themLead` seconds in (meta.json); `meeting-speakers.ts` puts both
  channels on one clock and drops microphone lines that are the call heard
  through the speakers.
- **Speakers by voice (ATO-2514).** With `Tell speakers apart by voice` on
  (Settings, Meetings; off by default, opt-in) the recorder also keeps each channel
  whole as `full.wav` until Make notes, then runs the agent's
  `atomic-agent diarize run` (sherpa-onnx v1.13.8, Apache-2.0; pyannote
  segmentation-3.0, MIT; 3D-Speaker CAM++, Apache-2.0) on the other side of
  the call (Them 1, Them 2 in a group call) or, without system audio, on the
  microphone (Speaker 1, Speaker 2). Nothing is bundled: the first meeting
  starts `diarize install`, about 56 to 64 MB once, with progress and Skip in
  the panel (`main/meeting-voices.ts`, `meeting-voices-ipc.ts`,
  `renderer/meeting-voices.js`). An older agent, an OS without a prebuilt
  engine, a failed download or the switch off falls back to Me / Them or the
  pause guess, and the saved file says which was used. When it is off, a
  stopped recording shows one line, `Tell voices apart: Download (60 MB)`,
  that opens Settings, Meetings.
- **Create tasks (ATO-2514).** A reply that holds the meeting-notes
  `| # | Task | Owner | Due |` table gets `Create tasks` in its action row
  (`renderer/meeting-tasks.js`). It lists the items, all ticked, with a date
  each (the due date when it is a real date, else tomorrow) and creates one
  reminder per ticked item at 9:00 local through `BR.taskCreate` (kind `at`),
  the same `task create` the Cron jobs pane uses. Nothing is created
  without the click.
- **Settings, Meetings (ATO-2514).** `renderer/settings-meetings.js` with
  the routes in `main/meeting-library-ipc.ts`: the transcript folder
  (Change picks one, Use default goes back to Documents/Atomic Agent/
  Meetings; kept in userData/meetings.json, `meeting-prefs.ts`, and read by
  `meetingSaveDir` for every Make notes), the switches for the call's sound
  and for speakers by voice (with the model's size and licences, Download
  now and Remove), and the meetings saved in that folder: Open, Notes, Show
  in folder and Delete, which asks first and moves the transcript and its
  `.notes.md` to the Trash. Only files named like the recorder's own
  (`meeting-library.ts`) can be opened or deleted from the page.
- **Logbook chip and menu bar icon (ATO-2534).** While the logbook is on or
  paused (`atomic-agent logbook start`, shared `~/.atomic-agent/logbook/settings.json`),
  the toolbar shows `● Logbook` (`renderer/logbook-chip.js`) and the menu bar
  (tray on Windows and Linux) has its own icon (`main/logbook-tray.ts`, apart
  from Keep Running's). Both open the same menu: what it is doing, Pause for
  30 minutes or 1 hour, Resume, Stop. Main polls `GET /api/logbook` every 10 s
  and changes it with `PATCH /api/logbook/settings` (`main/logbook-ipc.ts`).
  The runtime behind `serve` captures only while this app says its mark is on
  screen: main posts `POST /api/logbook/indicator {visible:true}` every 15 s
  while the icon is up or the window reports the chip visible (the window
  reports on every change and every 15 s; a hidden or minimized window says
  no), and `{visible:false}` once when neither is. A report holds 45 s, so a
  crashed or quit app stops the capture by itself. A remote agent gets none
  of this. Pure half: `main/logbook-mark.ts`.
- **Settings › Logbook and the day timeline (ATO-2526).** Settings has a
  Logbook section (`renderer/logbook-settings.js`): Turn on / Turn off, how
  often, how many days notes are kept, apps never captured, apps noted by
  window title only (no screenshot, no model), and an opt-in morning standup
  time (a cron task the runtime files, see the logbook README). Save writes
  `PATCH /api/logbook/settings`. Open the timeline (also in the chip's and
  the menu bar's menus) shows one day's notes newest first
  (`renderer/logbook-timeline.js`, `GET /api/logbook/day`); a note or the
  whole day is deleted after a confirm (`DELETE /api/logbook/entries`).
  Main: `main/logbook-timeline-ipc.ts`, pure half `main/logbook-prefs.ts`.
  While the screen is locked, the computer sleeps or there was no input for
  5 minutes (`main/logbook-away.ts`, Electron `powerMonitor`), the mark
  carries `away: true` and the runtime skips without a screenshot; a lock
  tells the runtime at once.
- **Voice input: what is and is not possible.** `SpeechAnalyzer` is macOS
  26+, so on anything older the button is disabled and says
  `Voice input needs macOS 26 or later`; the app itself runs from
  macOS 14 (ATO-115: Electron 44 needs 13 and a 12.x Mac crashed at launch
  on `_OBJC_CLASS_$_SMAppService`, so the floor is 14, not 12). A
  build without the helper says so too.
  **Windows and Linux (ATO-1049)** dictate through
  [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Binary: the path
  `ATOMIC_AGENT_WHISPER_BIN` names, else the copy the agent downloaded into
  `<models dir>/whisper/bin/<tag>/`, else `whisper-cli` (or `whisper-cpp`) on
  PATH and the installer folders a GUI app misses. Model: a ggml file in
  `<models dir>/whisper/` (the saved default from `settings.json` when there
  is one, else `base` first) or `ATOMIC_AGENT_WHISPER_MODEL`. On first use
  (decision 75) a press on the microphone runs the agent's
  `atomic-agent whisper install --json`, which downloads the pinned upstream
  whisper.cpp build (Windows and Linux, x64 and arm64) and the model, each
  checked against its published SHA-256; the microphone's tooltip shows the
  percentage and the next probe turns it on, no restart (a missing answer is
  never cached). Where upstream ships no build, the tooltip names the
  install. The renderer records exactly as on a Mac; main
  keeps the take in memory, writes it once as a 16 kHz WAV into a private
  temp folder on stop, runs whisper on it and deletes the folder
  (`main/whisper-dictation.ts`). There is no live text: the words arrive
  after the take ends, so the stop waits up to two minutes instead of 2.5 s.
  With two languages chosen whisper detects the language itself. Reading
  replies aloud uses the system voices through the renderer (`tts.js`), which
  Chromium already serves on Windows and Linux. 43 languages are available
  on-device: 30 through `SpeechTranscriber`, which punctuates and cases,
  and 13 more — Russian, Arabic, Dutch, Turkish, Thai, Vietnamese, Hebrew,
  Danish, Finnish, Norwegian, Swedish, Malay and Flemish — only through
  macOS's dictation model, which is on-device too but writes without
  punctuation. The language menu says which is which, and says when a
  language still has to download its model. Both the chip and the menu
  label a locale with `Intl.DisplayNames`, so the default chip reads
  `American English`, not `English (US)` — 43 locales that have to separate
  en-US from en-GB and pt-BR from pt-PT cannot use hand-written labels. Apple's older
  `SFSpeechRecognizer` lists 63 languages, and it is deliberately not used:
  on this Mac only `en-US` reported `supportsOnDeviceRecognition`, so every
  other language there would quietly upload your voice to Apple.
  **Two languages at once** is offered and is real: add a second installed
  language with `+` and both models hear the same audio, then the
  higher-scoring transcript wins the whole take and the chip says which
  language matched. The live text always follows the first language,
  because until you stop there is nothing to compare against. That the
  score can decide was measured on two fixtures, not assumed:

  | audio | `en-US` (SpeechTranscriber) | `ru-RU` (DictationTranscriber) |
  | --- | --- | --- |
  | 5.0 s of English | 0.976, correct, wins the take | 0.285, and the words are nonsense |
  | 6.1 s of Russian | **no result at all** — no partial, no final, no score | 0.75–0.83 depending on pacing, correct, wins the take |

  That second row is the one that matters, and it is why the winner is not
  chosen by comparing against the first language's score: on Russian speech
  the `en-US` leg says nothing whatsoever, so a leg with no words has to
  rank *below* a leg with words, or the shipped default (English first,
  Russian added with `+`) would throw away the only transcript there was and
  hand the composer an empty string. A take that really did produce nothing
  says `Nothing was heard` rather than leaving the composer silently
  unchanged. There is no auto-detection beyond this, and no analyzer takes
  more than one locale.

- **Scheduled tasks and Skills are the settings tabs.** ⌘2/⌘3, the palette hits and
  View › Scheduled tasks/Skills all open the settings window on that tab: one
  implementation, as the TUI's Manage tabs are. ⌘1 closes it and returns to
  the transcript. The sidebar's own Scheduled tasks list (above) is the summary; a row
  clicked there opens that task in the Scheduled tasks tab.

## Verification

`npm run smoke` launches the app for real, waits for the agent, and asserts:

```
PASS renderer painted
PASS toolbar titled
PASS bridge exposed
PASS agent connected — state=connected
PASS context has a basis before the first message — {"tokens":5910,"source":"projected",…}
PASS draft moves the projection by its estimate — 5910 + 15 → 5925
PASS window resolved without opening the picker — window=1048576 (model window) provider=aimlapi
PASS panel basis line names the baseline — projected from the last prompt this agent built for … in this workspace — api-…, 4 minutes ago. …
PASS no trace → not measured yet, chip hidden — source=null tokens=0 chip=false …
PASS skills loaded
PASS agent replied — "hello there friend"
…
PASS live card never takes a stale trace row
PASS missing trace file rejects, never hangs
PASS reopened session carries trace durations
PASS reopened os.fs.list turn is timed
PASS a finished turn's steps fold into one summary line
PASS clicking the summary line opens the turn's steps in place
PASS Always show steps keeps finished turns open, and turning it off folds them again
PASS durations read as the TUI prints them
PASS transcript scrollable for the fold test
PASS expand keeps the card head in place
PASS collapse keeps the card head in place
PASS open state and scroll survive a re-render
PASS unfolding a run keeps its head in place
PASS no fake zero for an untraced call
PASS tool cards keep inside the panel
PASS long URLs keep inside the panel
PASS backend: config round-trip to local — from=aimlapi active=local-llama mode=managed … restart=true
PASS backend: renderer follows the file — backend=local …
PASS backend: agent restarted and alive — state=connected port …
PASS backend: local turn gate blocks with the TUI's text — … draft="hi"
PASS backend: config round-trip back to cloud — provider=aimlapi …
PASS backend: serve behind the file still restarts — file moved first: true …
PASS mic button sits next to send — field children "TEXTAREA|micbtn|sendbtn mute"
PASS every disabled case has a sentence — 8 named cases
PASS voice reports itself honestly — available=true code= reason="" disabled=false
PASS a disabled button carries the true reason — voice-os-too-old→off, voice-helper-missing→off, voice-not-macos→off
PASS an idle strip is a hidden placeholder, not a missing node — hidden=true empty=true
PASS interim renders without touching the draft — strip "refactor the login", draft "fix "
PASS the on-device sentence is the one that ships — note "On-device — the audio never leaves this Mac · Enter or Send stops the recording and inserts the text; it does not send", offMachine false
PASS segments accumulate — "Open the settings pane. Then switch the backend. Finally"
PASS a take that ends on a final is not doubled — strip text "a. b.", partial ""
PASS and the doubled sentence is not inserted either — "a. b."
PASS final text is inserted at the caret and nothing is sent — draft "fix Open the settings pane. …", user messages 1→1
PASS a cancelled recording inserts nothing — draft "fix ", state idle, strip hidden=true empty=true
PASS Escape cancels a recording before every other Escape branch — state idle, scrollTop 0→0
PASS Escape still cancels with the slash popover open — popover open before Esc=true
PASS Escape still cancels with an approval pending — pending before Esc=true
PASS an error strip keeps Escape and is dismissed by its own control — after Escape error, × present=true, then idle
PASS the recording pulse survives the transcript repaints, and the strip still leaves on cancel — dot kept=true mic kept=true, text "refactor the login handler", dot after cancel=false
PASS a second language can win the take — final "Otkroy panel nastroyek", winner ru-RU, chip "Russian (Russia) matched"
PASS and the winning language is what gets inserted — "Otkroy panel nastroyek"
PASS a second language wins even when the first one heard nothing — strip "Otkroy panel nastroyek i pereklyuchi bekend na oblako", inserted "Otkroy panel nastroyek i pereklyuchi bekend na oblako"
PASS the language menu lists the on-device models and says one is active — 2 rows, foot "Transcribed on this Mac. One language is active at a time un"
PASS the + control adds a second language and the choice is remembered — 4 rows, after + ["en-US","ru-RU"], voice.json ["en-US","ru-RU"]
PASS choosing a new first language keeps the second one — after picking de-DE ["de-DE","ru-RU"], voice.json ["de-DE","ru-RU"]
PASS an uninstalled language goes to the download, not to the selection — install asked for ["fr-FR"], languages still ["de-DE","ru-RU"]
PASS the renderer cannot take the camera — getUserMedia({video:true}) → NotAllowedError
PASS and cannot take the microphone outside a session the user started — armed=false; audio→false
PASS the voice permission gate leaves the clipboard alone — verdicts sanitized-write+read=true; permissions.query(clipboard-write) → granted; writeText → OK; pasteboard held text/plain+…
PASS the worklet ships next to the renderer
PASS the speech helper answers — exit 0, 43 supported, 14 installed
PASS nothing was written to the agent — config.json byte-identical across 4096 bytes
SMOKE screenshot=…/atomic-desktop-smoke.png failures=0
```

It exits non-zero on any failure and always writes a screenshot, so it works as
a CI gate. Renderer console errors are forwarded to stderr.

### Driving it like a person — `npm run drive`

The smoke suite reaches the renderer through the `window.__*` hooks, and those
hooks **call the internal function**. That is the right tool for asserting what
a reducer computes and the wrong one for asserting that a control works: the
first-run wizard shipped for a while with rows that needed TWO clicks to do
anything, and 490 green checks never saw it, because no check ever pressed a
mouse button.

`npm run drive:onboarding` opens the real app with the DevTools protocol listening and
drives it with **trusted input events** — `Input.dispatchMouseEvent` at a
control's own centre, `Input.dispatchKeyEvent` for a keystroke, the wheel for a
scroll. `Runtime.evaluate` is used only to LOOK: text, classes, geometry,
screenshots. If a screen cannot be finished with the pointer and the keyboard
alone, that is a defect in the app, not a reason to reach for a hook.

```
ATOMIC_AGENT_STATE_DIR=/some/empty/dir npm run drive:onboarding
```

- `desktop/test/drive-ux.mjs` is the driver this scenario was written and
  driven against — `launch`, `clickText`, `clickSel`, `type`, `press`,
  `clearField`, `wheel`, `hover`, `moveAway`, `waitFor`, `waitStep`, `snap`,
  `screenshot`, `focusInfo`. Four lanes wrote four drivers in the same week
  and their shapes disagree (`waitFor` takes a selector here and an expression
  in `drive.mjs`; `press` takes options here and an array of modifiers there),
  so all four are kept and each scenario imports the one it was proved
  against. **New scenarios should import `desktop/test/drive.mjs`**, the
  canonical driver; `desktop/test/README.md` is the map.
- `desktop/test/onboarding-mouse.mjs` is the first-run wizard, start to finish,
  on a fresh state directory: every row, every button, every field, the whole
  flow completed with the mouse. Pass `--shots=DIR` for a PNG per screen,
  `--port=N` to move the debugging port, `--keep` to leave the app up.
- Five screens sit behind a multi-gigabyte download or a write to another
  agent's data (`local_download`, `wait_or_jump`, `propose_second`,
  `import_preview`, `import_done`). Those are STAGED with `__obOpen`/`__obSeed`
  the way a fixture stages a database row — and then every control on them is
  clicked for real. The staging is never the thing under test.
- It needs a state directory whose `.env` carries a working provider key: the
  last leg of the pass verifies a provider with an EMPTY key box, which is the
  case the key field's placeholder promises.

The `backend:` checks run on every plain `npm run smoke`, not only under
`--models`: they switch the route cloud → local → cloud → local (the last
leg with the file moved by hand first, the way the TUI or an editor would),
so expect `atag serve` to be restarted four times (three switches plus the
restore in `finally`) and the llama.cpp daemon to be started and stopped
along the way. That needs a downloaded local model in the state dir and adds
one to two minutes. The whole config file, the daemon state and a fresh
agent are put back in `finally`, so a failing assertion cannot leave the
route changed. Run it against a private `ATOMIC_AGENT_STATE_DIR`, never
`~/.atomic-agent`.

> **The smoke needs a state directory that has been SET UP, and this is the
> one thing about it worth knowing before you read a red run.** It wants a
> configured cloud provider, a downloaded managed local model, and a `.env`
> with a working key. Point it at an empty directory and it does not fail
> gracefully: it reports around **108 failures** across `settings:`, `llm:`,
> `hf:`, `skills:`, `plan:` and `backend:` — the Settings window opens on
> whatever pane it can, the model pane has nothing to list, and the route
> switch answers `add a provider first`. None of that means anything is
> broken. Copy a prepared directory (`cp -Rc` clones it for free on APFS)
> rather than starting from nothing. On a set-up directory this suite is
> **491 checks and about twenty minutes**.

## Human scenarios (`npm run scenarios`)

`npm run smoke` proves things about *functions*. It drives the renderer through
`window.__*` hooks that call internal functions directly, so a control whose
click handler is wired to the wrong element passes every one of its ~490
checks — which is exactly what happened: the first-run wizard's **Next** button
did nothing at all for a person while the suite was green, because the hook
called `wizNext()` and never pressed the button.

`npm run scenarios` is the answer to that. It drives the **real app with real
input events** over the Chrome DevTools Protocol — `Input.dispatchMouseEvent`
and `Input.dispatchKeyEvent`, the trusted-event path a hand takes — through
the jobs a person actually opens this app to do, and it asserts a **human
result**: a file on disk with the right words in it, a reply that answers the
question. No scenario may call into the app to make something happen. If a
step cannot be done by clicking or typing, that is a defect to fix, not a
reason to reach for an internal.

```
cd desktop
npm run scenarios                      # all of them, in order
npm run scenarios -- 04                # just the ones whose filename matches
node test/scenarios/05-the-approval-path.mjs   # or run one directly
npm run drive:integration              # the whole arc, once, in one window
```

`npm run drive:integration` (`test/integration.drive.mjs`) is the pass that
crosses every seam the four r6 lanes left, in the order a first afternoon
crosses them: first run with the mouse only, a cloud provider with a real
key, a message and a reply, switch to local, switch back to cloud, add a
second provider from the composer's own chip, switch model, and a reply from
the model chosen last. `--shots DIR` writes a PNG per stage, `--keep` leaves
the app up. It takes the same environment as the scenarios below.

**These are slow and they spend real money.** Each scenario opens a brand-new
state directory, clicks all the way through first-run onboarding, and then
talks to a real cloud model — roughly a minute each, plus tokens. They are not
part of `npm run smoke` and they are not a pre-commit gate; run them when you
have changed something a person touches.

### What they need

| Variable | Default | What it is |
| --- | --- | --- |
| `ATAG_TEST_ENV` | `$ATOMIC_AGENT_STATE_DIR/.env` | a `.env` holding `AIMLAPI_API_KEY` / `OPENROUTER_API_KEY`. The key is typed into the wizard like a person types it, and is never logged — the transcript says only how many characters went in. |
| `ATAG_TEST_PROVIDER` | `aimlapi` | `aimlapi` or `openrouter`. AI/ML API is the default because its wizard default is one *named* model, so a failure can be attributed. OpenRouter's default is `openrouter/auto`, which routes to whatever is cheapest that minute. |
| `ATAG_TEST_DIR` | `$TMPDIR/atag-desktop-scenarios` | where the throwaway state dirs and workspaces go. Each scenario gets a fresh pair and a fresh Chromium profile inside it. |
| `ATAG_TEST_PORT` | `9404` | the remote-debugging port. One per concurrent run. |

Nothing here ever touches `~/.atomic-agent` or `~/.atomic-agent-desktop`;
`launch()` refuses both by name.

### The scenarios

| File | The person | The human result asserted |
| --- | --- | --- |
| `01-build-a-website.mjs` | "build me a one-page site in a `site` folder" | `index.html` and `style.css` exist, the HTML carries the exact heading, a browser engine parses it and finds that heading, and the stylesheet it links to is really on disk |
| `02-write-a-document.mjs` | "write a kayaking briefing and save it at `notes/kayak-safety.md`" | the file is at that path, is a real document (≥120 words, a title, two sections) and covers tides, wind and fog |
| `03-arrange-files.mjs` | seven loose files, "sort these into subfolders by type" | every file is still there, byte-identical, in the folder that was named, and nothing new was invented |
| `04-a-conversation.mjs` | a question, then a follow-up that says only "it" | the second reply is about the city the first reply chose, and both questions are still on screen |
| `05-the-approval-path.mjs` | ask for something gated, **Deny** it, ask again, **Approve** it | the file does not exist while the card is up, still does not after Deny, does after Approve, holds exactly the right line, and both verdicts are recorded in the chat |
| `06-nothing-left-running.mjs` | use the app, Force Quit it, open it again | the agent the killed app stranded is gone after the relaunch, there is one agent for this app rather than two, and the reopened window still answers |
| `07-when-the-agent-is-busy.mjs` | first run on a Mac too loaded for the agent's CLI to answer | the words under the key box say what happened and what to do, instead of echoing a command line, and the step is not a dead end. Spends no tokens |

### What driving has already caught

Six defects that ~490 green hook-driven checks did not see, all found on driven
runs. The last three came out of one bad morning and are worth reading in
order, because the first of them caused the other two:

- **The app left an agent running every time it did not quit cleanly.**
  `before-quit` stops the `atag serve` child, and nothing else ever did — so
  Force Quit, a crash, an out-of-memory kill or a harness `SIGKILL` each left
  one alive, reparented to launchd, holding its port and a few hundred
  megabytes, for ever. This Mac was carrying **108 of them**, the oldest four
  days old, about **3.4 GB** between them. `AgentClient` now writes a
  `serve.json` in its own state directory naming the child it started, and the
  next launch reaps whatever that file still names — a live app always holds
  its own child, so anything named at start time is by definition an orphan.
  Scoped by state directory, so concurrent lanes reap only their own.
  `npm run smoke` structurally cannot see this: it asserts on one live app, and
  the damage is what is left behind after that app is gone. Scenario 06 drives
  it — Force Quit, reopen, look in `ps`.
- **"Command failed: /Users/…/atag config get".** With the machine that far
  into swap, the wizard's own `atag config get` blew its 30-second timeout, and
  what a person got under the API-key box was `execFile`'s echo of the command
  line: a path they never typed, a subcommand they never ran, no reason and no
  next step. A first run died there. `cli()` now says *"the agent did not answer
  `atag config get` within 30s — it may be busy or starting up. Try again."*
  Scenario 07 arranges exactly that machine and reads the sentence back.
- **Typing your API key and clicking Next did nothing, and the key vanished.**
  Two halves of the same repaint. `WIZ.apiKey` was written in exactly one
  place — `wizNext`, at the end — and the step is drawn as
  `value="…esc(WIZ.apiKey)…"`, so any overlay repaint re-drew the box EMPTY and
  threw away what had been typed. Carrying the caret across the repaint (the
  first round's fix) was not enough: clicking **Next** moves focus to the
  button, so a repaint landing on that mousedown has no focused field to carry
  — and because `innerHTML` replaced the button between press and release, the
  browser never fired a click either. Empty box, blue button pressed, nothing
  happened, no error. Fixed at both ends: the key field now writes straight
  into `WIZ` as it is typed, and `renderOverlays` skips the DOM write entirely
  when the HTML it just built is identical to the one already on screen — which
  is what the readiness poll produces every time.
- **That echo could have printed an API key.** The same `e.message` path was
  reachable from `setWholeConfig`, which passes the entire config document —
  `llm.providers[].apiKey` included — as one argv entry. Any failure there
  would have put a provider key on screen and into the log. Only the verb is
  ever quoted back now.

And the three from the first driven round:

- **The wizard's Next button did nothing.** `act()` returned for every verb the
  cloud step did not name, and `wiz:next` was not named. The keyboard was fine
  (Enter went straight to `wizNext`), so nothing that presses keys could tell.
- **The API-key field lost the caret mid-typing.** The overlay layer repaints by
  `innerHTML`, and the wizard's own readiness poll lands about a second after
  the step paints — so half a pasted-in-by-hand key went to the key router
  instead of into the box, silently. The overlay now restores focus and
  selection across its repaint, and `firstRun` counts the characters back.
- **The app went idle while it was working.** Answering an approval left
  `S.busy` false: no status strip, no elapsed clock, and a send arrow where the
  Stop button belongs, for as long as the released tool and the next model call
  took — measured at seven seconds on a two-approval turn, with the reply then
  arriving out of a window that had said nothing was happening.

The r6 integration pass (`npm run drive:integration`) added nothing to that
list, and the one thing it looked hardest at is worth writing down as a
NON-defect, because the two lanes that met there could plausibly have made it
one. The UX lane made a wizard row activate on one click; the splash is
dismissed by a `pointerdown` on the document. So the press that dismisses the
splash is followed, milliseconds later, by a release over a row that was not
there when the press landed — and if that release became a click on the row,
a person would choose a backend they never saw. It does not: Chromium
dispatches `click` on the common ancestor of the press and release targets,
and the press target is destroyed by the repaint, so no `[data-obrow]` ever
receives it. Driven at 24 ms and at 120 ms with the pointer parked exactly on
"Cloud models", the flow stops on the choose screen both times. The
integration pass asserts the three backend choices really are on screen after
the splash, which is the tripwire if that ever changes.

### Model faults are reported separately

A scenario that fails because the model did not do what was asked exits with
`~ MODEL`, not `✘ FAIL`, and `run-all.mjs` counts the two separately. The app
is not blamed for a model's bad day, and a model's bad day never hides an app
defect.

A machine with no seed `.env` (or one without the provider key) cannot drive
any scenario, so each one is reported `– SKIP` with the reason and nothing is
launched. `run-all.mjs` then prints `0 passed, 0 app failures, 0 model
shortfalls, N skipped (no seed .env: set ATAG_TEST_ENV ...)` and exits **3**:
not green, because nothing ran, and not 1, because the app did not fail
(ATO-926).

A failure has a third possible author: **the machine**. Every failure prints
the load average beside it, and says so plainly when the box is saturated.
This is not hypothetical — 03, 04 and 05 all timed out at 90 s waiting for the
wizard to verify a key on a Mac carrying a load average of 290 (four other
checkouts running their own suites at once), and all three passed in about
fifty seconds on the same build when it was quiet. **Run these on an idle
machine**, and re-run before you file anything.

### The driver

`test/drive.mjs` is the whole of it, and it is usable on its own — from a
script, or interactively while chasing something down:

```js
import { launch } from './desktop/test/drive.mjs';
const app = await launch({ port: 9404, stateDir, workspace });
try {
  await app.waitFor(`!!document.querySelector('#onboarding')`, 'the wizard');
  await app.clickText('Cloud models');   // clicks the pixel, not the handler
  await app.clickSel('#wiz-key');
  await app.typeSecret(key, 'the API key');
  await app.press('Enter');
  await app.screenshot('/tmp/where-we-got-to.png');
  console.log(await app.snap());
} finally {
  await app.close();                     // always: it kills the process group
}
```

- `clickText` / `clickSel` scroll the target into view **with the wheel**, hit-test
  what is actually on top at that point, refuse a disabled control, and
  dispatch a real press/release pair.
- `type` refuses to type when nothing editable has focus — typing into the void
  is the commonest way a fake test passes. `typeSecret` types identically and
  narrates only the length.
- `snap`, `lastReply`, `replies`, `eval` and `screenshot` **observe only**.
- `close()` kills the whole process group (Electron plus its `atag serve`
  child) and waits for the debugging port to be free, so the next scenario can
  launch.

`test/harness.mjs` holds what every scenario repeats: throwaway directories,
clicking through the first-run wizard, `ask()`, and `waitTurn()`. A scenario
that is about a particular *machine* rather than a particular click passes
`setup(dirs)` to `scenario()`: it runs before the window opens, may return
environment for the launch (07 points `ATOMIC_AGENT_BIN` at a deliberately slow
wrapper), and never reaches inside the running app.

> `waitTurn()` insists that quiet **holds** for five seconds before it calls a
> turn finished. Between a tool result and the next model call the app is
> legitimately silent, and returning on the first quiet sample makes a scenario
> "pass" against work that had not started.

## The state directory

**Since ATO-416 it is the terminal agent's own `~/.atomic-agent`.** The
desktop and `atag` in a terminal read and write one `config.json`, one
`.env`, one set of sessions/memory/tasks databases, skills and model folder,
and both apps may run at once. (r5 item 9 gave the desktop a directory of
its own, `~/.atomic-agent-desktop`, for the testing phase: *"None of the keys
should be shared between the TUI and the desktop app, at least during the
testing phase."* That phase is over. What an earlier desktop kept in
`~/.atomic-agent-desktop` is brought over once by `main/state-migrate.ts`;
`LEGACY_DESKTOP_STATE_DIR` in `main/state-dir.ts` names that directory. An
`ATOMIC_AGENT_STATE_DIR` that names `~/.atomic-agent` itself does not hold
that merge back, only one naming another folder does. A database copied as
is gets the importer's clean-up (`main/copied-db-cleanup.ts`): a chat left
running ends as interrupted, a running task goes back to pending. The
window's notice says when model folders or traces could not be moved.)

What sharing one directory takes:
- **No private ports on the shared directory.** `claimDesktopPorts` moves a
  fresh directory to 19191/19192 only when it is NOT the terminal's
  (`desktopOwnsItsPorts`): there is one daemon, on the agent's own ports.
- **Quit does not kill a model the terminal is using.** The desktop drops a
  marker into the agent's model-session registry
  (`<dataDir>/sessions/<pid>`, `main/model-sessions.ts`, a port of
  `src/local-llm/server/session-registry.ts`) and removes it on exit; on
  macOS and Linux the marker also records the process start time
  (`main/process-start.ts`), so a pid reused after a crash does not count as
  a live session (Windows keeps the pid-only check); every
  `atag` it spawns carries `ATOMIC_AGENT_SESSION_PARENT_PID`. On quit and
  before an update, `models stop` and the kill of leftovers are skipped while
  another live marker exists: the last one out stops the server.
- **Two writers, one config.json.** Every whole-file write is a
  compare-and-swap: the read gives the file's sha256, the write goes with
  `atag config set - --expect-sha256 <hex>`, and a write the agent refuses
  (exit 3, "config changed since it was read") is read, planned and written
  again, up to three times, before the window says calmly that the settings
  changed elsewhere (`main/agent-cli.ts`, `withConfigRetries`).
- **A terminal user is not walked through setup again.** If `config.json`
  was there before this launch with `tui.onboarding.completedAt` set, and
  this desktop never ran on the directory before, the window shows one blue
  line over the empty chat instead of the wizard: *"Atomic Agent on this
  computer is already set up. The desktop app uses the same chats, memory,
  skills and settings as the terminal."* (`main/shared-state-notice.ts`). The
  wizard's import offer for the terminal setup hides itself on the shared
  directory (`tuiSetupPresent` reports `present: false`); the other agents'
  rows (Hermes, Claude Code …) are still offered.

Everything below about a separate desktop directory, the weights link and
the private ports applies to a desktop pointed at a directory of its own
through an env var.

- Precedence, resolved once in `main/state-dir.ts`: an explicitly set,
  absolute `ATOMIC_AGENT_STATE_DIR` wins (the smoke suite and every parallel
  lane depend on it), then `ATOMIC_AGENT_DESKTOP_STATE_DIR`, then the
  default above, `~/.atomic-agent`. The default is not an override.
- `main/state-dir-boot.ts` is the **first import in `main.ts`** and the only
  place with a side effect: it publishes the value into `process.env`,
  latches whether this is a first run (before `atag config get` can create a
  `config.json` and make it look otherwise), and creates the directory.
  Every spawn site names `agentEnv()` as well, so inheritance is never the
  only guarantee.
- **On a directory of its own, the model weights are shared; nothing else
  is.** On a fresh such directory, `<dir>/models/models` is symlinked to the terminal
  agent's, so the gigabytes are not downloaded twice, and `models/backend`
  is *copied* rather than linked — `localModels.managed.autoUpdate` defaults
  to true and would otherwise rewrite the operator's llama.cpp binaries. The
  pid file, the daemon log and the session registry stay private, and the
  desktop's managed port is **19191** and its embedding port **19192**
  (both `localModels.embeddings.port` and `.url` move, because the daemon is
  started on the port and the client reads the url) so two daemons cannot
  collide.
  Consequence, stated plainly: a `models pull` from the desktop writes into
  the terminal agent's model folder, and `models remove` deletes from it.
  That is the one path by which anything here touches `~/.atomic-agent`;
  config, keys and the databases never do.
  **That two-way door is opened only for the desktop's own default
  directory** — `state-dir-boot.ts` gates the seed on `!STATE_DIR_FROM_ENV`
  as well as on the directory being fresh. A directory you named through
  `ATOMIC_AGENT_STATE_DIR` (or `ATOMIC_AGENT_DESKTOP_STATE_DIR`) you named
  because it is disposable, and a throwaway install must not come up holding
  a live write path into your real weight folder — so a fresh env-named
  directory gets the `0700` mkdir and nothing else: no weights link, no
  backend copy, and a first `models pull` that downloads its own. The env
  var still *wins* the resolution; what it does not inherit is the link.
- **The import offer — the IPC, not yet the screen.** What lives on this
  branch is `main/tui-import.ts` and the two calls the wizard will make:
  `window.atomic.tuiSetupPresent()` reports what `~/.atomic-agent` holds (env
  var NAMES only, never a value; one parser counts them, so `has.keys.length`
  from the offer and `copied.keys` from the import always agree — a name is
  listed once, a repeat is last-wins, and a placeholder line with no value is
  not a key) and
  `window.atomic.importFromTui({providers, keys, skills, sessions, memory})`
  copies only what is ticked, every flag defaulting to false. The wizard step
  that draws the tick-list IS in this branch now (`obDetectAgents` pushes the
  *Atomic Agent in the terminal* row; the seam is asserted in the suite). The
  offer counts the providers the import will actually copy — the source's own
  `local-llama` entry is skipped, because its `managed.port` is the terminal
  agent's — and the import never RE-ROUTES this app: `llm.activeTextProvider`
  is only filled in when the desktop has no route of its own *and* the
  provider resolves a key here, so an operator who chose Local models in the
  wizard keeps it. The source is opened read-only and never moved; `localModels` in its entirety — the managed
  port and the dataDirOverride with it — `tui.onboarding`, `telegram`,
  `analytics`, `version` and `tasks.sqlite` are never copied, and the
  databases travel through `sqlite3 -readonly … ".backup"` rather than a
  `cp` of a live file with an open WAL. The *destination* databases belong
  to the agent this window already started, so that arm of the import stops
  `atag serve`, deletes the destination's stale `-wal`/`-shm`, restores, and
  starts it again.
- **The one thing this design cannot isolate, stated honestly.** Every agent
  subprocess gets `{...process.env, ATOMIC_AGENT_STATE_DIR}`, so an
  `AIMLAPI_API_KEY`, `OPENROUTER_API_KEY` or `HF_TOKEN` **exported in the
  shell that launches Electron** reaches the desktop's agent, and
  `keyNamesAvailable()` counts `process.env` before `<stateDir>/.env`. Against
  the user's words — *"None of the keys should be shared"* — that is a leak,
  and it is not closable from here: stripping the environment would break the
  many operators who keep their keys only in a shell profile, and the agent
  itself reads `process.env` first (`load-dotenv.ts`). The `.env` files are
  fully separate; the *shell* is shared. Launch the desktop from a shell with
  no provider keys exported if that matters for a test.
- **Making it a first run again:** start the app on an empty directory
  (`ATOMIC_AGENT_DESKTOP_STATE_DIR=/tmp/fresh-desktop`). On the shared
  default that would mean removing the terminal agent's setup too, so do not
  `rm -rf ~/.atomic-agent` for it. The wizard opens on the next launch, in the
  window's first paint: main hands the latched flag to the window as it
  creates it (`app:firstRun` reports the same flag) rather than anything
  inferring one from a file the agent has already written. The suite proves
  that end to end rather than by inspection: `electron . --first-run-probe`
  boots a window against whatever `ATOMIC_AGENT_STATE_DIR` names, starts no
  `atag serve`, and prints one `FIRSTRUNPROBE {json}` line saying whether the
  latch said fresh, whether the wizard put itself on screen, whether any
  frame of the chat window was painted before it, and whether its title card
  then left by itself. The smoke run makes an empty directory and drives it.
- The window says which directory it owns: the diagnostics line under
  Settings carries a `state <dir>` segment beside `agent <bin>`.

### My apps (`apps/`)

Pages kept as apps (ATO-2383, ATO-2459) live in `<stateDir>/apps/<id>/`:
`index.html`, `app.json`, `versions/<n>-<savedAtMs>.html` (the page before
each edit, newest 20) and, once installed, `install.json` naming the OS
launcher. The desktop (`main/my-apps-*.ts`) and the agent's `app.save` /
`app.update` / `app.delete` / `app.list` tools (`src/tools/app/`) write the
same layout, so an app made from a chat shows up under Apps in the sidebar.
Install writes a launcher that opens `atomicagent://app/open?id=<id>`
(`main/my-apps-deeplink.ts`; main opens the app window itself, no card):
a small `.app` in `~/Applications/Atomic Apps` on a Mac, a Start menu `.lnk`
on Windows (`shell.writeShortcutLink`), a `.desktop` entry in
`~/.local/share/applications` on Linux. Only a packaged build installs,
since only it registers the link handler.

## Building a testable .dmg

**The app already installed at `/Applications/Atomic Agent.app` has none of
this.** Its `app.asar` was built on 1 September, before the coding-mode chip
existed: it carries no `/api/coding-mode` call and no `~/atag-agent`
candidate in its binary search, so double-clicking it keeps spawning
`~/.local/bin/atag` and keeps showing the chip's old, greyed-out state no
matter what this branch does. `cd desktop && npm run start` from this
worktree is what shows the fix today. Moving it into `/Applications` takes
the `npm run dist` below plus a reinstall from the DMG it writes — that is a
release step, and this branch deliberately does not perform it.

```bash
cd desktop
npm install
npm run dist
```

Output: `desktop/release/Atomic-Agent-<version>-arm64.dmg` (Apple Silicon,
about 121 MB).

The build is **unsigned and un-notarised** — `mac.identity` is explicitly
`null` so electron-builder does not pick up a stray keychain identity and fail
half way. A DMG you build yourself carries no quarantine flag and opens
normally. One you download or receive over AirDrop does, and macOS will refuse
it; clear the flag or right-click → Open:

```bash
xattr -dr com.apple.quarantine "/Applications/Atomic Agent.app"
```

The voice helper is compiled into `out/native/atomic-speech` by
`scripts/build-speech-helper.mjs` on every `npm run build` (about two
seconds; the step prints `speech helper: skipped` and the build carries on
off macOS or if there is no `swiftc`; when `swiftc` is there and the compile
fails, the build fails with the compiler output; `ATOMIC_SKIP_SPEECH_HELPER=1`
leaves the helper out on purpose, e.g. with an Xcode older than 26). It ships through `extraResources`, NOT through
`files` — `asar` is on, and a binary inside an asar archive cannot be
executed, so `out/native/**` is excluded from the archive and the same file
is copied to `Contents/Resources/native/atomic-speech`. The same step builds
`out/native/atomic-fn-key` from `native/atomic-fn-key.swift` (ATO-1064: it
says when Fn is held down and let go, for dictation into any app; target
macOS 14) and ships it the same way, to `Contents/Resources/native/atomic-fn-key`. `mac.extendInfo`
carries `NSMicrophoneUsageDescription`; without it TCC kills the packaged
app the first time the renderer opens the microphone. The .app is ad-hoc
signed, so its signature changes on every rebuild and macOS re-asks for
microphone access after each new build — expected, not a bug.

On Windows, holding Ctrl+Win to dictate into any app (ATO-1064) needs no
helper process: `main/hold-key-uiohook.ts` loads the native module
`uiohook-napi` (pinned to 1.5.5, N-API prebuilds for win32-x64 and
win32-arm64, so no rebuild for Electron) inside the app, only on Windows
and only while the hold mode is on, and turns its key events into the same
down/up lines the Mac helper prints. It reads keys and swallows none. If it
cannot load or start, Settings says the watcher stopped and the toggle
combo takes over. `electron-builder.cjs` keeps only its Windows prebuilds,
unpacks them out of the asar (`asarUnpack`), and has `npmRebuild` off: the
module is N-API, and `@electron/rebuild` does not recognise its prebuild
file names, so it would try to compile it from source. Letting go of Win
after Ctrl+Win may open the Start menu; the module cannot press the
unassigned key that would stop it, and no real key is pressed instead.

The app does **not** bundle the agent. It looks for `ATOMIC_AGENT_BIN` first,
then `~/atag-agent/bin/atag`, then `atag` (or `atomic-agent`) in
`~/.local/bin`, `/usr/local/bin` and `/opt/homebrew/bin`. Without one the
window still opens and says so instead of failing silently. Whichever it
started is printed in the diagnostics line as `agent <path>`, in both the
supported and unsupported cases — the desktop can be running a different
agent from the terminal's `atag`, and that has to be answerable from the
window.

`~/atag-agent/bin/atag` is the locally built agent, and it is deliberately
preferred over the released install: a released 0.5.5 binary has no
`/api/coding-mode`, which is what greys the coding-mode chip out. It is a
three-line shebang script carrying an absolute node path (the app is spawned
without a shell and a Finder-launched `.app` has a minimal `PATH`) over a
checkout of this branch:

```bash
git clone <this repo> ~/atag-agent && cd ~/atag-agent
# If it was cloned from a temporary worktree, repoint it at the repo that
# outlives one — otherwise the next `git pull` has nowhere to go:
git remote set-url origin https://github.com/AtomicBot-ai/atomic-agent
npm install --engine-strict=false && npm run build
mkdir -p ~/atag-agent/bin   # the repo ships no bin/; the build writes dist/ only
printf '#!/bin/sh\nexec %s --enable-source-maps %s/dist/cli/index.js "$@"\n' \
  "$(command -v node)" "$HOME/atag-agent" > ~/atag-agent/bin/atag
chmod 755 ~/atag-agent/bin/atag && ~/atag-agent/bin/atag --version
```

The smoke suite depends on this: the four live coding-mode round-trip checks
run only when the agent it spawned carries `/api/coding-mode`, which in
practice means this checkout. Without it the block collapses to the single
line `coding mode round-trip skipped: agent has no route`, and the suite is
then proving the chip's honest-blank path rather than the feature. A routeless
binary that IS the preferred one still fails, so the skip cannot hide a
regression — but a green run on a machine that has never been through this
recipe is a smaller claim than one on a machine that has.

Nothing under `~/.local/bin` is touched, so a terminal `atag` keeps running
the released binary. Rollback is `rm -rf ~/atag-agent`; do exactly that once
the route ships in a release, or the desktop will keep preferring a build
that has fallen behind. Re-run `npm run build` and re-check `--version` after
every pull: a missing `dist/cli/index.js` fails at spawn time with an
unhelpful node error. The checkout tracks this branch, which exists only
until it merges, so update it with `git pull origin main` (plus a rebuild)
rather than a bare `git pull`.

The packaged app answers `--smoke` exactly like the dev build, which is how a
release candidate gets checked before it goes anywhere:

```bash
"/Applications/Atomic Agent.app/Contents/MacOS/Atomic Agent" --smoke
```

## App updates

`main/updater.ts` (ATO-229) uses `electron-updater` with `autoDownload` and
`autoInstallOnAppQuit` off: the app never downloads or installs anything
without a click.

- About 10 s after the window is up, then every 6 hours, it reads the feed
  (while Settings › General › "Check for updates automatically" is on, the
  default). A newer version is a toast at the top right: **Update** /
  **Not now**, and "Skip this version". Not now asks again on the next start;
  Skip never asks about that version again.
- Update downloads with progress in the toast (Cancel stops it), then
  **Restart** / **Later**. Later installs nothing on quit; only a Restart click
  (the toast or Settings › General) installs. Restart waits while an agent turn
  runs (this window's, or one the agent runs for Telegram, a task or a bot) or
  a model download / llama.cpp update runs, and says so: "Restart when the
  answer finishes". The check fails closed (`agentBusy`): an agent that is
  starting, or a `/health` that does not answer within 10 s, counts as busy.
- On Windows the app stops the agent and the managed model server before the
  installer starts (`shutdownForUpdate` in main.ts, at most 15 s): the
  installer replaces their files at once. If they do not stop, or the
  installer does not take over, nothing is installed and the app starts again
  (so it has its agent back). On macOS Squirrel replaces the app only after it
  has quit, and the normal quit stops both. Restart calls `quitAndInstall` at
  most once per app session.
- macOS offers no update where it cannot succeed: an app run from the DMG or
  Downloads (not in /Applications), or one signed ad hoc (no TeamIdentifier),
  says why in Settings instead.
- An app run from outside /Applications also asks at launch (ATO-370,
  `main/move-to-applications.ts`): "Move Atomic Agent to Applications?" with
  **Move** / **Not now**. Move calls `app.moveToApplicationsFolder()`, which
  moves and relaunches the app. Not now asks again on the next launch only;
  nothing is stored. Never asked in a smoke, dev or unpackaged run.
  `app_opened.in_applications` counts how many launches are outside.
- A failed automatic check (offline, no feed) shows nothing. Settings ›
  General › Check now shows the result in plain words.
- Linux (ATO-573): an AppImage updates itself like macOS and Windows (the
  feed's `stable-linux.yml` / `stable-linux-arm64.yml`, uploaded by the
  `linux-*` package jobs). A .deb does not: Settings says it is updated by the
  package manager or from the download page (updating it from the app would
  need a root password prompt).
- Beta (ATO-575): Settings › General › "Get beta versions" reads the feed's
  `beta-mac.yml` / `beta.yml` / `beta-linux*.yml` instead of the build's own
  channel. Turning it off never downgrades: the beta stays until a stable
  version is newer. A feed without beta files falls back to the build's own
  channel, so the switch never hides a stable release; when betas are
  published, each stable release needs a `beta*` copy too, or beta readers
  wait for the next beta. ATO-2414: no betas are published yet, so the row is
  hidden (`BETA_CHANNEL_SHIPPED` in `main/updater.ts`); a saved "on" keeps the
  fallback above and still gets stable updates. ATO-2745: while it is on, the row
  is shown anyway, so it can be turned off; once off it is hidden again (VS Code
  and Chrome keep the channel visible to people on it). Flip the flag with the first beta.
- The person's choices are in Electron userData `updates.json` (auto-check, beta,
  skipped version, last Not now, and the install in flight, which the new
  version reads once to send `update_installed`). Never in the agent's
  config.json.
- Required updates (ATO-1125, `main/update-policy.ts`): the feed's update files
  (`stable-mac.yml`, `stable.yml`, `stable-linux*.yml`, and the `beta*` copies)
  may carry one hidden line in `releaseNotes`, the same one the terminal reads
  from its GitHub release:
  `<!-- atomic-agent-update-policy: {"minimum":"0.0.7","broken":["0.0.6"]} -->`.
  Below `minimum` the toast and the empty chat warn, and a chat still starts.
  A `broken` version shows "Update required" on the empty chat and starts no
  new chat until it updates; an open chat and a running turn go on. Skip this
  version does not hide a required update. No line, a bad line, or a failed
  check: nothing changes. The line is added to the yml files by hand (or by
  the release job) when a version is listed; no release carries one yet.

### What a build and a release need

The feed is set when the app is built, in `electron-builder.cjs` (this is
the electron-builder config; it used to be the `build` key of package.json):

| Variable | Meaning |
|---|---|
| `ATAG_UPDATE_FEED_URL` | Base URL the update files are served from: the `desktop-latest` pre-release (below), set as a repository variable. `https://` only; `http://` is accepted for `127.0.0.1` / `localhost` (a local test feed, `scripts/serve-test-feed.sh`), anything else stops the build. Unset: `publish: null`, no `app-update.yml` in the app, and Settings says "Updates are not set up for this build". |
| `ATAG_UPDATE_CHANNEL` | `stable` by default (`canary` later). It names the files below. |

With the variable set, `electron-builder ... --publish never` still writes
the update files into `desktop/release/`. Everything a release uploads to
`<ATAG_UPDATE_FEED_URL>/`:

| Platform | Files |
|---|---|
| macOS | `stable-mac.yml`, `Atomic-Agent-<version>-arm64-mac.zip`; the zip's `.blockmap` is optional (it allows a differential download). The DMG is not needed in the feed. File names carry no space (`mac.artifactName`): GitHub renames a space in an uploaded asset to a dot, and `stable-mac.yml` would then point at a file that 404s (ATO-255). |
| Windows | `stable.yml` (merged, below), `Atomic-Agent-Setup-<version>-x64.exe` and `Atomic-Agent-Setup-<version>-arm64.exe`; their `.blockmap`s are optional. |
| Linux (AppImage) | `stable-linux.yml` with `Atomic-Agent-<version>-x86_64.AppImage`, and `stable-linux-arm64.yml` with `Atomic-Agent-<version>-arm64.AppImage` (ATO-573). The AppImage carries its blockmap inside, so there is no separate `.blockmap`. electron-updater reads `<channel>-linux.yml` on x64 and `<channel>-linux-<arch>.yml` on any other arch; the `linux-*` package jobs write them and fail when they do not (ATO-1230). The .deb and .rpm are not part of the feed. |

On Linux only the AppImage updates itself (ATO-573, above); deb and rpm
users take new versions from the download page, and a deb or rpm installed
from the atomic-agent apt/dnf repository is updated by the package manager.

Without the two Linux files every AppImage asks the feed for
`stable-linux.yml`, gets a 404 and never updates. That is how the 0.0.7 feed
went up (ATO-1230). Check the folder before uploading (below).

The `.yml` files name the installers by file name and carry their sha512, so
the installers go up first and the `.yml` last (a client must never read a
`.yml` whose files are not there yet). With `channel: stable`
electron-builder names them `stable*.yml`, not `latest*.yml`. A `canary`
build writes and reads `canary*.yml` from the same URL.

macOS installs from the **zip**, not the DMG (Squirrel.Mac); the mac target
list builds both. The update must be signed with the same Developer ID as
the running app, or Squirrel refuses it: an ad-hoc signed local `npm run dist`
cannot update itself. The desktop workflow refuses to build with a feed
without the signing secrets.

Windows has one `stable.yml` for both arches (ATO-252). electron-updater
reads that one file on x64 and on ARM64 and installs the `.exe` in its
`files` whose name contains the app's own `process.arch` (`-x64.exe` or
`-arm64.exe`), else the first `.exe` listed. The x64 and the arm64 job each
write a `stable.yml` that names only their own installer, so the two are
merged into one before upload; uploading both as they are would keep the
last one, and with only the arm64 file listed an x64 app would install the
arm64 installer:

```bash
cd desktop
node scripts/merge-update-yml.mjs \
  <desktop-win32-x64>/stable.yml <desktop-win32-arm64>/stable.yml stable.yml
```

The merged file lists both installers, keeps the legacy top-level
`path`/`sha512` on x64 (the build every existing Windows install has) and
takes the later `releaseDate`. It refuses two different versions and
swapped arguments. An x64 app running under emulation on an ARM64 PC keeps
updating to the x64 installer (its `process.arch` is `x64`); moving it to
arm64 takes a manual install of the arm64 one.

The arm64 installer is signed on an x64 runner (`.github/workflows/desktop.yml`):
DigiCert's signing tools are x64 only and `signtool sign` hangs under
emulation on Windows on ARM. The `agent-win32-arm64` job builds the agent
bundle natively on `windows-11-arm` and proves it runs there (including the
database probe afterPack would run); `package-win32-arm64` signs that bundle
and packs the app with `electron-builder --win --arm64` on `windows-2022`,
where afterPack skips the probe because x64 cannot run the arm64 agent.

Windows uses the NSIS installer silently and starts the app again after it.
The app accepts an installer only when its signer's CN is in
`win.signtoolOptions.publisherName` (electron-builder.cjs, written into
app-update.yml; "AtomicMail Systems OU", the DigiCert certificate). The
workflow fails a signed build whose installer's CN is not in that list.

### Where the feed lives

The feed is one fixed GitHub pre-release in this repository, tag
`desktop-latest`:

```
ATAG_UPDATE_FEED_URL=https://github.com/AtomicBot-ai/atomic-agent/releases/download/desktop-latest/
```

It is a pre-release so it never becomes the repository's Latest release,
which the terminal installers read. Each desktop release replaces its files
(installers first, the `.yml` files last). Put the five artifacts' files in
one folder (with the MERGED `stable.yml`), then let
`scripts/feed-files.mjs` check it: it refuses a folder that misses any
platform's `.yml` (mac, Windows, Linux x64, Linux arm64), a file one of them
names, or a Windows `stable.yml` that lists only one arch, and prints the two
upload commands in the right order. It needs no `npm ci`.

```bash
cd desktop
node scripts/feed-files.mjs <folder>        # --channel beta for a beta feed
```

What it prints, for reference:

```bash
gh release upload desktop-latest \
  "Atomic-Agent-<version>-arm64-mac.zip" "Atomic-Agent-<version>-arm64-mac.zip.blockmap" \
  "Atomic-Agent-Setup-<version>-x64.exe" "Atomic-Agent-Setup-<version>-x64.exe.blockmap" \
  "Atomic-Agent-Setup-<version>-arm64.exe" "Atomic-Agent-Setup-<version>-arm64.exe.blockmap" \
  "Atomic-Agent-<version>-x86_64.AppImage" "Atomic-Agent-<version>-arm64.AppImage" \
  --repo AtomicBot-ai/atomic-agent --clobber
# stable.yml here is the MERGED one (merge-update-yml.mjs above), never a single job's.
gh release upload desktop-latest stable-mac.yml stable.yml stable-linux.yml stable-linux-arm64.yml \
  --repo AtomicBot-ai/atomic-agent --clobber
```

The page's own downloads (DMG, .deb, .rpm, SHA256SUMS.txt) go up as before;
the feed does not need them.

**The workflow does all of the above (ATO-685).** `.github/workflows/desktop-feed.yml`
("Desktop update feed", started by hand) takes the ID of a successful
"Desktop packages" run, downloads its five artifacts, merges the two Windows
`stable.yml`, takes the signed `SHA256SUMS.txt` and `SHA256SUMS.txt.asc` from
the run's `desktop-checksums` artifact (it never sums the files itself, so
there is one sums file and the signature verifies it), runs `feed-files.mjs --require-sums`
(every yml, every file a yml names, both Windows arches, one version, every
sum; a `.zip`/`.exe` without its `.blockmap` is only a warning), and refuses a
version that is not newer than the one `desktop-latest` serves. It keeps the
whole folder as the artifact `desktop-release-<version>` (the DMG, .deb and
.rpm too, for the `desktop-v<version>` page release). With **publish** off,
the default, nothing is uploaded; with it on, the feed files go to
`desktop-latest`, installers and `SHA256SUMS.txt` (+ `.asc`) first, the `.yml` last.
A run from before the checksums job (ATO-1035) has no `desktop-checksums` and stops.

```bash
gh workflow run desktop-feed.yml --repo AtomicBot-ai/atomic-agent --ref <branch> \
  -f run_id=<Desktop packages run id>                 # check only
gh workflow run desktop-feed.yml --repo AtomicBot-ai/atomic-agent --ref <branch> \
  -f run_id=<Desktop packages run id> -f publish=true # publish: only after a separate "yes"
```

GitHub lists a workflow that only has `workflow_dispatch` once the file is on
the default branch (`main`).

Until the `desktop-latest` release exists, a check finds nothing (a failed
automatic check shows nothing). A draft release does not work as a feed: its
files need a GitHub login.

Release notes: a `release-notes.md` in `build/` (or `releaseInfo.releaseNotes`)
goes into the `.yml`; the toast shows its first line.

### Trying it without a feed

```bash
cd desktop
npm run build && npx electron . --fake-update=0.0.9
```

`--fake-update=<version>` is test only (like `--fake-ram`): every check
finds that version when it is newer than the app, the download is a fake
progress, and Restart says what it would do instead of quitting. The toast
shows about 10 s after the window. Settings › General shows the version and
Check now. The smoke task `--smoke --smoke-task=65` drives the same fake
(toast top right, Not now, Skip, progress, Restart waiting for a turn and
installing once, the switch off, Check now, the macOS reasons). It writes
`updates.json` and puts it back.

### A real A -> B test

Run the desktop workflow by hand twice from the same ref, both with
`feed_url = http://127.0.0.1:8765/desktop/`: A with `version_override` e.g.
`0.0.90`, B with `0.0.91` (the version is set in the runner only). Put B's
`stable-mac.yml` and `*-mac.zip` in `<dir>/desktop/`, run
`desktop/scripts/serve-test-feed.sh <dir>`, install A into /Applications
(or ~/Applications) and open it.

After Restart, ShipIt starts B without the environment A was opened with: B
uses the default state (`~/.atomic-agent` since ATO-416, the terminal agent's own) and userData, not an
`ATOMIC_AGENT_STATE_DIR` passed to A. Back both up before the test, or quit B
as soon as it is up and open it again with the test state.

## Flatpak

`flatpak/io.atomicagent.desktop.yml` (ATO-687) packs the desktop app as a
Flatpak with the app id `io.atomicagent.desktop`. It builds nothing from
source: it takes the published `.deb` of a `desktop-v<version>` release
(x86_64 and aarch64), moves `/opt/Atomic Agent` to `/app/atomic-agent` and
starts Electron through zypak (`org.electronjs.Electron2.BaseApp`), which is
how Chromium gets its sandbox inside Flatpak; the `.deb`'s setuid
`chrome-sandbox` is removed.

- Permissions: network, X11, sound, GPU (`--device=dri`, for local models),
  notifications, the Secret Service (safeStorage keeps API keys there) and
  `--filesystem=home`: the agent works on the user's files and shares
  `~/.atomic-agent` with the terminal app. Narrowing that is a product call
  and Flathub reviewers will ask about it.
- Updates: the in-app updater only updates an AppImage, so inside Flatpak
  Settings says the install is updated by the package manager; Flatpak
  (`flatpak update`) does it.
- Not working inside the sandbox as it is: "Open in Terminal" cannot start a
  terminal on the host (that needs `flatpak-spawn --host` and the
  `org.freedesktop.Flatpak` talk name, which Flathub does not grant lightly).
- A new release: `node flatpak/bump.mjs <version>` (from `desktop/`) rewrites
  the two `.deb` urls and sha256 from the release's `SHA256SUMS.txt` and adds
  a `<release>` to the metainfo. `test/flatpak-manifest.test.mjs` pins the
  manifest's shape.
- Build locally: the commands in the manifest's header. In CI: the manual
  "Desktop Flatpak" workflow (`.github/workflows/desktop-flatpak.yml`) lints
  the manifest and metainfo and uploads a `.flatpak` bundle per arch as an
  artifact. Nothing is published.

**Flathub is a separate, manual step** (a public listing; only after a
separate "yes"): fork `flathub/flathub`, open a PR on its `new-pr` branch
with this manifest and its two files, answer the review, after which Flathub
creates the `flathub/io.atomicagent.desktop` repository and the manifest
lives there. Before submitting: screenshots in the metainfo
(`<screenshots>`, Flathub requires them), a decision on `--filesystem=home`,
and proof of the `atomicagent.io` domain for the verified badge (a token
file under `https://atomicagent.io/.well-known/org.flathub.VerifiedApps.txt`).

## Layout

```
desktop/
  main/agent-client.ts   spawn + supervise `atag serve`, HTTP + SSE client
  main/agent-cli.ts      `atag` subprocesses: config reads/writes, models, traces
  main/backend-switch.ts the TUI's backend/provider/model decisions, main-side
  main/main.ts           lifecycle, window, IPC, the smoke harness
  main/menu.ts           the native menu bar
  main/pet-*.ts          the desktop pet: frames to states, the window, its routes and the answer relay (ATO-2391), outside turns and made pets (ATO-2513)
  main/edit-context-menu.ts  the right-click edit menu and spellcheck switch
  main/speech.ts         the one voice-input child: probe, start/stop, audio, install
  main/updater.ts        app updates (electron-updater), only ever on a click
  electron-builder.cjs   the packaging config, and the update feed (ATAG_UPDATE_FEED_URL)
  native/atomic-speech.swift  on-device transcription (SpeechAnalyzer), NDJSON on stdout (live, and --file for an audio file)
  native/atomic-fn-key.swift  hold Fn to dictate into any app: a listen-only event tap, down/up lines on stdout
  native/atomic-system-audio.swift  ATO-2514: the call's sound for Record a meeting (ScreenCaptureKit), raw PCM on stdout
  main/hold-key-uiohook.ts  hold Ctrl+Win to dictate into any app on Windows (uiohook-napi, in process)
  preload/preload.ts     the window.atomic bridge
  renderer/              index.html · styles.css · renderer.js · voice-worklet.js
  scripts/copy-renderer.mjs
  scripts/build-speech-helper.mjs
  test/drive.mjs         CDP driver: real clicks and keystrokes, observation only
  test/drive-ux.mjs      the r6-ux lane's driver (onboarding-mouse.mjs)
  test/drive-selector-lib.mjs  the r6-sel lane's driver (drive-selector.mjs)
  test/drive-cloud-lib.mjs     the r6-cloud lane's driver (cloud-setup.drive.mjs)
  test/harness.mjs       throwaway dirs, the first-run click-through, ask/waitTurn
  test/scenarios/        the human end-to-end scenarios + run-all.mjs
  test/onboarding-mouse.mjs    the first-run wizard, mouse only
  test/drive-selector.mjs      the composer's parameter controls per route
  test/cloud-setup.drive.mjs   cloud providers end to end, live keys
  test/README.md         which driver is which, and every trap they cost
```

The renderer is the design prototype, unbundled and unminified. `renderer.js`
ends with a live-wiring section: with `window.atomic` present it clears the demo
data and drives the real agent; without it, the file runs exactly as the
prototype does in a browser.

### Choosing while the engine starts

The composer selectors remain available during a route change. Pending model or
provider choices replace the waiting route, and a pending coding-mode choice is
kept separately. Engine operations run one at a time; Send remains held across
the hand-off until the final route and mode settle. An in-flight operation may
finish before the newest choice starts, but its stale feedback cannot close a
newly opened selector or overwrite the selected target. Interactive local starts
use `models start --interactive` to avoid waiting for the optional throughput
benchmark after health is ready.

### When the local model is not running

A turn on the managed local model that fails because its engine is not
running (it never started, or it died) says "The local model isn't running."
with one button, **Start model**, the same start as Settings › Models
(`cli:modelsStart`). It is known from `code: "local_engine_down"` on the
turn's failure frame, which arrives after the step's raw `fetch failed` error
frame and replaces it as the turn's reason, or, with an agent that sends no
such code, from a refused connection on the local route only. While the app's own supervisor
(`main/daemon-supervisor.ts`) is bringing the server back, the row says so and
offers no second start; once the model is up, the row's Try again resends the
message. Words and rules: [dead-engine.js](renderer/dead-engine.js).

## Atomic Chat Core, the default local engine

Atomic Chat Core is the default local engine. The agent's config migration writes `localModels.managed.engine: "atomic-core"` for everyone, and a config with no engine named runs Core too; the desktop reads it the same way (`managedEngineOf` in `main/agent-cli.ts`, `composerEngineId` in `renderer/composer-engines.js`). Only an explicit `"llama-server"` is llama.cpp. The engine is not a choice in the normal UI: the Local route draws only the backend and model controls, and a Fusion seat lists one neutral local row, **Local models** ("Runs on this machine"), which keeps whichever engine is configured. llama.cpp is never shown in the app, failure states included: it is a support-only fallback reached with `atomic-agent models engine llama-server`. There is no experimental flag any more.

Settings → Models → Advanced → Engine shows the running engine's install and update rows. Its **Engine choice** row appears only on llama.cpp (reachable only through that CLI command), with **Use Atomic Chat engine** as the quiet way back to Core; stop local models before switching. Model files are shared across engines. Core installation and model ownership are delegated to the agent's `models` commands; the desktop uses the same session credentials for native health/context probes and never force-kills Core-owned model processes. On Core, Update now runs the streamed `models update` (Core when it is missing, then the llama.cpp build Core picks) and draws it as a progress bar in the download banner. The first-run setup's runtime phase is the same `models update`, so it installs whichever engine the config names.

**When Core is not ready.** With Core selected, a failed Core download, verification or start leaves no local engine: the agent has no automatic fallback and ends every such failure with `Retry with: atomic-agent models update`. `main/engine-failure.ts` reads that hint (older agents' llama.cpp hints are still accepted), the agent's stage sentences ("The Atomic Chat engine could not be downloaded" / "did not pass verification" / "could not install its inference backend" / "could not start") or a line naming Atomic Core in every start, install and switch answer and turns it into one plain sentence (download, verify, backend, blocked or start). Main keeps it, sends it to the window (`engine:failure`) and clears it on the next success. The window shows a toast once, a strip over the composer while the route needs the local engine, and a card in Settings → Models (and in the setup's runtime row on first run), each titled "The local engine isn't ready" with one action, **Download again** (the engine install, or the setup's own retry). A failure that is the model, not the engine, carries its own title (`renderer/engine-failure-title.js`, ATO-2515): a damaged or missing model file reads "The model file needs to be downloaded again" (with **Download model again**), a model the engine is too old for reads "Update Atomic Agent to run this model" (the body says why). There is no llama.cpp button. The setup's runtime row is labelled **Local engine** whichever engine it installs.

**After a failed launch install.** When the launch installs Core's backend before starting the model and that install fails, nothing is started on top of it. The next engine install that succeeds (the download card's Retry, Settings' install, Download again) starts the model as the launch would have, once, when the route still needs it and the model is still on disk (`startAfterEngineInstall`, via `update`, so the window hears how it went). Every failed engine install, and how a background model start ended, is written to `agent.log` as well as the terminal and the console drawer (`sayDesktop`).

**A model Core could not load, and the CPU build (ATO-374).** With Core as the managed engine, a start whose model did not load (Core's `MODEL_LOAD_FAILED`, or the model server's "failed to load model" / "error loading model") reads as its own sentence, "The model couldn't load on this computer. Try a smaller model, or use a cloud model.", with `reason: load` and `retryable: false`: the engine is fine, so **Download again** is not offered. When the agent moves a start to the CPU build because the GPU build could not load the model (today the managed llama.cpp start's "falling back to the CPU build" / "retrying start on the CPU build"; Core's own fallback is ATO-344), main sends `engine:cpuFallback` and the window says once on the app line, and keeps as one amber line in Settings → Models until a later start runs without the switch: "The model couldn't load on your graphics card. Switched to the CPU build, it will be slower." A failure card that follows such a switch carries the same line.

**A damaged or missing model file (ATO-1745).** A load that failed because the model file is damaged (llama.cpp's "invalid magic", a tensor past the end of a truncated file) or missing ("failed to open GGUF file … No such file") is not `load`: it reads "The model file is damaged. Download the model again." or "The model file was not found. Download the model again." (`reason: model_file_corrupt | model_file_missing`). The words are the agent's own (`main/engine-exit-words.ts`, mirrored from `src/local-llm/server/engine-exit-reason.ts`), read from the start's answer and, since Core's answer may not repeat llama.cpp's line, from this run's server log line. The card, the composer strip and Settings › Diagnostics (Engine and Model rows) offer **Download model again** in place of Download again and Start model. It runs the same pull as Settings › Models' Download (`cli:modelsRedownload` → `startModelPull`); for a damaged file main first deletes the weights in the app's models folder (`main/model-redownload.ts`), since the agent's downloader skips a file that exists. The projector stays, and a model added from disk is never touched. Main deletes only when its card names that same model (`modelId`, recorded when the card went up, `mayDeleteWeights`); otherwise it pulls only when no weights are on disk. A good file the engine is too old to read ("unknown model architecture", "unknown pre-tokenizer type" (ATO-4601), "unknown ggml type") is `model_unsupported`: "This model needs a newer engine. Update Atomic Agent, then start it again.", with no re-download.

**A quant type the engine runs wrong (ATO-4601).** Before a load, `models start` reads the model file's header and compares it with the engine's llama.cpp build (`src/local-llm/catalog/quant-engine-gate.ts`): weights stored in a Hadamard-rotated basis (`prism.hadamard.*`, Ternary-Bonsai's Q2_0) need llama.cpp b11556 or newer, since an older engine loads them without an error and answers with nonsense (plain Q2_0 runs fine), and a file type the engine does not define is named too. The start still runs and prints one `warning:` line; `modelsStart` (`main/agent-cli.ts`) reads it (`main/quant-warning.ts`), main sends `engine:quantWarning` ({text, at}, or null after a start with nothing to say or a failed one) and the window says it once on the app line: "<model> is quantized as Q2_0, which this version of the local engine runs wrong: its replies may be nonsense. Update Atomic Agent, or pick another quantization."

Core release checks run after startup and every six hours, like app checks. Check for updates also runs on demand. A check never downloads or stops a model, and a machine with no Core installed yet gets no update toast (Core comes with the first model start or from the installer). An unsupported newer Core is described as needing a newer Agent build. Update now refuses while local models run. The existing app updater remains responsible for the desktop app itself.

### Bundled Atomic Chat Core

The installer carries Atomic Chat Core, so the first local model needs no Core download.

- **Where it comes from.** `npm run fetch-core` (`scripts/fetch-core.mjs`) downloads the release asset for the target (`--platform darwin|win32|linux --arch x64|arm64`, or `--slug win32-arm64`) from `AtomicBot-ai/atomic-chat-core` into `build/core/<platform>-<arch>/`. The version is `BUNDLED_CORE_VERSION` in `main/core-bundle.ts`, the one place to bump it, and it must be a version the agent lists in `CORE_VERSIONS`. The `dist*` scripts and every job in `.github/workflows/desktop.yml` run it before electron-builder.
- **Verification.** The asset must match exactly one line of the release's `SHA256SUMS`, or the build fails. A file that already matches is not downloaded again. `afterPack` fails the build when `resources/core/` has no binary.
- **Signing.** macOS: electron-builder signs `Contents/Resources/core/atomic-chat-core` with the app (Developer ID, hardened runtime, `entitlementsInherit`), and notarization covers it. Windows: the workflow signs `build/core/<slug>/atomic-chat-core.exe` with signtool before packaging, like the agent binaries (both x64 and the arm64 job on the x64 runner). Without the secrets the build still succeeds, unsigned.
- **First launch.** `seedBundledCore(dataDir)` (`main/core-seed.ts`) copies the binary to `<dataDir>/core/versions/<version>/` and writes `verified.json` with the sha256 of the copy on disk. That is not the release hash: signing changes the bytes, and the release hash was already checked at build time. A valid install is never overwritten, and `active.json` stays the agent's.

### Composer inference engines

Local mode shows the backend and model controls only; the engine is not named or chosen there. Fusion shows an engine/provider and model pair for each role (a local seat reads **Local models**, never an engine name, so it is not confused with the Atomic Chat (local) provider preset), separated by the swap control. Model catalogs and model pins follow their own role; changing a worker does not activate it as the orchestrator. The managed runtime has one local slot, which can move between roles with swap. A loaded local model must be stopped before its engine changes. Route changes keep the existing busy-turn and Stop guards.

### Fusion models by role (ATO-1754)

Settings › Models › Fusion lists the five task roles the planner hands out (plan, build, review, explore, utility) under the worker reasoning row, one row each ([renderer/fusion-roles.js](renderer/fusion-roles.js)). A row picks a provider (**Workers' model (default)** first, then every configured provider) and, for a cloud or OpenAI-compatible provider, a model from the same `providerModels` list the Cloud tab uses, with its deadline and session cache ([renderer/llm-model-list.js](renderer/llm-model-list.js)). The first model choice, **Default**, names the model the agent runs for a role with no model of its own: the workers' model on the workers' provider, the planner's model on the planner's provider, otherwise the entry's default; the saved line names it the same way. A llama-server entry shows **Loaded on the server** instead of a list, since it serves the model it loaded. A second local entry, while the planner or the workers already hold a local model and `mixLocalModels` is not set, says it runs on the workers' model, as the agent does. Each change is one compare-and-swap write of `llm.runMode.fusion.roles` and `roleModels` through `cli:fusionRole` ([main/fusion-roles-ipc.ts](main/fusion-roles-ipc.ts)); the plan in [main/fusion-roles.ts](main/fusion-roles.ts) follows the agent's `withFusionRolePin` (a new provider without a model drops the old model, clearing removes both, no empty map is written, unknown roles stay). It applies after Restart Agent Runtime. The terminal has the same through `/runmode roles` and `/runmode role <role> <provider> [model] | off`.

Between the worker reasoning row and the roles, Settings › Models › Fusion has **Send tasks too big for this machine to the cloud** ([renderer/fusion-auto-place.js](renderer/fusion-auto-place.js)), off by default. It is the agent's "local or cloud" rule (`llm.runMode.fusion.autoPlace`): a task the local model would not finish within its time limit at the measured speed goes to the cloud model picked in the list under the switch (`autoPlaceProvider`; every configured provider that is not a local llama.cpp server, first **None: ask me**). The cloud model is never guessed: with none picked the agent asks, or the task stays local. The grey line says it only works within the turn spending cap (`turnBudgetUsd`), and says to set one first when there is none. Each change is one compare-and-swap write through `cli:fusionAutoPlace` ([main/fusion-auto-place-ipc.ts](main/fusion-auto-place-ipc.ts), plan in [main/fusion-auto-place.ts](main/fusion-auto-place.ts)); off removes `autoPlace` and keeps the provider. It applies after Restart Agent Runtime. The terminal has the same through `/runmode autoplace on [provider] | off`.
