---
name: factorio-graphics
description: Use when making or fixing Factorio sprites, icons or animations — render them with the bridge's factorio_render tool and write the matching 2.1 prototype graphics definitions.
---

# Factorio 2.1 graphics

## Sizes and scale

- Factorio 2.x ships one resolution (the old "HR"): **64 px per tile at `scale = 0.5`**. Never add `hr_version`.
- Icons: `icon_size = 64` (the default). A mipmapped icon is one row: 64, 32, 16, 8 px side by side (120×64 for four levels). Check the 2.1 docs with `forgeworks_reference` before setting mipmap properties; do not guess.
- Keep every image file at most 8192 px on a side; split long animations with `lines_per_file` / `filenames`.
- Shadows and tints are separate layers: `draw_as_shadow = true`, `apply_runtime_tint = true` on a tint mask.

## Rendering with `factorio_render`

Call the bridge (shape below). It writes PNGs into the mod's `graphics/` folder and returns the sheet facts; build the prototype from those facts, never from guesses.

Input:
```json
{ "path": "<mod folder>", "kind": "icon | sprite | sheet | animation | directional",
  "source": "<.blend | .gltf | .png inside the workspace>", "out": "graphics/entity/<name>/<name>",
  "size": 64, "tiles": [3, 3], "directions": 1, "frames": 1, "line_length": 8,
  "shadow": true, "tint_mask": false, "camera": "factorio-iso" }
```

Output:
```json
{ "ok": true, "native": "NOT RUN",
  "files": [{ "path": "graphics/entity/x/x.png", "width": 1024, "height": 1024,
              "frames": 64, "line_length": 8, "direction_count": 1, "scale": 0.5, "shift": [0, -0.25], "layer": "main | shadow | tint" }],
  "lua": "-- ready-to-paste picture/animation table" }
```

After rendering, show the files (the user's app previews PNGs: frames, playback, tile grid). Say the result is unverified in game until the user checks it natively.
