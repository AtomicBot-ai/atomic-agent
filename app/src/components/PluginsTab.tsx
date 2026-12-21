import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import type { MarketPlugin, MarketRow, PluginOverview } from "../api";
import { Dialog } from "./ProjectPage";

const btn = "rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const card = "rounded-xl border border-line bg-panel p-4";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
const BRIDGE_URL = /127\.0\.0\.1:8001\/mcp|localhost:8001\/mcp/;
const KIND_LABEL: Record<string, string> = { skill: "Skills", mcp: "MCP servers", command: "Commands", hook: "Hooks", agent: "Subagents", monitor: "Monitors" };

/** The CLI's answer as one line for the person: its last useful output. */
export function outcome(r: api.CliOut): { ok: boolean; text: string } {
  const text = (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().split("\n").filter(Boolean).slice(-6).join("\n");
  return { ok: r.code === 0, text: text || (r.code === 0 ? "Done." : "The agent refused it.") };
}

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-accent" : "bg-raised"}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

export type InstallRequest = { source: string; label: string; acceptCode: boolean; acknowledgeRisk: boolean; force: boolean };

/** Our own Local Bridge server already in config: the plugin's copy would ask before every call, so keep ours. */
async function avoidDuplicateBridge(): Promise<string> {
  try {
    const cfg = await api.getConfig();
    const mine = (cfg.config.mcp?.servers ?? []).find((s) => s.transport.kind !== "stdio" && BRIDGE_URL.test(s.transport.url));
    if (!mine) return "";
    await api.pluginCli(["disable", "forgeworks-factorio", "--part", "mcp:local-bridge"]);
    return ` Your own Local Bridge server (${mine.name}) stays in use, so the plugin's copy is off.`;
  } catch { return ""; }
}

/** Run one install; `retry` is the request to offer again when the scan wants a yes or the plugin is already there. */
export async function installPlugin(it: InstallRequest): Promise<{ o: { ok: boolean; text: string }; retry: InstallRequest | null }> {
  try {
    const r = await api.pluginInstall(it.source, it);
    const o = outcome(r);
    if (o.ok && /forgeworks-factorio/.test(r.stdout)) o.text += await avoidDuplicateBridge();
    if (o.ok) return { o, retry: null };
    if (/acknowledge-risk|caution|finding/i.test(r.stderr + r.stdout)) return { o, retry: { ...it, acknowledgeRisk: true } };
    if (/already installed|--force/i.test(r.stderr + r.stdout)) return { o, retry: { ...it, force: true } };
    return { o, retry: null };
  } catch (e) { return { o: { ok: false, text: errText(e) }, retry: null }; }
}

export function InstallDialog({ install, onChange, onConfirm }: { install: InstallRequest; onChange: (r: InstallRequest | null) => void; onConfirm: () => void }) {
  return (
    <Dialog title="Install plugin" onClose={() => onChange(null)}>
      <p className="font-mono text-xs break-all text-muted">{install.label}</p>
      <p className="mt-3 text-sm text-muted">The agent copies it, scans every file and installs it. Skills, commands and remote MCP servers work right away; parts that start programs on this computer stay off until you allow code.</p>
      <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-[#22c55e]" checked={install.acceptCode} onChange={(e) => onChange({ ...install, acceptCode: e.target.checked })} />
        <span>Allow its code now (local MCP servers, hooks, monitors, skill scripts). Only for plugins you trust.</span></label>
      {install.acknowledgeRisk && <label className="mt-2 flex items-start gap-2 text-sm text-warn"><input type="checkbox" className="mt-1" checked onChange={() => onChange({ ...install, acknowledgeRisk: false })} />
        <span>The scan found something to look at (see the message). Install anyway.</span></label>}
      {install.force && <p className="mt-2 text-xs text-muted">Replaces the installed copy.</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="rounded-lg border border-line px-3.5 py-2 text-sm text-muted hover:text-text" onClick={() => onChange(null)}>Cancel</button>
        <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80]" onClick={onConfirm}>Install</button>
      </div>
    </Dialog>
  );
}

/** Settings › Plugins: what the agent has installed, installing more, and marketplaces. */
export function PluginsTab({ onError }: { onError: (e: string | null) => void }) {
  const [list, setList] = useState<PluginOverview[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [restart, setRestart] = useState(false);
  const [bundled, setBundled] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [install, setInstall] = useState<InstallRequest | null>(null);

  const load = useCallback(async () => {
    try { setList(await api.pluginList()); }
    catch (e) { setList([]); setMsg({ ok: false, text: errText(e) }); }
  }, []);
  useEffect(() => { void load(); api.pluginBundledVersion().then(setBundled).catch(() => {}); }, [load]);

  const run = async (key: string, args: string[], changes = true) => {
    setBusy(key); setMsg(null);
    try {
      const r = await api.pluginCli(args);
      const o = outcome(r);
      setMsg(o);
      if (o.ok && changes) setRestart(true);
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
    setBusy(null);
    await load();
  };

  const doInstall = async () => {
    if (!install) return;
    const it = install;
    setInstall(null); setBusy("install"); setMsg(null);
    const { o, retry } = await installPlugin(it);
    setMsg(o);
    if (o.ok) setRestart(true);
    if (retry) setInstall(retry);
    setBusy(null);
    await load();
  };

  const pick = async (kind: "folder" | "zip") => {
    const p = await api.pluginPick(kind).catch((e) => { setMsg({ ok: false, text: errText(e) }); return null; });
    if (p) setInstall({ source: `picked:${p}`, label: p, acceptCode: false, acknowledgeRisk: false, force: false });
  };

  const ours = list?.find((p) => p.name === "forgeworks-factorio");
  const newer = (a: string, b: string) => {
    const x = a.split(".").map(Number), y = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
      <div>
        <h2 className="text-xl font-semibold">Plugins</h2>
        <p className="mt-1 text-sm text-muted">Bundles of skills, slash commands and MCP servers, in the Claude Code, Codex and Agent Plugins formats. Shared with Forgeworks AI and the terminal; every install is security-scanned by the agent.</p>
      </div>

      {restart && (
        <div className="flex items-center gap-3 rounded-xl border border-accent/40 bg-accent-strong/10 px-4 py-2.5 text-sm">
          <span className="flex-1">New or changed MCP servers start when the agent restarts. Skills and commands work now.</span>
          <button className={btn} onClick={() => { setRestart(false); void api.restartAgent().catch((e) => onError(errText(e))); }}>Restart agent</button>
        </div>
      )}
      {msg && <pre className={`rounded-lg border px-3 py-2 font-mono text-xs whitespace-pre-wrap ${msg.ok ? "border-line text-muted" : "border-[#5a2323] text-danger"}`}>{msg.text}</pre>}

      <section className={card}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-medium">Install</h3>
          <button className={btn} disabled={!!busy} onClick={() => void pick("folder")}>From folder…</button>
          <button className={btn} disabled={!!busy} onClick={() => void pick("zip")}>From .zip…</button>
        </div>
        <div className="mt-3 flex items-center gap-3 rounded-lg border border-line px-3 py-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent-strong text-sm font-bold text-ink">F</span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Forgeworks Factorio <span className="font-normal text-dim">{bundled}</span></div>
            <div className="text-xs text-muted">Factorio 2.1 modding skills, the report layout, STABLE release and sprite skills, /cont /review /release /sprite /icon /changelog /fix-test, the render pipeline and post-processing script, and the Local Bridge.</div>
          </div>
          {ours && !newer(bundled, ours.version) ? <span className="text-xs text-accent">Installed</span> : (
            <button className={btn} disabled={!!busy} onClick={() => setInstall({ source: "bundled", label: `Forgeworks Factorio ${bundled}`, acceptCode: false, acknowledgeRisk: false, force: !!ours })}>
              {ours ? `Update to ${bundled}` : "Install"}
            </button>
          )}
        </div>
        <p className="mt-2 text-[11px] text-dim">Also builds as a ChatGPT plugin archive: <span className="font-mono">app/scripts/build-plugin.sh https://&lt;tunnel&gt;/mcp</span>.</p>
      </section>

      <section className="flex flex-col gap-3">
        {!list ? <p className="text-sm text-dim">Loading…</p> : list.length === 0 ? <p className="text-sm text-dim">No plugins installed.</p> : list.map((p) => {
          const kinds = [...new Set(p.parts.map((x) => x.kind))];
          return (
            <div key={p.name} className={card} data-plugin={p.name}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{p.name}</span>
                    <span className="text-xs text-dim">{p.version}</span>
                    {p.format && <span className="rounded-full bg-raised px-2 text-[11px] text-dim">{p.format}</span>}
                    {p.trust === "code-off" && <span className="rounded-full bg-[#3a2f10] px-2 text-[11px] text-warn" title={p.codeParts.join(", ")}>code off</span>}
                    {p.trust === "code-allowed" && <span className="rounded-full bg-raised px-2 text-[11px] text-muted">runs code</span>}
                    {p.needsKey && <span className="rounded-full bg-[#3a2f10] px-2 text-[11px] text-warn" title={p.missingKeys.join(", ")}>needs a key</span>}
                    {!p.filesOk && <span className="rounded-full bg-[#2a1212] px-2 text-[11px] text-danger">{p.error ?? "files missing"}</span>}
                  </div>
                  {p.description && <p className="mt-0.5 text-xs text-muted">{p.description}</p>}
                  <p className="mt-1 text-[11px] text-dim">
                    {Object.entries(p.counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k === "mcpServers" ? "MCP" : k}`).join(" · ")} · {p.sourceLabel}
                  </p>
                </div>
                <Switch on={p.enabled} label={`${p.name} on`} disabled={busy === p.name} onChange={(v) => void run(p.name, [v ? "enable" : "disable", p.name])} />
              </div>
              {p.missingKeys.length > 0 && <p className="mt-2 text-xs text-warn">Needs {p.missingKeys.join(", ")}: add it under Connections → Keys, then restart the agent.</p>}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button className={btn} onClick={() => setOpen({ ...open, [p.name]: !open[p.name] })}>{open[p.name] ? "Hide parts" : `Parts (${p.parts.length})`}</button>
                {p.runsCode && (p.trust === "code-allowed"
                  ? <button className={btn} disabled={!!busy} onClick={() => void run(p.name, ["deny-code", p.name])}>Stop its code</button>
                  : <button className={btn} disabled={!!busy} title={`Lets it run: ${p.codeParts.join(", ")}`} onClick={() => void run(p.name, ["allow-code", p.name])}>Allow code…</button>)}
                <button className={btn} disabled={!!busy} onClick={() => void run(p.name, ["update", p.name])}>Update</button>
                <button className={`${btn} hover:border-danger hover:text-danger`} disabled={!!busy} onClick={() => setRemoving(p.name)}>Remove</button>
              </div>
              {open[p.name] && (
                <div className="mt-3 flex flex-col gap-2">
                  {kinds.map((k) => (
                    <div key={k}>
                      <div className="mb-1 text-[11px] tracking-wide text-dim uppercase">{KIND_LABEL[k] ?? k}</div>
                      {p.parts.filter((x) => x.kind === k).map((x) => (
                        <div key={x.id} className="flex items-center gap-2 py-0.5 text-[13px]">
                          <span className={`min-w-0 flex-1 truncate font-mono text-xs ${x.active ? "text-muted" : "text-dim"}`}>{k === "command" ? `/${x.name}` : x.name}</span>
                          {x.runsCode && <span className="text-[10px] text-warn">runs code</span>}
                          {x.missingKeys.length > 0 && <span className="text-[10px] text-warn">needs {x.missingKeys.join(", ")}</span>}
                          <Switch on={x.enabled} label={`${x.id} on`} disabled={!!busy} onChange={(v) => void run(p.name, [v ? "enable" : "disable", p.name, "--part", x.id])} />
                        </div>
                      ))}
                    </div>
                  ))}
                  {p.parts.some((x) => x.kind === "mcp") && <p className="text-[11px] text-dim">A plugin's MCP server asks before every call. For no prompts, add the server under Connections and set its permission to “Allow all tools”.</p>}
                  {p.notes.map((n) => <p key={n} className="text-[11px] text-dim">{n}</p>)}
                </div>
              )}
            </div>
          );
        })}
      </section>

      <Marketplaces busy={busy} run={run} onInstall={(name) => setInstall({ source: name, label: name, acceptCode: false, acknowledgeRisk: false, force: false })} />

      {install && <InstallDialog install={install} onChange={setInstall} onConfirm={() => void doInstall()} />}
      {removing && (
        <Dialog title={`Remove ${removing}?`} onClose={() => setRemoving(null)}>
          <p className="text-sm text-muted">Its skills, commands and servers go away for Forgeworks AI and the terminal too. Your chats stay.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button className="rounded-lg border border-line px-3.5 py-2 text-sm text-muted hover:text-text" onClick={() => setRemoving(null)}>Cancel</button>
            <button className="rounded-lg bg-danger px-4 py-2 text-sm font-medium text-white" onClick={() => { const n = removing; setRemoving(null); void run(n, ["remove", n]); }}>Remove</button>
          </div>
        </Dialog>
      )}
      {busy && <p className="text-xs text-dim">Working…</p>}
    </div>
  );
}

function Marketplaces({ busy, run, onInstall }: { busy: string | null; run: (key: string, args: string[], changes?: boolean) => Promise<void>; onInstall: (name: string) => void }) {
  const [rows, setRows] = useState<MarketRow[] | null>(null);
  const [src, setSrc] = useState("");
  const [ref, setRef] = useState("");
  const [browse, setBrowse] = useState<{ name: string; plugins?: MarketPlugin[]; error?: string } | null>(null);
  const load = useCallback(() => {
    api.pluginCli<{ markets?: MarketRow[] }>(["marketplace", "list"]).then((r) => setRows(r.markets ?? [])).catch(() => setRows([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  const show = async (name: string) => {
    setBrowse({ name });
    try {
      const r = await api.pluginCli<{ plugins?: MarketPlugin[] }>(["marketplace", "show", name]);
      setBrowse(r.code === 0 ? { name, plugins: r.plugins ?? [] } : { name, error: r.stderr.trim() || "Could not read it." });
    } catch (e) { setBrowse({ name, error: errText(e) }); }
  };
  const act = async (args: string[]) => { await run(args.join(" "), args, false); load(); };
  return (
    <section className={card}>
      <h3 className="text-sm font-medium">Marketplaces</h3>
      <p className="mt-0.5 text-xs text-muted">Plugin catalogs from GitHub (<span className="font-mono">owner/repo</span>) or an https URL. Installs from them go through the same scan.</p>
      <form className="mt-3 flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); if (!src.trim()) return; void act(["marketplace", "add", src.trim(), ...(ref.trim() ? ["--ref", ref.trim()] : [])]); setSrc(""); setRef(""); }}>
        <input value={src} onChange={(e) => setSrc(e.target.value)} placeholder="owner/repo or https://…" aria-label="Marketplace source"
          className="min-w-0 flex-1 rounded-lg border border-line bg-ink px-2.5 py-1.5 font-mono text-xs outline-none focus:border-[#333]" />
        <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="branch or tag" aria-label="Branch or tag"
          className="w-28 rounded-lg border border-line bg-ink px-2.5 py-1.5 font-mono text-xs outline-none focus:border-[#333]" />
        <button type="submit" className={btn} disabled={!src.trim() || !!busy}>Add</button>
      </form>
      {rows && rows.length > 0 && (
        <ul className="mt-3 flex flex-col divide-y divide-line">
          {rows.map((m) => (
            <li key={m.name} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm">{m.name} <span className="text-xs text-dim">{m.plugins}</span></div>
                <div className="truncate font-mono text-[11px] text-dim" title={m.source}>{m.source}</div>
              </div>
              <button className={btn} onClick={() => void show(m.name)}>Browse</button>
              <button className={btn} disabled={!!busy} onClick={() => void act(["marketplace", "update", m.name])}>Update</button>
              <button className={`${btn} hover:border-danger hover:text-danger`} disabled={!!busy} onClick={() => void act(["marketplace", "remove", m.name])}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {browse && (
        <Dialog title={browse.name} onClose={() => setBrowse(null)}>
          {browse.error ? <p className="text-sm text-danger">{browse.error}</p> : !browse.plugins ? <p className="text-sm text-dim">Reading…</p> : browse.plugins.length === 0 ? <p className="text-sm text-dim">It lists no plugins.</p> : (
            <ul className="flex max-h-[60vh] flex-col divide-y divide-line overflow-auto">
              {browse.plugins.map((p) => (
                <li key={p.name} className="flex items-start gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{p.name} <span className="text-xs text-dim">{p.version}</span></div>
                    <div className="text-xs text-muted">{p.description}</div>
                    {p.blocked && <div className="text-[11px] text-warn">Cannot install: {p.blocked}</div>}
                  </div>
                  {p.installed ? <span className="text-xs text-accent">Installed</span>
                    : <button className={btn} disabled={!!p.blocked} onClick={() => { const n = `${p.name}@${browse.name}`; setBrowse(null); onInstall(n); }}>Install…</button>}
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
    </section>
  );
}
