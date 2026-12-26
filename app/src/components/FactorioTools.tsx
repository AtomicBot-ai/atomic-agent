import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../api";
import type { AcceptanceItem, AcceptanceStatus, BuildDiff, Release } from "../api";
import * as prefs from "../prefs";
import { acceptanceCandidates, bridgeHealth, categoryFor, CHANGELOG_CATEGORIES, changelogEntry, failureReport, historyByKit, luaRuns, sectionBullets, stillOpen, type LuaRun } from "../factorio";
import { chatsFor } from "../projects";
import { Select } from "./Select";
import { ImageDialog } from "./SpriteViewer";
import { graphicsIssues } from "../graphics";
import type { Item } from "../model";
import { formatAgo, formatBytes } from "../projects";
import { IconCheck, IconX } from "../icons";

const btn = "rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

function Level({ level }: { level: "pass" | "warn" | "fail" }) {
  if (level === "pass") return <IconCheck className="h-3.5 w-3.5 text-accent" />;
  if (level === "fail") return <IconX className="h-3.5 w-3.5 text-danger" />;
  return <span className="mt-1 inline-block h-2 w-2 rounded-full bg-warn" />;
}

const VERDICT: Record<Release["verdict"], { text: string; cls: string }> = {
  ready: { text: "Ready for STABLE", cls: "bg-accent-strong/30 text-accent" },
  warnings: { text: "Can ship, with warnings", cls: "bg-[#3a2f10] text-warn" },
  blocked: { text: "Not ready for STABLE", cls: "bg-[#2a1212] text-danger" },
};

/** The release check for a checked ZIP: dev payload, names, Factorio 2.1, changelog… */
export function ReleaseView({ token }: { token: string }) {
  const [r, setR] = useState<Release | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stable, setStable] = useState<{ busy?: boolean; done?: api.StableCopy; error?: string }>({});
  const makeStable = async () => {
    setStable({ busy: true });
    try { const done = await api.releaseStable(token); setStable(done ? { done } : {}); }
    catch (e) { setStable({ error: errText(e) }); }
  };
  useEffect(() => { setR(null); setError(null); api.releaseCheck(token).then(setR).catch((e) => setError(errText(e))); }, [token]);
  if (error) return <p className="text-xs text-danger">{error}</p>;
  if (!r) return <p className="text-xs text-dim">Checking for release…</p>;
  const v = VERDICT[r.verdict];
  return (
    <div className="rounded-lg border border-line bg-ink p-2.5" data-release={r.verdict}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-xs ${v.cls}`}>{v.text}</span>
        {r.name && <span className="font-mono text-[11px] text-muted">{r.name} {r.version}{r.factorioVersion ? ` · Factorio ${r.factorioVersion}` : ""}</span>}
      </div>
      <ul className="flex flex-col gap-1.5">
        {r.checks.map((c) => (
          <li key={c.id} className="flex items-start gap-2 text-xs">
            <span className="flex w-4 shrink-0 justify-center pt-0.5"><Level level={c.level} /></span>
            <div className="min-w-0 flex-1">
              <span className={c.level === "pass" ? "text-muted" : "text-text"}>{c.label}</span>
              <span className="text-dim"> · {c.detail}</span>
              {c.files.length > 0 && (
                <details className="mt-0.5">
                  <summary className="cursor-pointer text-[11px] text-dim select-none hover:text-muted">{c.files.length} {c.files.length === 1 ? "file" : "files"}</summary>
                  <div className="mt-1 font-mono text-[11px] leading-relaxed break-all text-muted select-text">{c.files.map((f) => <div key={f}>{f}</div>)}</div>
                </details>
              )}
            </div>
          </li>
        ))}
      </ul>
      {(() => {
        const dev = r.checks.find((c) => c.id === "dev");
        const req = r.checks.find((c) => c.id === "require");
        if (dev?.level !== "fail") return null;
        return (
          <div className="mt-2 border-t border-line pt-2">
            {req?.level === "fail" ? <p className="text-[11px] text-warn">Fix the test requires first: a copy without the test files would not load.</p> : (
              <button className={btn} disabled={stable.busy} onClick={() => void makeStable()}
                title="Save a new ZIP without the dev and test files; this build stays as it is">{stable.busy ? "Writing…" : "Make STABLE copy…"}</button>
            )}
            {stable.error && <p className="mt-1 text-xs text-danger">{stable.error}</p>}
            {stable.done && (
              <div className="mt-1.5 text-xs">
                <p className="text-accent">Saved to <span className="font-mono break-all">{stable.done.path}</span> without {stable.done.removed.length} {stable.done.removed.length === 1 ? "file" : "files"}; every entry read back against its CRC.</p>
                <p className="mt-0.5 text-muted">The copy: {VERDICT[stable.done.release.verdict].text.toLowerCase()}{stable.done.release.checks.filter((c) => c.level !== "pass").map((c) => ` · ${c.label}: ${c.detail}`).join("")}</p>
              </div>
            )}
          </div>
        );
      })()}
      <p className="mt-2 text-[11px] text-dim">Reads the ZIP only. It says nothing about native gameplay.</p>
    </div>
  );
}

function DiffList({ title, rows, sign }: { title: string; rows: BuildDiff["added"]; sign: "+" | "-" | "~" }) {
  if (!rows.length) return null;
  const color = sign === "+" ? "text-accent" : sign === "-" ? "text-danger" : "text-warn";
  return (
    <details open={rows.length <= 12}>
      <summary className="cursor-pointer text-xs text-muted select-none hover:text-text">{title} · {rows.length}</summary>
      <ul className="mt-1 mb-1.5 font-mono text-[11px] leading-relaxed">
        {rows.slice(0, 300).map((r) => (
          <li key={r.name} className="flex gap-2">
            <span className={color}>{sign}</span>
            <span className="min-w-0 flex-1 truncate text-muted" title={r.name}>{r.name}</span>
            <span className="shrink-0 text-dim">{sign === "~" ? `${formatBytes(r.before)} → ${formatBytes(r.after)}` : formatBytes(sign === "+" ? r.after : r.before)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What changed from the older build to the newer one. */
export function CompareView({ diff }: { diff: BuildDiff }) {
  const tests = [...diff.added, ...diff.changed, ...diff.removed].filter((r) => /(^|\/)(tests?|spec)\/|(^|\/)test_[^/]*\.lua$/i.test(r.name)).length;
  const delta = diff.bytesAfter - diff.bytesBefore;
  return (
    <div className="rounded-lg border border-line bg-ink p-2.5">
      <div className="mb-1.5 font-mono text-[11px] break-all text-muted">{diff.older} → {diff.newer}</div>
      <div className="mb-2 flex flex-wrap gap-x-3 text-[11px] text-dim">
        <span className="text-accent">+{diff.added.length}</span><span className="text-warn">~{diff.changed.length}</span><span className="text-danger">-{diff.removed.length}</span>
        <span>{diff.unchanged} unchanged</span>
        <span>{delta >= 0 ? "+" : "-"}{formatBytes(Math.abs(delta))} unpacked</span>
        {tests > 0 && <span>{tests} test {tests === 1 ? "file" : "files"} touched</span>}
      </div>
      {diff.added.length + diff.changed.length + diff.removed.length === 0 ? <p className="text-xs text-dim">Same files, same contents.</p> : (
        <>
          <DiffList title="Changed" rows={diff.changed} sign="~" />
          <DiffList title="Added" rows={diff.added} sign="+" />
          <DiffList title="Removed" rows={diff.removed} sign="-" />
        </>
      )}
    </div>
  );
}

const STATUS: Array<{ s: AcceptanceStatus; label: string; cls: string }> = [
  { s: "pending", label: "Pending", cls: "text-muted" },
  { s: "pass", label: "Passed", cls: "text-accent" },
  { s: "fail", label: "Failed", cls: "text-danger" },
  { s: "skip", label: "Not needed", cls: "text-dim" },
];
const newId = () => `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Native acceptance checks for the project: only you tick these, after testing in game. */
export function AcceptanceSection({ projectId, items, version, className, heading }: {
  projectId: string; items?: Item[]; version?: string | null; className: string; heading: string;
}) {
  const [list, setList] = useState<AcceptanceItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [hideDone, setHideDone] = useState(false);
  const [send, setSend] = useState(() => prefs.sendAcceptance(projectId));
  useEffect(() => { setSend(prefs.sendAcceptance(projectId)); }, [projectId]);
  useEffect(() => { setList(null); api.acceptanceGet(projectId).then(setList).catch((e) => setError(errText(e))); }, [projectId]);
  const save = useCallback((next: AcceptanceItem[]) => {
    setList(next);
    api.acceptanceSave(projectId, next).then(setList).catch((e) => setError(errText(e)));
  }, [projectId]);
  const lastAnswer = useMemo(() => {
    for (let i = (items ?? []).length - 1; i >= 0; i--) { const it = items![i]; if (it.kind === "assistant" && !it.note && it.text) return it.text; }
    return "";
  }, [items]);
  const suggestions = useMemo(() => {
    const have = new Set((list ?? []).map((x) => x.text.toLowerCase()));
    return acceptanceCandidates(stillOpen(lastAnswer)).filter((s) => !have.has(s.toLowerCase()));
  }, [lastAnswer, list]);
  const add = (text: string) => {
    if (!list || !text.trim()) return;
    save([...list, { id: newId(), text: text.trim(), status: "pending", note: "", version: "", updatedAt: Date.now() }]);
  };
  const set = (id: string, patch: Partial<AcceptanceItem>) => list && save(list.map((x) => x.id === id ? { ...x, ...patch, updatedAt: Date.now() } : x));
  const shown = (list ?? []).filter((x) => !hideDone || x.status === "pending" || x.status === "fail");
  const counts = (list ?? []).reduce((m, x) => ({ ...m, [x.status]: (m[x.status] ?? 0) + 1 }), {} as Record<string, number>);
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={`${heading} mb-0 flex-1`}>Native acceptance</h3>
        {list && list.length > 0 && (
          <button className="text-[11px] text-dim hover:text-muted" onClick={() => setHideDone(!hideDone)}>{hideDone ? "Show all" : "Hide done"}</button>
        )}
      </div>
      {!list ? <p className="text-[13px] text-dim">{error ?? "…"}</p> : (
        <>
          {list.length > 0 && (
            <p className="mb-2 text-[11px] text-dim">
              {counts.pass ?? 0} passed · {counts.pending ?? 0} pending{counts.fail ? ` · ${counts.fail} failed` : ""} — tick these yourself after testing in game.
            </p>
          )}
          <ul className="flex flex-col gap-1.5">
            {shown.map((x) => (
              <li key={x.id} className="group rounded-lg border border-line px-2.5 py-1.5">
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 text-[13px]">{x.text}</span>
                  <button aria-label={`Remove ${x.text}`} className="shrink-0 text-dim opacity-0 group-hover:opacity-100 hover:text-danger" onClick={() => save(list.filter((y) => y.id !== x.id))}><IconX className="h-3 w-3" /></button>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  {STATUS.map((o) => (
                    <button key={o.s} onClick={() => set(x.id, { status: o.s, version: o.s === "pending" ? "" : version ?? x.version })}
                      className={`rounded-full px-2 py-0.5 text-[11px] ${x.status === o.s ? `bg-raised ${o.cls}` : "text-dim hover:text-muted"}`}>{o.label}</button>
                  ))}
                  {x.status !== "pending" && <span className="ml-auto text-[10px] text-dim">{x.version ? `${x.version} · ` : ""}{formatAgo(x.updatedAt)}</span>}
                </div>
                {x.status === "fail" && (
                  <input defaultValue={x.note} placeholder="What went wrong (kept with the check)" aria-label="Failure note"
                    onBlur={(e) => { if (e.target.value !== x.note) set(x.id, { note: e.target.value }); }}
                    className="mt-1.5 w-full rounded-md border border-line bg-ink px-2 py-1 text-xs outline-none focus:border-[#333]" />
                )}
              </li>
            ))}
          </ul>
          {suggestions.length > 0 && (
            <div className="mt-2">
              <div className="mb-1 text-[11px] text-dim">From the last answer's “Still open”:</div>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((s) => <button key={s} className={btn} onClick={() => add(s)}>+ {s}</button>)}
                {suggestions.length > 1 && <button className={btn} onClick={() => list && save([...list, ...suggestions.map((s) => ({ id: newId(), text: s, status: "pending" as const, note: "", version: "", updatedAt: Date.now() }))])}>Add all</button>}
              </div>
            </div>
          )}
          <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add(draft); setDraft(""); }}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a check (e.g. LTN dedicated up/down)" aria-label="New acceptance check"
              className="min-w-0 flex-1 rounded-lg border border-line bg-ink px-2.5 py-1 text-xs outline-none focus:border-[#333]" />
            <button type="submit" className={btn} disabled={!draft.trim()}>Add</button>
          </form>
          <label className="mt-2.5 flex items-start gap-2 text-[11px] text-muted" title="Off by default; Forgeworks AI does not send this">
            <input type="checkbox" className="mt-0.5 accent-[#22c55e]" checked={send} onChange={(e) => { setSend(e.target.checked); prefs.setSendAcceptance(projectId, e.target.checked); }} />
            <span>Send this list with development turns (cont) from this app, so reports show what you actually passed in game.</span>
          </label>
          {error && <p className="mt-1 text-xs text-danger">{error}</p>}
        </>
      )}
    </section>
  );
}

/** Calls, failures and times per bridge tool in this chat, with anything that looks wrong first. */
export function HealthSection({ items, title, className, heading }: { items: Item[]; title: string; className: string; heading: string }) {
  const rows = useMemo(() => bridgeHealth(items), [items]);
  const [copied, setCopied] = useState(false);
  const anyFailed = rows.some((r) => r.failed > 0);
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={`${heading} mb-0 flex-1`}>Bridge tools in this chat</h3>
        {anyFailed && (
          <button className="text-[11px] text-muted hover:text-text" title="Copy every failed bridge call with its arguments and output, as Markdown"
            onClick={() => { void navigator.clipboard?.writeText(failureReport(items, title)); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
            {copied ? "Copied" : "Copy failure report"}
          </button>
        )}
      </div>
      {rows.length === 0 ? <p className="text-[13px] text-dim">No bridge calls yet.</p> : (
        <table className="w-full text-xs">
          <thead><tr className="text-left text-[10px] tracking-wide text-dim uppercase">
            <th className="pb-1 font-medium">Tool</th><th className="pb-1 text-right font-medium">Calls</th><th className="pb-1 text-right font-medium">Failed</th><th className="pb-1 text-right font-medium">Slowest</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.tool} className="align-top" title={r.flag ?? undefined}>
                <td className="py-0.5 pr-2">
                  <span className="font-mono text-muted">{r.tool.replace(/^factorio_/, "")}</span>
                  {r.flag && <span className="block text-[10px] text-warn">{r.flag}</span>}
                </td>
                <td className="py-0.5 text-right text-muted">{r.calls}</td>
                <td className={`py-0.5 text-right ${r.failed ? "text-danger" : "text-dim"}`}>{r.failed}{r.skipped ? <span className="text-dim"> +{r.skipped}s</span> : null}</td>
                <td className={`py-0.5 text-right font-mono ${r.maxMs >= 30_000 ? "text-warn" : "text-dim"}`}>{(r.maxMs / 1000).toFixed(1)}s</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 0 && <p className="mt-1.5 text-[10px] text-dim">+Ns = skipped by the Guard as a repeat, not a failure.</p>}
    </section>
  );
}

/** Lua host test results across this project's chats, per kit, oldest to newest. */
export function TestHistorySection({ projectId, onOpenChat, className, heading }: { projectId: string; onOpenChat?: (id: string) => void; className: string; heading: string }) {
  const [state, setState] = useState<{ loading?: boolean; done?: number; of?: number; runs?: LuaRun[]; error?: string }>({});
  const load = async () => {
    setState({ loading: true, done: 0 });
    try {
      const [sessions, projects] = await Promise.all([api.listSessions(), api.listProjects()]);
      const chats = chatsFor(sessions, projects, projectId).slice(0, 60);
      const runs: LuaRun[] = [];
      let done = 0;
      for (let i = 0; i < chats.length; i += 4) {
        const batch = chats.slice(i, i + 4);
        const loaded = await Promise.all(batch.map((c) => api.loadSession(c.id).then((t) => luaRuns(t, c.id, c.title ?? "Untitled chat")).catch(() => [])));
        loaded.forEach((r) => runs.push(...r));
        done += batch.length;
        setState({ loading: true, done, of: chats.length });
      }
      setState({ runs });
    } catch (e) { setState({ error: errText(e) }); }
  };
  const kits = useMemo(() => historyByKit(state.runs ?? []), [state.runs]);
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={`${heading} mb-0 flex-1`}>Lua test history</h3>
        <button className={btn} disabled={state.loading} onClick={() => void load()}>{state.loading ? `Reading ${state.done ?? 0}/${state.of ?? "…"}` : state.runs ? "Refresh" : "Load"}</button>
      </div>
      {state.error && <p className="text-xs text-danger">{state.error}</p>}
      {!state.runs && !state.loading && <p className="text-[13px] text-dim">factorio_lua_tests results from this project's chats (last 60), per kit, so you can see when a test started failing.</p>}
      {state.runs && kits.length === 0 && <p className="text-[13px] text-dim">No Lua test runs found in this project's chats.</p>}
      <div className="flex flex-col gap-3">
        {kits.map((k) => {
          const last = k.runs[k.runs.length - 1];
          return (
            <div key={k.kit}>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={k.kit}>{k.kit}</span>
                <span className={`shrink-0 text-[11px] ${last.ok ? "text-accent" : "text-danger"}`}>{last.passed}/{last.total}{last.version ? ` · ${last.version}` : ""}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-[3px]" role="list" aria-label={`Runs of ${k.kit}, oldest first`}>
                {k.runs.slice(-80).map((r, i) => (
                  <button key={i} role="listitem" onClick={() => onOpenChat?.(r.sessionId)}
                    title={`${new Date(r.at).toLocaleString()} · ${r.passed}/${r.total}${r.version ? ` · ${r.version}` : ""}${r.failedCase ? ` · failed: ${r.failedCase}` : ""}${r.cached ? " · cached" : ""}\n${r.title}`}
                    className={`h-3.5 w-2 rounded-[2px] ${r.ok ? "bg-accent/80 hover:bg-accent" : "bg-danger/80 hover:bg-danger"} ${r.cached ? "opacity-50" : ""}`} />
                ))}
              </div>
              <p className="mt-1 text-[11px] text-dim">
                {k.failingSince
                  ? <>Failing since {formatAgo(k.failingSince.at)}{k.failingSince.version ? ` (${k.failingSince.version})` : ""}{k.failingSince.failedCase ? ` · ${k.failingSince.failedCase}` : ""}{k.lastPass ? ` · last passed ${formatAgo(k.lastPass.at)}` : " · never passed here"}</>
                  : <>{k.runs.length} {k.runs.length === 1 ? "run" : "runs"} · passing</>}
              </p>
            </div>
          );
        })}
      </div>
      {kits.length > 0 && <p className="mt-2 text-[10px] text-dim">Host Lua only; faded = cached result. Click a run to open its chat.</p>}
    </section>
  );
}

type Line = { category: string; text: string };

/** A change line about tests only (players don't need it in the changelog). */
function isTestChange(b: string): boolean {
  return /(^|[\s`(])(tests?|spec)\/|(^|[\s/`])test_[\w-]*\.lua|\b(regression|test) cases?\b|^(new |added )?tests?\b/i.test(b);
}

/** Drafts the changelog.txt block for a version from the last answer's Changes, for you to edit and insert. */
export function ChangelogSection({ projectId, items, version, className, heading }: { projectId: string; items?: Item[]; version: string | null; className: string; heading: string }) {
  const [open, setOpen] = useState(false);
  const [ver, setVer] = useState(version ?? "");
  const [lines, setLines] = useState<Line[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  const [copied, setCopied] = useState(false);
  const date = new Date().toISOString().slice(0, 10);
  const draft = () => {
    let text = "";
    for (let i = (items ?? []).length - 1; i >= 0; i--) { const it = items![i]; if (it.kind === "assistant" && !it.note && /changes/i.test(it.text)) { text = it.text; break; } }
    const bullets = sectionBullets(text, /^(changes|what changed|changed)$/i)
      .filter((b) => !isTestChange(b))
      .map((b) => b.replace(/^[\w./-]+\.(lua|json|cfg|txt)\s*:\s*/i, "").replace(/^[\w./-]+\.(lua|json|cfg|txt)\s*/i, ""));
    setLines(bullets.length ? bullets.map((t) => ({ category: categoryFor(t), text: t })) : [{ category: "Changes", text: "" }]);
    setVer(version ?? ver);
    setOpen(true);
    setMsg({});
    api.changelogTargets(projectId).then((t) => { setTargets(t); setTarget((cur) => cur || t.find((x) => version && x.includes(`_${version}/`)) || t[0] || ""); }).catch(() => setTargets([]));
  };
  const entry = changelogEntry(ver.trim() || "0.0.0", date, lines);
  const insert = async () => {
    setMsg({});
    try { await api.changelogInsert(projectId, target, entry); setMsg({ ok: `Added to ${target}` }); }
    catch (e) { setMsg({ error: errText(e) }); }
  };
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={`${heading} mb-0 flex-1`}>Changelog</h3>
        <button className={btn} onClick={draft}>{open ? "Draft again" : "Draft from last answer"}</button>
      </div>
      {!open ? <p className="text-[13px] text-dim">Writes the changelog.txt block for a version from the last answer's Changes (tests left out), in Factorio's layout, for you to edit.</p> : (
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-xs text-muted">Version
            <input value={ver} onChange={(e) => setVer(e.target.value)} className="w-28 rounded-md border border-line bg-ink px-2 py-1 font-mono text-xs outline-none focus:border-[#333]" />
            <span className="text-dim">Date {date}</span>
          </label>
          {lines.map((l, i) => (
            <div key={i} className="rounded-lg border border-line p-1.5">
              <div className="mb-1 flex items-center gap-1.5">
                <Select label="Category" value={l.category} onChange={(v) => setLines(lines.map((x, j) => j === i ? { ...x, category: v } : x))} className="w-40 text-xs">
                  {CHANGELOG_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
                <button aria-label="Remove line" className="ml-auto text-dim hover:text-danger" onClick={() => setLines(lines.filter((_, j) => j !== i))}><IconX className="h-3 w-3" /></button>
              </div>
              <textarea value={l.text} rows={2} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                className="w-full resize-y rounded-md border border-line bg-ink px-2 py-1 text-xs outline-none focus:border-[#333]" />
            </div>
          ))}
          <button className="self-start text-[11px] text-muted hover:text-text" onClick={() => setLines([...lines, { category: "Changes", text: "" }])}>+ Line</button>
          <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-ink p-2 font-mono text-[11px] whitespace-pre text-muted select-text">{entry}</pre>
          <div className="flex flex-wrap items-center gap-1.5">
            <button className={btn} onClick={() => { void navigator.clipboard?.writeText(entry); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy"}</button>
            {targets.length > 0 ? (
              <>
                <Select label="changelog.txt to add it to" value={target} onChange={setTarget} className="min-w-0 flex-1 text-xs">
                  {targets.map((t) => <option key={t} value={t}>{t.split("/").slice(-3).join("/")}</option>)}
                </Select>
                <button className={btn} disabled={!target || !lines.some((l) => l.text.trim())} onClick={() => void insert()}>Add to top</button>
              </>
            ) : <span className="text-[11px] text-dim">No changelog.txt in this project's mod folders; copy it instead.</span>}
          </div>
          {msg.ok && <p className="text-xs text-accent">{msg.ok}</p>}
          {msg.error && <p className="text-xs text-danger">{msg.error}</p>}
        </div>
      )}
    </section>
  );
}

/** The project's mod graphics, with 2.x size checks and the sprite viewer. */
export function GraphicsSection({ projectId, className, heading }: { projectId: string; className: string; heading: string }) {
  const [files, setFiles] = useState<api.GfxFile[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const load = async () => {
    setLoading(true); setError(null);
    try { setFiles(await api.graphicsList(projectId)); } catch (e) { setError(errText(e)); }
    setLoading(false);
  };
  const rows = useMemo(() => (files ?? []).map((f) => ({ ...f, issues: graphicsIssues(f.rel, f.width, f.height, f.bytes, f.depth) }))
    .filter((f) => (!onlyIssues || f.issues.some((i) => i.level === "warn")) && (!filter || f.rel.toLowerCase().includes(filter.toLowerCase()))), [files, onlyIssues, filter]);
  const warned = (files ?? []).filter((f) => graphicsIssues(f.rel, f.width, f.height, f.bytes, f.depth).some((i) => i.level === "warn")).length;
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className={`${heading} mb-0 flex-1`}>Graphics</h3>
        <button className={btn} disabled={loading} onClick={() => void load()}>{loading ? "Reading…" : files ? "Refresh" : "Load"}</button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      {!files && !loading && <p className="text-[13px] text-dim">PNGs in this project's graphics folders, checked against 2.x sizes (64 px icons and mipmap strips, 8192 px limit, leftover hr- files). Open one to see frames, mipmaps or its place on the tile grid.</p>}
      {files && (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-dim">
            <span>{files.length} {files.length === 1 ? "image" : "images"}{warned ? <span className="text-warn"> · {warned} to look at</span> : ""}</span>
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter graphics"
              className="ml-auto w-28 rounded-md border border-line bg-ink px-2 py-0.5 text-xs outline-none focus:border-[#333]" />
            <label className="flex items-center gap-1"><input type="checkbox" className="accent-[#22c55e]" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> problems only</label>
          </div>
          <ul className="flex max-h-80 flex-col overflow-auto">
            {rows.slice(0, 400).map((f) => {
              const warn = f.issues.find((i) => i.level === "warn");
              return (
                <li key={f.path}>
                  <button onClick={() => setOpen(f.path)} title={f.issues.map((i) => i.text).join("\n") || f.rel}
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-xs hover:bg-raised">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${warn ? "bg-warn" : "bg-accent/60"}`} />
                    <span className="min-w-0 flex-1 truncate font-mono text-muted">{f.rel}</span>
                    <span className="shrink-0 font-mono text-[10px] text-dim">{f.width}×{f.height}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {rows.length > 400 && <p className="mt-1 text-[11px] text-dim">Showing 400 of {rows.length}; filter to narrow.</p>}
        </>
      )}
      {open && <ImageDialog path={open} sessionId={null} projectId={projectId} onClose={() => setOpen(null)} />}
    </section>
  );
}
