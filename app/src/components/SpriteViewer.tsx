import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import type { ImageData as Img } from "../api";
import { graphicsIssues, guessGrid, mipLevels } from "../graphics";
import { formatBytes } from "../projects";

type Mode = "image" | "mips" | "frames" | "grid";
const tab = (on: boolean) => `rounded-md px-2.5 py-1 text-xs ${on ? "bg-raised text-text" : "text-dim hover:text-muted"}`;
const num = "w-14 rounded-md border border-line bg-ink px-1.5 py-0.5 text-center font-mono text-xs outline-none focus:border-[#333]";
const checker = { backgroundImage: "linear-gradient(45deg,#1a1a1a 25%,transparent 25%),linear-gradient(-45deg,#1a1a1a 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#1a1a1a 75%),linear-gradient(-45deg,transparent 75%,#1a1a1a 75%)",
  backgroundSize: "16px 16px", backgroundPosition: "0 0,0 8px,8px -8px,-8px 0", backgroundColor: "#111" };

/** One image: plain (zoomable), icon mipmaps, a sheet cut into frames with playback, or a frame on the tile grid. */
export function SpriteViewer({ img }: { img: Img }) {
  const rel = img.path;
  const mips = mipLevels(img.width, img.height);
  const guess = useMemo(() => guessGrid(img.width, img.height), [img.width, img.height]);
  const [mode, setMode] = useState<Mode>(mips > 1 ? "mips" : guess.cols * guess.rows > 1 ? "frames" : "image");
  const [zoom, setZoom] = useState(1);
  const [cols, setCols] = useState(guess.cols);
  const [rows, setRows] = useState(guess.rows);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState(30);
  const [scale, setScale] = useState(0.5);
  const [shift, setShift] = useState<[number, number]>([0, 0]);
  const issues = graphicsIssues(rel, img.width, img.height, img.bytes, img.depth);
  const frames = Math.max(1, cols * rows);
  const fw = Math.floor(img.width / Math.max(1, cols)), fh = Math.floor(img.height / Math.max(1, rows));
  const source = useRef<HTMLImageElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { const i = new Image(); i.onload = () => { source.current = i; setLoaded(true); }; i.src = img.url; }, [img.url]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setFrame((f) => (f + 1) % frames), 1000 / Math.max(1, fps));
    return () => clearInterval(t);
  }, [playing, fps, frames]);
  useEffect(() => { if (frame >= frames) setFrame(0); }, [frames, frame]);

  // Frames and grid draw one frame on a canvas; the grid adds tiles (32 px per tile at scale 1).
  useEffect(() => {
    const c = canvas.current, i = source.current;
    if (!c || !i || !loaded || (mode !== "frames" && mode !== "grid")) return;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    const sx = (frame % cols) * fw, sy = Math.floor(frame / cols) * fh;
    if (mode === "frames") {
      c.width = fw * zoom; c.height = fh * zoom;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(i, sx, sy, fw, fh, 0, 0, fw * zoom, fh * zoom);
      return;
    }
    const tile = 32 * zoom;                    // one tile on screen
    const px = (scale * zoom);                  // one sprite pixel on screen
    const w = Math.max(fw * px, tile * 4) + tile * 2, h = Math.max(fh * px, tile * 4) + tile * 2;
    c.width = Math.ceil(w); c.height = Math.ceil(h);
    ctx.clearRect(0, 0, c.width, c.height);
    const cx = c.width / 2, cy = c.height / 2;
    ctx.strokeStyle = "rgba(255,255,255,0.12)"; ctx.lineWidth = 1;
    for (let x = cx % tile; x < c.width; x += tile) { ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, c.height); ctx.stroke(); }
    for (let y = cy % tile; y < c.height; y += tile) { ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(c.width, Math.round(y) + 0.5); ctx.stroke(); }
    const dx = cx - (fw * px) / 2 + shift[0] * tile, dy = cy - (fh * px) / 2 + shift[1] * tile;
    ctx.drawImage(i, sx, sy, fw, fh, dx, dy, fw * px, fh * px);
    ctx.strokeStyle = "#22c55e"; ctx.beginPath(); ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy); ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5); ctx.stroke();
  }, [mode, frame, cols, fw, fh, zoom, scale, shift, loaded]);

  const strip = useMemo(() => {
    const out: Array<{ x: number; size: number }> = [];
    for (let n = 0, x = 0, s = img.height; n < mips; n++, x += s, s /= 2) out.push({ x, size: s });
    return out;
  }, [mips, img.height]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button className={tab(mode === "image")} onClick={() => setMode("image")}>Image</button>
        {mips > 1 && <button className={tab(mode === "mips")} onClick={() => setMode("mips")}>Mipmaps ({mips})</button>}
        <button className={tab(mode === "frames")} onClick={() => setMode("frames")}>Frames</button>
        <button className={tab(mode === "grid")} onClick={() => setMode("grid")}>Tile grid</button>
        <span className="ml-auto font-mono text-[11px] text-dim">{img.width}×{img.height}{img.depth ? ` · ${img.depth}-bit` : ""} · {formatBytes(img.bytes)}</span>
        <select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="rounded-md border border-line bg-ink px-1 py-0.5 text-xs">
          {[0.25, 0.5, 1, 2, 4, 8].map((z) => <option key={z} value={z}>{z * 100}%</option>)}
        </select>
      </div>
      {(mode === "frames" || mode === "grid") && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <label className="flex items-center gap-1">Columns <input className={num} type="number" min={1} max={256} value={cols} onChange={(e) => setCols(Math.max(1, Number(e.target.value) || 1))} /></label>
          <label className="flex items-center gap-1">Rows <input className={num} type="number" min={1} max={256} value={rows} onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))} /></label>
          <span className="font-mono text-[11px] text-dim">{fw}×{fh} · {frames} {frames === 1 ? "frame" : "frames"}</span>
          {frames > 1 && <>
            <button className="rounded-md border border-line px-2 py-0.5" onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
            <input type="range" min={0} max={frames - 1} value={frame} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} aria-label="Frame" className="w-32 accent-[#22c55e]" />
            <span className="font-mono text-[11px]">{frame + 1}/{frames}</span>
            <label className="flex items-center gap-1">fps <input className={num} type="number" min={1} max={120} value={fps} onChange={(e) => setFps(Math.max(1, Number(e.target.value) || 30))} /></label>
          </>}
          {mode === "grid" && <>
            <label className="flex items-center gap-1">scale <input className={num} type="number" step={0.125} min={0.125} max={4} value={scale} onChange={(e) => setScale(Number(e.target.value) || 0.5)} /></label>
            <label className="flex items-center gap-1">shift <input className={num} type="number" step={0.03125} value={shift[0]} onChange={(e) => setShift([Number(e.target.value) || 0, shift[1]])} />
              <input className={num} type="number" step={0.03125} value={shift[1]} onChange={(e) => setShift([shift[0], Number(e.target.value) || 0])} /></label>
            <span className="text-[11px] text-dim">tiles; green cross = entity position</span>
          </>}
        </div>
      )}
      <div className="max-h-[60vh] overflow-auto rounded-lg border border-line p-2" style={checker}>
        {mode === "image" && <img src={img.url} alt={rel} style={{ width: img.width * zoom, imageRendering: "pixelated", maxWidth: "none" }} />}
        {mode === "mips" && (
          <div className="flex items-end gap-4">
            {strip.map((m) => (
              <div key={m.x} className="flex flex-col items-center gap-1">
                <div style={{ width: m.size * zoom, height: m.size * zoom, backgroundImage: `url(${img.url})`, backgroundPosition: `-${m.x * zoom}px 0`,
                  backgroundSize: `${img.width * zoom}px ${img.height * zoom}px`, imageRendering: "pixelated" }} />
                <span className="font-mono text-[10px] text-dim">{m.size}px</span>
              </div>
            ))}
          </div>
        )}
        {(mode === "frames" || mode === "grid") && <canvas ref={canvas} style={{ imageRendering: "pixelated" }} />}
      </div>
      {issues.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs">
          {issues.map((i) => <li key={i.text} className={i.level === "warn" ? "text-warn" : "text-muted"}>• {i.text}</li>)}
        </ul>
      )}
      <div className="flex items-center gap-2 text-[11px] text-dim">
        <span className="min-w-0 flex-1 truncate font-mono" title={rel}>{rel}</span>
        {(mode === "frames" || mode === "grid") && frames > 1 && <CopyLua cols={cols} frames={frames} fw={fw} fh={fh} scale={scale} shift={shift} rel={rel} />}
      </div>
    </div>
  );
}

function CopyLua({ cols, frames, fw, fh, scale, shift, rel }: { cols: number; frames: number; fw: number; fh: number; scale: number; shift: [number, number]; rel: string }) {
  const [done, setDone] = useState(false);
  const file = rel.includes("/graphics/") ? `__MOD__/graphics/${rel.split("/graphics/").pop()}` : rel;
  const lua = `{\n  filename = "${file}",\n  width = ${fw},\n  height = ${fh},\n  frame_count = ${frames},\n  line_length = ${cols},\n  scale = ${scale},\n  shift = {${shift[0]}, ${shift[1]}},\n}`;
  return <button className="rounded-md border border-line px-2 py-0.5 text-muted hover:text-text" title={lua}
    onClick={() => { void navigator.clipboard?.writeText(lua); setDone(true); setTimeout(() => setDone(false), 1200); }}>{done ? "Copied" : "Copy animation table"}</button>;
}

/** Loads an image for a chat or project and opens it in a large viewer. */
export function ImageDialog({ path, sessionId, projectId, onClose }: { path: string; sessionId: string | null; projectId: string | null; onClose: () => void }) {
  const [img, setImg] = useState<Img | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.imageLoad(path, sessionId, projectId).then(setImg).catch((e) => setError(String(e))); }, [path, sessionId, projectId]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return (
    <div role="dialog" aria-label="Image" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="max-h-full w-[min(1100px,100%)] overflow-auto rounded-2xl border border-line bg-panel p-4 shadow-2xl">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{path.split("/").pop()}</h2>
          <button className="rounded-lg px-2 py-1 text-sm text-muted hover:bg-raised hover:text-text" onClick={onClose}>Close</button>
        </div>
        {error ? <p className="text-sm text-danger">{error}</p> : img ? <SpriteViewer img={img} /> : <p className="text-sm text-dim">Loading…</p>}
      </div>
    </div>
  );
}

/** A small thumbnail that opens the viewer. */
export function ImageThumb({ path, sessionId, projectId, onOpen }: { path: string; sessionId: string | null; projectId: string | null; onOpen: () => void }) {
  const [img, setImg] = useState<Img | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.imageLoad(path, sessionId, projectId).then(setImg).catch((e) => setError(String(e))); }, [path, sessionId, projectId]);
  return (
    <button onClick={onOpen} disabled={!!error} title={error ?? path}
      className="flex w-36 flex-col overflow-hidden rounded-lg border border-line bg-panel text-left hover:border-accent disabled:opacity-60">
      <div className="flex h-24 items-center justify-center" style={checker}>
        {img ? <img src={img.url} alt="" className="max-h-24 max-w-full" style={{ imageRendering: img.width <= 128 ? "pixelated" : "auto" }} /> : <span className="text-[10px] text-dim">{error ? "not available" : "…"}</span>}
      </div>
      <div className="truncate px-2 py-1 font-mono text-[10px] text-muted">{path.split("/").pop()}{img ? ` · ${img.width}×${img.height}` : ""}</div>
    </button>
  );
}
