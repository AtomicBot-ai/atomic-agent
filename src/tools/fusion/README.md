# Fusion workers

Status: current
Owner: src/tools/fusion/

## V2.28 evidence plans

The existing short-run checkpoint and task limits stay in force. A separate path accepts exactly `{evidencePlanId}` in `fusion.delegate`. The user must name that ID in the current request. The operator creates the handle from supplied bytes using [the evidence CLI](../../cli/advisor-evidence.ts). A handle carries the profile, working directory, parent session, local provider and exact model. Guests, private sessions, nested delegation, worktree isolation and extra arguments cannot use it. No shell, workspace reader or tool grant accompanies a plan. The option is inactive when no handle is supplied.

[The contract](review-contract.ts) freezes a subject, incremental hash, scope, criteria, attachments and optional checks. Byte intervals are half-open UTF-8. Full mode sends the exact dossier. Assisted mode sends only the named attachments in inventory order and rejects missing mandatory reads. Operators must supply every required dependency and authorise assisted mode. An explicit full-reading requirement takes precedence. Output references in assisted mode stay out of both prompts and cited sources. An externally supplied subject digest identifies the operator's candidate. It does not certify an external binary. When the snapshot is the candidate, the convenience form computes its digest from the supplied bytes.

[The phase runner](review-phases.ts) reserves a call before sending. Worker evidence goes to Judge. Review C receives its own question and sources in a fresh request without the Worker or Judge output. A valid vote needs a literal quote from each required source. Literal inclusion proves provenance, not correctness of a claim. Use [the technical checks](review-facts.ts) for measured quantities. Independent reference files come from the operator. Distinct filenames or checksums alone cannot establish their provenance. Use `responseCheck` to verify a Worker answer against a named source before Judge. The checks cover axis status, a nonnegative gap, signed pitch, numeric paths, file equality, receipt fields and exact transcription. Each rule is bound to an authorised input. Receipt projections apply only to offline scope. A blocked or incomplete result must never authorise publication. A passing offline review remains offline.

[The local adapter](review-local.ts) pins the workstation Strata endpoint and checks the loaded model, schema support and context. [Optional reviewer bindings](review-channels.ts) are operator-supplied, must match both configured model assignments and apply only through Fusion. The local CLI refuses them. No automatic provider substitution occurs. Multiple Workers in a process share the local queue. A profile lease rejects a competing process. Model refusal and cancellation stop the run. A 429 leaves the same phase ready for an explicit retry. One malformed or truncated response permits one tool-free correction. A second failure holds the phase for inspection.

[The ledger](review-store.ts) uses `qualification/v1.sqlite` under the profile. A transaction covers the report, usage, attempt and state change. Profiles own plaintext technical data. Supply approved redacted documents and protect the profile like the project. Revocation disables further dispatch and preserves the audit trail. The original conversation, raw request headers and credentials are outside the contract. Back up the closed profile before migration. There is no automatic deletion with chat expiry. Archive imports preserve original text, anchors, revision identity and inventory without granting runtime approval. A parent can have only one successor. Reopening a finding requires new evidence in a successor.

Only [OperationJournal](../operation-journal.ts) owns external effects. For a tool bound to a single CAD session, the host may set a stable `exclusiveResource` on its registered definition. Calls journalled in the same profile then contend for that key across workspaces. An unresolved effect retains the key through a restart. Manual CAD actions and unregistered tools are outside that lock. An evidence plan can reference already journalled operations of its own workspace and session. Reconcile unresolved effects before continuing. Never start a replacement write to obtain a missing receipt.

Fusion delegates bounded task waves to worker turns. Contracts carry deliverables, declared inputs and dependencies; completed providers order later waves even when their task failed. Preserve task status attribution and hand-back based on completed-step progress rather than an independent timer.

Workers are ephemeral: no durable session row/reflection/trace; no recursive delegation or invisible interactive approval. `fusion.delegate` tells a worker by its session depth, as `subagent.run` does (`callerDepth` in [fusion-worker-session.ts](../../session/fusion-worker-session.ts), ATO-1740): a caller at depth 1 or more is refused with reason `recursive-delegation`, its depth read from the stamp of a session this process minted (`readSessionMetadata`), and an `s-w-` id counts as depth 1 even with a missing or broken stamp. Hiding the descriptor from workers only keeps it out of their catalog. Provider pins must not fall over to a different billing/model leg. Declared input replacement remains forbidden. A worker's approval-gated call is refused by its session policy. A fan-out's directory covers its writes and ordinary commands there, never a dangerous command (`shell_dangerous`), the agent's own config or secret files (`trust_config`, `state_secret`), mail, passwords or payments: those are refused with `FUSION_WORKER_OPERATOR_ONLY_REFUSED`, and the task comes back `needs_orchestrator` with a note telling the orchestrator to hand the step to the user instead of re-sending it (ATO-1222, ATO-1223). A fan-out whose write scope lies inside the agent's own state directory (`~/.atomic-agent`) is refused before the operator is asked, and the worker brief says an operator-only refusal is reported, not sent back for a re-send (ATO-1267). In auto mode (approval levels 2 and 3) a fan-out whose directories all sit inside the chat's folder is not asked about, as the chat's own writes there are not; its workers then hold no fan-out scope and run under the standing level, so their writes in the folder go through and a command they run is refused with `FUSION_WORKER_COMMAND_NOT_ASKED_REFUSED`, which makes the next fan-out of the turn ask the operator once, as before. The question stays for a contract with checks or provide examples (they run commands), after a refused command this turn, and on a session that read outside content (ATO-1689). Concurrency is resolved from the call, task count and serving slot capability, rather than blindly capturing startup state.

After a local worker is cut off (time limit, queue wait, hand-back or operator cancel), the next local dispatch first asks the server `GET /health` ([local-leg-health.ts](local-leg-health.ts), ATO-917); a server that does not answer fails the task at once with a restart hint instead of letting it wait out its budget. A server that does answer gets the worker on fresh connections: the process's HTTP pool is swapped for a new one first (`renewTransportPool`, ATO-1357), the part of an agent restart that cleared the field case, while requests already in flight keep their sockets. `subagent.run` gets the same check and renewal for a local leg, with its own mark per tool (ATO-2430). A worker that still gets no token while `/slots` shows every slot idle is told the request got stuck on the agent's side, not to restart the server.
Worker spend is priced per completion with the prompt-cache discount (`estimateUsageCostUsd`, ATO-918). With `llm.runMode.fusion.turnBudgetUsd` / `turnTimeBudgetMs` set, [turn-budget.ts](turn-budget.ts) caps a fusion turn (ATO-947): reset at the turn's start, checked before a delegation, before each worker starts and on every worker completion; reaching it stops running workers and returns a plain-words instruction to the orchestrator. Unset, none of it runs.

[failure-breaker.ts](failure-breaker.ts) stops a fan-out that keeps failing the same way (ATO-1406): one blocker (tool-call protocol mismatch, CLI missing or signed out, out of credit) or `REPEAT_FAILURE_STREAK` identical failures in a row on a leg, and no new task starts there; running workers finish. Trips are kept on the turn's `FusionTurnBudget`, and a later delegation is refused on a leg that hit a blocker, or after the same repeat stopped two rounds. The same state counts rounds and tasks against `maxRoundsPerTurn` / `maxTasksPerTurn` (defaults 6 / 48, `0` off), checked before the fan-out's approval; the approval line names the round and the task count. Both need the runtime's per-turn `turnBudget`.

[worker-fit.ts](worker-fit.ts) checks a task's size against its worker's limit (ATO-1363): a task may state `outputTokens` or `outputLines` (optional, bounded; lines count as 10 tokens). On a local worker leg with a measured speed, tokens / tok/s × the workers running at once over the task's time limit puts a `fit:` warning on its row and the task still runs. Nothing is ever refused on an estimate: a task that, even running alone, needs more than the longest limit a task may ask for is dispatched too, with a split-it warning on its row, a note to the planner in the result and its id in `details.oversizedTasks`. Speed unknown: no check. The estimate also sizes the worker's time limit when it is bigger than the per-file guess (`estimateWorkerTimeoutMs`), and every task that carried an estimate gets an "Estimates vs actual" line (tokens out, time) in the result and `details.estimates`. The `### fusion` block states a local worker's step budget and time limit.

[leg-speed.ts](leg-speed.ts) measures what each leg really generated (ATO-1583): a task that ended `ok` contributes its output tokens over the time the model spent producing them (the collector sums, per completion, the server's decode time or else the request's wall time; tool runs and checks between completions do not count; at least 1 s), summed per leg and model for the turn on the turn budget's state (reset at the turn's start). The result closes with "Measured speed this turn: local qwen 6.1 tok/s (2 tasks), cloud … 48 tok/s (1 task)", and the outcome row carries `tokensPerSecond`. It rides the result, not the `### fusion` block: that block is cached stable prefix and must not move per task. Nothing measured: no line.

[cost-estimate.ts](cost-estimate.ts) forecasts a task's cost on a priced leg before it is sent (ATO-1585), from its output estimate, its brief length and the leg's price: each step resends a 4,000-token frame plus the brief and what was written so far, the output takes one step per 800 tokens (1 to 60), the prefix seen once is billed at the input rate and repeats at the cache-read rate. Local legs, unpriced models and tasks without an output estimate get nothing. The row then reads "cost: ≈$0.04 est, $0.05 actual" and `details.costEstimates` holds both numbers. Advisory only: nothing is refused on it.

[auto-place.ts](auto-place.ts) is the "local or cloud" rule (ATO-1589, ATO-2815), a pure function; [auto-place-dispatch.ts](auto-place-dispatch.ts) runs it once per `fusion.delegate` call, after the legs are resolved and before the fit check (ATO-2816). A moved task takes the target's leg and from there runs, is priced and is width-capped (`cloudWorkers`) like a task a role model takes. Behind `llm.runMode.fusion.autoPlace`, off by default until the bench has measured it. A task the planner did not place (no `model`, no `role` with its own model) on the local worker leg that will not fit its limit at the measured speed (the same shared-GPU count as `worker-fit.ts`), or any new task while the local model is marked as not answering, may go to the cloud. Only to `llm.runMode.fusion.autoPlaceProvider`, never a guessed model (ATO-2813, decision C): without it the person is asked, and with nobody to ask the task stays local with a warning. A move also needs a turn spend cap and a priced target, and the forecast (`cost-estimate.ts`) must fit what is left of the cap, counting earlier moves of the same call; otherwise the task stays local and its reason says why. Every task the rule judged carries a `local: …` / `cloud: …` line (ATO-1591) on its worker line and its result row. "Asked" means the orchestrator is told to put the question to the person (the answer is a model, not a yes or no); a person is there when the turn came from one ([turn-can-ask.ts](turn-can-ask.ts): not a scheduled task, not a worker turn).

[critical-path.ts](critical-path.ts) closes every result with the fan-out's critical path (ATO-1586), as Kimi reports it: the longest chain through the contract's `requires → provides` dependencies, each task weighted by its working time (duration minus queue wait); the sum of all tasks' working time; and on a local leg the idle slot time (slots in use × wall time, minus the local tasks' work). "Critical path 14m (tasks a → c → f), total work 31m, idle local slot 6m." Also in `details.criticalPath`. Report only; tasks carried over by a resume are left out.

The optional `llm.runMode.fusion.escalationTriggers` object tunes automatic advice. Each rule works independently. A zero numeric threshold disables its rule. Existing configurations retain the following defaults.

| Field | Default | Condition |
| --- | --- | --- |
| `readOnlySteps` | 6 | Consecutive completed steps with no successful non-read tool (1–1000). |
| `sameResultSteps` | 3 | Consecutive identical step outcome fingerprints (2–1000). |
| `noSuccessSteps` | 0 | Tool-bearing steps in a row without an OK result (1–1000). |
| `noSuccessMs` | 0 | Milliseconds since first service or the latest successful step, checked after a failed tool step (1000–86400000). |
| `sameTestFailures` | 0 | Completed failures of the same verification command or recognized shell test (1–1000). |
| `firstAnswerCut` | true | The first answer reaches the output cap calculated from the time budget. |
| `maxAutoAdvice` | 1 | Automatic advice attempt limit per worker (1 or 2). Two enables progressive hand-back. |

A successful read resets both no-success counters. Steps without tools leave the failure count unchanged and skip the elapsed time check. Queue time is excluded. The no-success threshold is checked at step boundaries. The hard worker deadline, early hand-back thresholds and orchestrator review limits keep their own rules.

`sameTestFailures` uses the resolved working directory, command and argument list (including test selectors), plus assertions for `verify.run` command checks. It counts completed runs and ignores timeouts, detached jobs, cancelled runs and checks that never started. A pass of that command resets its count. A new advice window clears the counts. Shell detection covers direct calls to runners such as unittest, pytest, Vitest and npm test, with simple inline commands supported. Results with different error output can count toward the same test.

With `maxAutoAdvice: 2` and `escalation: "advisor"`, the worker may receive two hints. The second request includes the previous delivered hint and recent tool results. Each attempt starts a fresh observation window when it ends. Simultaneous thresholds trigger one request. Manual advice uses the same two-attempt allowance, and a failed advice request consumes an attempt. After two attempts, a fresh stall hands the task back as `needs_orchestrator` with the worker's findings. In this mode the hand-back takes precedence over `escalationReplace`. Leaving `maxAutoAdvice` unset or setting it to `1` preserves the original automatic advice and replacement policy.

[escalation.ts](escalation.ts) asks `ResolvedRunMode.escalation` (a configured provider other than the worker leg) for a hint at most `ADVISOR_MAX_OUTPUT_TOKENS` long. It refuses a call when its worst case is over `escalationMaxUsd` and steers the worker with the hint it receives. `FusionLiveWorkers` exposes the person's stop / escalate / steer per running worker (ATO-66, ATO-568), keyed by parent session and task id. A person's note goes to the worker's steering inbox and is read at its next step boundary. `src/http/route-fusion-workers.ts` puts the same three calls on HTTP for the desktop. Escalation spend is added to the turn's cap and reported per row and per fan-out.

[contract-example.ts](contract-example.ts) runs a provide's optional `example` (ATO-1362): `{ call, expect, page? }` becomes one more `verify.run` spec after the declared `checks` (a page probe for browser code, else `node` loading `in`), attributed to the provide's task, so a result that does not match what the contract declared fails that task at acceptance. No example, no extra run; one with nowhere to run is a contract warning.

[judge.ts](judge.ts) is the trimmed judge (ATO-944, `judge: "on"`): an acceptance list per task, rendered read-only into its brief (`briefSuffix`); after the waves, facts (check outcomes, provide presence, declared files) decide their items and can only be red or green on their own; a fresh-context judge (no transcript; files, or the reply when no file was declared) rules on the rest, and only a literal `pass: true` passes. A red list re-runs the task once with the findings; the contract is re-evaluated on the retried rows only. Unreadable or impossible judging leaves the task `needs_orchestrator`, never `ok`.

[replan.ts](replan.ts) is automatic replanning (ATO-941, `autoReplan: N`): dependents of a provider that did not close are held (`not started: held for the replan`), attempts per task are counted per turn in `FusionTurnBudget`, and `details.replan` lists pending and exhausted tasks; `src/agent/fusion-replan.ts` holds the planner's next step to `fusion.delegate` while any are pending, for at most two steps without a fan-out.

[role-models.ts](role-models.ts) is models by role and node (ATO-943): `llm.runMode.fusion.roles` maps `plan / build / review / explore / utility` to configured providers, and `llm.runMode.fusion.roleModels` names the model each role asks its provider for, so one entry (an OpenRouter key, say) can serve several roles with a model each. A leg is a provider plus its wire model (`legKey`): two models on one entry run as two legs, each with its own price and group. Without `roleModels` a role runs the model its entry gives it, as before. A task's `model` (must be the worker leg or a role model, else the call is refused) wins over its `role`, which wins over the worker leg. Each leg's tasks run as their own group (cloud cap for a cloud leg, one at a time on a second local server), priced, counted in the turn's cap, and the row carries `model` / `modelRole`. A second llama-server model is used only with `mixLocalModels: true`; otherwise the task runs on the worker leg and its row says so. `review` is the judge's model when `judgeProvider` is unset; `plan` does not switch the orchestrator. The `### fusion` block lists the role models only when some are configured.
[branch-workspace.ts](branch-workspace.ts) and [branch-merge.ts](branch-merge.ts) are branch isolation (ATO-946, `isolation: "worktree"`, default `"off"`): each run of tasks (a wave, a judge's retry) gets a workspace per task plus an untouched base, all from one snapshot of the working directory. In a git repo the snapshot is `git stash create` (HEAD when clean; the working tree, index and stash list are not touched) checked out as a detached `git worktree` ([branch-git-snapshot.ts](branch-git-snapshot.ts); both run with the repo's clean/smudge filters off, real Git LFS excepted, ATO-3675; every git call there goes through the safe prefix, so no `core.fsmonitor` program or hook starts, ATO-3976), with untracked files copied and ignored directories symlinked; elsewhere it is a folder copy (clonefile on macOS); a tree too large to copy runs in place and every row says so. The worker's session, brief, write scope, declared inputs and declared-file check all point at its workspace (`RunWorkerTasksOptions.taskWorkspace`). After the wave each workspace is merged back in task order, file by file against the base: a file only the task changed is copied in, one the folder also changed is merged with `git merge-file`, anything else is a conflict that leaves the folder's file untouched, saves both sides under `.atomic-agent/fusion-merge/`, turns the row `needs_orchestrator` and returns a `merge-<id>` task in `details.merges` for the planner. A declared input the task removed or cut to under half its lines is refused at merge time. Failed, cancelled, timed-out and queued tasks are not merged. Workspaces are removed (`git worktree remove --force`, `git worktree prune`) in a `finally`, on abort and throw too.
[task-tree.ts](task-tree.ts) is the task tree (ATO-940, `taskTree.enabled`, default off; `maxDepth` 2, hard cap 3; `maxNodes` 24). Workers still never delegate: a worker that may split is told how in its brief and steered once at the half-budget hand-back or a cut first answer (`SPLIT_GRACE_STEPS` more steps), and ends its turn with a fenced `split_proposal`. The delegate validates it with `parseDelegateArgs` plus the depth, node and parent-files caps, namespaces ids as `parent/child`, runs the children through the same runner (turn caps, approval scope, child budgets clamped to the parent's), checks their contract and the parent's declared files, and closes the parent row on them. A refused proposal leaves the task `needs_orchestrator`. `details.taskTree` carries the nodes.
[worker-diffstats.ts](worker-diffstats.ts) is the fan-out's changed files (ATO-1700): each worker keeps the `details.diffstat` of its ok `os.fs.write` / `os.fs.edit` calls on its row (`diffstats`, one row per path, counts summed), a workspace task's paths are rebased to the folder after its merge and keep only what the merge wrote, a split parent sums its children's and a judge's retry keeps the first attempt's. `details.diffstats` sums every row, and the chat's `tool_result` frame carries it as `diffstats` (ATO-1701) for the desktop's "Changed files" card. A finished row's list is kept in the run checkpoint, so a row a resume carries over still lists its files (ATO-1756), and after a judge's retry the row lists both attempts' (ATO-2488); a checkpoint written before that has none and loads as before.
[task-profiles.ts](task-profiles.ts) is subagent profiles (ATO-566): a task's `profile` (built-in `explore` / `review` / `research`, or a trusted project's, the user's, the settings' or a plugin's, see [subagent profiles](../../agent-profiles/README.md)) quotes the profile's instructions into the brief, narrows the worker's tools to its allowlist (`workerToolFilterFor`, ANDed with the worker policy) and, when the task named no `model` or `role`, sets the role or model from the profile's `model`. An unknown name refuses the call; `details.profiles` says what was applied. No task naming a profile, nothing is loaded. `fusion.delegate` and `subagent.run` both call the one `loadAndApplyTaskProfiles` (ATO-1743): load for the call's folder, fall back to the built-ins with a logged warning when the loader throws, log the loader's diagnostics, then `applyTaskProfiles`; only the log prefix (`fusion:` / `subagent:`) and the refusal's tool name differ.
[run-checkpoint.ts](run-checkpoint.ts) and [run-resume.ts](run-resume.ts) let a run survive a restart (ATO-617): one JSON file per run under `<stateDir>/fusion-runs/` (not a table: the session store's schema and turn marks are pinned, and a checkpoint write must never fail a fan-out), written after every finished task (row, spend, side-effect tools as they start) and every wave, deleted on a normal end, kept as `interrupted` when the turn was stopped. A file whose process is gone or stopped is offered (`runtime.fusionRuns`, `/fusion` in the TUI) for 7 days. `fusion.delegate { resume: runId }` replays the checkpoint's own arguments: settled tasks are carried (a `cancelled` row is not settled), the rest run, the spend so far counts toward the turn's cap, and a task whose worker called anything outside the file tools and reads (`toolHasSideEffects`) is not re-run until `confirm: [taskId]`. Desktop has no offer yet.

Privacy Shield (ATO-1083, `privacy.shield.enabled`): masking happens per provider, not per role. The cloud planner, cloud workers, a cloud judge and a cloud advisor go through `OpenAiProvider` and send placeholders (`[EMAIL_1]`); a local worker (llama-server, or a server on this machine or the local network) gets the real text. A worker's ephemeral session uses its chat's vault (`linkPrivacyVault`, set in `createEphemeralSession`), so the planner and its cloud workers share placeholders and "masked N" counts a value once per chat. Placeholders the planner writes into `fusion.delegate` arguments are unmasked before the delegate runs, so every brief carries the real values and each leg decides what leaves the machine ([privacy shield](../../privacy/README.md)).

A later wave's CONTRACT block carries what the waves before it did (`completedWaveNotes` in [contract-waves.ts](contract-waves.ts)); for a delivered task that is its reply's `PROVIDED:` list, the names and paths it really exposed, renamed ones included (ATO-945), else the head of its reply.

[outcome-log.ts](outcome-log.ts) and [outcome-summary.ts](outcome-summary.ts) are the planner's memory of this machine (ATO-949): every finished worker task appends one JSONL row to `<stateDir>/fusion-outcomes.jsonl` with counts and labels only (leg, model, role, a size bucket from brief length and declared files, status, time, steps, writes, output tokens, priced spend). Never the brief, title, task id, paths, errors or reply. Past 512 KB the file is rewritten with its newest rows (at most 2000, at most half the cap). The newest 300 rows are summarized into the `### fusion` block's last line once per session (the first step of each session reads the log; the summary is then held for that session), "Past runs here: …": one fact per (leg, model, size) group with at least 3 judged tasks (`cancelled` and `queued` are not judged), failing groups first, at most 6. Held per session because those bytes sit in the cached stable prefix; a new chat in the same long-lived process sees the rows appended since. `llm.runMode.fusion.outcomeJournal: false` (default `true`) writes no rows and states no summary.

[worker-question.ts](worker-question.ts) is a worker's question (ATO-945): there is no blocking call to the planner (its turn is inside `fusion.delegate`), so a worker that cannot do its task right without an answer ends its own turn with a `NEEDS_INPUT: <question>` line. The task comes back `needs_input` with `question` (at most 300 chars) on its row and a note telling the orchestrator to answer it and send the task again; its declared files are not checked, a failing check does not turn it `failed`, the breaker treats it like a finished task, a dependent is warned it did not deliver, and `autoReplan` keeps it open.

[worker-workspace.ts](worker-workspace.ts) decides whether a worker gets its own workspace view (ATO-1601). A cloud worker always inherits the parent's. A local worker reads the skill registry, built for the folder the agent started in; once the session moved to another folder, it gets a local workspace view instead (`prepareWorkspace(session, cloud = false)`), so its catalog lists that folder's skills, through the same project-trust gate, and no project instruction files. The rule is shared: `subagent.run` decides a subagent's workspace view with the same function (ATO-2783).


## Shared runner core and Fusion add-ons

[worker-runner-core.ts](worker-runner-core.ts) splits the runner's dependency and option types in two (ATO-1669). The core (`WorkerRunnerCoreDeps`, `WorkerRunnerCoreOptions`) is what any delegated worker needs: its own ephemeral session and the guard against the parent's id, events and progress into the parent's frame, the approval policy and write scope, step and time limits, the combined cancellation signals, the turn itself, the result row and its statuses, and the stall check with its early hand-back. The add-ons (`FusionWorkerRunnerDepsExtras`, `FusionWorkerRunnerOptionsExtras`) are Fusion's: escalation, slot and queue watchdogs, local server health and connection renewal, contract and declared inputs, the turn's spend and cap, the task tree, worktree isolation, the judge's brief suffix, generation speed limits and the run checkpoint's observers. Every add-on is optional and does nothing when absent, so `runWorkerTasksCore` is `runWorkerTasks` with those fields empty. `WorkerRunnerDeps` and `RunWorkerTasksOptions` stay as core plus add-ons. The worker turn's `origin` comes from the options, default `"fusion"`; `"subagent"` is treated like `"fusion"` by the runtime. [worker-tool-policy.ts](worker-tool-policy.ts) is already shared. [worker-taint.ts](worker-taint.ts) (ATO-2481): when a worker session is disarmed, every outside source it read (the approval gate's taint) is marked on the parent session as `<source> (via a subagent)` or `(via a Fusion worker)`, because its result brings that text into the parent's turn; the parent's sensitive silent approvals are then held as after its own web read.

`subagent.run` ([subagent-run.ts](../subagent/subagent-run.ts), ATO-1670) is the first caller of the core outside Fusion: a turn that is not in Fusion hands tasks (at most `SUBAGENT_MAX_CHILDREN_PER_CALL` = 4 per call, `SUBAGENT_MAX_CHILDREN_PER_TURN` = 24 per turn) to worker turns on its own model, under the `subagent` origin, with the worker policy, a profile's allowlist and a session depth one below the caller (`WorkerRunnerCoreOptions.depth`). A task may name another connected model instead (ATO-4179, [subagent-model.ts](../subagent/subagent-model.ts)): `model` is a configured provider's id, its chat model or one of its `userModels`, and `provider` says which configured entry asks for it; the pick is checked against the configured providers before anyone is asked (a name nothing answers to refuses the call, listing the connected models and where to connect one), the subagent's turns are pinned to that provider like a Fusion worker leg (no fallover), its row says `ran on <model>`, and its progress lines carry that model. A `provider` with a `model` is held to that entry's configured models (its chat model or its `userModels`); any other id refuses the call and lists the allowed ones, so a subagent never runs on an unpriced id nobody set up. In run mode Local a pick that would run in the cloud refuses the call with "Local mode keeps work on this computer; switch to Cloud or Fusion to use <model>" (reason `local-mode`). A second local model on a local caller runs on the caller's model without `mixLocalModels`, as in Fusion. Only a depth-0 session may call it (`SUBAGENT_MAX_DEPTH` = 1): the depth is read from the caller's session data and a worker id counts as depth 1 even with a broken stamp; both caps go through the task tree's `treeLimitBreach`. The descriptor is hidden while Fusion is effective, and the tool refuses there too. Writes: a task may list `files`; the user is asked once for the call (category `fusion_fanout`), and a yes is a directory grant, not a file list: the subagents may write anywhere in the directories of the listed files and in the working directory (`resolveFanoutScope`, `..` normalised first). The grant holds for the turn it was given in only: the tool drops a grant from another turn before reading it, since outside Fusion nothing clears it at turn start. The gate's turn state (the standing answer and the refused command note) is tied to the turn it belongs to (`FanoutScopeRegistry.enterTurn`, ATO-1759): `fusion.delegate` and `subagent.run` of one turn read the same decision, so a subagent call no longer drops a fan-out's answer or note and sends the next fan-out out quiet, and a fan-out never reads a subagent's answer from an earlier turn. Without `files` a subagent's write is refused with `SUBAGENT_APPROVAL_REFUSED`. Spend: under the agent turn's spend ceiling (`agent.task.maxCostUsd` or the turn's `taskMaxCostUsd`, handed to tools as `ToolContext.turnSpend`; not Fusion's `turnBudgetUsd`), every subagent completion is priced with the same resolver Fusion's workers use (no price, as on a local leg, is $0) and added to the turn's spend; once the ceiling is reached no further subagent starts (`not started: ...`), a running one is stopped through its signal (`stopped by the turn's cap: ...`), and the loop's own check before the next step sees the total. No ceiling set: nothing of this runs. The cap is soft, like Fusion's turn cap: spend is counted as each completion lands, so subagents already running can overshoot it by up to one completion each before they are stopped. A call made once the ceiling is reached is refused up front (reason `cost-ceiling`), before any approval question and without counting toward the per-turn cap; a cloud leg with no price (cloud as the session readout decides it: not `llama-server`, not on a local server URL) says on its rows that the ceiling was not applied to it. The output says work was stopped only when the ceiling cut or held back a subagent; a run that finished with its last completion crossing the ceiling only notes that the budget is now reached.

What `fusion.delegate` and `subagent.run` share today (ATO-1671): the runner (`runWorkerTasks` is `runWorkerTasksCore` with Fusion's add-ons filled in, so a Fusion worker is a subagent turn plus those add-ons), the worker tool policy, the depth guard (`callerDepth`, ATO-1740; a Fusion worker is stamped depth 1 like a subagent), the profile step (`loadAndApplyTaskProfiles`, ATO-1743), the write question ([fanout-approval.ts](fanout-approval.ts), ATO-2446: `askFanoutWrite` resolves the scope, refuses the agent's state directory, and asks once under `fusion_fanout`; Fusion turns on the quiet auto-mode branch of ATO-1689 and the renewal of declined files, `subagent.run` the drop of another turn's state; each tool words its own refusals), and the options every leg gets ([worker-leg-options.ts](worker-leg-options.ts): `coreWorkerOptions`, and `legWorkerWidth` for a leg the caller did not size). What stays Fusion's own: the run mode check, contract waves and checks, the judge, role legs and escalation to another model, slot and queue limits, the turn budget, the task tree, worktree isolation and the run checkpoint.

Read [tool instructions](../AGENTS.md), [worker runner](worker-runner.ts), [worker policy](worker-tool-policy.ts), [delegate](fusion-delegate.ts), [wave planning](contract-waves.ts), [input contract](contract-inputs.ts), and [run modes](../../llm/run-mode/README.md). Run tools/fusion and runtime fusion seam tests.

On a llama.cpp server that is not this agent's own (a `llama-server` entry whose `url` is not `localModels.url`), the worker rows are labelled with the model the server says it serves (`GET /props`, [served-model-label.ts](served-model-label.ts), ATO-1562). Such a server ignores the model a request names, so a `workerModel` pick that differs is reported once per session in the fan-out's result instead of shown as if it ran.

### Portable Advisor V2.1

The opt-in `llm.runMode.fusion.escalationChain` pins a worker provider and model.
It includes two `advisor` stages, one `replace` stage and a terminal `handBack`.
With automatic advice enabled, a fresh stall consumes the next unused advisor.
Manual requests use the same two slots. A third stall or a manual transfer stops the
first session before running the replacement in the same workspace. Its prompt
includes bounded findings, file names, last failure and both hints. An unsuccessful
replacement returns `needs_orchestrator`. Stop and the parent budget still apply.
Explicitly pinned subscriptions without pricing can use the chain unless a monetary
turn budget is set. Such calls still consume subscription quotas. Keep provider
access and workspace permissions appropriate for the transfer. Legacy profiles
without the chain retain their original behavior. The POST endpoint for escalation
also accepts the optional action first, second, replace or handBack.

With automatic advice active on the pinned chain, a served worker reaching its
execution deadline can transfer once, even with no previous hints. A worker
with at least two completed tool steps and no successful non-read activity can
also transfer at a tool step boundary from 80% of its effective time allowance.
A queued request, a tool's own timeout, step limit, approval refusal, manual stop
or parent cancellation alone does not trigger a timeout transfer. Dispatch waits
for the original turn to unwind and rechecks the budget. The replacement gets
a fresh bounded clock and a reminder to inspect existing work and pending
jobs before retrying. It cannot transfer recursively.

### Portable Advisor V2.2

An enabled chain activates the final acceptance gate in fusion.delegate.
Declare exact output paths and authorized contract.checks. The gate uses
the existing contract runner after merges and any Judge retry. It compares
the files again with the pre-test snapshot. Failed or missing checks, changed
test inputs, incomplete inventories and unsupported source syntax cannot
contribute an ok row. It never promotes a failed or interrupted row.
VERIFIED covers the submitted checks only. Text-only MD, TXT and RST outputs
receive a nonempty text check. Read-only calls without writes, shell commands
or outputs retain normal status. Shell jobs without outputs require review.
A missing test means PARTIAL. The planner should request just the missing
verification and preserve work in place.

Before a configured takeover, [advisor-verification.ts](advisor-verification.ts)
inspects declared outputs, observed write targets and changed source siblings.
The handoff adds bounded paths, digest prefixes and diagnostics without adding
source bodies. No test command is inferred from a trace. Limit 64 paths per
snapshot and 4 MiB per file. No recursive project scan. Use one writer per
directory. This guards the final verdict, not direct writes or branch merge.
Existing worktree disposal and approval rules continue to apply.

### Portable V2.3 operational handoffs

For a pinned Fusion chain the two advisor stages independently accept mode "advice" (default, no tools) or "operate" (explicit maxSteps from 1 through 30). Manual and automatic requests consume the same slots. The read-only default for this chain is 16. An explicit trigger overrides the default. Repeat, failure and time triggers are independent.

An operational stage pauses the worker and starts after its turn unwinds. It receives the task brief, bounded evidence and operator notes, inherits the original tool and approval restrictions and has a dedicated step limit within the original time limit. Its results go back to a fresh session of the original worker with the remaining worker steps. The worker must check the actual edits and finish the task. This also applies to an early reply, provider failure or an advisor step limit. A stop, denied approval, global limit, exhausted worker steps or deadline can prevent resumption. The automatic replacement and mandatory verification paths are unchanged. The original task deadline includes time spent in the operational stage.

### Portable V2.4 Judge evidence

The optional llm.runMode.fusion.judgeEvidence object is active when Judge is on. The kit supplies fileChars 20000, totalChars 80000, instructionChars 20000, maxOutputTokens 2400 and recover true. The text budgets refer to source excerpts, separate from the prompt envelope and task. A concise ordered tool trace omits commands, content and output. Only declared local regular text files within the verification bounds are shown. In exact-copy tasks a unique named file and one marked block (<<<INIZIO through FINE>>>) support a deterministic SHA-256 comparison after CRLF normalization and removal of one optional final newline.

PASS requires affirmative evidence. FAIL requires a concrete fact or a defect with a matching quotation. An exact quotation only grounds the finding, its meaning still depends on the model. Incomplete work is PARTIAL. Missing evidence is INSUFFICIENT_EVIDENCE. One optional additional Judge call may use different windows of unchanged artifacts within the original limits. Only FAIL can trigger a single worker repair. Neither a positive model verdict nor the recovery path overrides the disk or contract checks. The desktop receives summaries through existing Fusion frames.

## Portable Advisor 2.5
Use a single standalone task with files named <operationId>/operation.lock, operation.log,
result.json and exit_code.txt in the same fresh directory. Create the JSON lock exclusively.
Include operationId in every JSON/JSONL object. End the log with the same status as the result.
Write the integer exit code last and use synchronous operations only. No shell is exposed
to recovery. A recovered result is handed back for review. It never approves the whole task.
Run atomic-agent advisor status --json and atomic-agent advisor test --json for T01.

### Portable Advisor V2.6

With judgeEvidence active, declared files have distinct content and procedure items.
The judge receives a bounded, masked worker reply alongside file excerpts.
Only selected direct executable names and safe argument forms are disclosed.
Process exit is taken from completed shell results. Unavailable metadata stays null.
The terminal reply and finish calls count separately from operations.
Judge rounds retain per-item decisions. A second excerpt is local and read-only.
Each judged file is hashed again after evaluation, including when the escalation chain is off.
Inspect judge.criteria, judge.items, judge.integrity, judge.execution and judge.rounds.
The separate Advisor gate also records advisorReport.integrity for declared files.

### Portable Advisor V2.13

The V2.13 audit supersedes the shared 64-path budget above. Declared outputs
keep their own 64 slots. The scan of adjacent sources uses a separate bounded
budget. The gate reports fileVerdict, scope and the overall verdict independently.
A limited scan cannot erase declared-file proofs or promote the overall verdict.
The worker trace only projects os.fs.list results onto children leading to task.files.
No arbitrary neighbour names or reply prose are copied into procedure proofs.
The reply hash covers the exact committed UTF-8 text. Its length is measured
in UTF-16 units. Recognised labels can report shell status, exit and first issue.
These are statements by the worker. Only the tool receipt proves the shell result.

### Advisor evidence for a shared workspace

The Judge can check two independent claims about an operation. The initial
worker saw its prerequisites before starting, and its final reply agrees
with the recorded shell result. Both checks use captured actions. They
grant no extra filesystem or execution privileges.

#### Declaring prerequisites (V2.15)

With Judge evidence enabled, a guarded shared-workspace task can include
these fields in its delegation.

```json
{
  "outputRoot": "out",
  "files": ["out/new/result.json"],
  "listingPrerequisites": ["out/kit", "out/report.zip"]
}
```

Declare 1–12 distinct, non-sensitive workspace-relative paths using
forward slashes. Stay inside the optional output root. Paths must be
disjoint from the outputs, including ancestor and descendant paths.
Guest and worktree runs cannot request this check.

Start the initial worker session with complete, unfiltered `os.fs.list`
calls for the relevant parent directories. The example needs one listing
of `out`. The action retains `listingProof.targets` for outputs and
`listingProof.prerequisites` for the requested direct children, with
name, presence and observed kind when available. That projection omits
file contents and unrelated siblings. Tasks without this field retain
the earlier listing behavior.

| Opening evidence | `execution.listingCheck` |
| --- | --- |
| All declared entries observed as files or directories | `PASS / MATCH` |
| A complete listing proves a declared entry absent | `FAIL / ABSENT` |
| Evidence missing, truncated or inconclusive | `INSUFFICIENT_EVIDENCE / INCOMPLETE` |

A later listing after another tool or a session change cannot supply
the missing observation. The Judge checks this condition at review time.
The runner remains responsible for checking kind, identity, contents
and safe paths before use, and for acquiring any exclusive lock.

#### Reporting a single shell result (V2.14–V2.17)

Include `[ATOMIC_SHELL_RECEIPT_V1]` in the worker instructions. Existing
briefs naming `os.shell.run` with all three literal assignments also
opt in. Start the terminal reply with exactly three unformatted lines
in this order. A successful example with an optional explanation follows.

```text
SHELL=PASS
EXIT=0
FIRST_ISSUE=NONE
Checked 12/12 files (exit 0).
```

Use a decimal process exit code. A nonzero exit requires `SHELL=FAIL`.
Use `FIRST_ISSUE=REPORTED` for a nonzero exit or recorded tool errors.
`execution.terminalCheck` compares the header with one completed shell
call in the same session and binds the terminal to the task reply by
UTF-8 SHA-256 and length in UTF-16 code units. The binding covers the
entire reply, including fenced text. File checks remain separate.

V2.16 added explanations after a repeated code, a redacted primary
diagnostic and the local [receipt CLI](../../cli/README.md).
V2.17 records the authoritative header separately in
`replyProof.headerFields` and checks subsequent assertions for conflicts.
Inline descriptions, closing punctuation, ratios and percentages can
now accompany the result. Prose cannot repair an incomplete header.
The Judge still assesses free text.

| Evidence with the example header | Procedural result |
| --- | --- |
| Matching shell and reply, including the 12/12 count | `PASS / MATCH` |
| Additional assertion `EXIT=2` | `FAIL / CONFLICT` |
| Ambiguous alternative `EXIT=0 or 2` | `INSUFFICIENT_EVIDENCE / AMBIGUOUS` |
| Shell actually exited with 2 | `FAIL / EXIT_MISMATCH` |
| Reply changed after the terminal action | `FAIL / REPLY_MISMATCH` |

The parser records distinct `{line, field, reason}` findings in
`diagnostics` in discovery order, without excerpts. Lines start at one
when known. The singular `diagnostic` gives priority to conflicts.
The gate recomputes the proof, including secondary findings. Missing
mandatory proof blocks a procedural pass even with a positive model vote.

Run `atomic-agent advisor test --json` for synthetic collector and Judge
checks, including six positive and eight negative terminal cases.
To inspect one stored reply offline, pipe its original UTF-8 bytes to
`atomic-agent advisor receipt --json`. A successful CLI exit means it
parsed the input. Inspect the returned fields and diagnostics. This
command neither runs a task nor revises a historical verdict.

#### Isolated Python argument evidence (V2.18)

For a direct `os.shell.run` call, the Judge can compare the argument
array in `judge.execution.shells` with the required invocation. For
example, a Python process using UTF-8 mode may produce this evidence.

```json
["-I", "-B", "-X", "utf8", "outputs/demo/kit-alpha/Probe.py", "--sonda"]
```

The collector takes the array from the executed tool result. It copies
the strings in order, preserving path separators. The planned call,
worker reply and process output cannot fill missing arguments.

The isolated Python rule requires a recognized interpreter, `shell: false`
and a working directory within the workspace. It accepts `-I` and `-B`
in that order, then optionally the two separate arguments `-X` and `utf8`.
The next argument must be a short relative script path of the form
`outputs/<group>/kit-<name>/<script>.py`. The existing path and
sensitive-name filters still apply. The script may be followed by one
of `--preflight`, `--verifica`, `--audit-offline`, `--sonda` or
`--prova-a` through `--prova-d`.

The general argument filter is unchanged. If neither rule accepts the
array, the collector records `args: null`. A known exit code can still
establish process status. An exact-arguments requirement remains
unproven. Historical records retain their original evidence.

These rules govern metadata only. Tool approvals and execution are
unchanged. The Judge receives no raw stdout or environment through
this field. The [offline self-test](../../cli/README.md#advisor-diagnostics)
exercises both accepted and withheld arrays without starting Python.

## Atomic Advisor 2.20 concurrency and timing

The desktop engine runs one local worker at a time across Fusion delegates,
subagents, role assignments, sessions and retries. The local queue recognizes
llama-server, slot-affine providers and local or LAN base URLs such as
127.0.0.1:9933. Different local provider IDs share the same lane. Placement
precedes capacity calculation. Cloud roles share the configured cloud cap
within each call and can use idle capacity while local work waits.
The overall maxWorkers ceiling still applies to mixed requests.

Queued jobs hold no capacity. Cancellation removes a waiter. A worker
returns its permit in a finally block, including on failure. The engine
does not coordinate separate processes, external clients or the main chat.
The policy uses the configured provider and cannot inspect proxy forwarding.

peakLocalWorkers and peakCloudWorkers measure separate high-water marks.
They can occur at different times. Use peakWorkers for the combined peak.

The trace reports requestedWorkers, maxWorkers (effective ceiling), peakWorkers
(live worker task attempts including provider waits), wallMs (monotonic elapsed
time from delegate entry through checks and judgments, before formatting),
slowestTaskMs and queueSumMs (cumulative waits reported by task rows).
Carried rows from an earlier call are excluded. Queue waits can overlap.
The critical path remains a dependency estimate. A measured worker peak does
not establish simultaneous model generations or parallel GPU execution.

### Receipt-only worker briefs

Add both `[ATOMIC_SHELL_RECEIPT_V1]` and `[ATOMIC_RECEIPT_ONLY]` to the task
instructions when a successful shell action needs exactly three reply lines.
Include the three lines in the task. This replaces the generic narrative and
PROVIDED list instructions for this task. File and contract checks still run.
Failures must be reported honestly. The full reply, digest checks and
conflict detector are unchanged.

## Mixed receipt waves (Advisor 2.21)

The opt-in pair [ATOMIC_SHELL_RECEIPT_V1] and [ATOMIC_RECEIPT_ONLY] narrows a worker turn to reply once a shell request reaches its dispatch gate. A refusal never supplies a successful receipt. The judge still evaluates actions and terminal evidence. When both sides declare sibling task output folders, file edges in the contract supply producer listing prerequisites. Specify only independent static entries. A conflicting version fails before dispatch. This does not grant filesystem access or replace a file check.

For contracts and receipt tasks inspect listingByTask, taskVerdicts and dispatchPlan in the delegate details. Each verdict belongs to one task. The fan-out outcome covers the group. Per-wave priority uses observed successful durations excluding queue time, then output estimates. Serial AutoPlace estimates include earlier work from that wave. Existing explicit selections, budget checks and the shared local permit still apply.

## Worker and review limits (Advisor V2.22)

The optional profile field `llm.runMode.fusion.control` sets process limits for total workers, parallel Judges and advice-only calls. The local worker cap remains one. The optional standby route in [standby.ts](standby.ts) names the Build provider and up to two configured reserves. Only an unpinned initial Build that has yet to start work can switch for a provider quota event. Protected operations, explicit model choices and follow-ups keep their provider. A switch re-enters worker capacity arbitration and is reported in the delegation. No exhaustion state persists across delegations.

## Optional Claude review reserve (Advisor V2.23)

Set `control.judgeStandby` or `control.advisorStandby` independently to
`chatgpt-sub-2` only with consent to transfer the same review context to
that subscription. Both are off by default. Only a rejected Claude CLI
completion with an explicit quota or rate limit can switch once.
The reserve uses its own GPT model, the current signal and the role pool.
Operational advisors never take this route. See `sideSwitches` and attempts.
The marker `[ATOMIC_NO_RETRY]` prevents Judge worker retries on the marked
task and disables automatic replanning of its delegation.

## Review contracts and handoff (Advisor V2.24)

Only tasks listed under contract.provides get an automatic PROVIDED
instruction. Checks run separately. A checks-only brief may explicitly ask
for a one-line answer or a named delivery. Receipt-only tasks retain their
three-line protocol. No terminal reply is edited on behalf of the worker.
A check using a local script needs its own review. When a preflight must
inspect it, authorize reading that file and the receipt in the original task.
Interpreter flags do not replace tool approval or enforce read-only access.

With evidence review enabled, read the run ID, outcome and separate worker
peaks from the delegate result. The first table groups IDs only for identical
displayed verdicts. Non-passing rows appear first. INCOMPLETE signals missing
rows within the output budget. Use the existing trace for per-task details.
A check count describes executed checks and is separate from task acceptance.

Decoded plans containing NUL or an unpaired surrogate are rejected before
dispatch. An observed shell with unavailable cmd or args has reason codes in
omissions. FILTERED means the raw value cannot be shown. MISSING, NULL,
INVALID_TYPE, NOT_DIRECT and DIRECT_UNKNOWN describe the observation only.
Do not infer missing values from planned commands.

## Evidence Judge (Advisor V2.25)

Each parsed item in judge.rounds stores rawVerdict, decision and decisionSource.
The same fields on judged items describe the selected round. A missing or
unrecognized verdict is null. Checks and file facts have no model vote.
The raw response is never persisted by these fields. Always use decision
for acceptance. Earlier records may lack the additional fields.

An explicit negative phrase such as "without truncation" does not by itself
indicate an evidence gap. For a procedure PASS relying on that phrase without
a read contract, all recorded reads must have successful, complete coverage.
Other gaps, mandatory controls, omitted events and failed integrity checks remain in force.

## Mandatory read evidence (Advisor V2.26)

On a shared workspace with an evidence Judge, declare 1–12 distinct inputs on
a fusion.delegate task. This adds a verification requirement only. It never
opens a path, grants access or substitutes for evidenceInputs pinning.

```json
{
  "tasks": [{
    "id": "review",
    "instructions": "Read the specification and the first ten rows of the log, then write review.txt.",
    "files": ["review.txt"],
    "requiredReads": [
      {"path": "spec.md"},
      {"path": "run.log", "startLine": 1, "endLine": 10}
    ]
  }]
}
```

Use safe workspace-relative paths separate from outputs, subject to the same
path constraints as listingPrerequisites. Both line bounds must be present
or both omitted. A path alone means the entire file. Declare a contract for
every mandatory read. A narrow compatibility rule recognizes the original
leading “Read all of D1.md, write …” or “Leggi integralmente D1.md, scrivi …”
form. Other free text receives model assessment without guaranteed extraction.

The worker checklist, Judge and trace share this contract. Only successful
os.fs.read results with a matching canonical target and explicit, untruncated
coverage count. A nonempty partial range can contribute to a larger read.
Overlaps and adjacent ranges can arrive in either order. The latest observed
session, phase, line count and content fingerprint must agree per input.
A successful 0/0 read proves an empty file only if totalLines is zero.
An unrelated partial read cannot invalidate a complete required input.
The proof concerns observed reads, not later disk state or semantic understanding.

Inspect judge.execution.readCheck for MATCH, MISSING, INCOMPLETE (nextLine),
or OMITTED and the contributing action IDs. Missing proof prevents PASS
independently of the model wording. A second Judge call cannot repair a
missing worker read, so this case stops after the first vote. A recoverable
content gap can still get a second review. Reasons are evaluated before
shortening the redacted preview. reasonClipped marks a shortened preview.
Run judge-gap.test.ts for the bilingual two-round matrix, required-reads.test.ts
for interval rules and judge.test.ts for the delegate integration.

## Advisor V2.27

Before dispatch, [read-plan.ts](read-plan.ts) extracts explicit English and
Italian workspace read instructions from the original turn request and the
individual briefs. An unambiguous original file or inclusive interval wins over
an omitted or shortened declaration. The output reports corrected task IDs in
`details.readPlanRepairs`. Ambiguous detected ranges, disjunctions, unassigned
multi-task obligations and unsafe paths block dispatch. Inference from a worker
brief alone requires an evidence Judge. A request imposing a verifiable read
still requires the shared workspace and an evidence Judge. This parser covers a
bounded vocabulary. For implicit project dependencies, images or complex prose,
supply explicit declarations. Inferred requirements never create a read grant.

[judge-format.ts](judge-format.ts) builds the GBNF and strict response schema
from the actual checklist. The simple Judge keeps boolean `pass`. Evidence mode
uses the four verdicts and accepts nullable citations for strict schema servers.
Unknown, duplicate or omitted IDs invalidate the answer. A final unconditional
literal reply directive in quotes or key=value form is checked against the
committed reply independently. Neither the wire format nor a read proof
establishes the semantic correctness of an arbitrary report.

When completions were observed, `details.roleUsage` holds per-attempt rows,
role totals and the aggregate for this fan-out. A review worker uses the Review
role. A second evidence pass is a Judge call in the review phase. Operational
advice and takeover are Advisor calls. Worker time is provider prompt and
decode time when available, while side calls measure elapsed completion time.
Cache is included in input. Null denotes an unknown counter or cost. Costs
use model pricing and are estimates. Do not add these figures to the existing
session spend. Internal transport retries that do not emit completions are
outside this ledger. Run [v227.test.ts](v227.test.ts) and the existing Judge
integration tests to exercise the contracts.

## Advisor V2.27 RC3

[result-proof.ts](result-proof.ts) checks four bounded, unconditional
single-output requests. It recognises literal text, one labelled code,
two codes in request order and an integer sum over an inclusive line range.
The single task must own the exact input and output paths. Multi-task,
contract, receipt, resumed delegation and worktree cases keep their own checks.
The parser still requires a nonempty list of reads when supplied. An empty
array is treated as an omitted optional field for an explicit no-read brief.
The independent check of the original request still runs.

Only completed, authorised reads supply values. Each source needs one complete
visible window matching the requested range. Values stay in the current
attempt. The independent check compares the proposed write, the disk bytes
and the committed terminal reply. A discrepancy or missing proof blocks
approval before billing a Judge. A match still requires a valid Judge vote.
A later integrity check covers changes during inference. The compact prompt
keeps the trace, requested IDs, facts, file digests, excerpts and coverage.
Shell, listing, error, contract and clipped evidence keep the detailed prompt.

The result gate narrows the next step to reply after a matching successful
write or a repeated action with no progress. The latter asks for a blocker.
Neither gate marks the task done. Retry clears the proof. Other requests keep
the existing Worker loop and evidence policy. See [tests](result-proof.test.ts).

## V2.27 RC4 technical result checks

[Technical checks](technical-result.ts) extend the single-output result gate
for anchored English and Italian instructions. The same read coverage, session,
phase, digest and terminal evidence are required as for the original checks.
The files must fit in the complete visible read window (4,096 characters).
Plain decimals use exact arithmetic with at most 32 digits before the decimal
point and nine after it. Answers use a decimal point and omit trailing zeros.

- `Read all of parts.csv and write the sum of column length_mm to review.txt. Reply with that number.`
  A plain comma-separated file or a pipe-delimited Markdown table with outer
  pipes and a separator row must have unique nonempty column names. Quoted CSV
  fields and ragged tables are outside this subset.
- `Leggi integralmente parte.json e scrivi il valore numerico di massa_g in esito.txt. Rispondi con quel numero.`
  Flat JSON objects with distinct identifier keys and plain numeric values only.
- `Read all of spec.json and actual.json and write PASS if actual_mm differs from nominal_mm by at most tolerance_mm, otherwise FAIL, to review.txt. Reply with the same result.`
  The first object supplies the nominal dimension and a nonnegative tolerance.
  The second supplies the measurement. The absolute difference includes the
  boundary. A correctly reported FAIL is a valid result for a rejected part.

A recognised operation with unsupported input remains unproven. Other wording
uses ordinary review. The checker grants no permissions and reads no extra file.
A schema response with invalid syntax, a missing envelope or incomplete positive
votes can use one corrective review after an independent match. Conflicting
votes, refusals and truncation are held. Evidence review and format recovery
share a maximum of two calls, including the initial vote. The ledger records
both calls. Only an issue code and validated vote metadata are kept from an
invalid response. Recovery rechecks the budget, cancellation and file digests.

## V2.27 RC5 staged results

For an evidence-enabled single task that matches the exact result rules above,
Fusion limits dispatch to os.fs.read, os.fs.write and reply. The ordinary
write tool checks declared inputs, protected paths, masked credentials and
approval against the exact bytes that would be delivered. A numeric or PASS/FAIL
proposal can be corrected from complete authorized read evidence before the
permission preview. A refusal, an unsupported value or missing evidence cannot
supply a proposal. A valid candidate lives in memory until review. The worker
receives its exact approved text and a conflicting terminal reply uses the
bounded batch repair path. An adverse verdict on a staged result does not
restart the worker.

The compact review includes the complete small output, final reply, ordered
actions, coverage and item IDs. It applies only to complete, error-free
matches. The judge still votes on every semantic item. Following a green
review, the delegate rechecks source versions, cancellation and budget,
writes a private temporary file and uses a same-directory hard link to
publish the new name without overwriting an existing file. It reads back
the final bytes. A pending stage is never a completion receipt. Check the
task status and `judge.publication` (`published` or `held`). The
`judge.corrected` flag records a local numeric correction.

The destination must be a new regular file in an existing canonical
workspace directory that supports hard links. Append, redirects, pre-existing
destinations, races and unavailable evidence are held. A crash before review
loses the in-memory proposal. A crash during the final filesystem operations
may leave a temporary sibling or an already approved output. Inspect uncertain
operations before retrying. This is a single-output mechanism. Other Fusion
contracts, isolated worktrees, arbitrary instructions and tools called
outside Fusion retain their existing write behaviour.

## V2.27 RC6 recovery

A successful progress note immediately following a verified staged write
in the same session, phase and step preserves the candidate. A separate
terminal reply must still match. Every other action retains the ordinary
evidence rules. The result worker can spend one extra inference on an
explicit 502 `structured_output_failed` before any stream event and while
the task is active. The delegate reports `workerStructuredRetries`.

When a persistent state directory is available, publication records a
reservation, file identity, length and digest in `operations/publications.sqlite`.
The journal contains no file contents. From the same working directory
and profile, use `advisor publications --json` and
`advisor reconcile-publication <relative-output> --json` after interruption.
Reconciliation checks the original file identity and bytes, and can unlink
an owned temporary sibling. It never writes the destination or invokes
the worker. An active owner, unexpected links, changes or ambiguous identity
require inspection. Even `published` describes the artifact alone.
Reconciliation confers no task approval. In-memory proposals before
publication and sessions without persistent state have no durable receipt.

The local review adapter blocks an over-budget prompt before generation. Counted input and the reserved budget are separate from consumed tokens. The operator can obtain a hash-bound index of contiguous ranges for separately authorised reads using `advisor evidence parts`. An index cannot establish coverage or relax a simultaneous reading mandate.

## Technical mandates in Advisor 2.29

The operator selects this path with an evidence plan. Ordinary chat and delegated
file tasks keep their existing contracts. A project script can use `submit --local`
or bind a prepared runtime plan through `evidencePlanId`. No new provider or CAD
tool is granted to the model. A plan combines `source`, `cycleId`, `scope`,
`mode`, `mandate`, `criteria` and optional checks. Pass files as
`documents: [{name, text}]` alongside `plan` to derive offsets, identity and reads.
Explicit named reads include references such as "riportati in misure.json".
The parser cannot identify an unnamed file. Use full mode when the whole dossier
is mandatory. In assisted mode each referenced input must exist in the inventory.

### Workstation checks (2.29 Stable)

A finished task releases its own ephemeral runtime state after its last leg.
A requested completion summary is assembled from task statuses and Judge
receipts at the orchestrator's terminal commit. An insufficient verdict stays
open even when its explanation supports the arithmetic. Localised card labels
use fixed runtime prefixes for a direct-only veto, refused approval or held
review. Dispatch, role restrictions and export gates are unchanged.

### Workstation checks (RC OP3)

The delegation gate checks the active user turn before opening a plan, resuming
a checkpoint or requesting workers. Explicit direct-only orders in supported
Italian and English forms stop delegation. [The parser](review-context.ts)
ignores quoted examples and fences. It is a bounded vocabulary, not a general
natural-language policy. This gate covers Fusion delegation only.

For a non-guest shared workspace with a configured, reachable Judge and an
original request, an ordinary fan-out without declared outputs, protected
operations, contracts, pinned inputs, reports or listing prerequisites can
activate per-call evidence when a required read is detected. No provider or
persistent preference changes. Explicit evidence limits take precedence.
Automatic limits are 20,000 characters per file and brief, 80,000 total file
characters and 2,400 response tokens, with one evidence recovery opportunity.
The existing read scope, approval, trace coverage and integrity checks apply.
The independent plan can bind a named reader to a single role and normalize
workspace paths. Conflicts, ambiguous owners and out-of-scope paths fail.
Use relative slash-separated paths in requiredReads.

For plain comma-separated tables keyed by id, a complete verified read can
supply the numeric cells the user named by file, row ID and column. The Judge
gets a projection only, with the original file digest checked again after
inference. Unsupported dialects, unlisted data, ranges, failed reads and
unverified changes cannot supply measurements through this path.

The details include judgeEvidence (standard, automatic or configured) and,
when available, the SHA-256 and length of the trimmed, redacted request.
Both Judge paths receive that context as quoted data, scoped to the current
assignment, even without staged publication. Split requests longer than
the worker context limit or an explicit smaller Judge instruction limit.
The digest describes the prepared context and cannot attest provider attention.

An explicit conflicting final grade in a reason invalidates a vote.
A correct FAIL reported about a test can still earn a PASS. In a durable
mandate the reviewer may correct its record within the existing retry budget.
A repeated conflict holds the run. A conflicting classic or evidence Judge
ballot cannot authorize publication. A diagnostic never flips a grade.
Functional tests and a matching digest still gate Python delivery.

### Workstation checks (RC OP1)

Set optional `python.ocp` to `"8.0.1.1"` and include `OCP` in `imports` and at least one test.
Use absolute trusted paths for ATOMIC_ADVISOR_PYTHON and ATOMIC_ADVISOR_OCP_ROOT
(the directory containing the installed OCP package). Only the operator can
configure these paths. The isolated parser checks known import and method
mistakes including straightforward aliases and probes the fixed bindings
and version in a separate process. Only enable this for an operator-controlled
installation. This profile does not follow arbitrary control flow or dynamic
imports. It does not execute generated code or guarantee geometric correctness.
Keep independent STEP tests mandatory.

A failed test may include measurements as documented in the CLI guide. The
measurements are recorded with the failed digest, validated again on replay,
and passed only to the correcting Worker. Each reviewer gets one copy of the
mandate with the same required references and its own instructions.

### Role instructions and corrections

Use `mandate` and `criteria` for shared requirements. Optional runtime
`instructions` take one string of at most 4096 characters per supplied role
(`Worker`, `Judge`, `Review`). Only the addressed prompt receives that field.
The fields are stored in the plan and all contribute to mandatory reads.
They are not a confidentiality boundary. A Worker reply remains visible to the
Judge and, for Python, to the independent Review as untrusted evidence.

The reviewer JSON schema fixes the number of criteria and quotations and names
each expected file. The runtime still checks coverage and literal substrings
against the original bytes. A repeated file does not cover an omitted source.
The generation order is a hint for decoding. A complete permutation is valid.

The first invalid answer can trigger one correction for that phase. Local
diagnostics identify the failed check without echoing provider errors. A Python
continuation includes the verified prefix, next function and remaining lines.
Rate limits preserve that correction. A failed operator test consumes the same
Worker budget and archives the prior votes. A new complete module must clear
both review phases and independent tests. Unknown transport outcomes still
require explicit reconciliation.

### Verifiable outcomes

- A `measure` check binds a criterion to a JSON path, expected value, unit and
  absolute tolerance. The criterion must read that file. Local deviation requires
  a nonnegative observed value in mm or mm3, zero target and a field specific to
  the deviation. A declared parametric dependency requires a true boolean.
  `assurance: "measured"` requires at least one measure on every criterion.
  Explicit wording about local geometry or driving dimensions also invokes
  safeguards. This vocabulary is bounded. An operator must define the checks
  needed for all other engineering requirements.
- A `capability` check binds tool, revision, parameter and unit to a finite list
  of values from the authorised adapter. The separate request supplies the value.
  There is no interpolation. Declare this preflight before authorising an effect.
  The classic `receipt` still checks curves. A `nativePart` checks a
  `fusion.solid/1` envelope for a verified STRICT build with one body, feature
  identifiers, positive volume and bounds, source hash and STEP/SLDPRT hashes.
  Native plans also require a suite. The adapter verifies actual files, supplies
  independent targets and local measurements and decides which range is qualified.
  See [the adapter](../../../scripts/advisor-solid.mjs) for 0.4.5 data shapes.
  An ordinal in a count-only report cannot prove feature identity.
- A `batch` specifies ordered, unique string `ids`, allowed `codes`, `unit` of
  `mm` and `order` of `exact` or `by-id`. The Worker returns
  `{"rows":[{"id":"01","codice":"H","quote":[15]}]}`. Unknown, duplicate or
  missing identifiers fail. Only `by-id` allows reordering. The receipt retains
  the original order flag, answer hash and delivered hash. Optional derived checks
  use a zero-based quote index and the signed pitch, radius or half difference of
  supplied inputs. In assisted mode `privateKey` identifies an independent JSON file
  of expected rows omitted from prompts. Without a key, untested values receive
  structural validation and any explicitly specified checks only.

### Python delivery

A runtime build request that names Python needs a `python` contract. Set
`ATOMIC_ADVISOR_PYTHON` in the operator environment to a trusted absolute Python 3
executable. Supply a logical relative `file`, a map of function names to positional
argument names, permitted import roots, `maxLines` and optional `tests` IDs.
The fixed parser checks the AST and compiles without running candidate code.
Import inspection is static and cannot establish that the module is safe.
A single fenced block is extracted only with `allowFence: true`. A length stop
can preserve a complete prefix and retry at the last named top-level definition
or private helper. A second invalid attempt holds the run. Unknown completion
suspends it for inspection. Keep tests outside the model session, in an isolated
runner after operator review. Only accepted artifacts can be exported through
the [operator commands](../../cli/README.md#advisor-229-stable).

### Accounting

Optional `trace` fields are `taskId` and `purpose`. For imported receipts include
`runId`, `taskId`, `attemptId`, `purpose`, `role`, `provider`, `requested`,
`at` in epoch milliseconds, `quality` and `transport`. Other supported fields
include the actual model, host without URL or credentials, token counts, elapsed
milliseconds, stop reason, prompt and answer digests and USD cost. Reimport to the
same run is idempotent and a conflicting identity is rejected. External records
never grant a vote or prove a completed effect.

The workspace cost report counts all marked mandate attempts in the numerator
and accepted runtime mandates in the denominator. A correct refusal is reported
separately by state. Unknown totals and a missing denominator yield null. Known
subtotals remain available. Queue time measures waiting for the local process
queue. Service time includes adapter and validation work. The local configuration
digest covers the client settings. It cannot certify the server's model weights.
