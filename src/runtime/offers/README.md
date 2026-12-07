# Post-reply offers

Status: current
Owner: src/runtime/offers/

One quiet line after a good answer that gives the person a reason to come back (ATO-4569, ATO-4570). Shared by the terminal ([post-reply offer UI](../../tui/post-reply-offer/README.md)) and the desktop (`POST /api/offers/post-reply`, `POST /api/offers/post-reply/answer`), so both decide from the same rules and the same file.

- `repeat_task`: "Repeat this every day at 09:00?" after a request whose tools all ran fine. Accepting creates the same recurring task `tasks.cron` makes ([create-repeat-task.ts](create-repeat-task.ts)), every day, every weekday or every Monday at the hour the person picks (09:00 unless changed; the cron line carries no time zone, so it runs in local time exactly like `tasks.cron` without `tz`; [repeat-cadence.ts](repeat-cadence.ts)), in a session of its own opened in the request's folder, reporting to Telegram when an owner is paired. The task repeats the request exactly as it ran: for a slash command, the whole rendered text.
- `connect_channel`: "Get results like this in Telegram?" after a good answer while no Telegram or Discord owner is paired. Accepting starts the surface's existing Telegram setup.

[The policy](post-reply-offer-policy.ts) is pure: per offer at most once a week, at most 3 times in total, never again after "no thanks" (Nadya, 07.12.2026); never two offers after one reply, at most one per chat, never while a turn runs or messages wait. `repeat_task` goes first when both qualify. [The store](post-reply-offer-store.ts) keeps `<stateDir>/post-reply-offers.json`, re-read and merged on every write so a refusal on either surface wins; a show that cannot be recorded does not happen. [The turn facts](post-reply-turn-facts.ts) come from the saved transcript and the session status, the record both surfaces have. [The service](post-reply-offer-service.ts) reads the live facts, records the show and words the offer; [channel pairing](channel-pairing.ts) says whether Telegram or Discord has an owner.

Analytics (`post_reply_offer_shown` / `_accepted` / `_dismissed`, fixed words only) are sent by each surface; see [analytics](../../analytics/README.md).

Tests sit beside each file.
