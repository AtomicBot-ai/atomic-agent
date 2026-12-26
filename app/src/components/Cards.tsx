import type { AgentStatus, Approval } from "../api";

/** A tool the agent wants to run and needs your answer for. */
export function ApprovalCard({ a, onAnswer }: { a: Approval; onAnswer: (d: "allow-once" | "allow-in-chat" | "deny") => void }) {
  return (
    <div role="alertdialog" aria-label="Approval needed" className="rounded-2xl border border-warn/40 bg-[#17130a] p-4">
      <div className="text-sm font-medium text-warn">Approval needed · {a.tool}</div>
      <p className="mt-1 text-sm text-text">{a.reason}</p>
      {a.preview && <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-line bg-ink p-3 font-mono text-[12px] whitespace-pre-wrap text-muted">{a.preview}</pre>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={() => onAnswer("allow-once")} className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-ink hover:bg-[#4ade80]">Allow once</button>
        {a.commandShape && (
          <button onClick={() => onAnswer("allow-in-chat")} className="rounded-lg border border-line px-3.5 py-1.5 text-sm hover:border-accent">
            Allow <code className="font-mono">{a.commandShape}</code> in this chat
          </button>
        )}
        <button onClick={() => onAnswer("deny")} className="rounded-lg border border-line px-3.5 py-1.5 text-sm text-danger hover:border-danger">Deny</button>
      </div>
    </div>
  );
}

/** Full-window message while there is no agent to talk to. */
export function StatusScreen({ status, onRetry }: { status: AgentStatus | null; onRetry: () => void }) {
  let title = "Starting the agent";
  let body: string = "Preparing Forgeworks.";
  let retry = false;
  if (status?.state === "starting") body = status.step + "…";
  if (status?.state === "desktopOpen") {
    title = "Forgeworks AI is open";
    body = "This app uses the same agent and chats as Forgeworks AI, so only one of them can run at a time. Quit Forgeworks AI, including its tray icon, then try again.";
    retry = true;
  }
  if (status?.state === "error") {
    title = "The agent could not start";
    body = status.message;
    retry = true;
  }
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-md text-center">
        {!retry && <div className="fw-pulse mx-auto mb-5 h-3 w-3 rounded-full bg-accent" />}
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-sm text-muted">{body}</p>
        {retry && (
          <button onClick={onRetry} className="mt-5 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-ink hover:bg-[#4ade80]">Try again</button>
        )}
      </div>
    </div>
  );
}
