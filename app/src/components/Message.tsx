import { memo, useState } from "react";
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
import { failures, toolName } from "../model";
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

function Attachments({ files }: { files: string[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <div className="mt-3 flex flex-col gap-2">
      {files.map((f) => (
        <div key={f} className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3">
          <IconFile className="h-5 w-5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{f.split("/").pop()}</div>
            <div className="truncate font-mono text-xs text-dim">{f}</div>
          </div>
          <button className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text"
            onClick={() => { void navigator.clipboard?.writeText(f); setCopied(f); setTimeout(() => setCopied(null), 1500); }}>
            {copied === f ? "Copied" : "Copy path"}
          </button>
        </div>
      ))}
    </div>
  );
}

function StepRow({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const icon = step.status === "running"
    ? <span className="fw-pulse inline-block h-2 w-2 rounded-full bg-accent" />
    : step.status === "error" ? <IconX className="h-3.5 w-3.5 text-danger" /> : <IconCheck className="h-3.5 w-3.5 text-accent" />;
  return (
    <li className="text-[13px]">
      <button className="flex w-full items-center gap-2 py-1 text-left text-muted hover:text-text" onClick={() => setOpen(!open)} disabled={!step.summary}>
        <span className="flex w-4 justify-center">{icon}</span>
        <span className="truncate">{step.line}</span>
        <span className="ml-auto shrink-0 font-mono text-[11px] text-dim">{toolName(step.tool)}{step.durationMs != null ? ` · ${(step.durationMs / 1000).toFixed(1)}s` : ""}</span>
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
  return (
    <div className="my-2">
      <button className="flex items-center gap-1.5 text-[13px] text-muted hover:text-text" onClick={() => setOpen(!expanded)}>
        <IconChevron className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} />
        {running ? <span>Working · {steps.length} tool {steps.length === 1 ? "call" : "calls"}</span>
          : <span>Used {steps.length} {steps.length === 1 ? "tool" : "tools"}</span>}
        {failed > 0 && <span className="rounded-full bg-[#2a1212] px-2 py-0.5 text-[11px] text-danger">{failed} failed</span>}
      </button>
      {expanded && <ul className="mt-1 border-l border-line pl-3">{steps.map((s) => <StepRow key={s.id} step={s} />)}</ul>}
    </div>
  );
}

export function MessageView({ item, live }: { item: Item; live: boolean }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="flex flex-col items-end">
          <div className="max-w-[85%] rounded-2xl bg-accent-strong px-4 py-2.5 whitespace-pre-wrap text-[15px] text-white">{item.text}</div>
          {item.steered && <span className="mt-1 text-[11px] text-dim">steered into the running turn</span>}
        </div>
      );
    case "assistant":
      return (
        <div className={item.note ? "text-muted" : ""}>
          <Markdown text={item.text} />
          {item.streaming && <span className="fw-pulse ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-accent" />}
          {item.attachments?.length ? <Attachments files={item.attachments} /> : null}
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
