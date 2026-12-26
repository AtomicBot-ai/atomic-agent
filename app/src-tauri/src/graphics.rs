//! Images for the sprite viewer: sizes from the file header, bytes as a data URL
//! (only from folders the chat or project owns), and a project's graphics list.

use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_IMAGE: u64 = 24 * 1024 * 1024;
const MAX_LISTED: usize = 4000;

/// A PNG's bits per channel (IHDR), or 0 when it is not a PNG.
pub fn png_depth(path: &Path) -> u8 {
    let mut head = [0u8; 26];
    let Ok(mut f) = fs::File::open(path) else { return 0 };
    if f.read_exact(&mut head).is_err() || head[..8] != [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] || &head[12..16] != b"IHDR" { return 0; }
    head[24]
}

/// Width and height from a PNG's IHDR, or a JPEG's first SOF marker.
pub fn image_size(path: &Path) -> Option<(u32, u32)> {
    let mut f = fs::File::open(path).ok()?;
    let mut head = [0u8; 32];
    let n = f.read(&mut head).ok()?;
    if n >= 24 && head[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a] && &head[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([head[16], head[17], head[18], head[19]]);
        let h = u32::from_be_bytes([head[20], head[21], head[22], head[23]]);
        return Some((w, h));
    }
    if n >= 4 && head[0] == 0xFF && head[1] == 0xD8 {
        let mut all = Vec::new();
        fs::File::open(path).ok()?.take(512 * 1024).read_to_end(&mut all).ok()?;
        let mut i = 2;
        while i + 9 < all.len() {
            if all[i] != 0xFF { i += 1; continue; }
            let m = all[i + 1];
            let len = u16::from_be_bytes([all[i + 2], all[i + 3]]) as usize;
            if (0xC0..=0xCF).contains(&m) && m != 0xC4 && m != 0xC8 && m != 0xCC {
                let h = u16::from_be_bytes([all[i + 5], all[i + 6]]) as u32;
                let w = u16::from_be_bytes([all[i + 7], all[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

fn mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_string_lossy().to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Image { pub path: String, pub url: String, pub width: u32, pub height: u32, pub bytes: u64, pub depth: u8 }

/// The image at `path` (absolute, or relative to the first root) as a data URL, when it is
/// a regular image file inside one of `roots`, reached without links, up to 24 MiB.
pub fn load(path: &str, roots: &[PathBuf]) -> Result<Image, String> {
    let first = roots.first().ok_or("This chat has no folder.")?;
    let p = Path::new(path);
    let full = if p.is_absolute() { p.to_path_buf() } else { first.join(p) };
    let real = fs::canonicalize(&full).map_err(|_| "The image is not there.".to_string())?;
    let inside = roots.iter().filter_map(|r| fs::canonicalize(r).ok()).any(|r| real.starts_with(&r));
    if !inside { return Err("That image is outside this chat's folders.".into()); }
    let kind = mime(&real).ok_or("Not an image file.")?;
    let meta = fs::symlink_metadata(&real).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_IMAGE { return Err("Images up to 24 MiB only.".into()); }
    let bytes = fs::read(&real).map_err(|e| e.to_string())?;
    let (width, height) = image_size(&real).unwrap_or((0, 0));
    Ok(Image { path: real.to_string_lossy().into_owned(), url: format!("data:{kind};base64,{}", base64(&bytes)), width, height, bytes: meta.len(), depth: png_depth(&real) })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listed { pub path: String, pub rel: String, pub width: u32, pub height: u32, pub bytes: u64, pub depth: u8 }

/// PNGs under any `graphics/` folder below `folder` (mods and kits), at most 4000.
pub fn list(folder: &Path) -> Vec<Listed> {
    let mut out = vec![];
    let Ok(root) = fs::canonicalize(folder) else { return out };
    let mut stack = vec![(root.clone(), false, 0usize)];
    let mut dirs = 0;
    while let Some((dir, in_graphics, depth)) = stack.pop() {
        dirs += 1;
        if dirs > 20_000 || out.len() >= MAX_LISTED { break; }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" || name == "Builds" { continue; }
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() && depth < 12 { stack.push((e.path(), in_graphics || name == "graphics", depth + 1)); }
            else if t.is_file() && in_graphics && name.to_ascii_lowercase().ends_with(".png") {
                let p = e.path();
                let (width, height) = image_size(&p).unwrap_or((0, 0));
                let bytes = e.metadata().map(|m| m.len()).unwrap_or(0);
                let rel = p.strip_prefix(&root).map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
                out.push(Listed { path: p.to_string_lossy().into_owned(), rel, width, height, bytes, depth: png_depth(&p) });
                if out.len() >= MAX_LISTED { break; }
            }
        }
    }
    out.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut v = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        v.extend_from_slice(b"IHDR");
        v.extend_from_slice(&w.to_be_bytes());
        v.extend_from_slice(&h.to_be_bytes());
        v.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        v
    }

    #[test]
    fn base64_matches() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn sizes_load_and_list() {
        let d = std::env::temp_dir().join(format!("fw-gfx-{}", std::process::id()));
        let g = d.join("mod_1.0.0/graphics/icons");
        fs::create_dir_all(&g).unwrap();
        fs::write(g.join("a.png"), png(120, 64)).unwrap();
        fs::write(d.join("mod_1.0.0/control.lua"), "x").unwrap();
        assert_eq!(image_size(&g.join("a.png")), Some((120, 64)));
        let img = load("mod_1.0.0/graphics/icons/a.png", &[d.clone()]).unwrap();
        assert!(img.url.starts_with("data:image/png;base64,"));
        assert_eq!((img.width, img.height, img.depth), (120, 64, 8));
        assert!(load("/etc/hostname", &[d.clone()]).is_err());
        assert!(load("mod_1.0.0/control.lua", &[d.clone()]).is_err());
        let l = list(&d);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].rel, "mod_1.0.0/graphics/icons/a.png");
    }
}
