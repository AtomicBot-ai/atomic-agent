# Post-reply offer line

Status: current
Owner: src/tui/post-reply-offer/

The terminal's side of the [post-reply offers](../../runtime/offers/README.md) (ATO-4569, ATO-4570). Read the inherited [TUI instructions](../AGENTS.md) first.

After a turn that ended on the model's own reply in the chat on screen, [ChatOrchestrator](../chat-orchestrator.ts) asks [PostReplyOfferOrchestrator](post-reply-offer-orchestrator.ts) once; it never asks while messages wait in the queue. When the shared rules allow one, a single quiet line shows above the composer ([line](post-reply-offer-line.tsx)): "Repeat this every morning at 9:00?" or "Get results like this in Telegram?".

[Keys](post-reply-offer-key-bindings.ts), the same chords as the approval card and the fallback question, because the composer stays live and a bare letter is text: `ctrl+y` accepts, `ctrl+d` is "no thanks" (never offered again, on either surface), `Esc` with an empty composer is "not now"; `←/→` with an empty composer picks every morning, every weekday or every Monday. Sending the next message closes the line. The line shows only in its own chat, with no turn running and no approval or startup question up.

Accepting the repeat creates the scheduled task (it reports to Telegram when an owner is paired) and says where to find it (`/tasks`). Accepting Telegram opens the Integrations tab and takes the one-step connect (`TuiTelegramOrchestrator.advanceConnect`: token prompt, then the pairing window). Each outcome is reported as `post_reply_offer_shown` / `_accepted` / `_dismissed`.

Tests: [keys](post-reply-offer-key-bindings.test.ts), [orchestrator](post-reply-offer-orchestrator.test.ts).
