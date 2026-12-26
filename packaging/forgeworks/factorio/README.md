# Factorio builder for Forgeworks Local Bridge

Close Forgeworks and finish any active jobs. Run bash enable.sh as the local
service owner. It tests the installed 0.10.0 modules with a temporary mod,
then uses a systemd user bind mount for forgeworks-grok-mcp.service only.
The tunnel, original bridge files, game and saves stay unchanged. Requires
user mount namespaces and an existing local MCP endpoint on port 8001.
If discovery fails it attempts to restore the previous service. Run
bash enable.sh rollback to remove the override before a bridge upgrade.
Private staging files remain under ~/.local/share/forgeworks-factorio.*.

In a Factorio project chat, ask the agent to edit the working folder
and use factorio_mod_build with path Factorio-Mods/MyMod. Supply the
directory containing info.json relative to the bridge workspace. For checks
without saving use factorio_mod_check. The desktop project must contain
the output directory Factorio-Mods/Builds to save a returned attachment.
Start with an extracted mod. Use existing workspace tools for source edits.

Each build stores a fresh name_version.zip and returns the absolute path,
hash and check counts. Static checks cover required metadata, ZIP identity,
CRC, literal local icon and filename PNG paths and optional system luac -p.
A system parser may differ from Factorio. No native tests or publishing occur.
Only extensions listed in ASSETS and extensionless LICENSE, COPYING and
README are included. Hidden files, nested archives, Python and editor sources
are excluded. Review the ZIP before distribution. Limits are 10,000 entries,
1 GiB source data, 8 MiB per Lua script and 500 MiB per ZIP.

## Upgrading an existing builder

Run bash enable.sh once with the desktop closed and local jobs finished.
It recognises the previous managed override and attempts to restore it if
restart or discovery fails. The rollback command removes the builder override
and returns to the original local bridge. The separate tunnel is unaffected.

Use factorio_mod_check first. Both operations take the same argument object,
for example {"path":"Factorio-Mods/Tests/MyProject/modsrc/MyMod_1.0.0"}.
The selected folder must directly contain info.json. For model compatibility
the bridge accepts a single folder alias such as mod_dir, modPath or source_dir,
including an absolute path below the configured workspace. A rejected request
reports key names and the canonical example. Never retry a timed-out build
without checking the output directory first.

## MCP-first development turns

The desktop recognises a saved project with Factorio in its name, rooted at
/mnt/other/ChatGPT-Workspace or its Factorio-Mods tree. The local bridge tool
catalog must be available at http://127.0.0.1:8001/mcp. Keep the Builds folder
under the desktop project for automatic attachments. The following optional
lines in Edit project → Instructions persist per project. Choose one.

- Forgeworks bridge: auto
- Forgeworks bridge: manual
- Forgeworks bridge: smoke-base
- Forgeworks bridge: smoke-space-age
- Forgeworks bridge: off

Auto is the Factorio default. For eligible single calls during a saved local
development continuation, basic listings, reads, new text files, exact edits
and simple archive requests use matching registered tools. Existing permission
gates still apply. Native file operations and shell commands without supported
translations remain subject to normal agent permissions. Manual leaves build
timing to the agent. Off disables automatic routing.

An eligible reply after factorio_edit requests a build of the changed mod.
A successful receipt supplies the ZIP for the next reply. A stopped turn,
denied build, missing mod root or unresolved task may still yield no package.
The two smoke options request the existing isolated Factorio smoke tool for
a single built ZIP, with its exact digest. Choose these only for authorised
standalone mods. For a dependency set, use factorio_dependencies to compare
installed ZIP versions, stage exact dependency copies and call factorio_smoke
explicitly with all required hashes. Prototype registration and runtime
behaviour require native testing. Static checks alone cannot establish either.

factorio_find sorts numbered recovery folders first. Check the active handoff
before modifying a candidate. factorio_extract_mod accepts a canonical ZIP and
its workspace SHA-256 and creates a fresh Imported folder. For multi-mod kits
use workspace_stage_kit where compatible. Never execute archive scripts.
Existing Blender and private FLUX qualification and approval rules still apply.

## Editing an existing file

Call workspace_read with the workspace-relative path and encoding utf8. Pass
the fresh digest from that read and a unique literal to factorio_edit.

```json
{
  "path": "Factorio-Mods/MyMod/data.lua",
  "expected_sha256": "<64 lowercase hex digits from the current read>",
  "oldString": "local count = 1",
  "newString": "local count = 2"
}
```

The four alternative pairs old_string/new_string, old/new, find/replace and
old_text/new_text are accepted. Use only one pair. A successful edit changes
the file digest. Read again before another edit. If a request times out,
inspect the file before retrying. A permission denial is final for that action.
Do not switch to another writer. Confirm the edit in the built ZIP and report
native checks separately.

## Isolated host Lua tests

On CachyOS and Arch, run `sudo pacman -S --needed lua54 bubblewrap`
before `bash enable.sh`. The unversioned lua package may use another ABI.

Requires bubblewrap and a system Lua 5.4 shared library. Installation checks
both success and failure in isolation before restarting the existing service.
Use factorio_lua_tests after editing and before packaging. Example arguments
(replace the three directories with the current extracted working copies)

    {"path":"Factorio-Mods/work/modsrc/example_1.0.0","tests":"Factorio-Mods/work/tests","core":"Factorio-Mods/work/modsrc/forgeworks-core_0.7.0"}

Only Lua and info.json files are staged. Each top-level Lua test runs in
a new Bubblewrap namespace with read-only system /usr and staged files,
no host network, no inherited library path and a five-second timeout.
The suite stops at first failure or 45 seconds. Inspect ok, passed, total,
snapshot_sha256 and failed/diagnostic before reporting. Diagnostics are
untrusted output. Never retry sandbox failures through the shell.

Ordinary tests receive the mod path. test_recovered_core.lua receives Core
and test_recovery33_core_deferred.lua receives Core then mod. Omit core
if neither is present. Python receipt checks, overlay compilation, native
acceptance and release qualification are separate. This does not run
run_recovery.py. A new test snapshot does not certify an existing ZIP.

## Candidate testing for all mods and Core

For any project under Factorio-Mods/Tests/<kit>/modsrc/<name_version>,
factorio_mod_build automatically runs the kit's top-level tests/*.lua
before saving the development ZIP. It uses the exact candidate archive
and requires 1–128 sibling test cases. Keep each kit scoped to one suite.
Standalone mods can omit the record. Core never pairs with itself.
Outside this layout, builds retain static checks only.
If a mod requires Core or a pairing is recorded, the bridge checks the
declared constraints and verifies mods/forgeworks-core_<version>.zip against both Core digests
in SOURCE-RECORD.json. Keep the original recovery record and Core intact.
The recorded candidate is the pre-edit baseline. The new candidate digest
is in host_lua.candidate_sha256. Missing or inconsistent fixtures, sandbox
errors and failing tests prevent delivery. Inspect host_lua.failed and
host_lua.diagnostic and fix the cause. factorio_mod_check stays static.

For an authorized isolated native smoke test, pass the returned smoke_mods
array to factorio_smoke as mods, including any additional required verified
dependencies. The bridge never starts the game during packaging. The pair
alone does not establish that all integrations are installed or accepted.

### Direct recovery checks

For factorio_lua_tests on any editable test kit, send only

    {"path":"Factorio-Mods/Tests/Example/modsrc/example_1.0.0"}

Use the actual active kit and version. The tool discovers tests and the
recorded Core archive. To select individual cases add a tests array such
as ["test_recovery44_cs2_pending_veto.lua"]. Production scripts go to
factorio_mod_check for syntax checking. A subset never replaces the full
build suite. Core hints naming the kit's modsrc, matching Core folder or
mods directory resolve to the recorded ZIP. Foreign locations are refused.

### Shared Lua fixture discovery

For any mod, provide path to the mod and tests to its suite directory.
The runner looks for quoted paths in the selected test scripts and follows
nested references in Lua fixtures. Paths starting with native/, fixtures/
or testdata/ resolve beside the suite directory. Paths starting with
tests/fixtures/ or tests/testdata/ resolve inside the supplied suite.
For a computed path, declare the exact file on its own line in the test.

    -- forgeworks-fixture: fixtures/example/expected.json

Supported text formats are Lua, JSON, CSV, CFG and TXT. Use UTF-8 and
forward slashes. Discovery handles simple single and double quoted paths.
It does not evaluate expressions or resolve arbitrary module names.
Missing required files stop the run. Each fixture is limited to 1 MiB,
with at most 128 references to distinct files in the 64 MiB snapshot.
The fixtures field records SHA-256 digests. No extra host directory is
mounted. Staging adds nothing to a mod ZIP. Files already in the mod
source tree remain subject to the normal builder rules.

### Native scenario discovery

factorio_mod_check and factorio_mod_build report scenario identifiers
under aio. For an existing workspace ZIP, call factorio_aio_inspect
with path and optionally sha256. The returned mods array covers only
that ZIP. Include the other required verified dependencies when testing.
An identifier means a scenario control.lua exists. It does not prove
that the script emits test assertions. Use only documented case IDs,
minimum ticks and player counts with an authorized scenario or test save.
An ordinary map smoke cannot qualify gameplay. Inspection launches no game.

factorio_edit flags documentation and simple comment-only Lua edits
as advisory feedback. This heuristic does not prove functional progress.

The bridge rejects a narrow class of Lua edits before writing. If a new guard only tests nearby local values and all paths return the same boolean or nil as before, implement a measurable change with regression coverage instead. This check does not establish functional correctness. Other edits still require review and testing.

Include a new local function and its consumer in one factorio_edit operation. A function name appearing only at declaration is rejected. Existing unused helpers produce lua_warnings during checks and builds without blocking unrelated changes. The lexical check skips long brackets, complex escapes and files over 512 Ki characters. References alone do not establish execution.

Edit responses report unreferenced local functions and table declarations before packaging. Table warnings are advisory. An unscanned baseline cannot establish that a helper was newly introduced.

Simple local assignments with repeated writes and no apparent read generate advisory warnings. This lexical scan cannot resolve scopes or prove reachability. The behavior_evidence field describes the limits of automated validation. Cite a changed assertion separately.

Use factorio_edit with path, expected_sha256 and an edits array of 1 to 12 objects with oldString and newString. Every oldString must match once in the same original file. Non-overlapping replacements are applied together under one workspace revision check and backup. Validation errors leave the file untouched. This single-file operation does not provide cross-file transactions.

## Native AIO input checks

Call factorio_aio_inspect with path pointing to the candidate ZIP and optional plan pointing to an existing reviewed JSON request under Factorio-Mods/Tests (up to 24 KiB). Supply the complete factorio_aio arguments directly in the JSON. Include mods with exact paths and SHA-256 values, including the candidate and any separate test mod. Provide 1–32 cases with id, min_tick and min_players, plus either scenario (MOD/SCENARIO in any staged mod) or save (disposable Tests ZIP with path and sha256). Only use assertions actually implemented by the harness. Never translate acceptance ledger labels into passing markers.

INPUTS VALIDATED means structural checks passed. Review the returned request before separately authorizing execution. Inspection cannot verify emitted FWL_CASE markers, native loading, compatibility or gameplay. Re-pin changed inputs after review. Keep custom GUI and reload campaigns separate when they use a different evidence format.

## Campaign tools

- factorio_campaign searches an owned project folder up to five levels, 48 listing pages and 100 findings. It identifies likely saves by filename, scenarios, host tests and possible acceptance files. Small definitions near the start of the scan are checked for declared case IDs. Narrow the folder when partial is true. Discovery does not establish executable tests.
- factorio_checkpoint saves up to 12 objectives outside production sources under Factorio-Mods/Tests. Supply the previous checkpoint digest to replace or clear it. Only use a project folder, never an individual source file.
- factorio_native_prepare takes mods and mode, including the exact candidate and any explicitly pinned optional mods. It resolves required dependencies against the installed ZIP inventory, tries alternate versions within a bounded search, and copies missing dependencies to a fresh Tests directory. It does not download or install anything. Actual engine versions, expansion versions and load compatibility remain native checks. Optional integrations require explicit pins. Native smoke and AIO return bounded failure log tails and retain job reports.
- factorio_regression generates Lua tests for pure module exports. Supply a mod folder path, module relative to that folder without .lua, exported function name, and cases containing args and expected. Supported values are short strings, safe integers and booleans. Use a real specification. Each test is saved outside the mod and run through the existing isolated host worker. This cannot exercise game APIs or infer acceptance criteria.

### Project records and evidence

Call factorio_campaign with the project folder on continuation. Read its checkpoint, optional FORGEWORKS-PROJECT-STATE.md excerpt and RC1-ACCEPTANCE.json summary. Counts distinguish required cases from outstanding tasks. Save unfinished work via factorio_checkpoint. A successful build writes a separate DEV handoff beside the ZIP. Check handoff_error before reporting it. No project specification is overwritten.

Optional private references are staged from references/ alongside stage.py. Supply all four Markdown files listed by mod_records.FILES or omit the directory. Connected MCP clients can retrieve these documents with forgeworks_reference. Remove secrets and server access details before staging. Use next_offset with the same section and SHA-256 to read subsequent pages.

For factorio_release_review pass path (ledger directory), candidate (ZIP path and sha256), and optionally jobs (up to eight isolated AIO directories). Matching local receipts are supporting evidence only. The bridge replays saved log assertions up to 8 MiB each against reported thresholds. It cannot authenticate local reports, infer acceptance criteria, or verify a scenario's relevance. Review actual requirements, runtime hooks, licenses, stripped package and native results separately. Neither screening nor DEV handoffs promote a release.
