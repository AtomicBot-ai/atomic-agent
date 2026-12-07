# Terminal interface

Status: current
Owner: src/tui/

This area owns terminal interface. Read [AGENTS.md](AGENTS.md) before changing it.

## Entry points

- [tui-app.tsx](tui-app.tsx)
- [tui-state.ts](tui-state.ts)
- [agent-event-reducer.ts](agent-event-reducer.ts)
- [app-key-bindings.ts](app-key-bindings.ts)
- [chat-orchestrator.ts](chat-orchestrator.ts)
- [MCP feature](mcp/README.md)
- [Provider management](providers/README.md)
- [LLM and fallback panel](llm-panel/README.md)
- [LLM health](llm-health/README.md)
- [First-run onboarding](onboarding/README.md)
- [Local model management](local-models/README.md)
- [Memory browsing](memory/README.md)
- [Scheduled tasks](tasks/README.md)
- [Skills management](skills/README.md)
- [External-agent import](import/README.md)
- [Issue reporting](issue-report/README.md)
- [Uninstall confirmation](uninstall/README.md)
- [Update offer and progress](update/README.md)
- [Project folder trust prompt](project-trust/README.md)
- [Post-reply offer line](post-reply-offer/README.md)

- [Chat transcript and start page](chat/README.md)
- [Context readout and controls](context/README.md)
- [Coding stance and plan handoff](coding-mode/README.md)
- [Session selection and rail layout](session-rail/README.md)
- [Chats in Trash](session-trash/README.md)
- [Message versions](message-versions/README.md)
- [File mentions in the composer](file-mentions/README.md)
- [Theme chooser](theme-picker/README.md)
- [Favorite models](model-ring/README.md)
- [Rewind picker](rewind/README.md)
- [Observation views](observe/README.md)
- [Privacy settings](privacy/README.md)
- [Integrations hub](integrations/README.md)
- [Telegram setup adapter](telegram/README.md)
- [Swarm management](swarm/README.md)
- [Plugins panel](plugins/README.md)
- [Brand badges](brand/README.md)
- [Terminal pet](pet/README.md)

## Ownership and dependencies

Feature views now live with their local state/input/orchestration/tests. Global TuiApp/state/actions/reducers/router/submit/layout remain composition points: moving every file into a feature would hide their cross-feature responsibility. ChatOrchestrator coordinates the whole TUI runtime/session lifecycle despite its historical name; runtime/domain owners retain resources.

[Shared primitives and shell composition](components/README.md) classifies every remaining production component. Generic editor/list/logo/formatting and theme remain independent of feature implementations; shell composition can join features. Privacy/integrations/swarm retain their existing local components/ directories without artificial flattening.

## Task-specific reading

Read docs/interface.md for input/layout/orchestrator edits; the underlying domain AGENTS.md when changing its settings or operations.

## Validation

`npx vitest run src/tui`; `npm run lint`; `npm run docs:check`. The production typecheck excludes tests; see [development checks](../../docs/development.md).

[Dependency ownership](../../docs/architecture/import-boundaries.md) locates the shared list/input primitives, provider adapter and onboarding/composer selectors extracted in stage 02. Shared provider persistence now belongs to config.

## Global approval and terminal infrastructure

[ApprovalModal](approval-modal.tsx) remains part of global approval composition: the same pending request can belong to foreground or detached work and takes precedence across features. [approval-preview-pages.ts](approval-preview-pages.ts) owns the modal's preview size and the `ctrl+z` full-command pages, offered only while the preview is cut. [Global keys](app-key-bindings.ts), [submit](submit-handler.ts), [TuiApp](tui-app.tsx) and runtime approvals own decisions/retargeting/focus; the view does not own grants. Existing approval-modal, approval-key-arbitration and approval-live-composer suites remain at the root.

Root terminal detection/restoration/output, turn/session attribution, provider-outage state, layout and cross-feature persistence adapters keep their existing owners. Local guides explicitly link those seams; this organization does not imply every root helper should become feature-local or that all type debt is resolved.

Context maintenance commands are `/compact` and `/compact show`. They use the common menu registry and runtime control inbox, including during a running turn. See [context compaction](../runtime/docs/compaction.md).

Compaction has a session-scoped live indicator: queued requests wait visibly for the current step, running summaries show a spinner, elapsed time and source token estimate, including between turns. The stop button cancels the operation; between turns Esc and Ctrl+C also cancel it, respecting overlay/selection precedence. Switching chats retains each chat's activity without mixing notices or changing agent turn status. [Live integration tests](context/compaction-live.test.tsx) exercise typed commands, queuing, completion, summary viewing and mouse cancellation against the real runtime with scripted model responses.

`/goal <criteria>` sets a goal on the open chat and starts working on it ([goal mode](../agent/goal/README.md)): criteria one per line or split by `;`, a `check: <cmd>` item is a shell check. `/goal check add <cmd>`, `/goal check clear`, `/goal status`, `/goal pause|resume|clear` act on it; parsing is [goal-command.ts](commands/goal-command.ts) and the decisions [goal-commands.ts](goal/goal-commands.ts). While the chat's goal is active every message runs goal rounds; the status bar shows `Goal: 3/5 criteria green · round 2/10` and each evaluation leaves a line in the chat.

`/enhance <text>` is opt-in prompt refinement: the draft goes straight back into the composer, the runtime runs one rewrite pass ([prompt-enhancer.ts](../runtime/prompt-enhancer.ts), its own `enhance:` fallback partition, output bound and 60 s deadline, aborted on shutdown), and the rewrite replaces the draft only if it was not edited meanwhile. Bare `/enhance` from the menu enhances the draft already in the composer; typed or picked from the palette it prints usage and clears only the command itself. Sending, Esc, switching or starting a session cancels a running pass. Nothing is sent; on failure the draft stays and a composer notice says why.

`/btw <question>` asks a quick side question beside the main task ([side-question.ts](../runtime/side-question.ts), ATO-1152). The model gets a digest of the recent conversation, runs no tools, and answers once under its own `btw:` fallback partition, output bound and 90 s deadline. Nothing is written to the session: the question and the answer show as chat notices only, are gone after a restart, and never reach later turns. It works while a turn is running; switching, starting a session or quitting cancels it.

`/council [flags] <question>` runs the model council beside the chat ([council-command.ts](commands/council-command.ts), [council-runner.ts](council-runner.ts), ATO-2432) through [council-service](../runtime/council-service.ts): the seats answer at once (default this chat's model three times, Self-MoA; `--models a,b*2` names them), a judge lists Agree / Disagree / Unique, the members rank each other's answers with the names hidden, and a chairman writes the final answer. Notices show the cost forecast first, one line per stage, then the verdict with the final answer on top and the answers last. `--max-usd` stops it before any request when the forecast is over, `--dry-run` only prints the forecast, `/council stop` and quitting stop it. Nothing is written to the session.

`/ps` lists the background jobs the agent started in the open chat (command, state, kept, monitor pattern), `/stop <id>` stops one and `/stop` every running one ([ps-command.ts](commands/ps-command.ts), ATO-2437, after Codex CLI). They go through `AgentRuntime.backgroundJobs`; a stopped job stays listed until the agent collects it, and its result says the user stopped it. A monitor notice for the open chat (ATO-2436) steers its running turn or starts the next one under a "background job N ... the agent is told (monitor)" line ([monitor-wake-line.ts](monitor-wake-line.ts)); other chats get it through the runtime.

`/research [--docs | --both] <question>` sends an ordinary message asking the agent to run `research.deep` on the question (`--docs`: only the documents in My files, ATO-2507) ([research-command.ts](commands/research-command.ts), [tool guide](../tools/research/README.md), ATO-2133); the turn, its approvals and cancellation are those of any message.

`/edit` (or `ctrl+g E`) opens the composer draft in `$VISUAL` / `$EDITOR` (Notepad on Windows when neither is set) and puts the saved text back in the composer; nothing is sent. `/edit <text>` starts from that text instead. The temp file lives in the OS temp dir and is removed afterwards. [editor/](editor/index.ts) runs the editor synchronously with the terminal inherited after releasing raw mode, mouse reporting, the kitty keyboard protocol and the alternate screen, and restores them on return; it is refused during a running turn because the whole process waits on the editor.
