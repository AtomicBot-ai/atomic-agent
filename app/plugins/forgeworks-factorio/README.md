# Forgeworks Factorio plugin

Skills, slash commands and the Local Bridge MCP server for Factorio 2.1 mod work.

- Skills: `factorio-2-1-modding`, `forgeworks-continuation`, `factorio-release`, `factorio-graphics`.
- Commands: `/cont`, `/review`, `/release`, `/sprite`, `/changelog`, `/fix-test` (as `/forgeworks-factorio:<name>` when the short name is taken).
- MCP: `local-bridge` at `http://127.0.0.1:8001/mcp` (streamable HTTP, no auth).

## Forgeworks AI Next

Settings → Plugins → Install Forgeworks Factorio. If you already have the bridge as your own MCP server, the app turns this plugin's copy off and keeps yours, because the agent asks before every call of a plugin's server while your own server can be set to "Allow all tools".

## ChatGPT (Upload plugin archive)

ChatGPT cannot reach 127.0.0.1. Build the archive with your tunnel's URL:

    scripts/build-plugin.sh https://<your-tunnel>/mcp

then Plugins → Add → Upload plugin archive → `forgeworks-factorio-<version>.zip`.

## factorio_render

`skills/factorio-graphics/SKILL.md` defines the tool's input and output. The bridge provides the tool; the app previews what it writes.
