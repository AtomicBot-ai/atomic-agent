# Migrating from Jules

Status: current
Owner: src/import/jules/

Google Jules is read-only since 11 November 2026 and shuts down on 31 December 2026. Atomic Agent can read the folder Google's official export writes and bring your memories, setup scripts, scheduled tasks and session history over, on your own computer.

## 1. Export your data from Jules

Follow the "Jules Turndown" entry in the [Jules changelog](https://jules.google/docs/changelog/). You install the Jules CLI, sign in, and run Google's export prompt from your home folder. It writes `~/jules-export`:

```text
jules-export/
  scheduled-tasks.json  env-variables.json  user-settings.json
  sources.json  sessions.json
  repos/<repo>/memories.json  memories.md  setup.sh  test-command.txt
  sessions/<id>/session.json  activities.json  patch-N.diff  summary.md
```

`env-variables.json` holds your environment variable values in plain text. Keep the folder private.

## 2. Preview the import

```bash
atomic-agent import jules --dry-run
```

If the export is somewhere else, pass the folder: `atomic-agent import jules ~/Downloads/jules-export`. The preview writes nothing.

## 3. Run it

```bash
atomic-agent import jules
```

It shows the preview again and asks before writing. Add `--yes` to skip the question. In the TUI, run `/import` and pick **Jules**. In the desktop app (from the release that adds it), open **Import** and pick **Jules**.

## What comes over

| In the export | In Atomic Agent |
|---|---|
| `repos/<repo>/memories.json` (or `memories.md`) | Memory notes, one per fact, tagged `imported:jules`. Archived memories stay behind. |
| `repos/<repo>/setup.sh` and `test-command.txt` | A skill per repo, `jules-setup-<repo>`, with the script in `scripts/setup.sh`. Running it asks for approval. |
| `scheduled-tasks.json` | Scheduled tasks, created **paused**. Jules ran them in its cloud machine; here they run on your computer, so read each one and start it in the task list. |
| `sessions/<id>/` | One read-only chat per session: the prompt and Jules' summary (plan, code outputs, published branch), grouped in a folder per repo. |
| `env-variables.json` | Listed by name only. Copied into `~/.atomic-agent/.env` only with `--migrate-secrets`. |

Use `--exclude memory,skills,cron,sessions` to leave a part out and `--limit N` to bring only the newest N sessions.

## Environment variables

Values are never printed. Without `--migrate-secrets` the report lists each name as skipped, so you can see what the export holds first. With it:

```bash
atomic-agent import jules --migrate-secrets
```

- A name set to different values in different repos is not copied: copy the one you need by hand.
- Names that steer the agent itself (`PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `ATOMIC_AGENT_*`, proxy settings) are never copied.
- A name already in `.env` with another value is a conflict until you add `--overwrite`.
- Lower-case names and values that span several lines (a PEM key, a JSON blob) are listed but not copied: add them by hand.

## What does not come over

- Each session's step-by-step activity log (`activities.json`) and its patches. They stay in the export folder.
- `user-settings.json`. Pick your model in Atomic Agent's settings instead.
- Schedules the importer cannot read. Google never documented the inside of `scheduled-tasks.json`, so the importer accepts several shapes (daily, weekly, weekdays, monthly, hourly, cron, interval). A task with a schedule it does not recognise still comes over, paused and without a schedule, and the report says to set it. A daily or weekly task with no time in the export is set to 09:00 and the report says so.

## Running it again

Re-running is safe. Memories, skills, tasks, chats and variables that are already here are skipped. A skill, chat or variable that changed in the export since is reported as a conflict until you pass `--overwrite`. Scheduled tasks are never created twice, even with `--overwrite`.
