# Message versions

Status: current
Owner: src/tui/message-versions/

Read the inherited [TUI instructions](../AGENTS.md) and [interface contract](../docs/interface.md).

## Ownership and entry points

The terminal's "‹ 2/3 ›" switchers (ATO-3924), the ones the desktop draws (ATO-2470, `desktop/renderer/message-versions.js`): on a question whose text differs between versions (a branch an edit kept), and under the answer to a question that has other answers (`[try again]` or the desktop's Regenerate kept them), also on the failed-turn notice of the last question. The versions are the session's own: `listMessageVersions` and `planSwitchVersion` in [session-message-versions](../../session/session-message-versions.ts), the same calls the desktop's routes make ([route-message-versions](../../http/route-message-versions.ts)).

[message-version-views.ts](message-version-views.ts) is the pure half: the desktop's two views (texts oldest first; answers oldest first, the one on screen among them) and which message each switcher sits under, counting the questions `/clear` took off the screen. [use-version-switchers.ts](use-version-switchers.ts) asks the orchestrator for the versions (`onMessageVersionsRequested`) whenever the transcript changes, never while a turn runs. [chat-version-switcher.tsx](../chat/chat-version-switcher.tsx) draws it at the start of the message's footer row; a click on an arrow calls `onMessageVersionSwitchRequested`. [apply-version-switch.ts](apply-version-switch.ts) is the switch [ChatOrchestrator](../chat-orchestrator.ts) `switchMessageVersion` runs: refused while anything could still write the chat (the rewind rule), saved, and the chat drawn again from the session; a refusal says why in the desktop's words.

## Checks and limits

`npx vitest run src/tui/message-versions src/tui/chat/chat-version-switcher.test.tsx`. Mouse only, as in the desktop; while the terminal reports no clicks (`--no-mouse`, `/mouse off`) no switcher is drawn (`isMouseReportingOn`). The versions are read from the later of the orchestrator's copy and the stored one (`newer-session.ts`), because the TUI goes idle before `runTurn` hands the result back. Ends are dimmed and inert, so the row never shifts.
