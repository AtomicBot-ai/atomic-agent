---
name: factorio-graphics
description: Use when making or fixing Factorio sprites, icons or animations — render them with the bridge's factorio_render tool and write the matching 2.1 prototype graphics definitions.
---

# Factorio 2.1 graphics

**Graphics switch first (Forgeworks rules §9).** Bridge graphics are refused unless the owner has set `graphics` in `~/.config/forgeworks-bridge/policy.json`. If a call returns `GRAPHICS_DISABLED`, stop: do not retry, reroute through another tool or ask to edit the file; use a non-bridge route (ImageGen, a standalone Blender kit on the owner PC). In `development` mode the bridge is for testing the bridge itself, only in the chat the owner designated: renders go under `Factorio-Mods/Tests/`, every result is labelled test output, and none of it is production art. Only `production` allows renders into a mod.

## Sizes and scale

- Factorio 2.x ships one resolution (the old "HR"): **64 px per tile at `scale = 0.5`**. Never add `hr_version`.
- Icons: `icon_size = 64` (the default). A mipmapped icon is one row: 64, 32, 16, 8 px side by side (120×64 for four levels). Check the 2.1 docs with `forgeworks_reference` before setting mipmap properties; do not guess.
- Keep every image file at most 8192 px on a side; split long animations with `lines_per_file` / `filenames`.
- Shadows and tints are separate layers: `draw_as_shadow = true`, `apply_runtime_tint = true` on a tint mask.

## How Factorio-style renders are made

Follow `references/render-pipeline.md` (from Malcolm Riley's unused-renders wiki; credit him when a sprite starts from one of his CC-BY-4.0 .blend files):

- Blender, **orthographic** camera aimed by a Damped Track constraint at an Empty; **Cycles ~256 samples**; **Film → Transparent**; render **1024 px** and scale down afterwards.
- The look comes from a **Nauvis-like HDRI**, **edge detection** for edge highlights and **ambient occlusion** for concave details; bevelled edges.
- One scene per item; variants and animation frames are timeline frames, rendered from the command line (`blender -b file.blend -S scene -o //out-###.png -s 0 -e 3 -a`).
- Post-process with `scripts/factorio-post.sh`: `icon` (trim, fit at 80 %, centre, 64/32/16/8 mipmap strip), `sheet` (frames to a sheet), `slim` (8-bit RGBA and `optipng -strip all`), `gray` (glow/mask/tint layers). Never ship 16-bit PNGs or Blender's metadata.

## Rendering with `factorio_render`

Call the bridge (shape below). It writes PNGs into the mod's `graphics/` folder and returns the sheet facts; build the prototype from those facts, never from guesses.

Input:
```json
{ "path": "<mod folder>", "kind": "icon | sprite | sheet | animation | directional | variants",
  "source": "<.blend | .gltf | .png inside the workspace>", "scene": "<Blender scene name>",
  "out": "graphics/entity/<name>/<name>",
  "size": 64, "mipmaps": 4, "tiles": [3, 3], "directions": 1, "frames": "0..31", "line_length": 8,
  "shadow": true, "tint_mask": false, "glow": false,
  "camera": { "type": "orthographic", "elevation_deg": 30, "ortho_scale": null },
  "engine": "cycles", "samples": 256, "render_size": 1024, "hdri": "<.hdr/.exr in the workspace or null>",
  "post": { "trim": true, "fill": 0.8, "filter": "triangle", "depth": 8, "optimize": true,
            "grayscale_layers": ["shadow", "tint", "glow"] } }
```

`frames` takes Blender's forms (`"0..31"`, `"3,5,7"`); `variants` renders one frame per belt variant. The bridge must not write outside `path`, must strip PNG metadata, and must keep every file at most 8192 px a side (split with `lines_per_file` / `filenames`).

Output:
```json
{ "ok": true, "native": "NOT RUN",
  "files": [{ "path": "graphics/entity/x/x.png", "width": 1024, "height": 1024, "bit_depth": 8, "bytes": 412000,
              "frames": 64, "line_length": 8, "direction_count": 1, "scale": 0.5, "shift": [0, -0.25], "mipmaps": 0,
              "layer": "main | shadow | tint | glow" }],
  "commands": ["blender -b ... (what ran, for the record)"],
  "lua": "-- ready-to-paste picture/animation table" }
```

After rendering, show the files (the user's app previews PNGs: frames, playback, tile grid). Say the result is unverified in game until the user checks it natively.
