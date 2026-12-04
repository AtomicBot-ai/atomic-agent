# Local-first cascade: how often it escalates, what it costs (ATO-2434)

Status: waiting for the measurement (second Mac)
Owner: eval-agents/cascade/

## Question

With `llm.fallback.localFirst` on, a turn starts on the local model and moves to the cloud on a provider error or a weak local answer ([weak-answer signs](../../src/runtime/composition/local-first-weak-answer.ts), [escalation and USD caps](../../src/runtime/composition/local-first-escalation.ts), [fallback doc](../../src/llm/docs/fallback.md)). The measurement answers:

1. How many tasks does the cascade pass, against local only and cloud only?
2. How often does it escalate, and on which sign (empty, cut off, loop, failed checks, refused tool calls) or on a provider error?
3. What does the cloud part cost per run and per passed task, against cloud only?
4. What does it cost in wall time?

The numbers decide whether `localFirstEscalate` stays on by default and whether to ship a default `localFirstMaxTurnUsd` (open question from the wave 11 review).

Precedent: FrugalGPT and AutoMix report a cascade the same way: accuracy and cost of each model alone against the cascade, plus the share of queries handed to the larger model.

## Task set

ATO-950 (the Fusion harness with a Harbor / Terminal-Bench adapter) is not built yet: the repository has no Harbor or Terminal-Bench adapter. Until it lands, the bench runs the single-turn tasks of the [small-model bench](../../eval-agents/small-models/RUNBOOK.md) (`--tasks core`: t1 to t5, h1 to h5, o1), each with a generated fixture and a deterministic checker. When ATO-950 lands, its tasks plug into [run.mjs](../../eval-agents/cascade/run.mjs) through `cascadeTasks`; the arms, the stream fold and the summary stay as they are.

## How it runs

[run.mjs](../../eval-agents/cascade/run.mjs) runs every task in three arms ([arms.mjs](../../eval-agents/cascade/arms.mjs)), interleaved per task:

- `local`: the local link only, no cloud link in the config;
- `cloud`: the cloud link only (`appendLocal: false`, so a cloud failure stays a failure);
- `cascade`: cloud active, `localFirst: true`, `localFirstEscalate: true`, and `--turn-usd` / `--day-usd` as `localFirstMaxTurnUsd` / `localFirstMaxDayUsd` when given.

Each run gets a fresh temp workspace and a fresh state dir (never `~/.atomic-agent`), runs `atomic-agent run --output-format stream-json "<task>"`, and records: pass or fail (the task's checker), whether the turn left the local model and why (the `provider_switched` line, [fold](../../eval-agents/cascade/run-stream.mjs)), the cloud USD (the whole run: `result.usage.costUsd` of the main session, or the state dir's `daily-spend.json` total when larger, which also holds the session title and reflection side calls billed under `title:<id>` / `reflection:<id>`; the row keeps `sessionUsd` and `sideCallsUsd` apart), priced, unpriced and local call counts, and wall time. Output goes to `eval-agents/reports/cascade/<run id>/` (ignored by git): `results.jsonl`, `summary.json`, `summary.md`, and per run the stream, stderr, traces and the failed workspace.

The state dir is per run, so `--day-usd` acts as a second per-task ceiling here, not a day budget.

## Commands (second Mac)

Checks first (no model, no money):

```bash
mbp run -C /Users/sosidudku/wt/w12-F-2434 --deps -- 'npx vitest run src/cli/run-json-events.test.ts && npx vitest run --config eval-agents/vitest.config.ts eval-agents/cascade && node eval-agents/cascade/run.mjs --dry-run --agent . --cloud-model openai/gpt-5-mini'
```

The real run loads a local model for hours and spends cloud money: only after Nadya's yes for that run (model, cloud model, repeats, cap). `OPENROUTER_API_KEY` must be set in the command's environment on the MBP; the runner stops before anything starts when it is missing.

```bash
mbp bg -C /Users/sosidudku/wt/w12-F-2434 --deps --name cascade-bench -- 'npm run build && node eval-agents/cascade/run.mjs --agent . --start-server --models-dir <GGUF folder on the MBP> --llama-server <llama-server path on the MBP> --model qwen3.5-9b --window 32768 --thinking off --cloud-model <OpenRouter model id> --tasks core --repeats 2 --turn-usd 0.25'
mbp logs cascade-bench -f
mbp pull <checkout on the MBP>/eval-agents/reports/cascade/<run id>
```

`--model` is an id from [matrix.json](../../eval-agents/small-models/matrix.json) (same llama-server flags as the small-model bench). With a server already running, pass `--server-url http://127.0.0.1:18190` instead of `--start-server ...`. `--arms cascade` reruns one arm. Worst case for the command above (every run hits its timeout): the dry run prints it.

## Results

Waiting for the second-Mac run. No numbers have been measured yet.

Run: date, agent sha, local model and window, cloud model, repeats, `--turn-usd`.

| Arm | Pass | Escalated | Escalated and passed | Cloud USD total | USD per pass | Median wall s |
|---|---|---|---|---|---|---|
| local | | n/a | n/a | n/a | n/a | |
| cloud | | n/a | n/a | | | |
| cascade | | | | | | |

Escalation reasons (cascade): weak:empty, weak:truncated, weak:loop, weak:verify-failed, weak:tool-refusals, provider-error (counts from `summary.md`).

## Reading the result

- Cascade pass rate close to cloud at a clear fraction of its USD: keep `localFirstEscalate` on by default.
- Most escalations on one sign that also passes locally on a retry (for example `truncated` on a long write): that sign is too eager; tune it before shipping a default.
- Cascade USD close to cloud only: most turns escalate, so local-first saves little with this local model; look at the reasons before changing defaults.
- Unpriced cloud calls (noted under the table): the USD is a lower bound; pick a cloud model with a known price and rerun.
