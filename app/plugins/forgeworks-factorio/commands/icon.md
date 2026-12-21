---
description: Make a Factorio item or technology icon (64 px with mipmaps) from a render or image
argument-hint: "<render.png or .blend scene> <graphics/icons/name.png>"
---
Make a 2.x icon from $ARGUMENTS (factorio-graphics skill). If the source is a .blend, render it with `factorio_render` (kind "icon", orthographic, Cycles ~256 samples, transparent film, 1024 px). Then trim, fit at 80 %, centre on 64×64 and build the 64/32/16/8 mipmap strip (120×64) with `scripts/factorio-post.sh icon`, 8-bit and stripped of metadata. Set `icon_size = 64` and check the mipmap properties with `forgeworks_reference` before writing the prototype. Show me the PNG.
