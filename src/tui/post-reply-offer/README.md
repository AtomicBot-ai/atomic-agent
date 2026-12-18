# Post-reply offer line

Status: current
Owner: src/tui/post-reply-offer/

The terminal's side of the [post-reply offers](../../runtime/offers/README.md) (ATO-4569, ATO-4570). Read the inherited [TUI instructions](../AGENTS.md) first.

After a turn that ended on the model's own reply in the chat on screen, [ChatOrchestrator](../chat-orchestrator.ts) asks [PostReplyOfferOrchestrator](post-reply-offer-orchestrator.ts) once; it never asks while messages wait in the queue. When the shared rules allow one, a single quiet line shows above the composer ([line](post-reply-offer-line.tsx)): "Repeat this every day at 09:00?" or "Get results like this in Telegram?".

[Keys](post-reply-offer-key-bindings.ts), the same chords as the approval card and the fallback question, because the composer stays live and a bare letter is text: `ctrl+y` accepts, `ctrl+d` is "no thanks" (never offered again, on either surface), `Esc` with an empty composer is "not now" (not in vim mode, where Esc leaves insert mode); with an empty composer `←/→` picks every day, every weekday or every Monday and `shift+←/→` moves the hour (local time, 09:00 first; `↑/↓` stay with history recall and scrolling). Sending the next message closes the line, and so does leaving the chat view. The line shows (and takes keys) only in its own chat on the chat view, with the composer focused, no turn running, and no approval, startup question, menu, palette, picker or confirm up. One offer line at a time: while the bigger-model line (ATO-4567, `src/tui/local-models/`) is up, this line is hidden and takes no keys, and no offer is picked after a turn (no show recorded, no cooldown), so it comes back after the next good reply.

Accepting the repeat creates the scheduled task (it reports to Telegram when an owner is paired) and says where to find it (`/tasks`). Accepting Telegram opens the Integrations tab and takes the one-step connect (`TuiTelegramOrchestrator.advanceConnect`: token prompt, then the pairing window). Each outcome is reported as `post_reply_offer_shown` / `_accepted` / `_dismissed`.

Tests: [keys](post-reply-offer-key-bindings.test.ts), [orchestrator](post-reply-offer-orchestrator.test.ts). Reducer helpers: [post-reply-offer-reducer.ts](post-reply-offer-reducer.ts).
