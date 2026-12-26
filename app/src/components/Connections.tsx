import * as prefs from "../prefs";
import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import type { AgentConfig, McpServerConfig, McpStatus } from "../api";
import { describeTransport, formToPaste, isBridge, parsePastedServer, type ServerForm } from "../connections";
import { PROVIDER_KINDS, parseModelsList, providerEntry, secretNameFor, type LocalModel, type ProviderDraft } from "../models";
import { IconCheck, IconX } from "../icons";
import { Dialog } from "./ProjectPage";
import { Select } from "./Select";

const card = "rounded-xl border border-line bg-panel/60 p-4";
const btn = "rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

function Dot({ ok, warn }: { ok: boolean; warn?: boolean }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${ok ? "bg-accent" : warn ? "bg-warn" : "bg-danger"}`} />;
}

function StatusLine({ s }: { s: McpStatus | null | undefined }) {
  if (s === undefined) return null;
  if (s === null) return <span className="text-xs text-warn">Not connected yet</span>;
  const up = s.state === "up";
  return (
    <span className={`text-xs ${up ? "text-accent" : s.state === "needs_auth" ? "text-warn" : "text-danger"}`}>
      {up ? `Connected · ${s.toolCount ?? 0} tools` : s.state === "needs_auth" ? "Sign-in needed (use Forgeworks AI for browser sign-in)" : `${s.state}${s.lastError ? ` · ${s.lastError}` : ""}`}
    </span>
  );
}

/** MCP servers, the Local Bridge and models, in the agent's own config (shared with Forgeworks AI). */
export type ConnectionsView = "mcp" | "models" | "about";

/** One part of the agent's connections, as a Settings page: MCP servers (with the Local Bridge), models, or about. */
export function Connections({ busy, onError, view = "mcp", addServer }: { busy: boolean; onError: (e: string | null) => void; view?: ConnectionsView; addServer?: number }) {
  const [cfg, setCfg] = useState<{ path: string; config: AgentConfig } | null>(null);
  const [status, setStatus] = useState<Record<string, McpStatus | null>>({});
  const [working, setWorking] = useState<string | null>(null);
  const [bridge, setBridge] = useState<{ service: string | null; port: boolean; url: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<McpServerConfig | null>(null);
  const [mode, setMode] = useState<"form" | "json">("form");
  const [form, setForm] = useState<ServerForm>({ name: "", kind: "url", url: "", sse: false, command: "", headers: [], env: [] });
  const [desc, setDesc] = useState("");
  const [perm, setPerm] = useState("");
  const [authKind, setAuthKind] = useState<"none" | "oauth">("none");
  const [trusted, setTrusted] = useState(false);
  // Opened from the Plugins page's Add menu: show the dialog straight away.
  useEffect(() => {
    if (!addServer) return;
    setPaste(""); setPasteError(null); setMode("form"); setForm({ name: "", kind: "url", url: "", sse: false, command: "", headers: [], env: [] });
    setDesc(""); setPerm(prefs.defaultPermission()); setAuthKind("none"); setTrusted(false); setAdding(true);
  }, [addServer]);
  const [url, setUrl] = useState("");
  const [llama, setLlama] = useState<{ url?: string; reachable?: boolean } | null>(null);
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [auth, setAuth] = useState<Record<string, string>>({});
  const [local, setLocal] = useState<{ models: LocalModel[]; status: string } | null>(null);
  const [localBusy, setLocalBusy] = useState<string | null>(null);
  const [localOut, setLocalOut] = useState<string | null>(null);
  const [info, setInfo] = useState<{ version: string; stateDir: string; appDir: string } | null>(null);
  useEffect(() => { api.appInfo().then(setInfo).catch(() => {}); }, []);

  const load = useCallback(async () => {
    try {
      const c = await api.getConfig();
      setCfg(c);
      setUrl(c.config.localModels?.url ?? "");
    } catch (e) { onError(errText(e)); }
    api.bridgeStatus().then(setBridge).catch(() => setBridge(null));
    api.health().then((h) => setLlama(h.llama ?? null)).catch(() => setLlama(null));
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  const loadLocal = useCallback(async () => {
    try {
      const [l, st] = await Promise.all([api.modelsCli(["list"]), api.modelsCli(["status"])]);
      setLocal({ models: parseModelsList(l.stdout), status: (st.stdout || st.stderr).trim() });
    } catch (e) { setLocal({ models: [], status: errText(e) }); }
  }, []);
  useEffect(() => { void loadLocal(); }, [loadLocal]);
  const runLocal = async (args: string[], label: string) => {
    setLocalBusy(label); setLocalOut(null); onError(null);
    try {
      const r = await api.modelsCli(args);
      const text = (r.stdout + (r.stderr ? `\n${r.stderr}` : "")).trim();
      setLocalOut(r.code === 0 ? (text.split("\n").slice(-6).join("\n") || "Done.") : `Failed (${r.code}): ${text.split("\n").slice(-6).join("\n")}`);
      if (args[0] === "start" || args[0] === "stop" || args[0] === "use") await api.recheckLocalModel().catch(() => null);
      await Promise.all([loadLocal(), load()]);
    } catch (e) { setLocalOut(errText(e)); }
    setLocalBusy(null);
  };
  const signIn = async (name: string) => {
    onError(null);
    try {
      const r = await api.mcpSignIn(name);
      setAuth((m) => ({ ...m, [name]: r.state === "signed_in" ? "Signed in" : "Finish signing in in your browser…" }));
      if (r.state !== "signed_in") {
        for (let i = 0; i < 90; i++) {
          await new Promise((res) => setTimeout(res, 2000));
          const st = await api.mcpAuthStatus(name).catch(() => null);
          if (st?.state === "signed_in") { setAuth((m) => ({ ...m, [name]: "Signed in" })); await act(name, "restart"); return; }
          if (st?.error) { setAuth((m) => ({ ...m, [name]: st.error! })); return; }
        }
        setAuth((m) => ({ ...m, [name]: "Sign-in timed out." }));
      }
    } catch (e) { setAuth((m) => ({ ...m, [name]: errText(e) })); }
  };
  const signOut = async (name: string) => {
    try { await api.mcpSignOut(name); setAuth((m) => ({ ...m, [name]: "Signed out" })); await act(name, "restart"); } catch (e) { onError(errText(e)); }
  };

  const servers = cfg?.config.mcp?.servers ?? [];
  const act = async (name: string, op: "restart" | "enable" | "disable") => {
    setWorking(name); onError(null);
    try {
      const r = await api.mcpServer(name, op);
      setStatus((m) => ({ ...m, [name]: r.server }));
      if (op !== "restart") await load();
    } catch (e) { onError(errText(e)); }
    setWorking(null);
  };
  const save = async (next: McpServerConfig[]) => {
    await api.patchConfig({ mcp: { ...(cfg?.config.mcp ?? {}), servers: next } });
    await load();
  };
  const add = async () => {
    if (mode === "form" && !trusted) { setPasteError("Tick “I trust this server” first."); return; }
    const raw = mode === "form" ? formToPaste(form) : paste;
    const parsed = parsePastedServer(raw);
    if (typeof parsed !== "string") {
      if (desc.trim()) parsed.description = desc.trim();
      if (perm) parsed.approval = perm;
    }
    if (typeof parsed === "string") { setPasteError(parsed); return; }
    if (servers.some((s) => s.name === parsed.name)) { setPasteError(`A server named ${parsed.name} already exists.`); return; }
    if (isBridge(parsed) && servers.some(isBridge)) { setPasteError("The Local Bridge is already listed under another name."); return; }
    try {
      await save([...servers, parsed]);
      setAdding(false); setPaste(""); setPasteError(null);
      await act(parsed.name, "restart");
      if (authKind === "oauth") await signIn(parsed.name);
    } catch (e) { setPasteError(errText(e)); }
  };
  const remove = async (s: McpServerConfig) => {
    setRemoving(null); setWorking(s.name);
    try {
      if (s.enabled !== false) await api.mcpServer(s.name, "disable").catch(() => null);
      const fresh = (await api.getConfig()).config.mcp?.servers ?? [];
      await save(fresh.filter((x) => x.name !== s.name));
      setStatus((m) => { const n = { ...m }; delete n[s.name]; return n; });
    } catch (e) { onError(errText(e)); }
    setWorking(null);
  };
  const saveUrl = async () => {
    onError(null);
    try {
      await api.patchConfig({ localModels: { url: url.trim() } });
      await api.recheckLocalModel().catch(() => null);
      await load();
    } catch (e) { onError(errText(e)); }
  };
  const useProvider = async (id: string) => {
    onError(null);
    try { await api.setActiveModel(id); await load(); } catch (e) { onError(errText(e)); }
  };

  const bridgeServer = servers.find(isBridge);
  // The agent's built-in local provider is "local-llama"; it is the default when none is set.
  const providers = (cfg?.config.llm?.providers ?? []).filter((p) => p.id !== "local-llama");
  const active = cfg?.config.llm?.activeTextProvider ?? "local-llama";

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 px-6 py-8">
      <div>
        <h1 className="text-2xl font-semibold">{view === "mcp" ? "MCP servers" : view === "models" ? "Models" : "About"}</h1>
        <p className="mt-1 text-sm text-muted">{view === "mcp" ? "Tools the agent can call, including the Factorio Local Bridge." : view === "models" ? "The model the agent thinks with: your llama.cpp server or a provider." : "Versions, folders and updates."} Saved in the settings file Forgeworks AI uses{cfg ? <>: <span className="font-mono text-xs">{cfg.path}</span></> : null}.</p>
      </div>

      {view === "mcp" && <>
      <section className={card}>
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-[15px] font-medium">Local Bridge</h2>
          <button className={btn} onClick={() => void load()}>Check again</button>
          {bridgeServer && <button className={btn} disabled={working === bridgeServer.name || busy} onClick={() => void act(bridgeServer.name, "restart")}>Reconnect</button>}
        </div>
        <ul className="mt-3 flex flex-col gap-1.5 text-[13px]">
          <li className="flex items-center gap-2"><Dot ok={bridge?.service === "active"} warn={!bridge?.service || bridge.service === "unknown"} />Service forgeworks-grok-mcp: {bridge?.service ?? "could not ask systemd"}</li>
          <li className="flex items-center gap-2"><Dot ok={!!bridge?.port} />{bridge?.port ? "Answering on 127.0.0.1:8001" : "Nothing answering on 127.0.0.1:8001"}</li>
          <li className="flex items-center gap-2"><Dot ok={!!bridgeServer} warn />
            {bridgeServer ? <>Listed as MCP server <span className="font-mono">{bridgeServer.name}</span>{bridgeServer.enabled === false ? " (disabled)" : ""}</> : "Not in the agent's MCP servers"}
          </li>
          {bridgeServer && status[bridgeServer.name] !== undefined && <li className="pl-4"><StatusLine s={status[bridgeServer.name]} /></li>}
        </ul>
        {!bridgeServer && (
          <button className={`${btn} mt-3`} onClick={() => { setPaste('{"mcpServers":{"local-bridge":{"url":"http://127.0.0.1:8001/mcp"}}}'); setPasteError(null); setAdding(true); }}>
            Add the Local Bridge…
          </button>
        )}
        <p className="mt-3 text-[11px] text-dim">After the bridge restarts or its Factorio tools change, press Reconnect so the agent reads the new tool list.</p>
      </section>

      <section className={card}>
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-[15px] font-medium">MCP servers</h2>
          <button className={btn} onClick={() => { setPaste(""); setPasteError(null); setMode("form"); setForm({ name: "", kind: "url", url: "", sse: false, command: "", headers: [], env: [] }); setDesc(""); setPerm(prefs.defaultPermission()); setAuthKind("none"); setTrusted(false); setAdding(true); }}>Add custom MCP server…</button>
        </div>
        {!cfg ? <p className="mt-3 text-sm text-dim">Loading…</p> : servers.length === 0 ? <p className="mt-3 text-sm text-dim">No MCP servers. Add one to give the agent more tools.</p> : (
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {servers.map((s) => (
              <li key={s.name} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="font-medium">{s.name}</span>
                    {s.enabled === false && <span className="rounded-full bg-raised px-2 text-[11px] text-dim">disabled</span>}
                    {isBridge(s) && <span className="rounded-full bg-accent-strong/30 px-2 text-[11px] text-accent">Local Bridge</span>}
                  </div>
                  <div className="truncate font-mono text-[11px] text-dim" title={describeTransport(s)}>{describeTransport(s)}</div>
                  <StatusLine s={status[s.name]} />
                  {auth[s.name] && <div className="text-xs text-muted">{auth[s.name]}</div>}
                </div>
                {s.transport.kind !== "stdio" && !isBridge(s) && (
                  status[s.name]?.state === "needs_auth" || auth[s.name] === "Finish signing in in your browser…"
                    ? <button className={btn} onClick={() => void signIn(s.name)}>Sign in…</button>
                    : <button className={btn} title="Sign in or out through the browser, for servers that need it" onClick={() => void (auth[s.name] === "Signed in" ? signOut(s.name) : signIn(s.name))}>{auth[s.name] === "Signed in" ? "Sign out" : "Sign in…"}</button>
                )}
                <Select label={`Permission for ${s.name}`} value={s.approval ?? ""} className="w-44 shrink-0 text-xs"
                  onChange={(v) => { void save(servers.map((x) => x.name === s.name ? (v ? { ...x, approval: v } : (({ approval: _drop, ...rest }) => rest)(x)) : x)).then(() => act(s.name, "restart")).catch((e) => onError(errText(e))); }}>
                  <option value="">Default (by trust)</option>
                  <option value="ask">Ask every time</option>
                  <option value="ask_writes">Allow read-only (local servers)</option>
                  <option value="auto">Allow all tools</option>
                </Select>
                <button className={btn} disabled={working === s.name || s.enabled === false} onClick={() => void act(s.name, "restart")}>{working === s.name ? "…" : "Reconnect"}</button>
                <button className={btn} disabled={working === s.name} onClick={() => void act(s.name, s.enabled === false ? "enable" : "disable")}>{s.enabled === false ? "Enable" : "Disable"}</button>
                <button className={`${btn} hover:border-danger hover:text-danger`} disabled={working === s.name} onClick={() => setRemoving(s)}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[11px] text-dim">Reconnect checks a server and shows how many tools it gives. Sign in opens your browser for servers that use a web sign-in. Permission: “Ask every time” prompts for each call; “Allow read-only” lets a local server's read-only tools run unasked; “Allow all tools” never asks.</p>
      </section>
      </>}
      {view === "models" && <>

      <section className={card}>
        <h2 className="text-[15px] font-medium">Models</h2>
        <label className="mt-3 flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Local llama.cpp server</span>
          <div className="flex gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:9931"
              className="min-w-0 flex-1 rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" />
            <button className={btn} disabled={!url.trim() || url.trim() === (cfg?.config.localModels?.url ?? "")} onClick={() => void saveUrl()}>Save</button>
            <button className={btn} onClick={() => void api.recheckLocalModel().catch(() => null).then(load)}>Check</button>
          </div>
        </label>
        <p className="mt-1.5 flex items-center gap-2 text-xs text-muted"><Dot ok={!!llama?.reachable} warn />{llama?.reachable ? `Reachable at ${llama.url}` : "Not reachable"}</p>

        <div className="mt-3 flex justify-end">
          <button className={btn} onClick={() => { setDraft({ id: "", kind: "openrouter", baseUrl: "", model: "", key: "" }); setDraftError(null); }}>Add provider…</button>
        </div>
        {providers.length > 0 && (
          <div className="mt-2">
            <div className="text-sm text-muted">Model the agent uses</div>
            <ul className="mt-2 flex flex-col gap-1.5">
              <li>
                <button onClick={() => void useProvider("local-llama")} className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${active === "local-llama" ? "border-accent" : "border-line hover:border-[#333]"}`}>
                  {active === "local-llama" ? <IconCheck className="h-4 w-4 text-accent" /> : <span className="w-4" />} Local model (llama.cpp)
                </button>
              </li>
              {providers.map((p) => (
                <li key={p.id}>
                  <button onClick={() => void useProvider(p.id)} className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${active === p.id ? "border-accent" : "border-line hover:border-[#333]"}`}>
                    {active === p.id ? <IconCheck className="h-4 w-4 text-accent" /> : <span className="w-4" />}
                    <span className="flex-1">{p.id}</span>
                    <span className="truncate font-mono text-[11px] text-dim">{p.defaultChatModel ?? ""}{p.baseUrl ? ` · ${p.baseUrl}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
            <ProviderRows providers={providers} active={active} onRemoved={load} onError={onError} />
          </div>
        )}
      </section>

      <section className={card}>
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-[15px] font-medium">Local models</h2>
          <button className={btn} disabled={!!localBusy} onClick={() => void runLocal(["start"], "start")}>{localBusy === "start" ? "Starting…" : "Start"}</button>
          <button className={btn} disabled={!!localBusy} onClick={() => void runLocal(["stop"], "stop")}>{localBusy === "stop" ? "Stopping…" : "Stop"}</button>
          <button className={btn} disabled={!!localBusy} onClick={() => void loadLocal()}>Refresh</button>
        </div>
        <p className="mt-1 text-xs text-muted">The llama.cpp server the agent manages itself, with the agent's own model list. A server you run yourself only needs its address above.</p>
        {local?.status && <pre className="mt-3 max-h-40 overflow-auto rounded-lg border border-line bg-ink p-2.5 font-mono text-[11px] whitespace-pre-wrap text-muted">{local.status}</pre>}
        {localOut && <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-line bg-ink p-2.5 font-mono text-[11px] whitespace-pre-wrap text-muted">{localOut}</pre>}
        {local && local.models.length > 0 && (
          <ul className="mt-3 flex max-h-80 flex-col divide-y divide-line overflow-y-auto">
            {local.models.map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-2 text-sm">
                <span className="w-4">{m.active ? <IconCheck className="h-4 w-4 text-accent" /> : null}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={m.note ?? m.id}>{m.id}</span>
                <span className="w-24 shrink-0 text-xs text-dim">{m.size} · {m.context}</span>
                {m.downloaded
                  ? <button className={btn} disabled={!!localBusy || m.active} onClick={() => void runLocal(["use", m.id], `use ${m.id}`)}>{m.active ? "In use" : localBusy === `use ${m.id}` ? "…" : "Use"}</button>
                  : <button className={btn} disabled={!!localBusy} onClick={() => void runLocal(["pull", m.id, "--background"], `pull ${m.id}`)}>{localBusy === `pull ${m.id}` ? "…" : "Download"}</button>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[11px] text-dim">Downloads run in the background; Refresh shows when one is done. Use picks the model the managed server loads on its next Start.</p>
      </section>
      </>}
      {view === "about" && <>

      <p className="px-1 text-[11px] leading-relaxed text-dim">
        Forgeworks AI Next {info?.version ?? ""} · chats and settings in <span className="font-mono">{info?.stateDir}</span> (shared with Forgeworks AI) ·
        this app's own files in <span className="font-mono">{info?.appDir}</span>. Shortcuts: Ctrl+N new chat, Ctrl+K search, Ctrl+F find in chat, Ctrl+= / Ctrl+- text size, Ctrl+Shift+D development panel, Ctrl+, settings, Esc stops a running reply.
      </p>
      <UpdateLine />
      </>}

      {draft && (
        <Dialog title="Add a model provider" onClose={() => setDraft(null)}>
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-col gap-1"><span className="text-muted">Type</span>
              <Select label="Provider type" value={draft.kind} onChange={(v) => setDraft({ ...draft, kind: v })} className="w-full">
                {PROVIDER_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
              </Select>
            </div>
            <label className="flex flex-col gap-1"><span className="text-muted">Name</span>
              <input value={draft.id} onChange={(e) => setDraft({ ...draft, id: e.target.value })} placeholder="my-cloud" className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" /></label>
            {PROVIDER_KINDS.find((k) => k.kind === draft.kind)?.needsUrl && (
              <label className="flex flex-col gap-1"><span className="text-muted">Server address</span>
                <input value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} placeholder="http://127.0.0.1:8080/v1" className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" /></label>
            )}
            <label className="flex flex-col gap-1"><span className="text-muted">Model</span>
              <input value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder="the model name the provider expects" className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" /></label>
            <label className="flex flex-col gap-1"><span className="text-muted">API key {draft.kind === "openai-compatible" ? "(if the server needs one)" : ""}</span>
              <input type="password" value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} autoComplete="off" className="rounded-lg border border-line bg-panel px-3 py-2 font-mono text-[13px] outline-none focus:border-[#333]" /></label>
            <p className="text-[11px] text-dim">The key is saved by the agent in its key store (as {draft.id ? secretNameFor(draft.id) : "FW_<NAME>_API_KEY"}) and is never shown again.</p>
            {draftError && <p className="text-xs text-danger">{draftError}</p>}
            <div className="flex justify-end gap-2">
              <button className={btn} onClick={() => setDraft(null)}>Cancel</button>
              <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80]" onClick={() => void (async () => {
                const entry = providerEntry(draft, (cfg?.config.llm?.providers ?? []).map((p) => p.id));
                if (typeof entry === "string") { setDraftError(entry); return; }
                try {
                  if (draft.key.trim()) await api.putSecret(secretNameFor(draft.id.trim()), draft.key.trim());
                  const fresh = (await api.getConfig()).config.llm?.providers ?? [];
                  await api.patchConfig({ llm: { providers: [...fresh, entry] } });
                  setDraft(null); await load();
                } catch (e) { setDraftError(errText(e)); }
              })()}>Add provider</button>
            </div>
          </div>
        </Dialog>
      )}

      {adding && (
        <Dialog title="Add custom MCP server" onClose={() => setAdding(false)} wide>
          <div className="mb-3 flex gap-1 rounded-lg border border-line p-0.5 text-xs" role="tablist">
            {(["form", "json"] as const).map((m) => (
              <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setPasteError(null); }}
                className={`flex-1 rounded-md px-3 py-1 ${mode === m ? "bg-raised text-text" : "text-dim hover:text-muted"}`}>{m === "form" ? "Fill in" : "Paste JSON"}</button>
            ))}
          </div>
          {mode === "form" ? (
            <div className="flex flex-col gap-3 text-sm">
              <label className="flex flex-col gap-1"><span className="text-muted">Name</span>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="my-mcp-server" className={field} /></label>
              <label className="flex flex-col gap-1"><span className="text-muted">Description <span className="text-dim">(optional)</span></span>
                <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What it does, in a few words" className={field} /></label>
              <div className="flex flex-col gap-1">
                <div className="flex items-center"><span className="flex-1 text-muted">Connection</span>
                  <div className="flex rounded-full border border-line p-0.5 text-xs">
                    {(["url", "command"] as const).map((k) => (
                      <button key={k} onClick={() => setForm({ ...form, kind: k })} className={`rounded-full px-2.5 py-0.5 ${form.kind === k ? "bg-raised text-text" : "text-dim"}`}>{k === "url" ? "Server URL" : "Local command"}</button>
                    ))}
                  </div>
                </div>
                {form.kind === "url" ? <>
                  <input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://mcp.example.com/mcp" className={`${field} font-mono`} />
                  <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" className="accent-[#22c55e]" checked={form.sse} onChange={(e) => setForm({ ...form, sse: e.target.checked })} /> Older SSE transport</label>
                </> : <>
                  <input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="npx -y @modelcontextprotocol/server-filesystem ~/mods" className={`${field} font-mono`} />
                  <span className="text-[11px] text-dim">Runs on this computer with the agent's permissions.</span>
                </>}
              </div>
              <KeyValues title={form.kind === "url" ? "Headers" : "Environment"} rows={form.kind === "url" ? form.headers : form.env}
                onChange={(rows) => setForm(form.kind === "url" ? { ...form, headers: rows } : { ...form, env: rows })} />
              <div className="flex gap-3">
                {form.kind === "url" && (
                  <label className="flex flex-1 flex-col gap-1"><span className="text-muted">Authentication</span>
                    <Select label="Authentication" value={authKind} onChange={(v) => setAuthKind(v as "none" | "oauth")} className="w-full">
                      <option value="none">None, or a header above</option>
                      <option value="oauth">OAuth: sign in in the browser</option>
                    </Select></label>
                )}
                <label className="flex flex-1 flex-col gap-1"><span className="text-muted">Permission</span>
                  <Select label="Permission" value={perm} onChange={setPerm} className="w-full">
                    <option value="">Default (by trust)</option>
                    <option value="ask">Ask every time</option>
                    <option value="ask_writes">Allow read-only (local servers)</option>
                    <option value="auto">Allow all tools</option>
                  </Select></label>
              </div>
              <div className="rounded-lg border border-[#5a3a12] bg-[#1f160a] px-3 py-2 text-xs text-warn">Custom MCP servers introduce risk: a server you do not trust may read what the agent shares with it, or trick the agent into using tools in ways you did not intend.</div>
              <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 accent-[#22c55e]" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
                <span>I trust this server and want to continue.</span></label>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted">Paste the server's JSON, as its README gives it for Claude Desktop or Cursor:</p>
              <textarea value={paste} onChange={(e) => { setPaste(e.target.value); setPasteError(null); }} rows={9} spellCheck={false}
                placeholder={'{\n  "mcpServers": {\n    "my-server": { "command": "npx", "args": ["-y", "some-mcp-package"] }\n  }\n}'}
                className="mt-3 w-full rounded-xl border border-line bg-ink p-3 font-mono text-[12px] outline-none focus:border-[#333]" />
            </>
          )}
          {pasteError && <p className="mt-2 flex items-center gap-1.5 text-xs text-danger"><IconX className="h-3.5 w-3.5" />{pasteError}</p>}
          <div className="mt-4 flex justify-end gap-2">
            <button className={btn} onClick={() => setAdding(false)}>Cancel</button>
            <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim"
              disabled={mode === "json" ? !paste.trim() : !form.name.trim() || !(form.kind === "url" ? form.url.trim() : form.command.trim()) || !trusted}
              onClick={() => void add()}>Add and connect</button>
          </div>
        </Dialog>
      )}
      {removing && (
        <Dialog title={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}>
          <p className="text-sm text-muted">The agent stops using its tools. Forgeworks AI will not list it either. You can add it again later.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button className={btn} onClick={() => setRemoving(null)}>Cancel</button>
            <button className="rounded-lg border border-danger px-4 py-2 text-sm text-danger hover:bg-danger/10" onClick={() => void remove(removing)}>Remove</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Configured providers other than the local one, each removable (not while in use). */
function ProviderRows({ providers, active, onRemoved, onError }: {
  providers: NonNullable<NonNullable<AgentConfig["llm"]>["providers"]>; active: string; onRemoved: () => Promise<void>; onError: (e: string | null) => void;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  if (!providers.length) return null;
  const remove = async (id: string) => {
    setConfirm(null); onError(null);
    try {
      const fresh = (await api.getConfig()).config.llm?.providers ?? [];
      const gone = fresh.find((p) => p.id === id) as { apiKeyEnvVar?: string } | undefined;
      await api.patchConfig({ llm: { providers: fresh.filter((p) => p.id !== id) } });
      if (gone?.apiKeyEnvVar?.startsWith("FW_")) await api.putSecret(gone.apiKeyEnvVar, null).catch(() => null);
      await onRemoved();
    } catch (e) { onError(errText(e)); }
  };
  return (
    <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-dim">
      Remove:
      {providers.map((p) => p.id === active ? null : confirm === p.id
        ? <span key={p.id}><button className="text-danger hover:underline" onClick={() => void remove(p.id)}>remove {p.id}?</button> <button className="hover:underline" onClick={() => setConfirm(null)}>keep</button></span>
        : <button key={p.id} className="hover:text-danger" onClick={() => setConfirm(p.id)}>{p.id}</button>)}
    </div>
  );
}

/** Looks for a newer Forgeworks AI Next on the repository's GitHub releases (tags next-vX.Y.Z). */
function UpdateLine() {
  const [st, setSt] = useState<{ s: "idle" | "checking" } | { s: "done"; info: api.UpdateInfo } | { s: "error"; message: string }>({ s: "idle" });
  const run = () => { setSt({ s: "checking" }); api.updateCheck().then((info) => setSt({ s: "done", info })).catch((e) => setSt({ s: "error", message: String(e) })); };
  return (
    <div className="flex flex-wrap items-center gap-2 px-1 text-[11px] text-dim">
      <button onClick={run} disabled={st.s === "checking"} className="rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50">
        {st.s === "checking" ? "Checking…" : "Check for updates"}
      </button>
      {st.s === "error" && <span className="text-danger">{st.message}</span>}
      {st.s === "done" && (st.info.latest
        ? <span className="text-accent">Version {st.info.latest} is out (you have {st.info.current}). <button className="underline" onClick={() => st.info.url && void api.openUrl(st.info.url)}>Open the release</button>, download the AppImage and run install.sh again; your chats and settings stay.</span>
        : <span>No newer release published than {st.info.current}. Builds sent here directly don't show up until they're published as a GitHub release tagged next-v{"{"}version{"}"}.</span>)}
    </div>
  );
}

const field = "rounded-lg border border-line bg-ink px-3 py-1.5 text-sm outline-none focus:border-[#333]";

/** Key / value rows (headers or environment), as Grok's Add MCP Server form has them. */
function KeyValues({ title, rows, onChange }: { title: string; rows: Array<[string, string]>; onChange: (rows: Array<[string, string]>) => void }) {
  const shown = rows.length ? rows : [["", ""] as [string, string]];
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-muted">{title} <span className="text-dim">(optional)</span></span>
      {shown.map(([k, v], i) => (
        <div key={i} className="flex gap-1.5">
          <input value={k} placeholder="Key" aria-label={`${title} key`} onChange={(e) => onChange(shown.map((r, j) => j === i ? [e.target.value, r[1]] : r))} className={`${field} w-2/5 font-mono text-xs`} />
          <input value={v} placeholder="Value" aria-label={`${title} value`} onChange={(e) => onChange(shown.map((r, j) => j === i ? [r[0], e.target.value] : r))} className={`${field} min-w-0 flex-1 font-mono text-xs`} />
          <button aria-label="Remove row" className="px-1 text-dim hover:text-danger" onClick={() => onChange(shown.filter((_, j) => j !== i))}><IconX className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button className="self-start text-[11px] text-muted hover:text-text" onClick={() => onChange([...shown, ["", ""]])}>+ Add row</button>
    </div>
  );
}
