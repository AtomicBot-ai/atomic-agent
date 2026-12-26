/** Factorio 2.x graphics facts the viewer and the Graphics panel use. Heuristics, not the game's loader. */

/** Mipmap levels of an icon strip: 64×64 → 1, 96×64 → 2, 112×64 → 3, 120×64 → 4 (0 when it is not one). */
export function mipLevels(w: number, h: number): number {
  if (h <= 0 || h & (h - 1)) return 0;
  let total = 0;
  for (let n = 1, size = h; n <= 8 && size >= 1; n++, size /= 2) {
    total += size;
    if (total === w) return n;
  }
  return 0;
}

export interface GfxIssue { level: "warn" | "info"; text: string }

/** What looks off for a 2.x mod image, judged from its path and size. */
export function graphicsIssues(rel: string, w: number, h: number, bytes: number, depth = 8): GfxIssue[] {
  const out: GfxIssue[] = [];
  const name = rel.split("/").pop() ?? rel;
  const lower = rel.toLowerCase();
  if (!w || !h) out.push({ level: "warn", text: "Not a readable PNG header." });
  if (w > 8192 || h > 8192) out.push({ level: "warn", text: `${w}×${h} is over 8192 px on a side; split it (lines_per_file / filenames).` });
  if (/^hr-/i.test(name)) out.push({ level: "warn", text: "hr- file: Factorio 2.x has no hr_version, so this is probably a leftover." });
  const isIcon = /(^|\/)icons?\//.test(lower) || /icon/.test(name.toLowerCase());
  if (isIcon && w && h) {
    const mips = mipLevels(w, h);
    if (w === h && h !== 64) out.push({ level: h < 64 ? "warn" : "info", text: `${w}×${h} icon; 2.x icons are 64 px (icon_size 64).` });
    else if (w !== h && !mips) out.push({ level: "warn", text: `${w}×${h} is neither a square icon nor a mipmap strip (64, 96, 112 or 120 wide for 64 high).` });
    else if (mips > 1 && h !== 64) out.push({ level: "info", text: `Mipmap strip with a ${h} px top level; 2.x icons are 64 px.` });
  }
  if (depth > 8) out.push({ level: "warn", text: `${depth}-bit channels; Factorio's sprites are 8-bit. Reduce it (factorio-post.sh slim, or magick in.png PNG32:out.png): about a third of the size, no visible change.` });
  if (bytes > 12 * 1024 * 1024) out.push({ level: "info", text: `${(bytes / 1048576).toFixed(1)} MiB: large files slow loading; check the compression.` });
  return out;
}

/** A first guess at a sheet's grid: the frame count and columns from common Factorio layouts. */
export function guessGrid(w: number, h: number): { cols: number; rows: number } {
  if (!w || !h) return { cols: 1, rows: 1 };
  if (mipLevels(w, h) > 1) return { cols: 1, rows: 1 };
  // Square frames along the shorter side are the usual case (8 per line is the bridge's default).
  for (const cols of [8, 16, 10, 12, 4, 6, 5, 32, 2]) {
    const fw = w / cols;
    if (Number.isInteger(fw) && fw >= 8) {
      const rows = h / fw;
      if (Number.isInteger(rows) && rows >= 1 && rows <= 64) return { cols, rows };
    }
  }
  return { cols: 1, rows: 1 };
}

/** Image paths written in an answer (`graphics/x.png`, absolute paths), at most 12, in order. */
export function imagePaths(text: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[\s`'"(\[])((?:\/|\.{0,2}\/)?(?:[\w.@+-]+\/)*[\w.@+-]+\.(?:png|jpe?g|webp|gif))(?=$|[\s`'")\],;:]|\.(?:\s|$))/gi;
  for (const m of text.matchAll(re)) {
    const p = m[1];
    if (/^https?:/i.test(p) || out.includes(p)) continue;
    out.push(p);
    if (out.length >= 12) break;
  }
  return out;
}

export const isImage = (p: string) => /\.(png|jpe?g|webp|gif)$/i.test(p);
