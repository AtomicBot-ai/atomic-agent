---
name: factorio-release
description: Use when preparing a STABLE or portal release of a Factorio mod — strip dev payload, verify names and versions, write the changelog entry, and build the final ZIP.
---

# STABLE release checklist

Run `factorio_release_review` first if the bridge offers it, then make sure every item holds:

1. **One mod folder** in the ZIP; the file is `name_version.zip` matching `info.json`.
2. **`factorio_version` is "2.1"** and dependencies are correct.
3. **No dev payload**: no `tests/`, `spec/`, `test_*.lua`, `*_test.lua`, editor folders (`.vscode`, `.idea`, `.git`), backups (`*.bak`, `*.orig`, `*~`).
4. **No Lua requires a test module** (`require("tests.x")`, `require("scripts.test_x")`) — remove the require before stripping, or the mod will not load.
5. **`changelog.txt`** has a block for the version: a line of 99 dashes, `Version: x.y.z`, `Date: YYYY-MM-DD`, then categories (`  Features:`, `  Bugfixes:`, `  Changes:` …) with `    - ` items. Player-facing lines only.
6. **thumbnail.png** (144×144) and a **locale** folder exist.
7. `factorio_mod_check` passes on the release build.

Report what was stripped and the final ZIP's SHA-256. Native acceptance stays as the user reported it; a release never turns "Not run" into "Pass".
