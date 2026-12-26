# Factorio-style render pipeline

Condensed from Malcolm Riley's **unused-renders** tutorial wiki
(https://github.com/malcolmriley/unused-renders/wiki). The tutorial text is CC-0; its images and
.blend files are **CC-BY-4.0**: credit "Malcolm Riley, unused-renders" (with a link) in the mod's
description or credits whenever a sprite starts from one of his .blend files.

## Scene (Blender 4.1+)

- **Camera: Orthographic** (Factorio has no perspective shrink). Aim it with a **Damped Track**
  constraint (track axis `-Z`) on an **Empty** at the subject, so moving the camera keeps it centred.
  Frame with `Orthographic Scale` (smaller = closer).
- **Engine: Cycles** at about **256 max samples** (enough even for finals; less is fine for small
  sprites). EEVEE is acceptable if it looks right.
- **Film → Transparent** on, so the background is alpha.
- **Resolution: render large (1024×1024)** and scale down afterwards; edits look better before resizing.
- **Lighting:** a Nauvis-like HDRI (2K is plenty; e.g. dry grass, rock formations, rocky hills from
  HDRI Haven) or a Sky Texture; `Color Management → Exposure/Look` for contrast.
- **The Factorio look:** the HDRI, **edge detection** in the shaders for highlights on edges, and
  **ambient occlusion** for concave details. Bevel modifiers (with Harden Normals) so edges catch light.
- One **Scene per item** (or a Collection Instance per scene) so a file can render one thing by name;
  belt **variants** and animation frames are keyframes on the timeline.

## Command-line rendering

```sh
blender -b items.blend -S brass-gear -o //renders/brass-gear.png -f 1
blender -b items.blend -S sand-variants -o //renders/sand-###.png -s 0 -e 3 -a   # frames 0..3
blender -b items.blend -S brass-gear -o //renders/x-###.png --render-frame 0..3 -- --cycles-device OPTIX+CPU
```

`//` is relative to the .blend; `###` becomes the zero-padded frame number. `--python script.py`
runs Blender's Python API for anything more complex.

## Post-processing

Item / technology icon (trim, fit, 80 % so it does not touch the edges, centre on a transparent
64×64 canvas; bilinear filtering like Factorio's own mipmaps):

```sh
magick render.png -trim -filter triangle -resize 64x64 -resize 80% \
  -gravity center -background none -extent 64x64 PNG32:icon.png
```

Mipmap strip (64, 32, 16, 8 side by side, top-aligned; 120×64): see `scripts/factorio-post.sh icon`.

Size and weight:

- **8-bit channels**: Factorio's own sprites are 8-bit; Blender may write 16-bit. `magick in.png PNG32:out.png`
  (a 1.4 MB 16-bit render became ~477 KB at 8-bit with no visible change).
- **Lossless**: `optipng -strip all file.png` (also removes Blender's metadata: camera, scene, .blend path).
- **Grayscale** for glow, mask and tint textures: `magick in.png -colorspace gray out.png`.
- **Palette reduction** (`-colors 256`) is lossy and case-by-case; check it at game size.
