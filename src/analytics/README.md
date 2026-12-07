# Analytics and opt-out

Status: current
Owner: src/analytics/

Owns product telemetry and usage metering. Preserve opt-out/kill-switch handling and sanitized dimensions; distinguish product analytics from local trace capture.

Entry point: [analytics-client.ts](analytics-client.ts). Read the root instruction route and the underlying domain instructions before cross-domain changes.

Checks: `npx vitest run src/analytics` when tests are present; `npm run lint`; `npm run docs:check`.

## Offline mode

Offline mode (`network.offline` or `ATOMIC_AGENT_OFFLINE=1`, ATO-1084) counts as a kill switch in `isAnalyticsKilledByEnv`: no PostHog or Sentry client is built while it is on, and a client built before it was switched on at run time drops every event while it is on (ATO-1085). See [offline mode](../llm/docs/offline-network.md).

## Install events and the shared state folder

Every event carries `surface` (`desktop` / `tui` / `cli`), stamped by the client after the caller's properties so no event can drop or change it (ATO-1603). A client built without dimensions still stamps it, from `ATOMIC_AGENT_SURFACE`, else `cli`. The desktop app stamps the same property name on its own events. That is the one surface property: there is no `$app_surface`. Events with no surface at all come from builds older than 0.6.7.

Desktop (0.0.3 and later) and the terminal share one state folder, `~/.atomic-agent`, so they share `analytics.json` and one install id. `app_installed` is still counted per surface: the file keeps one "sent" flag for the terminal (`appInstalledSent`, used by `tui` and `cli`) and one for the desktop (`appInstalledSentDesktop`), picked by the `surface` passed to `captureAppInstalled` (ATO-1227). Each surface therefore reports `app_installed` once. `other_surface_installed` on that event is `true` when the other surface's flag is already set, or when a legacy separate state dir (`~/.atomic-agent-desktop`) holds an `analytics.json`.

A file written before the desktop flag existed has only `appInstalledSent`; it reads as "terminal reported, desktop not". On a machine where the desktop ran first on an older build, the desktop therefore sends `app_installed` one more time after the upgrade.

`first_message_sent` and `model_configured` are split the same way (ATO-1262): `firstMessageSent` / `modelConfiguredSent` for the terminal and `firstMessageSentDesktop` / `modelConfiguredSentDesktop` for the desktop. The store takes the process's surface at construction (`runtime-observability.ts`), so callers need not pass it. A file from before the split reads as "terminal reported, desktop not", so on a machine where the desktop already sent its first message on an older build, it sends `first_message_sent` and `model_configured` once more after the upgrade.

Writes merge the file's current flags first (a flag only goes from `false` to `true`) and keep keys this build does not know, because both surfaces may have the file open at once. Older builds rewrite the file with only the keys they know, so an older terminal can drop `appInstalledSentDesktop`; the desktop then reports once more.

## `install_page` on `app_installed`

`app_installed` also carries `install_page`: the atomicagent.io article the install came from, so we can tell which posts bring installs. It comes from `ATOMIC_AGENT_INSTALL_PAGE`, else the first line of `<stateDir>/install-page`, which `scripts/install.sh` / `install.ps1` write from the same variable (the first recorded page is kept). The only values that can leave the machine are `/blog/<slug>/` and `/compare/<slug>/`, slug `a-z`, `0-9` and `-`, 1 to 80 characters ([resolve-install-page.ts](resolve-install-page.ts) `parseInstallPage`: an `https://atomicagent.io` origin, a `?query` and a `#hash` are stripped first; anything else is dropped and nothing is sent). It is the only path-like value analytics sends: a narrow exception to ATO-419's "one fixed word" rule, approved by the product owner, because it can only ever be one of our own public article paths, never a URL, a host or anything the operator typed. `install_source` stays a fixed word list. It is sent on `app_installed` only, not stamped on every event, and goes out only when analytics is on.

## Team and CI tags

Two tags mark runs that are not a person at a keyboard. Neither one stops events; `ATOMIC_AGENT_ANALYTICS=off` (or `DO_NOT_TRACK=1`) is the only way to send nothing.

- `test_run: true` on the event and `atomic_team: true` on the person: our own machines and test runs, from `ATOMIC_AGENT_TEAM=1` or a `~/.atomic-agent-team` file ([read-team-run-marker.ts](read-team-run-marker.ts), ATO-1247). Left out of the metrics.
- `automation: true` on the event and on the person: the process runs on a CI server, detected from the usual CI variables (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `JENKINS_URL`, ...; [read-ci-environment.ts](read-ci-environment.ts), ATO-272). Counted as use (decision 12.10.2026: only our own runs are left out), tagged so a dashboard can split it. Only the boolean is sent, never the CI system's name or job ids.

## `ui_action` from the terminal

Every built-in slash command the TUI runs sends one `ui_action` (ATO-1465), the same event name and property names the desktop uses, so a dashboard can union both and split them by the `surface` the client stamps on every event (`tui` here, `desktop` there).

- `action`: the command's canonical name with its slash (`/report`, `/discord`; an alias counts as its command, so `/cost` is `/usage`). Never its arguments: `/discord foo bar` sends `/discord`.
- `via`: `slash` (typed), `palette` (picked in the slash palette) or `menu` (a menu entry that runs a command).

Only names from the built-in registry are sent. Skills, plugin commands, unknown input and plain messages send nothing. The event goes through the normal client, so it is dropped while analytics is off, under `ATOMIC_AGENT_ANALYTICS=off` and under `DO_NOT_TRACK`. Wiring: `reportBuiltInSlashCommand` in `src/tui/submit-handler.ts` → `TuiAppCallbacks.onUiAction` → `runtime.reportUiAction` → `captureUiAction`.

TUI navigation is counted the same way (ATO-4756), with action words in the desktop's `sanitizeAct` style ([nav-ui-action.ts](../tui/nav-ui-action.ts)):

- `tab:<tab>`: a Manage / Observe tab or pane came on screen (`tab:models`, `tab:integrations`, `tab:swarm`, ...), `tab:chat` when the chat came back. Any way of getting there counts once: a key, a click, a button.
- `menu:<node id>`: a menu node that runs no slash command was activated (today only `go.observe.llm-logs`). A node that runs a command is counted as that `/command`, with `via: menu`.
- `backend:<cloud|local|custom|fusion>`: a backend picked in the composer switch.

`via` takes more of the desktop's `UI_VIA` words here: `shortcut` (a key, a `ctrl+g` chord), `click` (a mouse press), `menu`, and `other` when the change came more than a second after the last key or click (a step that finished on its own). An unknown `via` is sent as `other` (it used to be `slash`).

Every tail comes from a registry in code: the `TuiTab` union, the menu registry, `ComposerBackendKind`; [ui-action-words.ts](ui-action-words.ts) drops anything not shaped like a slash name or `tab:` / `menu:` / `backend:` plus a lowercase id. One input is counted once: when a slash command or a menu node already sent its `ui_action`, the tab change it causes is not sent again. At most 200 navigation `ui_action` (`tab:` / `menu:` / `backend:`) per process, the desktop's cap per app session (`runtime.reportUiAction`); slash commands stay uncapped, as before.


## `update_checked` from the terminal

Each successful startup update check in the TUI sends one `update_checked` (ATO-1007), the "share of installs on the current version" metric. `app_version` is already on every event; this event adds what the running version cannot know by itself:

- `latest_version`: the latest release at that moment, without the `v`.
- `on_latest`: `true` when no newer release exists.
- `update_required`: `true` when the release policy (`src/update/update-policy.ts`, ATO-1125) lists the running version as broken or below its minimum; `required_reason` is then `broken` or `below-minimum`.

A failed check (offline, rate limit) sends nothing. The check, and so the event, only runs where the startup check runs: `update.checkOnStartup` on, a binary that can update itself, and not a deb, rpm or AUR install. Wiring: `ChatOrchestrator.checkForUpdate` → `runtime.reportUpdateChecked` → `captureUpdateChecked`.

## `starter_suggestion_shown` from the terminal

When the TUI's empty chat draws its starter suggestions (ATO-4566: "Sort the 214 files in Downloads", "Explain this project", built from the names at the top of the working folder, [starter suggestions](../starter-suggestions/README.md)), it sends one `starter_suggestion_shown`, once per appearance of the empty chat. No properties: never the folder, a file name or a suggestion's text. Its own name on purpose: the desktop's `suggestion_shown` counts the next-step suggestion (ATO-1096), a different thing. Dropped while analytics is off, under `ATOMIC_AGENT_ANALYTICS=off` and under `DO_NOT_TRACK`. Wiring: `SplashBanner` → `TuiAppCallbacks.onStarterSuggestionsShown` → `runtime.reportStarterSuggestionShown` → `captureStarterSuggestionShown`.

## `update_installed` from the terminal

A successful self-update of the terminal sends one `update_installed`, the same event name the desktop app sends for its own updates; `surface` tells them apart. An update re-runs the installer, which downloads the same release archive a new install does, so the metrics digest (`sosidudku1/atomic-metrics-bot`) subtracts these from the GitHub download count instead of guessing updates from version changes. `app_version` on the event is the version updated from, since the old binary is still running.

- `via`: `tui` (the in-app update offer, `ChatOrchestrator.runUpdate`) or `cli` (`atomic-agent update`, sent through a one-shot client: [report-update-installed.ts](report-update-installed.ts)).
- `version`: the version installed, without the `v`, when it is known and a plain version; otherwise left out.

Only a finished update counts: a failed or cancelled one sends nothing, and a re-run of `install.sh` by hand sends nothing either. Dropped while analytics is off, like every event.

## Local turn speed on `message_sent`

A turn served by a local llama-server also carries `prefill_ms` (time spent reading the prompt), `gen_ms` (time spent generating) and `gen_tokens_per_s`, summed over the turn's completions from llama.cpp's own `timings` (ATO-1026, [turn-usage-meter.ts](turn-usage-meter.ts) `recordTiming`). Completions with a `usage` block (cloud providers, subscription CLIs) and OpenAI-compatible servers that report zero times add nothing, so cloud turns carry none of the three. Model loading time is not in these figures: llama-server does not report it per completion.

## Desktop events the terminal also sends

The TUI sends the desktop's product events where it has the same action (ATO-4571), with the same event name and property names, so a dashboard unions both surfaces and splits them by `surface` (`tui` here). Fixed words and counts only: never a path, a server or skill name, a token, a task's prompt, a tool argument or any text. Every value is checked against its list in [terminal-product-events.ts](terminal-product-events.ts); an unknown approval category is sent as `other`, any other value outside its list drops the event. One runtime method carries all of them: `runtime.reportProductEvent` → `captureTerminalProductEvent`. Dropped while analytics is off, offline, under `ATOMIC_AGENT_ANALYTICS=off` and under `DO_NOT_TRACK`.

| Event | Properties | Sent when (wiring) |
|---|---|---|
| `approval_answered` | `choice` (`allow_once` / `allow_in_chat` / `allow_always` / `deny` / `abort` / `deny_with_text`), `category` (the approval category), `level` (1-5) | An approval prompt is answered in the TUI: `y` allow_once, `s` / `a` allow_in_chat, a saved rule allow_always, `n` / Esc deny, Ctrl+C (deny and stop the turn) abort, the desktop's word for Esc on its card, a typed reply deny_with_text, a changed path allow_once. A prompt that closes with no key (timeout, turn stopped elsewhere) sends nothing here; the desktop counts those as `approval_closed`, which the terminal does not send. Read from the gate before the resolve ([src/tui/report-approval-answered.ts](../tui/report-approval-answered.ts), `tui-command.ts`). The desktop's `input` and `ms_to_answer` are not sent: a key and a click reach the same handler, and the terminal does not time the prompt. |
| `workspace_chosen` | `via` (`flag` / `restored` / `shell`) | A TUI launch whose working folder is not the home folder and differs from the previous terminal launch's: `--cwd` / `--working-dir`, the last session's folder reopened (ATO-5), or the shell's folder. Relaunching in the same folder sends nothing. The previous folder is remembered as a sha256 of its absolute path in `<stateDir>/tui-last-workspace`, never sent ([src/tui/report-workspace-chosen.ts](../tui/report-workspace-chosen.ts)). The TUI cannot change folder inside a session, so there is no other trigger. The desktop sends it with no property when a folder is picked; `via` is terminal-only. |
| `task_created` | `kind` (`cron` / `interval` / `at`) | A task is scheduled from the Tasks tab or `/task new` (`TasksOrchestrator.createTask`). Not for tasks the agent schedules with `tasks.*`. |
| `task_action` | `action` (`run` / `cancel`) | Run now, once the run was claimed; cancel, once the task is cancelled (`TasksOrchestrator`). |
| `telegram_setup` | `step` (`enable` / `token_saved` / `token_cleared` / `owner_cleared`), `result` (`ok` / `error`) | A Telegram field saved in the Integrations hub that is one of these steps (`channelSetupStep`). |
| `discord_setup` | same as `telegram_setup` | The same steps for Discord. Terminal-only name for now: the desktop has no Discord setup screen. |
| `mcp_server_added` | `result` (`ok` / `error`) | An MCP server added on the MCP tab: `ok` once it is saved, `error` when the JSON or the save was refused (`McpOrchestrator`). |
| `mcp_server_action` | `action` (`toggle` / `restart` / `remove`) | After that action on the MCP tab succeeded. |
| `skill_installed` | `result` (`ok` / `error`), `risk_acknowledged` | A hub install; `risk_acknowledged` is `true` when the scan warned and the operator confirmed (`SkillsOrchestrator`). |
| `skill_action` | `action` (`enable` / `disable` / `remove`) | After that action on the Skills tab succeeded. |
| `model_download_started` | `model_id` (a curated catalogue id, else `hf_custom`; `custom` for a file already on disk), `source` (`curated` / `hf`), `size_gb` (1 decimal), `has_projector`, `trigger` (`onboarding` / `settings` / `selector` / `first_run` / `upgrade` / `other`, from the desktop's list), `projector_only` | A chat-model download the operator asked for begins in the TUI: `settings` from the Models and LLM panes and for a model added from Hugging Face or from a file, `selector` for a model picked in the composer's model or worker switch, `onboarding` from the first-run picker, `first_run` for the automatic starter, `upgrade` for the offered upgrade after the starter, `other` for `/model pull` and `/model use` ([model-download-report.ts](../tui/local-models/model-download-report.ts), `LocalModelsOrchestrator.pullModel`, ATO-4754). A model already on disk sends nothing. One `started` per download job in a process: resuming a paused job, or watching it again after another pull detached the watch, sends no second one ([model-download-reports.ts](../tui/local-models/model-download-reports.ts)). |
| `model_download_finished` | the started properties, plus `result` (`ok` / `failed` / `cancelled`), `ms`, `percent_reached` (100 on `ok`), `projector_skipped` (the weights landed, the vision projector did not) | Once per download job run. A pause sends nothing (the job is not over); only a real cancel sends `cancelled`. A download that was detached (another pull of the same kind, the TUI closing) and is adopted later, in this process or the next launch, sends its finish then, with `trigger: other` when this process did not see it start and `ms` from the worker record's start and end times (left out when the record has no end time). The desktop's `quant`, `fit`, `reason` and `avg_mbps` are not sent: the terminal cannot measure them honestly (a resumed partial makes the byte count say more than this run moved). Validated in [model-download-event-properties.ts](model-download-event-properties.ts); a user-added id or a path never passes. |

`message_sent` also carries `tool_calls`: how many tool calls the turn made, counted back from the transcript to the previous turn's reply ([count-turn-tool-calls.ts](count-turn-tool-calls.ts); the desktop's `chat_turn_ui` uses the same name). `step_count` stays: it counts inferences, and one inference can run several calls. Sent for every surface's `message_sent`, a count only.

## Why a turn was cancelled, on `message_sent`

A cancelled turn (`outcome: cancelled`) also carries `cancel_phase` and, when the host said who stopped it, `cancel_by` (ATO-4565). The names and values follow the desktop's `chat_turn_ui` (ATO-1026), so one breakdown reads both surfaces.

- `cancel_phase`: what the turn was doing ([turn-cancel-phase.ts](../runtime/composition/turn-cancel-phase.ts)): `waiting_first` (nothing came back yet, "stopped before the first token"), `provider_wait`, `tool`, `waiting_next`, `generating`.
- `cancel_by`: `user` (Esc then `1`, Ctrl+C then `1`, `/abort`), `app` (the app quitting: Ctrl+C twice, `/quit`), `window_closed` (SIGHUP: the terminal window was closed), `signal` (SIGTERM or SIGINT from outside the app). The TUI aborts the turn with a `TurnCancelledError` that carries it ([turn-cancel-reason.ts](../agent/turn-cancel-reason.ts)); other hosts send none, so the property is absent there.

Enum words only. On shutdown the runtime waits for stopped turns to settle (`SHUTDOWN_TURN_GRACE_MS`) before it flushes analytics, so the event of a turn stopped by a quit or a closed window is sent when the turn ends inside that wait.

## Why a turn failed, on `message_sent`

A failed turn (`outcome: failed`) also carries `error_category` (ATO-4753): the failure class from the runtime's taxonomy (`LlmFailureCategory`, [failure-category.ts](../llm/reliability/failure-category.ts)): `transport`, `grammar`, `model`, `tool` or `cancelled`. The property name and the list are the desktop's `chat_turn_ui.error_category`, so one breakdown reads both surfaces. The desktop's bundled agent sends `message_sent` through this same runtime, so desktop turns carry it too.

- Source: the category on the turn's `loop_failed` event; for a turn that threw instead of resolving, the category of the thrown value only when it is a typed `LlmFailure` ([turn-error-category.ts](../runtime/composition/turn-error-category.ts)). Any other throw (a `UserPromptSubmit` hook refusal, a full disk on save) sends no `error_category` rather than a guessed `tool`.
- A turn that threw because it was stopped (its signal aborted, or an abort, e.g. stopped while still queued behind another turn) is sent as `outcome: cancelled`, with `cancel_phase` / `cancel_by` when known, not as `failed`.
- Only the category word, checked against the list in [message-error-category.ts](message-error-category.ts); a value outside it sends nothing. Never the error's message, a status line or a URL.
- Absent on every other outcome (`reply`, `finish`, `cancelled`, `max_steps`). Dropped while analytics is off, under `ATOMIC_AGENT_ANALYTICS=off` and under `DO_NOT_TRACK`, like every event.

## `app_closed` from the terminal

When the TUI ends it sends one `app_closed` (ATO-4755), the desktop's event name, so a dashboard reads both surfaces with one breakdown. Properties:

- `session_minutes`: how long the run lasted, one decimal (desktop name).
- `turns_in_session`: how many of the person's turns typed in this TUI the run sent (`message_sent` with origin `tui`, desktop name). A Telegram, Discord or HTTP turn the same process runs does not count. A TUI turn still running when the app is told to close counts as one.
- `how`: `quit` (`/quit`, the menu's Quit, or another exit the app asked for: a restart after an update, an uninstall), `ctrl_c` (Ctrl+C twice), `window_closed` (SIGHUP: the terminal window was closed), `signal` (SIGTERM or SIGINT from outside the app). The first one said wins.
- `last_actions`: the run's last 15 actions, oldest first, from an in-memory ring ([recent-actions.ts](recent-actions.ts)), in the desktop's vocabulary: `cmd:<name>` for a slash command `ui_action` (`/report` becomes `cmd:report`), a navigation `ui_action` word as sent (`tab:models`, `menu:...`, `backend:...`), `onb:<step>` for each `onboarding_step`, `turn:<outcome>` for each counted TUI turn with `/<error_category>` on a failed one (`turn:failed/transport`), and `download:<result>` for each `model_download_finished`. The terminal's turn outcomes are `message_sent`'s (`reply` / `finish` / `cancelled` / `failed` / `max_steps`); the desktop's are `chat_turn_ui`'s, so a breakdown on `turn:` words should split by surface. A turn still running at close adds `turn:cancelled`. Only words already checked against their lists go in; never text, an id or a path. Nothing is written to disk.

`how` and `last_actions` are new for both surfaces: the desktop sends the same names and words.

Captured once per process, at the moment the TUI says how it is ending, while the analytics client is still open; shutdown's bounded flush then sends it ([runtime-app-session.ts](../runtime/composition/runtime-app-session.ts)). If that capture throws, `beforeAnalyticsFlush` in `runtime-lifecycle.ts` tries once more right before the flush; otherwise it does nothing. Only a host that says how it ends sends it: the TUI calls `runtime.reportAppClosing` from its quit callback and its signal handler; `serve`, the sidecar and one-shot `run` send none. Dropped while analytics is off, offline, under `ATOMIC_AGENT_ANALYTICS=off` and under `DO_NOT_TRACK`.

## Post-reply offers

The one-line offers after a good answer (ATO-4569, ATO-4570; rules in [post-reply offers](../runtime/offers/README.md)) send one event per outcome, the same names and properties on the terminal and the desktop ([post-reply-offer-events.ts](post-reply-offer-events.ts)):

- `post_reply_offer_shown`: `offer` (`repeat_task` / `connect_channel`).
- `post_reply_offer_accepted`: `offer`; `cadence` (`daily` / `weekdays` / `weekly`) on `repeat_task`.
- `post_reply_offer_dismissed`: `offer`; `reason` (`no_thanks`, never offered again, or `later`).

Fixed words only: never the request, the schedule's time, a chat or task id. Dropped while analytics is off. Wiring: the terminal's `PostReplyOfferOrchestrator` → `runtime.reportPostReplyOffer` → `capturePostReplyOffer`; the desktop's own client with the same allowlist.
