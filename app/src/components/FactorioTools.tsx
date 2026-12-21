import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../api";
import type { AcceptanceItem, AcceptanceStatus, BuildDiff, Release } from "../api";
import * as prefs from "../prefs";
import { acceptanceCandidates, bridgeHealth, failureReport, stillOpen } from "../factorio";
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
