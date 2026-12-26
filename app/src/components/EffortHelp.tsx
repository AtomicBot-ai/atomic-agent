import { useEffect, useRef, useState } from "react";
import * as api from "../api";

type Thinking = "auto" | "on" | "off";

/**
 * The effort switch when the active model takes no level: why it stays on Auto,
 * the local thinking setting that decides it, and a re-check.
 */
export function EffortHelp({ onRecheck }: { onRecheck: () => Promise<number> }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<{ provider: string; model: string; thinking: Thinking } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setMsg(null);
    Promise.all([api.getConfig(), api.capabilities()]).then(([cfg, caps]) => {
      const c = cfg.config as Record<string, any>;
      const llm = (caps as Record<string, any>).llm ?? {};
      setInfo({
        provider: String(c.llm?.activeProvider ?? llm.provider ?? "local-llama"),
        model: String(llm.model ?? llm.chatModelId ?? c.llm?.activeModel ?? ""),
        thinking: (c.localModels?.thinking ?? "auto") as Thinking,
      });
    }).catch(() => setInfo({ provider: "", model: "", thinking: "auto" }));
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const recheck = async (after?: string) => {
    setBusy(true);
    const n = await onRecheck().catch(() => 0);
    setBusy(false);
    setMsg(n > 1 ? "Low / Medium / High are available now." : `${after ?? ""}Still Auto: the agent sees no thinking step it can budget for this model.`);
  };
  const setThinking = async (t: Thinking) => {
    if (!info) return;
    setBusy(true); setMsg(null);
    try {
      await api.patchConfig({ localModels: { thinking: t } });
      setInfo({ ...info, thinking: t });
      await api.restartAgent();
      setMsg("Restarting the agent…");
      await new Promise((r) => setTimeout(r, 6000));
      await recheck("Thinking is " + t + ". ");
    } catch (e) { setMsg(String(e)); setBusy(false); }
  };
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} aria-expanded={open}
        className="rounded-full border border-line px-2.5 py-1 text-[11px] whitespace-nowrap text-dim hover:border-accent hover:text-muted">
        Effort: Auto
      </button>
      {open && (
        <div className="absolute right-0 bottom-full z-30 mb-2 w-80 rounded-xl border border-line bg-panel p-3 text-xs shadow-xl">
          <p className="text-text">Why it's on Auto</p>
          <p className="mt-1 text-muted">
            Low / Medium / High set how long the model may think before it answers. The agent offers them only for a model that thinks:
            a cloud reasoning model, or a local model it recognises as a thinking family (Qwen3, DeepSeek-R1, GPT-OSS, QwQ…) with thinking not turned off.
            {info?.model ? <> The active model is <span className="font-mono text-text">{info.model}</span>.</> : null}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <span className="text-muted">Local thinking</span>
            <div role="radiogroup" aria-label="Local thinking" className="flex rounded-full border border-line p-0.5">
              {(["auto", "on", "off"] as const).map((t) => (
                <button key={t} role="radio" aria-checked={info?.thinking === t} disabled={busy || !info} onClick={() => void setThinking(t)}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] ${info?.thinking === t ? "bg-raised text-text" : "text-dim hover:text-muted"} disabled:opacity-60`}>
                  {t === "auto" ? "Auto" : t === "on" ? "On" : "Off"}
                </button>
              ))}
            </div>
          </div>
          <p className="mt-1 text-[11px] text-dim">Changing it restarts the agent. "On" only helps if the model can think; a model that can't stays on Auto.</p>
          <div className="mt-2.5 flex items-center gap-2">
            <button className="rounded-lg border border-line px-2.5 py-1 text-muted hover:border-accent hover:text-text disabled:opacity-50" disabled={busy} onClick={() => void recheck()}>
              {busy ? "Checking…" : "Check again"}
            </button>
            {msg && <span className="text-[11px] text-muted">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
