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
