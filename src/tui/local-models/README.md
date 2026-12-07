# Local model management UI

Status: current
Owner: src/tui/local-models/

This feature owns local-model selection, status projection and TUI orchestration. Read [TUI instructions](../AGENTS.md) and [local-llm instructions](../../local-llm/AGENTS.md) for underlying downloads/server operations; persistence follows [config instructions](../../config/AGENTS.md). Moving UI does not move the model/server assets or their processes into the view layer.

## Presentation and transitions

[LocalModelsPanel and LocalModelDetail](local-models-panel.tsx) render chat/embedding rows, availability, daemon status and detail with measured row windows. [Panel state](local-models-panel-state.ts), [actions](local-models-actions.ts), [reducer](local-models-reducer.ts), [keys](local-models-key-bindings.ts) and [HF keys](local-models-hf-keys.ts) own the corresponding state/input. LLM panel and DebugPane compose these views; LLM primary actions retain activation/preflight rather than creating a second switching path.

[Hugging Face branch](local-models-hf-branch.tsx) binds local state/actions to [reference editor](hf-reference-editor.tsx) and [pick list](hf-pick-list.tsx). Onboarding deliberately reuses these specialized views via callbacks, including hfChoiceLine/windowHfChoices and measurement constants. They do not import onboarding or either flow's state/key table; the pick list does depend on local-llm repo types and RAM warning policy, so it is not a generic domain-free primitive. The reference editor uses shared MultiLineEditor/mouse/theme. Rated choices (ATO-450) carry a per-row badge after the size (Recommended, fit, speed estimate) from hfChoiceRating; both flows pass the configured machine probe to the lookup. RAM warnings inform selection without forbidding it; hidden choices/mmproj messaging remain part of the view contract.

[Models folder screen](models-dir-screen.tsx) (ATO-2504, `F` on the Models tab and on Manage › LLM › Local) shows where the downloaded models are and moves them, like the desktop card and `atomic-agent models dir`. [State and reducer](models-dir-state.ts) keep `panel.modelsDir`; [keys](models-dir-keys.ts) are shared by both key tables and swallow every key while the path editor is open; [the orchestrator](models-dir-orchestrator.ts) runs the CLI's `runModelsDir` in-process inside the model-operation turn, so no launch start, `s` or restart overlaps the copy and the supervisor holds off; the turn is not a blocking switch, so a cloud chat turn is not held up by a long copy. Esc stops a move through an AbortSignal (the command puts the models back), an empty line goes back to the default folder, and a folder whose disk is not connected is said as such.

[Notification prompt](notify-prompt-box.tsx) renders the selected notification route and real pull progress; [notification keys](local-models-notify-keys.ts) and [persistence](persist-download-notify.ts) handle the choice. [DownloadChip](download-chip.tsx) projects pull/worker waiting state into StatusBar's one-row budget, shedding ETA/bar/label or disappearing when needed. It does not own a download. Shared [transfer rate](../hooks/use-transfer-rate.ts) also serves onboarding progress and the local-turn gate.

[Log view](local-llm-logs-panel.tsx) renders [log state](local-llm-logs-state.ts). It takes a bounded tail, while the orchestrator reads/polls the file only through its existing start/stop log-refresh path. Keeping this view here aligns it with its reducer/state; the distinct log state cadence is preserved.

## Operations and resources

[LocalModelsOrchestrator](local-models-orchestrator.ts) projects catalog/download/daemon state and binds UI requests to local-llm operations. It owns refresh/log timers, download watches and supervisor interaction. Shutdown detaches watches so background workers continue, clears timers and stops only its supervised daemon under existing stopOnExit/other-live-session conditions. [Supervisor](daemon-supervisor.ts), [wedge watch](daemon-wedge-watch.ts), [port clearance](local-models-port-clearance.ts) and [restart seam](local-models-daemon-restart.ts) remain unchanged. Picking a cloud chat model calls `stopChatForCloudSelection`: it stops only the chat daemon, keeps the embedding daemon and `memory.embeddings.enabled`, drops supervision of the chat side and still tears the kept embedding daemon down at exit. With embeddings off, no downloaded model or a start in flight it runs the full `stopDaemon`, which the `s` key and Stop keep using.

After an embedding model is picked, pulled, removed or toggled, and after the daemon side settles, the orchestrator fires `onEmbeddingModelChanged`. The chat orchestrator calls `runtime.reconnectMemoryEmbeddings` there (and silently after a managed daemon restart) and prints the [memory line](describe-memory-embedding-reconnect.ts), so memory follows the model without a restart.

The local HF lookup owns its AbortController/identity guard and explicit Escape cancellation. This move does not change shutdown behavior or prove every request lifetime is covered. Catalog writes and paired downloads still use local-llm; validated config writes/cache invalidation use the existing [shared TUI config helper](../persist-user-local-models-config.ts). That helper and [backend readiness](../local-backend-readiness.ts) are used by several flows/commands and remain outside this feature. CLI/domain operations must follow their domain owners, not import a view.

[Model spotlight hint](model-spotlight-hint.ts) prints one chat line at startup while a catalog row is marked `spotlight`. It stays silent during first-run setup and shows at most once per model id, recorded in `<stateDir>/model-spotlight-seen.json`.

## After the starter model

[Starter upgrade](starter-upgrade.ts) decides what to offer once the starter model lands (ATO-1045 / ATO-4567, the desktop's ATO-1044 strip): ask before downloading the best model for this machine (ATO-1475), or offer the switch when it is already on disk. [The offer](starter-upgrade-offer.ts) (`LocalModelsOrchestrator.starterUpgrade`, wired in [its wiring](starter-upgrade-offer-wiring.ts)) asks with [a line above the composer](model-upgrade-line.tsx) answered by [its keys](model-upgrade-key-bindings.ts) (ctrl+y yes, Esc later, ctrl+d don't ask again; [prompt](model-upgrade-prompt.ts)), with `/model upgrade download | not-now | switch | later` ([verbs](starter-upgrade-verbs.ts)) as the fallback; the download is `pullModel` with `land: false`, so it never switches by itself, and a switch asked for during a reply waits for it. [Its memory](starter-upgrade-store.ts) (`<stateDir>/starter-upgrade.json`) keeps a "not now" across launches and marks the download in flight until the files land or the job is gone (a download handed to another watch, a quit, a failure or an interruption keep it), so adoption, in this session or the next launch, hands that job back to the offer instead of landing it. The line shows only on the chat view with the composer focused and nothing else asking (same checks as the post-reply offer line), and it takes the spot above the composer first: while it is up the post-reply offer is hidden and not offered (`promptUp`).

## Checks

Run `npx vitest run src/tui/local-models src/tui/llm-panel src/tui/onboarding src/tui/providers src/tui/components/manage-panel-fit.test.tsx src/tui/components/status-bar.test.tsx src/tui/components/debug-pane-budget.test.ts` for view consumers, widths, local activation, provider seams and orchestration. Existing daemon-wedge-watch fixtures need a local loopback HTTP listener; sandbox EPERM is not a behavioral pass. Run `npm run lint`, `npm run typecheck:tests`, `npm run imports:check`, `npm run docs:check` and full `npm run test:ci`.

Source and dedicated notification/chip tests are adjacent. Local panel/HF branch/log view do not yet have individual component suites; existing measured-panel, LLM app, onboarding HF/mouse, reducer and orchestration tests cover portions of their composition. No exhaustive visual/platform or actual download/server verification is implied. Existing local-models test-type debt remains recorded separately from production lint.

## Selection during startup

Model choices stay available while a managed model loads. The orchestrator serializes
owned start, stop and restart operations; a newer selection cancels the previous
launch and skips intermediate queued choices. Cancellation waits for owned-process
cleanup before another launch. A completed download cannot replace a newer model
choice. Send accepts messages during a switch and shows them with a delay warning.
Inference waits cancellably for the final choice; each accepted message keeps its
original session. Successful activation leaves the current panel open.

Interactive starts skip the optional throughput benchmark and reuse any cached
measurement. Background backend checks share lifecycle ownership without blocking
Send while the current daemon is healthy.
