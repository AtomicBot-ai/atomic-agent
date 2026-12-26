---
description: Render a sprite, icon or animation with factorio_render and write its prototype graphics
argument-hint: "<what to render> [source file]"
---
**Graphics switch first (Forgeworks rules §9).** Bridge graphics are refused unless the owner has set `graphics` in `~/.config/forgeworks-bridge/policy.json`. If a call returns `GRAPHICS_DISABLED`, stop: do not retry, reroute through another tool or ask to edit the file; use a non-bridge route (ImageGen, a standalone Blender kit on the owner PC). In `development` mode the bridge is for testing the bridge itself, only in the chat the owner designated: renders go under `Factorio-Mods/Tests/`, every result is labelled test output, and none of it is production art. Only `production` allows renders into a mod.

When allowed, render with the bridge's `factorio_render` (factorio-graphics skill): $ARGUMENTS. Use 2.1 resolution (64 px per tile, scale 0.5, no hr_version), keep files ≤ 8192 px a side, render shadow and tint layers if the entity needs them, then write the prototype's picture/animation table from the returned facts and show me the PNGs.
