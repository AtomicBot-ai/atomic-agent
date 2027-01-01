# Turn ownership and runtime lifecycle

Status: current
Owner: src/runtime/

## Turns and hooks

TurnController serializes turns on the same session and permits independent sessions concurrently. It installs the owning event hook before the body runs and clears it in cleanup. ApprovalRouter similarly prefers a per-session handler. Do not replace either with a mutable selected-chat global.

Public runTurn enqueues; executeTurn is for a caller that already holds the lock, notably sidecar integration. Nesting the queue inside itself deadlocks. Shared browser/backend resources remain shared even though sessions are independent.

Steering enters a running turn at its next checkpoint. A false return means the message was not accepted; each ingress must apply its documented queue/new-turn policy rather than drop it. Query isBusy is not an atomic steering acceptance test. A shell monitor notice (ATO-2436, [monitor wake](../composition/runtime-shell-monitor-wake.ts)) is one such ingress: a frontend showing the session first, else steer, else a one-shot task through the task runner, so it reaches `runTurn` and never `executeTurn`; refused, the monitor keeps it and offers it again.

## Resources

Bootstrap owns provider/slot wiring, stores, tool registration, background jobs and channels. Preserve live getters for provider/model/tool changes. Reflection and other sub-calls use separate slot/provider posture; workers are ephemeral, non-persistent and cannot wait for invisible interactive approval.

[Composition recipes](../composition/README.md) create resources at explicit bootstrap phases; [runtime-lifecycle.ts](../composition/runtime-lifecycle.ts) owns the normal shutdown flag and sequence. ProfileStore, MemoryStore (notes), LessonStore and ProcedureStore each own their SQLite connection, even where they use the same file. LinkStore, VoteStore and the embedding index borrow notesStore's connection and are not separately closed. SessionStore and TaskStore own their respective connections; WebhookSessionStore persists JSON and has no closeable database handle. ShellJobRegistry is shared by delete, turn cleanup and shutdown. Trace recorders open/close synchronously per write; trace maps/pins belong to the trace component.

Channel shutdown handles and scheduled/background handles are supplied as late getters because their construction occurs after lifecycle assembly. Catalog and serving-provider callbacks are also live; public runtime.grammar and boot config are snapshots. Process-wide transport deadlines/error handlers are explicit bootstrap actions and must not be removed by one runtime's shutdown. ProviderRegistry currently has no shutdown iteration; no blanket provider-close guarantee is implied.

Shutdown first records interrupted turns, starts bounded stops of the task runner and scheduler, clears steering/shell jobs and aborts reflection, naming and the embedding backfill. It then stops channels and MCP/browser, gives cancelled turns a bounded chance to record their end, and closes session/profile/lesson/procedure stores, then waits for the aborted backfill before closing the notes store it writes into. It awaits the bounded task/scheduler stops and stops the consolidator before closing the task store and flushing telemetry. This is the current ordering, not a guarantee that every background task settles before every store closes. Preserve the shutdown tests and interrupted-turn persistence; changing that order belongs to a runtime change, not a documentation move. Scheduler/consolidation/channel polling are scoped lifecycle exceptions; they do not justify unrelated timers. The embedding backfill (started by the memory store recipe when notes lack a vector for the attached model, and again by the [embedding switch](../composition/runtime-memory-embedding-switch.ts) when `reconnectMemoryEmbeddings` attaches another model; shutdown stops it through the switch, which first waits for a reconnect in flight and then refuses new ones) waits 15 s before its first embed and sleeps between batches on unref'd timers, so a short-lived runtime (`run`, `task run`) shuts down before it embeds anything and it never holds a process open.

At bootstrap, interrupted task claims are recovered by recorded process ownership before scheduler start, with age fallback for legacy rows; live owners are left alone. A failed sweep is warned without blocking bootstrap. At shutdown, TaskRunner cancels every owned run and prevents new claims; scheduler stops its ingress and aborts its current drain. Both stop waits receive the 1500 ms turn grace. A run ignoring cancellation stays recorded for the next process to recover. Every non-worker turn writes a progress marker when it starts and checkpoints the transcript with it after each completed step ([turn checkpoints](../turn-checkpoints.ts), ATO-1109), so the boot sweep ends a crashed turn's row with its steps kept; the task runner then continues a task run cut off by a crash, a kill or a shutdown from that checkpoint (`agent.task.resumeInterrupted`, `agent.task.maxResumes`), never one a person stopped. Interactive chats are not resumed automatically; their marker stays on the row for a later Continue.

Channel stops are awaited sequentially: Telegram → Discord → Swarm → MCP → browser. The cancelled-turn grace period is 1500 ms and waits only for already-aborted turns. A concurrent second shutdown returns after observing the flag; it does not share the first caller's completion promise. Naming's timeout remains unref'd and is not cleared after early completion. These are existing behaviors, not stronger drain guarantees.

## Failed startup

There is no outer startup try/catch rollback. A factory failure can leave resources acquired by earlier phases open, and a constructor that fails before returning cannot provide a handle for root cleanup. Individual owners retain their existing local cleanup only. Generic reverse-order teardown would both change normal ordering and risk closing borrowed handles; universal rollback and scheduler/consolidator store races require separate behavioral work with fault tests.

## Sources and tests

- [Assembly](../bootstrap.ts), [shutdown](../composition/runtime-lifecycle.ts), [FIFO](../turn-controller.ts), [steering](../steering-inbox.ts), [approval routing](../../approval/approval-router.ts).
- [FIFO tests](../turn-controller.test.ts), [steering tests](../steering-inbox.test.ts), [shutdown tests](../bootstrap.test.ts), [worker wiring](../bootstrap-fusion-seams.test.ts).

### End of a Fusion task

The runner owns the ids minted for one task, including assistance, retries and
replacement sessions. After the last leg settles the runtime retires their
trace recorder cache, usage forwarding, privacy aliases, temporary approval
state and spill counters. The worker trace and spill files stay readable under
normal retention. Never retire the parent, the parent vault or booked usage.
