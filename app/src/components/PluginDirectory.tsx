import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import type { MarketPlugin, MarketRow, PluginOverview, Skill } from "../api";
import { InstallDialog, installPlugin, type InstallRequest } from "./PluginsTab";
import { IconSearch } from "../icons";

const COLORS = ["#22c55e", "#3b82f6", "#eab308", "#ef4444", "#a855f7", "#06b6d4", "#f97316", "#ec4899"];
const colorFor = (name: string) => COLORS[[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];
const title = (name: string) => name.split(/[-_:]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

function Avatar({ name }: { name: string }) {
  return <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-ink" style={{ background: colorFor(name) }}>{title(name).slice(0, 1)}</span>;
}

type Card = { key: string; name: string; description: string; version?: string; installed?: PluginOverview; source: string; install?: string; blocked?: string };

function Menu({ items }: { items: Array<{ label: string; onClick: () => void; danger?: boolean }> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button aria-label="More" onClick={() => setOpen(!open)} className="rounded-lg px-2 py-1 text-lg leading-none text-muted hover:bg-raised hover:text-text">⋯</button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-line bg-panel p-1 shadow-xl">
          {items.map((i) => (
            <button key={i.label} role="menuitem" onClick={() => { setOpen(false); i.onClick(); }}
              className={`block w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-raised ${i.danger ? "text-danger" : ""}`}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The Plugins page from the sidebar: browse, search and install plugins, and see skills. Managing lives in Settings › Plugins. */
export function PluginDirectory({ onManage, onAddServer }: { onManage: () => void; onAddServer: () => void }) {
  const [tab, setTab] = useState<"plugins" | "skills">("plugins");
  const [filter, setFilter] = useState<"all" | "installed">("all");
  const [q, setQ] = useState("");
  const [installed, setInstalled] = useState<PluginOverview[] | null>(null);
  const [bundled, setBundled] = useState("");
  const [markets, setMarkets] = useState<Array<{ market: MarketRow; plugins: MarketPlugin[] }>>([]);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [install, setInstall] = useState<InstallRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const addRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    api.pluginList().then(setInstalled).catch((e) => { setInstalled([]); setMsg({ ok: false, text: errText(e) }); });
    api.pluginBundledVersion().then(setBundled).catch(() => {});
    try {
      const list = (await api.pluginCli<{ markets?: MarketRow[] }>(["marketplace", "list"])).markets ?? [];
      const shown = await Promise.all(list.slice(0, 8).map(async (m) => ({ market: m, plugins: (await api.pluginCli<{ plugins?: MarketPlugin[] }>(["marketplace", "show", m.name]).catch(() => ({ plugins: [] }))).plugins ?? [] })));
      setMarkets(shown);
    } catch { setMarkets([]); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (tab !== "skills" || skills) return;
    Promise.all([api.skills(), api.getConfig()]).then(([s, c]) => {
      setSkills(s.sort((a, b) => a.name.localeCompare(b.name)));
      setDisabled(((c.config as { skills?: { disabled?: string[] } }).skills?.disabled) ?? []);
    }).catch((e) => { setSkills([]); setMsg({ ok: false, text: errText(e) }); });
  }, [tab, skills]);
  useEffect(() => {
    if (!addOpen) return;
    const close = (e: MouseEvent) => { if (!addRef.current?.contains(e.target as Node)) setAddOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [addOpen]);

  const run = async (args: string[]) => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.pluginCli(args);
      setMsg({ ok: r.code === 0, text: (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().split("\n").slice(-3).join("\n") || "Done." });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
    setBusy(false);
    void load();
  };
  const doInstall = async () => {
    if (!install) return;
    const it = install;
    setInstall(null); setBusy(true); setMsg(null);
    const { o, retry } = await installPlugin(it);
    setMsg(o.ok ? { ok: true, text: `${o.text}\nNew MCP servers start after Settings › Plugins › Restart agent.` } : o);
    if (retry) setInstall(retry);
    setBusy(false);
    void load();
  };
  const pick = async (kind: "folder" | "zip") => {
    setAddOpen(false);
    const p = await api.pluginPick(kind).catch((e) => { setMsg({ ok: false, text: errText(e) }); return null; });
    if (p) setInstall({ source: `picked:${p}`, label: p, acceptCode: false, acknowledgeRisk: false, force: false });
  };

  const cards = useMemo(() => {
    const byName = new Map((installed ?? []).map((p) => [p.name, p]));
    const out: Array<{ title: string; cards: Card[] }> = [];
    const mine = (installed ?? []).map((p): Card => ({ key: `i-${p.name}`, name: p.name, description: p.description, version: p.version, installed: p, source: p.sourceLabel }));
    const ours = byName.get("forgeworks-factorio");
    const featured: Card[] = [{ key: "bundled", name: "forgeworks-factorio", version: bundled, installed: ours, source: "Ships with Forgeworks AI Next",
      description: "Factorio 2.1 modding skills, the report layout, STABLE release and sprite skills, /cont /review /release /sprite /icon /changelog /fix-test, and the Local Bridge.", install: "bundled" }];
    out.push({ title: "Installed", cards: mine });
    if (!ours || (bundled && bundled !== ours.version)) out.push({ title: "Forgeworks", cards: featured });
    for (const m of markets) {
      out.push({ title: m.market.name, cards: m.plugins.map((p): Card => ({ key: `${m.market.name}-${p.name}`, name: p.name, description: p.description, version: p.version,
        installed: byName.get(p.name), source: m.market.name, install: `${p.name}@${m.market.name}`, blocked: p.blocked || undefined })) });
    }
    const needle = q.trim().toLowerCase();
    return out.map((sec) => ({ ...sec, cards: sec.cards.filter((c) => (filter === "all" || c.installed) && (!needle || `${c.name} ${c.description}`.toLowerCase().includes(needle))) }))
      .filter((sec) => sec.cards.length > 0 || sec.title === "Installed");
  }, [installed, markets, bundled, q, filter]);

  const shownSkills = (skills ?? []).filter((s) => !q.trim() || `${s.name} ${s.description}`.toLowerCase().includes(q.trim().toLowerCase()))
    .filter((s) => filter === "all" || !disabled.includes(s.name));

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5 px-6 py-8">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-semibold">Plugins</h1>
        <label className="flex w-64 items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 text-sm">
          <IconSearch className="h-4 w-4 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === "plugins" ? "Search plugins" : "Search skills"} aria-label="Search"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-dim" />
        </label>
        <div ref={addRef} className="relative">
          <button onClick={() => setAddOpen(!addOpen)} aria-haspopup="menu" aria-expanded={addOpen}
            className="rounded-full bg-text px-4 py-1.5 text-sm font-medium text-ink hover:bg-white">Add ▾</button>
          {addOpen && (
            <div role="menu" className="absolute right-0 z-20 mt-1 w-56 rounded-xl border border-line bg-panel p-1 shadow-xl">
              <button role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={() => void pick("folder")}>Install plugin folder…</button>
              <button role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={() => void pick("zip")}>Upload plugin archive…</button>
              <button role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={() => { setAddOpen(false); onAddServer(); }}>Add custom MCP server…</button>
              <div className="my-1 border-t border-line" />
              <button role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={() => { setAddOpen(false); onManage(); }}>Marketplaces and settings…</button>
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {(["plugins", "skills"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-1.5 text-sm ${tab === t ? "bg-raised text-text" : "text-muted hover:text-text"}`}>{t === "plugins" ? "Plugins" : "Skills"}</button>
        ))}
        <span className="mr-auto" />
        <button className="text-sm text-muted hover:text-text" onClick={onManage}>Manage ↗</button>
        <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as "all" | "installed")} className="rounded-lg border border-line bg-panel px-2 py-1 text-xs text-muted">
          <option value="all">All</option>
          <option value="installed">{tab === "plugins" ? "Installed" : "Turned on"}</option>
        </select>
      </div>

      {msg && <pre className={`rounded-lg border px-3 py-2 font-mono text-xs whitespace-pre-wrap ${msg.ok ? "border-line text-muted" : "border-[#5a2323] text-danger"}`}>{msg.text}</pre>}

      {tab === "plugins" ? (
        !installed ? <p className="text-sm text-dim">Loading…</p> : (
          <>
            {cards.map((sec) => (
              <section key={sec.title}>
                <h2 className="mb-2 text-lg font-medium">{sec.title}</h2>
                {sec.cards.length === 0 ? <p className="text-sm text-dim">{sec.title === "Installed" ? "Nothing installed yet. Add one below or from Add ▾." : "No matches."}</p> : (
                  <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
                    {sec.cards.map((c) => (
                      <div key={c.key} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-panel" data-plugin-card={c.name}>
                        <Avatar name={c.name} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-sm font-medium">{title(c.name)}
                            {c.installed && !c.installed.enabled && <span className="rounded-full bg-raised px-1.5 text-[10px] text-dim">off</span>}
                            {c.installed?.trust === "code-off" && <span className="rounded-full bg-[#3a2f10] px-1.5 text-[10px] text-warn">code off</span>}
                          </div>
                          <div className="line-clamp-2 text-xs text-muted" title={c.description}>{c.description || c.source}</div>
                        </div>
                        {c.installed ? (
                          <Menu items={[
                            { label: c.installed.enabled ? "Turn off" : "Turn on", onClick: () => void run([c.installed!.enabled ? "disable" : "enable", c.name]) },
                            ...(c.installed.runsCode && c.installed.trust !== "code-allowed" ? [{ label: "Allow code…", onClick: () => void run(["allow-code", c.name]) }] : []),
                            ...(c.install === "bundled" && bundled && bundled !== c.installed.version ? [{ label: `Update to ${bundled}`, onClick: () => setInstall({ source: "bundled", label: `Forgeworks Factorio ${bundled}`, acceptCode: false, acknowledgeRisk: false, force: true }) }] : [{ label: "Update", onClick: () => void run(["update", c.name]) }]),
                            { label: "Manage…", onClick: onManage },
                            { label: "Remove", danger: true, onClick: () => void run(["remove", c.name]) },
                          ]} />
                        ) : c.install ? (
                          <button aria-label={`Install ${c.name}`} title={c.blocked ? `Cannot install: ${c.blocked}` : "Install"} disabled={busy || !!c.blocked}
                            onClick={() => setInstall({ source: c.install!, label: `${title(c.name)}${c.version ? ` ${c.version}` : ""}`, acceptCode: false, acknowledgeRisk: false, force: false })}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xl text-muted hover:bg-raised hover:text-text disabled:opacity-40">+</button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ))}
            {markets.length === 0 && (
              <p className="text-sm text-dim">More plugins come from marketplaces: <button className="text-muted underline hover:text-text" onClick={onManage}>add one in Settings › Plugins</button> (a GitHub owner/repo or an https URL).</p>
            )}
          </>
        )
      ) : (
        !skills ? <p className="text-sm text-dim">Loading…</p> : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
            {shownSkills.map((s) => {
              const off = disabled.includes(s.name);
              return (
                <div key={s.name} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-panel">
                  <Avatar name={s.name.split(":")[0]} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{s.name}</div>
                    <div className="line-clamp-2 text-xs text-muted" title={s.description}>{s.description}</div>
                    <div className="text-[10px] text-dim">{s.source}</div>
                  </div>
                  <button role="switch" aria-checked={!off} aria-label={`${s.name} on`}
                    onClick={() => { const next = off ? disabled.filter((n) => n !== s.name) : [...disabled, s.name]; api.patchConfig({ skills: { disabled: next } }).then(() => setDisabled(next)).catch((e) => setMsg({ ok: false, text: errText(e) })); }}
                    className={`relative h-5 w-9 shrink-0 rounded-full ${off ? "bg-raised" : "bg-accent"}`}>
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${off ? "left-0.5" : "left-[18px]"}`} />
                  </button>
                </div>
              );
            })}
          </div>
        )
      )}
      {install && <InstallDialog install={install} onChange={setInstall} onConfirm={() => void doInstall()} />}
    </div>
  );
}
