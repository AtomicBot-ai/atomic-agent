// A new chat in a project with a saved bridge checkpoint: what was left open, and one click to carry on.
import { useEffect, useState } from "react";
import * as api from "../api";
import type { ObjectiveRecord } from "../projects";
import * as prefs from "../prefs";

function ago(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

export function ResumeCard({ projectId, onResume }: { projectId: string; onResume: () => void }) {
  const [record, setRecord] = useState<ObjectiveRecord | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    setRecord(null);
    api.projectObjectives(projectId).then((r) => { if (live) setRecord(r.find((x) => x.objectives.length > 0) ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [projectId]);
  if (!record) return null;
  const sends = prefs.sendCheckpoint(projectId);
  const shown = open ? record.objectives : record.objectives.slice(0, 3);
  return (
    <div className="mx-auto mt-6 max-w-xl rounded-xl border border-line bg-panel px-4 py-3 text-left" data-resume>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Saved checkpoint</div>
          <div className="truncate text-xs text-dim" title={record.project}>
            {record.project.split("/").pop()} · {record.objectives.length} {record.objectives.length === 1 ? "objective" : "objectives"} · saved {ago(record.updatedAt)}
          </div>
        </div>
        <button onClick={onResume}
          title={sends ? "Send cont: the turn carries these objectives and their revision" : "Send cont (this project's turns do not carry the checkpoint; turn it on in the Factorio panel)"}
          className="shrink-0 rounded-lg bg-accent-strong px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">Resume</button>
      </div>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px] text-muted">
        {shown.map((o, i) => <li key={i} className="[overflow-wrap:anywhere]">{o}</li>)}
      </ol>
      {record.objectives.length > 3 && (
        <button className="mt-1 text-xs text-dim hover:text-muted" onClick={() => setOpen(!open)}>{open ? "Show less" : `Show all ${record.objectives.length}`}</button>
      )}
    </div>
  );
}
