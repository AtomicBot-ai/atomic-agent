# Your own slash commands

Status: current
Owner: src/plugins/user-commands.ts

Drop a Markdown file into a commands folder and it becomes a slash command, with no plugin to package. `commit.md` gives `/commit`; `team/review.md` gives `/team:review`. Names are lower-cased and may use letters and digits of any script, as in Claude Code (`дописать.md` gives `/дописать`), plus `. _ -` after the first character; a file name with spaces, slashes, colons, emoji or other punctuation is reported and skipped. A name is compared in its composed (NFC) form, so a file whose letters were saved decomposed still matches what you type.

## Folders

First match wins on a name:

1. `<project>/.atomic-agent/commands/`, then `<project>/.claude/commands/` (so a repository's Claude Code commands work as they are). Each project command file is its own item in the [project folder trust](../../skills/docs/project-trust.md) question, trusted for its exact text (ATO-2531): a new file, or a trusted file someone edits, does not appear and does not run until the question asks about it again and you say yes. Trusting a skill or `AGENTS.md` does not trust the commands. A project command that is not trusted does not hide a profile command with the same name. The desktop menu gets the number of project command files not trusted yet as `hiddenProjectCommands`.
2. `<stateDir>/commands/`, the profile folder (`~/.atomic-agent/commands/` by default), for commands you want everywhere.
3. `~/.claude/commands/`, Claude Code's own user commands, read where they are so they keep working after a move from Claude Code. `ATOMIC_AGENT_CLAUDE_COMMANDS_DIR` points it at another folder; set to an empty value, it is not read.

Plugin commands come after all three, so your `/review` keeps the bare name even when a plugin ships `review`; the plugin's stays reachable as `/plugin:review`. Built-in commands and skills always win. The palette marks your commands `(project)`, `(profile)` or `(~/.claude)`. When a file does not load as written, the terminal says so once in the chat, naming the file and the reason (ATO-2773): a file named like a built-in (`help.md`) is skipped with "rename the file", as are a bad file name and a file over 128 KiB, and a project command not trusted yet is named with "not trusted yet"; a front matter block that does not parse (with its line), never closes or is not `key: value` lines keeps the command but drops its description and argument hint. The folders are read again every time the palette refreshes and when a command runs, so a new or edited file needs no restart.

## What a file can do

The format is the plugin command format ([plugin-format.md](plugin-format.md)): frontmatter `description` and `argument-hint`, `$ARGUMENTS`, `$1`..`$9`, the `ARGUMENTS: ...` fallback. `allowed-tools` grants nothing. `model` picks the model for the turn the command starts, and only that turn (ATO-2285, as in Claude Code): `model: <model-id>` asks the provider in use now for that model, `model: <provider>/<model-id>` names a configured provider first, `inherit` or no field keeps the current model. The turn runs as a per-turn model ([per-turn-model.ts](../../runtime/per-turn-model.ts)): pinned to that provider (no fallover), nothing written to the config. A local llama.cpp link serves the one model it loaded, so there the field is refused: the terminal says why and the command runs on the current model. The same happens for a model the provider is not known to serve (its default, `userModels`, the bundled catalog or the models.dev snapshot; Claude aliases such as `haiku` only on a Claude CLI entry), since a pinned turn that the provider rejects would fail outright ([command-model-served.ts](../command-model-served.ts)). The pin belongs to that one submission: the first turn that starts with the rendered text takes it, so the same text typed later runs on the current model. The terminal names the model it used in the feed; `POST /api/commands/render` returns it as `turnModel: { provider_id, provider_model }` for the frontend to send on `POST /v1/chat/completions`, or `modelRefused` with the reason ([command-turn-model.ts](../command-turn-model.ts)).

`@path` (Claude Code) and `@{path}` (Gemini CLI) inline a file, exactly as an `@file` you type: only files inside the session's working folder, with the same size caps, listed in a block after your message. A word after `@` that names no file stays plain text.

## Shell lines

`` !`git diff` `` (Claude Code) and `!{git diff}` (Gemini CLI) run when you invoke the command, and their output takes their place in the message. Each line is one `os.shell.run` call through the tool registry, so it gets exactly what a model's call gets at dispatch: the shell guard, your approval level and grants, saved rules, the egress hold, security rules, Safe Mode and secret masking ([command-shell-runner.ts](../command-shell-runner.ts)). It asks in the chat on screen; in a new chat that has no session yet the request carries `slash-command-new-chat`. Nothing runs when a command is only listed.

- The lines are cut out before arguments are filled in, so an argument can never become a shell line; `$1` and `$ARGUMENTS` inside a line are filled in, as in Claude Code.
- Lines run one after another, at most 10 per command, 60 s each, output cut at 16,000 characters. A line you do not allow, or one that exits non-zero, stops the command: nothing is sent and the reason is shown.
- `@file` mentions are inlined before the output goes in, so a `@word` a command prints is not attached as a file.
- A line spanning several lines, an empty one, or a `!{` without its closing brace stays plain text. Plugin command templates do not run shell lines.

## Frontends

[command-catalog.ts](../command-catalog.ts) is the one listing and render route: the terminal palette uses it directly, and the HTTP API serves it as `GET /api/commands` and `POST /api/commands/render` ([route-commands.ts](../../http/route-commands.ts)) for the desktop `/` menu.
