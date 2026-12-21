---
name: factorio-2-1-modding
description: Use for any Factorio mod work (prototypes, control.lua, settings, locale, migrations) — the mods target Factorio 2.1 only, edited and tested through the Forgeworks Local Bridge tools.
---

# Factorio 2.1 modding through the Local Bridge

The mods target **Factorio 2.1 only**. Never write 1.1 or 2.0-only compatibility code, and never guess an API: when unsure, ask the bridge with `forgeworks_reference` before writing code.

## Ground rules

- `info.json`: `"factorio_version": "2.1"`, dependencies against `base >= 2.1` (add `space-age` only when the mod needs it). `name` and `version` match the ZIP name `name_version.zip`.
- Persistent control-stage data lives in `storage` (2.x), never `global`, and never in file-level locals that are not rebuilt on load — that desyncs multiplayer.
- No `io`, `os`, `require` of files outside the mod, or anything time-dependent in the control stage.
- Data stage: `data.lua` → `data-updates.lua` → `data-final-fixes.lua`; settings stage: `settings.lua` → `settings-updates.lua` → `settings-final-fixes.lua`. Change other mods' prototypes only in the later stages, guarded by existence checks.
- Control stage: `script.on_init` for new games, `script.on_configuration_changed` plus `migrations/` for existing saves; event handlers re-registered in `script.on_load` only when they depend on `storage`.
- Graphics are 2.x resolution (no `hr_version`); see the factorio-graphics skill.
- Every player-visible string goes in `locale/<lang>/*.cfg`.

## Working order with the bridge

1. Find before editing: `factorio_find` (always pass `path`), `workspace_source`.
2. Edit with `factorio_edit`; one focused change at a time.
3. Test: `factorio_lua_tests` on the kit (send only `path` to the editable mod folder; name existing tests to select them). Add a regression case with `factorio_regression` for each fix.
4. Check: `factorio_mod_check` (syntax, CRC, 2.1 target), then `factorio_mod_build` for a DEV ZIP.
5. Record progress with `factorio_checkpoint` (objectives, what is still open).

Do not repeat a check that already passed this turn; the Guard skips duplicates. If a tool fails twice the same way, stop and report the blocker with the exact error.

## Honesty

Host Lua tests are **not** native acceptance. Native gameplay (a real Factorio run) is reported as "Not run" unless the user says they tested it in game. Never mark a native check passed yourself.
