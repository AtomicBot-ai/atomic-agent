import { useEffect, useState } from "react";
import * as api from "../api";
import type { RewindPoint, RewindPreview, VersionedQuestion } from "../api";
import { formatAgo } from "../projects";
import { splitAttachments } from "../attachments";
import { displayedRequest } from "../model";
import { Dialog } from "./ProjectPage";

const link = "rounded-md px-1.5 py-0.5 text-[11px] text-dim hover:bg-raised hover:text-text";
const btn = "rounded-lg border border-line px-3.5 py-2 text-sm text-muted hover:border-accent hover:text-text disabled:opacity-50";
const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

/** Edit, rewind, fork and versions under a sent question (shown on hover). */
export function UserTools({ onEdit, onRewind, onFork, versions, onVersions }: {
  onEdit: () => void; onRewind: () => void; onFork: () => void; versions: number; onVersions: () => void;
}) {
  return (
    <div className={`flex gap-0.5 ${versions ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"}`}>
      {versions > 0 && <button className={`${link} text-muted`} onClick={onVersions}>{versions + 1} versions</button>}
      <button className={link} onClick={onEdit} title="Change this message and send it again from here">Edit</button>
      <button className={link} onClick={onRewind} title="Go back to before this message, with the files the agent changed">Rewind…</button>
      <button className={link} onClick={onFork} title="A new chat with the conversation up to this message's answer">Fork</button>
    </div>
  );
}

export function EditDialog({ text, onClose, onSend }: { text: string; onClose: () => void; onSend: (t: string) => Promise<void> }) {
  const parts = splitAttachments(text);
  const at = text.lastIndexOf("\n\n[attachments]\n");
  const tail = at >= 0 ? text.slice(at) : "";
  const [caption, setCaption] = useState(at >= 0 ? text.slice(0, at) : text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Edit and send again" wide onClose={onClose}>
      <p className="text-sm text-muted">The chat goes back to before this message and sends the new text. The conversation after it is kept as an earlier version.</p>
      <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={6} autoFocus
        className="mt-3 w-full rounded-xl border border-line bg-panel p-3 text-[14px] outline-none focus:border-[#333]" />
      {parts.files.length > 0 && <p className="mt-1 text-xs text-dim">Still attached: {parts.files.map((f) => f.name).join(", ")}</p>}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className={btn} onClick={onClose}>Cancel</button>
        <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim" disabled={busy || !caption.trim()}
          onClick={() => { setBusy(true); onSend(caption.trim() + tail).catch((e) => { setError(errText(e)); setBusy(false); }); }}>
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
    </Dialog>
  );
}

export function RewindDialog({ sessionId, point, onClose, onDone }: { sessionId: string; point: RewindPoint; onClose: () => void; onDone: (text: string) => void }) {
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.rewindPreview(sessionId, point).then(setPreview).catch((e) => setError(errText(e))); }, [sessionId, point]);
  const go = async (files: boolean, conversation: boolean) => {
    setBusy(true); setError(null);
    try { const r = await api.rewind(sessionId, point, { files, conversation }); onDone(conversation ? displayedRequest(r.text ?? point.text) : ""); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Dialog title="Rewind to before this message" wide onClose={onClose}>
      {!preview ? <p className="text-sm text-dim">{error ?? "Checking what would change…"}</p> : (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">Removes {preview.removed.questions} {preview.removed.questions === 1 ? "question" : "questions"} and {preview.removed.replies} {preview.removed.replies === 1 ? "reply" : "replies"} (kept as an earlier version), and puts the message back in the box to send again.</p>
          {preview.files.length > 0 ? (
            <div>
              <div className="text-xs text-dim">Files the agent changed since then, put back:</div>
              <ul className="mt-1 max-h-40 overflow-y-auto font-mono text-[11px] text-muted">
                {preview.files.map((f) => <li key={f.path}>{f.action === "delete" ? "delete " : "restore "}{f.path}</li>)}
              </ul>
            </div>
          ) : <p className="text-xs text-dim">No file changes to put back.</p>}
          {preview.notRestorable.length > 0 && <p className="text-xs text-warn">{preview.notRestorable.length} changed {preview.notRestorable.length === 1 ? "file has" : "files have"} no saved copy and stay as they are.</p>}
          {preview.uncovered.length > 0 && <p className="text-xs text-warn">Changes made by {preview.uncovered.map((u) => `${u.tool} (${u.count})`).join(", ")} are not put back.</p>}
          {preview.incomplete && <p className="text-xs text-warn">Some changes from that point are no longer kept.</p>}
          {error && <p className="text-xs text-danger">{error}</p>}
          <div className="mt-1 flex flex-wrap justify-end gap-2">
            <button className={btn} onClick={onClose}>Cancel</button>
            {preview.files.length > 0 && <button className={btn} disabled={busy} onClick={() => void go(true, false)}>Files only</button>}
            <button className={btn} disabled={busy} onClick={() => void go(false, true)}>Chat only</button>
            <button className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80] disabled:bg-raised disabled:text-dim" disabled={busy} onClick={() => void go(true, true)}>
              {preview.files.length ? "Rewind chat and files" : "Rewind"}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function VersionsDialog({ sessionId, question, onClose, onDone }: { sessionId: string; question: VersionedQuestion; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const use = async (ref: string) => {
    try { await api.switchVersion(sessionId, question, ref); onDone(); } catch (e) { setError(errText(e)); }
  };
  return (
    <Dialog title="Versions of this message" wide onClose={onClose}>
      <p className="text-sm text-muted">Each version keeps the conversation that followed it. Switching keeps the current one as a version too.</p>
      <ul className="mt-3 flex max-h-[55vh] flex-col gap-2 overflow-y-auto">
        {question.live && (
          <li className="rounded-lg border border-accent/50 p-3">
            <div className="text-xs text-accent">In the chat now · {formatAgo(question.live.at)}</div>
            <div className="mt-1 text-sm whitespace-pre-wrap">{splitAttachments(displayedRequest(question.live.text)).caption}</div>
          </li>
        )}
        {question.versions.map((v) => (
          <li key={v.ref} className="rounded-lg border border-line p-3">
            <div className="flex items-center gap-2 text-xs text-dim">
              <span className="flex-1">Sent {formatAgo(v.at)} · set aside {formatAgo(v.keptAt)}</span>
              <button className="rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text" onClick={() => void use(v.ref)}>Switch to this</button>
            </div>
            <div className="mt-1 text-sm whitespace-pre-wrap">{splitAttachments(displayedRequest(v.text)).caption}</div>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </Dialog>
  );
}

export function PreviousDialog({ sessionId, previous, onClose, onDone }: {
  sessionId: string; previous: Array<{ index: number; text: string; at: number }>; onClose: () => void; onDone: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Earlier answers" wide onClose={onClose}>
      <p className="text-sm text-muted">Answers Regenerate set aside for the last question. Using one keeps the current answer here instead.</p>
      <ul className="mt-3 flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
        {previous.slice().reverse().map((p) => (
          <li key={p.index} className="rounded-lg border border-line p-3">
            <div className="flex items-center gap-2 text-xs text-dim">
              <span className="flex-1">{formatAgo(p.at)}</span>
              <button className="rounded-lg border border-line px-2.5 py-1 text-xs text-muted hover:border-accent hover:text-text"
                onClick={() => api.restorePreviousReply(sessionId, p.index).then(onDone).catch((e) => setError(errText(e)))}>Use this answer</button>
            </div>
            <div className="mt-1 max-h-48 overflow-y-auto text-[13px] whitespace-pre-wrap text-muted">{p.text}</div>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </Dialog>
  );
}
