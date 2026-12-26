import { useCallback, useEffect, useState } from "react";
import * as api from "../api";
import type { FactorioPanel as PanelData } from "../api";
import { BRIDGE_MODES, buildTurn, withBridgeMode, type BridgeMode, type BuiltTurn } from "../development";
import type { Item } from "../model";
import { formatAgo, formatBytes, type ObjectiveRecord, type Project } from "../projects";
import { IconCheck } from "../icons";
import * as prefs from "../prefs";
import { Select } from "./Select";
import { ZipCard } from "./Message";
import { AcceptanceSection, ChangelogSection, CompareView, GraphicsSection, HealthSection, TestHistorySection } from "./FactorioTools";
import type { BuildDiff } from "../api";

export type TurnInfo = BuiltTurn & { at: number };

const section = "rounded-xl border border-line bg-panel/60 p-3.5";
const heading = "mb-2 text-[11px] font-medium tracking-wide text-dim uppercase";

function Row({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-[13px]">
      <span className="mt-0.5 flex w-4 shrink-0 justify-center">
        {on ? <IconCheck className="h-3.5 w-3.5 text-accent" /> : <span className="mt-1.5 block h-px w-2.5 bg-dim" />}
      </span>
      <span className={`min-w-0 flex-1 ${on ? "text-text" : "text-dim"}`}>{children}</span>
    </li>
  );
}

/** What a turn carried besides what was typed. */
export function TurnSummary({ t }: { t: BuiltTurn }) {
  const kind = t.development ? "Development continuation" : t.resume ? "Continuation outside a development chat" : t.prefix ? "Project message" : "Plain message";
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-xs ${t.development ? "bg-accent-strong/30 text-accent" : "bg-raised text-muted"}`}>{kind}</span>
        {t.route && <span className="rounded-full border border-line px-2.5 py-0.5 font-mono text-[11px] text-muted">{t.route.slice(1, -1)}</span>}
      </div>
      <ul className="flex flex-col gap-1">
        <Row on={t.parts.instructions}>Continuation instructions and report layout</Row>
        <Row on={!!t.route}>Factorio 2.1 bridge guidance</Row>
        <Row on={t.parts.guardHistory}>Guard: recent project tool activity</Row>
        <Row on={t.parts.guardMemo}>Guard: the last turn here was stopped for repetition</Row>
        <Row on={t.parts.previous}>Earlier ZIP inputs from this chat</Row>
        <Row on={t.parts.lessons > 0}>{t.parts.lessons} project {t.parts.lessons === 1 ? "lesson" : "lessons"}</Row>
        <Row on={t.sourceNames.length > 0}>
          {t.sourceNames.length} source {t.sourceNames.length === 1 ? "excerpt" : "excerpts"}
          {t.sourceNames.length > 0 && (
            <span className="mt-1 block font-mono text-[11px] leading-relaxed text-dim">
              {t.sourceNames.map((n) => <span key={n} className="block truncate" title={n}>{n}</span>)}
            </span>
          )}
        </Row>
      </ul>
      {t.prefix && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted select-none hover:text-text">Added before the message · {t.prefix.length.toLocaleString()} characters</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-ink p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted select-text">{t.prefix}</pre>
        </details>
      )}
    </div>
  );
}

export function DevelopmentTab({ sessionId, project, last }: { sessionId: string | null; project: Project | null; last: TurnInfo | undefined }) {
  const [preview, setPreview] = useState<BuiltTurn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => { setPreview(null); setError(null); }, [sessionId, project?.id]);
  const run = async () => {
    setLoading(true); setError(null);
    try {
      const ctx = await api.turnContext("", sessionId, project?.id ?? null);
      const turns = sessionId ? await api.loadSession(sessionId).catch(() => []) : [];
      setPreview(buildTurn("cont", ctx, sessionId, { turns }));
    } catch (e) { setError(String(e)); }
    setLoading(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <section className={section}>
        <h3 className={heading}>Last message from this app</h3>
        {last ? (
          <>
            <TurnSummary t={last} />
            <p className="mt-2 text-[11px] text-dim">Sent {formatAgo(last.at)}</p>
          </>
        ) : <p className="text-[13px] text-dim">Nothing sent from this app in this chat yet.</p>}
      </section>
      <section className={section}>
        <div className="flex items-center gap-2">
          <h3 className={`${heading} mb-0 flex-1`}>If you send “cont” now</h3>
          <button onClick={run} disabled={loading} className="rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50">
            {loading ? "Reading…" : preview ? "Refresh" : "Preview"}
          </button>
        </div>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        {preview ? <div className="mt-3"><TurnSummary t={preview} /></div>
          : <p className="mt-2 text-[13px] text-dim">Shows what a continuation would carry here, without sending anything.</p>}
      </section>
      <p className="px-1 text-[11px] leading-relaxed text-dim">
        A message whose last line is cont, continue, resume, go or max batch, in a project chat, is sent as a development continuation, with the same text Forgeworks AI adds.
      </p>
    </div>
  );
}

const modeText = (mode: string) => mode === "off"
  ? "Development turns carry no Factorio routing or bridge guidance."
  : `Development turns are tagged [Forgeworks local Factorio ${mode}] and carry the Factorio 2.1 bridge guidance.`;

/** Kits, builds, objectives and the bridge route for a project; with `items`, this chat's Factorio calls too. */
export function FactorioPanel({ project, items, onChanged, wide, chatTitle, onOpenChat }: { project: Project | null; items?: Item[]; onChanged: () => void; wide?: boolean; chatTitle?: string; onOpenChat?: (id: string) => void }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [objectives, setObjectives] = useState<ObjectiveRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [allBuilds, setAllBuilds] = useState(false);
  const [diff, setDiff] = useState<{ at: string; d?: BuildDiff; error?: string } | null>(null);
  const compare = async (newer: string, older: string) => {
    if (!project) return;
    setDiff({ at: newer });
    try {
      const [a, b] = await Promise.all([api.verifyBuild(project.id, older), api.verifyBuild(project.id, newer)]);
      setDiff({ at: newer, d: await api.buildCompare(a.token, b.token) });
    } catch (e) { setDiff({ at: newer, error: String(e) }); }
  };
  const load = useCallback(() => {
    if (!project) return;
    setError(null);
    api.factorioPanel(project.id).then(setData).catch((e) => setError(String(e)));
    api.projectObjectives(project.id).then(setObjectives).catch(() => setObjectives([]));
  }, [project?.id, project?.instructions]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setData(null); setAllBuilds(false); load(); }, [load]);


  if (!project) {
    return <p className="px-1 text-[13px] text-dim">This chat is not in a project. Kits, builds and the bridge route come from a project; move the chat into one from the header.</p>;
  }
  const setMode = async (value: string) => {
    try {
      await api.saveProject({ id: project.id, instructions: withBridgeMode(project.instructions, value ? (value as BridgeMode) : null) });
      onChanged();
    } catch (e) { setError(String(e)); }
  };
  const mode = data?.bridge ?? "off";
  const builds = data ? (allBuilds ? data.builds : data.builds.slice(0, 4)) : [];
  return (
    <div className={`flex flex-col gap-3 ${wide ? "lg:grid lg:grid-cols-2 lg:items-start" : ""}`}>
      <section className={section}>
        <h3 className={heading}>Bridge route</h3>
        <Select label="Bridge route for development turns" value={data?.bridgeExplicit ? data.bridge : ""} onChange={(v) => void setMode(v)} className="w-full text-[13px]">
          <option value="">From the project name ({/factorio/i.test(project.name) ? "auto" : "off"})</option>
          {BRIDGE_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
        </Select>
        <p className="mt-2 text-xs text-muted">{data ? modeText(mode) : "…"}</p>
        <p className="mt-1 text-[11px] text-dim">Saved as a “Forgeworks bridge:” line in the project instructions, which Forgeworks AI reads too.</p>
      </section>

      <AcceptanceSection projectId={project.id} items={items} className={section} heading={heading}
        version={data?.builds[0] ? /_(\d+\.\d+\.\d+)\.zip$/i.exec(data.builds[0].name)?.[1] ?? null : null} />

      <section className={section}>
        <h3 className={heading}>Test kits</h3>
        {!data ? <p className="text-[13px] text-dim">{error ?? "Loading…"}</p>
          : !data.workspace ? <p className="text-[13px] text-dim">No bridge workspace (a folder with Factorio-Mods/Tests) holds this project's folder.</p>
          : data.kits.length === 0 ? <p className="text-[13px] text-dim">No kits under Factorio-Mods/Tests for this folder.</p>
          : (
            <ul className="flex flex-col gap-2">
              {data.kits.map((k) => (
                <li key={k.path} className="rounded-lg border border-line px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={k.path}>{k.name}</span>
                    <span className="shrink-0 text-[11px] text-dim">{formatAgo(k.updatedAt)}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-muted">
                    {k.mods.length ? k.mods.map((m) => `${m.name || m.folder} ${m.version}${m.factorioVersion ? ` · Factorio ${m.factorioVersion}` : ""}`).join(", ") : "No mod sources"}
                  </div>
                  <div className="mt-0.5 flex gap-3 text-[11px] text-dim">
                    <span>{k.tests} Lua {k.tests === 1 ? "test" : "tests"}</span>
                    <span className={k.sourceRecord ? "" : "text-warn"}>{k.sourceRecord ? "Source record" : "No source record"}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className={section}>
        <h3 className={heading}>Bridge builds</h3>
        {!data ? <p className="text-[13px] text-dim">…</p>
          : data.builds.length === 0 ? <p className="text-[13px] text-dim">No builds of this project's mods in Factorio-Mods/Builds yet.</p>
          : (
            <div className="flex flex-col gap-2">
              {builds.map((b) => {
                // The next older build of the same mod, to compare with.
                const mod = b.name.replace(/_\d+\.\d+\.\d+\.zip$/i, "");
                const older = data.builds.find((o) => o.updatedAt < b.updatedAt && o.name.replace(/_\d+\.\d+\.\d+\.zip$/i, "") === mod);
                return (
                  <div key={b.path}>
                    <div className="mb-1 flex items-center gap-2 px-1 text-[11px] text-dim">
                      <span className="flex-1">{formatAgo(b.updatedAt)} · {formatBytes(b.bytes)}</span>
                      <button className="text-muted hover:text-text" title="Open the folder with this build" onClick={() => api.revealBuild(project.id, b.path).catch((e) => setError(String(e)))}>Folder</button>
                      {older && <button className="text-muted hover:text-text" title={`Compare with ${older.name} (${formatAgo(older.updatedAt)})`}
                        onClick={() => diff?.at === b.path ? setDiff(null) : void compare(b.path, older.path)}>{diff?.at === b.path ? "Hide changes" : "Changes since previous"}</button>}
                    </div>
                    <ZipCard file={b.path} sessionId={null} verify={() => api.verifyBuild(project.id, b.path)} />
                    {diff?.at === b.path && (
                      <div className="mt-1.5">
                        {diff.d ? <CompareView diff={diff.d} /> : diff.error ? <p className="text-xs text-danger">{diff.error}</p> : <p className="text-xs text-dim">Checking both builds…</p>}
                      </div>
                    )}
                  </div>
                );
              })}
              {data.builds.length > 4 && (
                <button onClick={() => setAllBuilds(!allBuilds)} className="self-start text-xs text-muted hover:text-text">
                  {allBuilds ? "Show fewer" : `Show all ${data.builds.length}`}
                </button>
              )}
            </div>
          )}
      </section>

      <GraphicsSection projectId={project.id} className={section} heading={heading} />
      <TestHistorySection projectId={project.id} onOpenChat={onOpenChat} className={section} heading={heading} />
      <ChangelogSection projectId={project.id} items={items} className={section} heading={heading}
        version={data?.builds[0] ? /_(\d+\.\d+\.\d+)\.zip$/i.exec(data.builds[0].name)?.[1] ?? null : null} />

      <section className={section}>
        <h3 className={heading}>Objectives</h3>
        <CheckpointToggle projectId={project.id} />
        {objectives.length === 0 ? <p className="text-[13px] text-dim">None saved. The agent saves them with factorio_checkpoint.</p> : (
          <div className="flex flex-col gap-3">
            {objectives.map((r) => (
              <div key={r.project}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={r.project}>{r.project}</span>
                  <span className="shrink-0 text-[11px] text-dim">{formatAgo(r.updatedAt)}</span>
                </div>
                <ol className="mt-1.5 flex list-decimal flex-col gap-1 pl-5 text-[13px]">
                  {r.objectives.map((o, i) => <li key={i}>{o}</li>)}
                </ol>
              </div>
            ))}
          </div>
        )}
      </section>

      {items && <HealthSection items={items} title={chatTitle ?? "this chat"} className={section} heading={heading} />}
      {error && data && <p className="text-xs text-danger">{error}</p>}
      <button onClick={load} className="self-start px-1 text-xs text-muted hover:text-text lg:col-span-2">Refresh</button>
    </div>
  );
}

/** Whether `cont` turns carry the newest saved checkpoint (on by default). */
function CheckpointToggle({ projectId }: { projectId: string }) {
  const [on, setOn] = useState(() => prefs.sendCheckpoint(projectId));
  useEffect(() => { setOn(prefs.sendCheckpoint(projectId)); }, [projectId]);
  return (
    <label className="mb-2 flex cursor-pointer items-center gap-2 text-xs text-muted" title="A new or compacted chat then resumes from the saved objectives instead of starting over">
      <input type="checkbox" className="accent-[#22c55e]" checked={on}
        onChange={(e) => { prefs.setSendCheckpoint(projectId, e.target.checked); setOn(e.target.checked); }} />
      Resume from the saved checkpoint in development turns (cont)
    </label>
  );
}
