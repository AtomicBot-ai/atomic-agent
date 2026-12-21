import { memo, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import lua from "highlight.js/lib/languages/lua";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

// Languages Forgeworks work uses; the rest stay plain text, keeping the app small.
const LANGUAGES = { bash, css, diff, ini, javascript, json, lua, markdown, python, rust, typescript, xml, yaml };
import type { Item, Step } from "../model";
import { activitySummary, cleanSummary, failures, foldSteps, isZip, skippedStep, stepLabel, toolName } from "../model";
import { saveZip, verifyZip, type Delivery } from "../api";
import { formatBytes } from "../projects";
import { splitAttachments } from "../attachments";
import { splitMentions } from "../mentions";
import { ReleaseView } from "./FactorioTools";
import { ImageDialog, ImageThumb } from "./SpriteViewer";
import { imagePaths, isImage } from "../graphics";
import { IconCheck, IconChevron, IconFile, IconX, IconTools } from "../icons";

const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-fw">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, languages: LANGUAGES, aliases: { bash: ['sh', 'shell'], javascript: ['js', 'mjs', 'cjs'], typescript: ['ts', 'tsx'], ini: ['toml', 'cfg'], xml: ['html'] } }]]}
        components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>, pre: CodeBlock }}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

/** A code block with a Copy button. */
function CodeBlock({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative">
      <pre ref={ref}>{children}</pre>
      <button aria-label="Copy code" onClick={() => { void navigator.clipboard?.writeText(ref.current?.innerText ?? ""); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
        className="absolute top-2 right-2 rounded-md border border-line bg-panel px-2 py-0.5 text-[11px] text-muted opacity-0 group-hover:opacity-100 hover:text-text focus-visible:opacity-100">
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function CopyText({ text, floating }: { text: string; floating?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <button onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
      className={floating ? "absolute top-2 right-2 rounded-md border border-line bg-panel px-2 py-0.5 text-[11px] text-muted opacity-0 group-hover/out:opacity-100 hover:text-text"
        : "rounded-lg px-2 py-1 text-xs text-dim hover:bg-raised hover:text-text"}>{copied ? "Copied" : "Copy"}</button>
  );
}

function PathCard({ file }: { file: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3">
      <IconFile className="h-5 w-5 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{file.split("/").pop()}</div>
        <div className="truncate font-mono text-xs text-dim">{file}</div>
      </div>
      <button className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text"
        onClick={() => { void navigator.clipboard?.writeText(file); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
        {copied ? "Copied" : "Copy path"}
      </button>
    </div>
  );
}

type ZipState =
  | { s: "idle" }
  | { s: "checking" }
  | { s: "ok"; d: Delivery; saved?: string; saving?: boolean; saveError?: string }
  | { s: "error"; message: string };

const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Check failed.");

/** A delivered ZIP. Live replies are checked straight away against this run; stored ones on request. */
export function ZipCard({ file, sessionId, turnId, verify }: {
  file: string;
  sessionId: string | null;
  turnId?: string;
  /** Another way to check it (a build listed in the Factorio panel). */
  verify?: () => Promise<Delivery>;
}) {
  const [st, setSt] = useState<ZipState>(turnId ? { s: "checking" } : { s: "idle" });
  const [release, setRelease] = useState(false);
  const name = file.split("/").pop() || file;
  const check = async (withTurn: boolean) => {
    if (!verify && !sessionId) { setSt({ s: "error", message: "This chat has no folder yet." }); return; }
    setSt({ s: "checking" });
    try { setSt({ s: "ok", d: await (verify ? verify() : verifyZip(sessionId!, file, withTurn ? turnId : null)) }); }
    catch (e) { setSt({ s: "error", message: errText(e) }); }
  };
  useEffect(() => { if (turnId) void check(true); }, [file, sessionId, turnId]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (st.s !== "ok") return;
    setSt({ ...st, saving: true, saveError: undefined });
    try {
      const saved = await saveZip(st.d.token);
      setSt({ ...st, saving: false, saved: saved ?? st.saved });
    } catch (e) { setSt({ ...st, saving: false, saveError: errText(e) }); }
  };
  const btn = "shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text disabled:opacity-50";
  return (
    <div className={`rounded-xl border bg-panel px-4 py-3 ${st.s === "error" ? "border-[#5a2323]" : "border-line"}`} data-zip={st.s}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {st.s === "ok" ? <IconCheck className="h-5 w-5 shrink-0 text-accent" />
          : st.s === "error" ? <IconX className="h-5 w-5 shrink-0 text-danger" />
          : <IconFile className="h-5 w-5 shrink-0 text-accent" />}
        <div className="min-w-[180px] flex-1">
          <div className="text-sm font-medium break-all">{name}</div>
          <div className="truncate text-xs text-dim">
            {st.s === "checking" ? "Checking ZIP…"
              : st.s === "ok" ? `${st.d.count} ${st.d.count === 1 ? "file" : "files"} · ${formatBytes(st.d.bytes)} · CRC checked`
              : st.s === "error" ? <span className="text-danger">{st.message}</span>
              : <span className="font-mono">{file}</span>}
          </div>
        </div>
        {st.s === "idle" && <button className={btn} onClick={() => void check(false)}>Check and save…</button>}
        {st.s === "error" && <button className={btn} onClick={() => void check(Boolean(turnId))}>Check again</button>}
        {st.s === "ok" && <button className={btn} onClick={() => setRelease(!release)} title="Check this ZIP for a STABLE upload: dev files, names, Factorio 2.1, changelog">{release ? "Hide release check" : "Release check"}</button>}
        {st.s === "ok" && <button className={btn} disabled={st.saving} onClick={() => void save()}>{st.saving ? "Saving…" : st.saved ? "Save another copy…" : "Save ZIP…"}</button>}
      </div>
      {st.s === "ok" && release && <div className="mt-2 ml-8"><ReleaseView token={st.d.token} /></div>}
      {st.s === "ok" && (
        <div className="mt-2 ml-8 space-y-1 text-xs">
          {st.saved && <div className="text-accent">Saved to <span className="font-mono">{st.saved}</span></div>}
          {st.saveError && <div className="text-danger">{st.saveError}</div>}
          <details className="text-dim">
            <summary className="cursor-pointer select-none hover:text-muted">SHA-256</summary>
            <div className="mt-1 font-mono break-all select-text">{st.d.sha256}</div>
            <div className="mt-1 font-mono break-all">{st.d.path}</div>
          </details>
        </div>
      )}
    </div>
  );
}

function Attachments({ files, sessionId, turnId }: { files: string[]; sessionId: string | null; turnId?: string }) {
  const rest = files.filter((f) => !isImage(f));
  if (!rest.length) return null;
  return (
    <div className="mt-3 flex flex-col gap-2">
      {rest.map((f) => isZip(f) ? <ZipCard key={f} file={f} sessionId={sessionId} turnId={turnId} /> : <PathCard key={f} file={f} />)}
    </div>
  );
}

/** Images an answer attached or names (sprites the agent rendered, screenshots), as thumbnails that open the viewer. */
function AnswerImages({ text, files, sessionId }: { text: string; files: string[]; sessionId: string | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const paths = [...new Set([...files.filter(isImage), ...imagePaths(text)])].slice(0, 12);
  if (!paths.length || !sessionId) return null;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap gap-2">
        {paths.map((p) => <ImageThumb key={p} path={p} sessionId={sessionId} projectId={null} onOpen={() => setOpen(p)} />)}
      </div>
      {open && <ImageDialog path={open} sessionId={sessionId} projectId={null} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Seconds since `from`, ticking once a second while mounted. */
function useElapsed(from?: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (from == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [from]);
  return from == null ? null : Math.max(0, Math.floor((now - from) / 1000));
}

function StepTime({ step }: { step: Step }) {
  const secs = useElapsed(step.status === "running" ? step.startedAt : undefined);
  if (step.durationMs != null) return <>{` · ${(step.durationMs / 1000).toFixed(1)}s`}</>;
  return secs != null ? <>{` · ${secs}s`}</> : null;
}

function StepRow({ step, count = 1, onToggleGroup, nested = false }: { step: Step; count?: number; onToggleGroup?: () => void; nested?: boolean }) {
  const [open, setOpen] = useState(false);
  const skipped = skippedStep(step);
  const icon = step.status === "running"
    ? <span className="fw-pulse inline-block h-2 w-2 rounded-full bg-accent" />
    : skipped ? <span className="inline-block h-1.5 w-1.5 rounded-full bg-dim" title="Skipped as a repeat" />
    : step.status === "error" ? <IconX className="h-3.5 w-3.5 text-danger" />
    : step.status === "stopped" ? <span className="inline-block h-2 w-2 rounded-[2px] bg-dim" title="Stopped" />
    : <IconCheck className="h-3.5 w-3.5 text-accent" />;
  const { action, server } = stepLabel(step.line);
  const summary = step.summary ? cleanSummary(step.summary) : "";
  const click = count > 1 ? onToggleGroup : summary ? () => setOpen(!open) : undefined;
  return (
    <li className="text-[13px]">
      <button className={`flex w-full items-center gap-2 py-0.5 text-left hover:text-text ${skipped ? "text-dim" : step.status === "error" ? "text-[#e4a0a0]" : "text-muted"}`}
        onClick={click} disabled={!click} title={`${step.line}\n${step.tool}`}>
        <span className="flex w-4 justify-center">{icon}</span>
        <span className="truncate">{action}{skipped && <span className="text-dim"> · skipped, already done this turn</span>}</span>
        {count > 1 && <span className="shrink-0 rounded-full bg-raised px-1.5 text-[11px] text-dim">×{count}</span>}
        <span className="ml-auto shrink-0 font-mono text-[11px] text-dim">{nested || !server ? toolName(step.tool) : server}<StepTime step={step} /></span>
      </button>
      {open && summary && (
        <div className="group/out relative mb-2 ml-6">
          <pre className="max-h-72 overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted select-text">
            {step.args && <span className="mb-2 block text-dim">{step.args}</span>}{summary}
          </pre>
          <CopyText text={`${toolName(step.tool)}${step.args ? `\n${step.args}` : ""}\n\n${summary}`} floating />
        </div>
      )}
    </li>
  );
}

function StepGroup({ group }: { group: Step[] }) {
  const [open, setOpen] = useState(false);
  if (group.length === 1) return <StepRow step={group[0]} />;
  const total = group.reduce((n, s) => n + (s.durationMs ?? 0), 0);
  const head: Step = { ...group[0], durationMs: total, summary: undefined };
  return (
    <>
      <StepRow step={head} count={group.length} onToggleGroup={() => setOpen(!open)} />
      {open && <li><ul className="ml-6 border-l border-line pl-2">{group.map((s) => <StepRow key={s.id} step={s} nested />)}</ul></li>}
    </>
  );
}

function Activity({ steps, live }: { steps: Step[]; live: boolean }) {
  const runningStep = [...steps].reverse().find((s) => s.status === "running");
  const [open, setOpen] = useState(false);
  const failed = failures(steps);
  const skipped = steps.filter(skippedStep).length;
  const secs = useElapsed(runningStep?.startedAt);
  const done = steps.filter((s) => s.status !== "running");
  const summary = done.length ? activitySummary(done) : null;
  return (
    <div className="my-1">
      {(summary || !runningStep) && (
        <button className="group flex max-w-full items-center gap-2 text-left text-[13.5px] text-muted hover:text-text" onClick={() => setOpen(!open)} aria-expanded={open}
          title={`${steps.length} tool ${steps.length === 1 ? "call" : "calls"} — click for the list`}>
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-dim group-hover:text-muted"><IconTools className="h-4 w-4" /></span>
          <span className="truncate">{summary ?? activitySummary(steps)}</span>
          {failed > 0 && <span className="shrink-0 rounded-full bg-[#2a1212] px-2 py-0.5 text-[11px] text-danger">{failed} failed</span>}
          {skipped > 0 && <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-[11px] text-dim">{skipped} skipped</span>}
          <IconChevron className={`h-3.5 w-3.5 shrink-0 text-dim opacity-0 transition group-hover:opacity-100 ${open ? "rotate-90 opacity-100" : ""}`} />
        </button>
      )}
      {open && <ul className="mt-1 mb-1 ml-2 border-l border-line pl-3">{foldSteps(steps).map((g) => <StepGroup key={g[0].id} group={g} />)}</ul>}
      {runningStep && live && (
        <div className="mt-1 flex items-center gap-2 text-[13.5px] text-muted">
          <span className="flex h-4 w-4 shrink-0 items-center justify-center"><span className="fw-pulse h-2 w-2 rounded-full bg-accent" /></span>
          <span className="fw-shimmer truncate">{stepLabel(runningStep.line).action}</span>
          {secs != null && secs >= 3 && <span className="shrink-0 font-mono text-[11px] text-dim">{secs}s</span>}
        </div>
      )}
    </div>
  );
}

const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));

export function MessageView({ item, live, sessionId, onRegenerate, tools }: {
  item: Item; live: boolean; sessionId: string | null; onRegenerate?: () => void;
  /** Actions shown under this message (edit, rewind, versions…). */
  tools?: React.ReactNode;
}) {
  switch (item.kind) {
    case "user": {
      const mentioned = splitMentions(item.text);
      const { caption, files } = splitAttachments(mentioned.text);
      return (
        <div className="group flex flex-col items-end gap-1.5">
          {caption && <div className="max-w-[85%] rounded-2xl bg-accent-strong px-4 py-2.5 whitespace-pre-wrap text-[15px] text-white">{caption}</div>}
          {mentioned.paths.length > 0 && (
            <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
              {mentioned.paths.map((p) => <span key={p} className="rounded-lg border border-line bg-panel px-2 py-0.5 font-mono text-[11px] text-muted">@{p}</span>)}
            </div>
          )}
          {files.length > 0 && (
            <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
              {files.map((f) => (
                <span key={f.path} title={f.path} className="flex items-center gap-1.5 rounded-lg border border-line bg-panel px-2 py-1 text-xs text-muted">
                  <IconFile className="h-3.5 w-3.5 text-accent" />{f.name}<span className="text-dim">{f.size}</span>
                </span>
              ))}
            </div>
          )}
          {item.steered && <span className="mt-1 text-[11px] text-dim">steered into the running turn</span>}
          {tools}
        </div>
      );
    }
    case "assistant":
      return (
        <div className={item.note ? "text-[15px]" : ""} data-answer>
          {item.text && <Markdown text={item.text} />}
          {item.streaming && <span className="fw-pulse ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-accent" />}
          {item.attachments?.length ? <Attachments files={item.attachments} sessionId={sessionId} turnId={item.turnId} /> : null}
          {!item.streaming && <AnswerImages text={item.text} files={item.attachments ?? []} sessionId={sessionId} />}
          {!item.streaming && !item.note && item.text && (
            <div className="mt-2 flex items-center gap-1">
              <CopyText text={item.text} />
              {item.stats && (
                <span className="mr-1 font-mono text-[11px] text-dim" title="Tokens the model read and wrote for this reply">
                  {fmtTokens(item.stats.prompt)} in · {fmtTokens(item.stats.completion)} out{item.stats.tps ? ` · ${item.stats.tps.toFixed(0)} tok/s` : ""}
                </span>
              )}
              {onRegenerate && (
                <button onClick={onRegenerate} title="Take back this answer and ask the same question again"
                  className="rounded-lg px-2 py-1 text-xs text-dim hover:bg-raised hover:text-text">Regenerate</button>
              )}
              {tools}
            </div>
          )}
        </div>
      );
    case "activity":
      return <Activity steps={item.steps} live={live} />;
    case "plan":
      return (
        <div className="rounded-xl border border-line bg-panel/60 px-4 py-3">
          <div className="mb-1.5 text-[11px] font-medium tracking-wide text-dim uppercase">Plan</div>
          <ul className="flex flex-col gap-1 text-[13px]">
            {item.steps.map((st, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="mt-0.5 flex w-4 justify-center">
                  {st.status === "completed" ? <IconCheck className="h-3.5 w-3.5 text-accent" />
                    : st.status === "in_progress" ? <span className="fw-pulse mt-1 inline-block h-2 w-2 rounded-full bg-accent" />
                    : <span className="mt-1.5 inline-block h-1.5 w-1.5 rounded-full border border-dim" />}
                </span>
                <span className={st.status === "completed" ? "text-muted line-through decoration-dim" : "text-text"}>{st.step}</span>
              </li>
            ))}
          </ul>
        </div>
      );
    case "thinking":
      return <div className="border-l-2 border-line pl-3 text-[13px] whitespace-pre-wrap text-dim italic">{item.text}</div>;
    case "notice": {
      const tone = item.tone === "error" ? "text-danger" : item.tone === "warn" ? "text-warn" : "text-muted";
      return <div className={`text-[13px] ${tone}`}>{item.text}</div>;
    }
  }
}
