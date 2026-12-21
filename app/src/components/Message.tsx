import { memo, useEffect, useState } from "react";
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
import { failures, isZip, toolName } from "../model";
import { saveZip, verifyZip, type Delivery } from "../api";
import { formatBytes } from "../projects";
import { splitAttachments } from "../attachments";
import { IconCheck, IconChevron, IconFile, IconX } from "../icons";

const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-fw">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false, languages: LANGUAGES, aliases: { bash: ['sh', 'shell'], javascript: ['js', 'mjs', 'cjs'], typescript: ['ts', 'tsx'], ini: ['toml', 'cfg'], xml: ['html'] } }]]}
        components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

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
        {st.s === "ok" && <button className={btn} disabled={st.saving} onClick={() => void save()}>{st.saving ? "Saving…" : st.saved ? "Save another copy…" : "Save ZIP…"}</button>}
      </div>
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
  return (
    <div className="mt-3 flex flex-col gap-2">
      {files.map((f) => isZip(f) ? <ZipCard key={f} file={f} sessionId={sessionId} turnId={turnId} /> : <PathCard key={f} file={f} />)}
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

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const icon = step.status === "running"
    ? <span className="fw-pulse inline-block h-2 w-2 rounded-full bg-accent" />
    : step.status === "error" ? <IconX className="h-3.5 w-3.5 text-danger" />
    : step.status === "stopped" ? <span className="inline-block h-2 w-2 rounded-[2px] bg-dim" title="Stopped" />
    : <IconCheck className="h-3.5 w-3.5 text-accent" />;
  return (
    <li className="text-[13px]">
      <button className="flex w-full items-center gap-2 py-1 text-left text-muted hover:text-text" onClick={() => setOpen(!open)} disabled={!step.summary}>
        <span className="flex w-4 justify-center">{icon}</span>
        <span className="truncate">{step.line}</span>
        <span className="ml-auto shrink-0 font-mono text-[11px] text-dim">{toolName(step.tool)}<StepTime step={step} /></span>
      </button>
      {open && step.summary && (
        <pre className="mb-2 ml-6 max-h-72 overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted">{step.summary}</pre>
      )}
    </li>
  );
}

function Activity({ steps, live }: { steps: Step[]; live: boolean }) {
  const running = steps.some((s) => s.status === "running");
  const [open, setOpen] = useState(false);
  const failed = failures(steps);
  const expanded = open || (live && running);
  const first = steps.find((s) => s.startedAt != null)?.startedAt;
  const secs = useElapsed(running ? first : undefined);
  return (
    <div className="my-2">
      <button className="flex items-center gap-1.5 text-[13px] text-muted hover:text-text" onClick={() => setOpen(!expanded)}>
        <IconChevron className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} />
        {running ? <span>Working · {steps.length} tool {steps.length === 1 ? "call" : "calls"}{secs != null ? ` · ${secs}s` : ""}</span>
          : <span>Used {steps.length} {steps.length === 1 ? "tool" : "tools"}</span>}
        {failed > 0 && <span className="rounded-full bg-[#2a1212] px-2 py-0.5 text-[11px] text-danger">{failed} failed</span>}
      </button>
      {expanded && <ul className="mt-1 border-l border-line pl-3">{steps.map((s) => <StepRow key={s.id} step={s} />)}</ul>}
    </div>
  );
}

export function MessageView({ item, live, sessionId, onRegenerate, tools }: {
  item: Item; live: boolean; sessionId: string | null; onRegenerate?: () => void;
  /** Actions shown under this message (edit, rewind, versions…). */
  tools?: React.ReactNode;
}) {
  switch (item.kind) {
    case "user": {
      const { caption, files } = splitAttachments(item.text);
      return (
        <div className="group flex flex-col items-end gap-1.5">
          {caption && <div className="max-w-[85%] rounded-2xl bg-accent-strong px-4 py-2.5 whitespace-pre-wrap text-[15px] text-white">{caption}</div>}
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
        <div className={item.note ? "text-muted" : ""}>
          {item.text && <Markdown text={item.text} />}
          {item.streaming && <span className="fw-pulse ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-accent" />}
          {item.attachments?.length ? <Attachments files={item.attachments} sessionId={sessionId} turnId={item.turnId} /> : null}
          {(onRegenerate || tools) && (
            <div className="mt-2 flex items-center gap-1">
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
    case "notice": {
      const tone = item.tone === "error" ? "text-danger" : item.tone === "warn" ? "text-warn" : "text-muted";
      return <div className={`text-[13px] ${tone}`}>{item.text}</div>;
    }
  }
}
