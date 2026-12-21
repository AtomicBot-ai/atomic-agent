import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "./api";
import type { AgentStatus, Approval, SessionRow } from "./api";
import { applyEvent, itemsFromSession, sessionTitle, type ChatEvent, type Item } from "./model";
import { Sidebar } from "./components/Sidebar";
import { MessageView } from "./components/Message";
import { Composer } from "./components/Composer";
import { ApprovalCard, StatusScreen } from "./components/Cards";
import { IconArrowDown, IconSidebar } from "./icons";

export default function App() {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [items, setItems] = useState<Record<string, Item[]>>({});
  /** sessionId → running turnId. */
  const [running, setRunning] = useState<Record<string, string>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [sidebar, setSidebar] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const turnSession = useRef(new Map<string, string>());
  const ready = status?.state === "ready";

  const refreshSessions = useCallback(() => {
    api.listSessions().then(setSessions).catch((e) => setError(String(e)));
  }, []);

  // Agent lifecycle, live turn frames and approval requests.
  useEffect(() => {
    const offs = [
      api.onStatus(setStatus),
      api.onChat((ev: ChatEvent) => {
        const sid = turnSession.current.get(ev.turnId);
        if (!sid) return;
        setItems((all) => ({ ...all, [sid]: applyEvent(all[sid] ?? [], ev) }));
        if (ev.event === "done" || ev.event === "aborted") {
          turnSession.current.delete(ev.turnId);
          setRunning((r) => { if (r[sid] !== ev.turnId) return r; const n = { ...r }; delete n[sid]; return n; });
          setApprovals((list) => list.filter((a) => a.sessionId !== sid));
          refreshSessions();
        }
      }),
      api.onApproval(({ event, data }) => {
        if (event !== "approval_request" || !data?.approvalId) return;
        setApprovals((list) => (list.some((a) => a.approvalId === data.approvalId) ? list : [...list, data as Approval]));
      }),
    ];
    api.agentStatus().then((s) => s && setStatus(s));
    return () => { offs.forEach((p) => p.then((off) => off())); };
  }, [refreshSessions]);

  useEffect(() => { if (ready) refreshSessions(); }, [ready, refreshSessions]);

  // Keep the model indicator current: llama.cpp may be started or stopped while the app is open.
  useEffect(() => {
    if (!ready) return;
    const tick = () => api.health().then((h) => setStatus((s) => (s?.state === "ready" ? { ...s, llama: h.llama ?? null } : s))).catch(() => {});
    const timer = setInterval(tick, 20_000);
    return () => clearInterval(timer);
  }, [ready]);

  const open = useCallback((id: string) => {
    setCurrent(id);
    setError(null);
    if (running[id]) return; // a live turn's items are newer than the store
    api.loadSession(id)
      .then((turns) => setItems((all) => ({ ...all, [id]: itemsFromSession(turns) })))
      .catch((e) => setError(String(e)));
  }, [running]);

  const send = useCallback(async (text: string) => {
    setError(null);
    const sid = current ?? (await api.newId());
    const turnId = await api.newId();
    if (!current) setCurrent(sid);
    turnSession.current.set(turnId, sid);
    setRunning((r) => ({ ...r, [sid]: turnId }));
    setItems((all) => ({ ...all, [sid]: [...(all[sid] ?? []), { kind: "user", id: `u-${turnId}`, text }] }));
    try {
      await api.sendChat(turnId, sid, text);
    } catch (e) {
      turnSession.current.delete(turnId);
      setRunning((r) => { const n = { ...r }; delete n[sid]; return n; });
      setError(String(e));
    }
  }, [current]);

  const steer = useCallback(async (text: string) => {
    if (!current) return;
    setItems((all) => ({ ...all, [current]: [...(all[current] ?? []), { kind: "user", id: `st-${Date.now()}`, text, steered: true }] }));
    try { await api.steer(current, text); } catch (e) { setError(`Could not steer: ${e}`); }
  }, [current]);

  const stop = useCallback(() => {
    const turnId = current ? running[current] : undefined;
    if (turnId) void api.cancelChat(turnId);
  }, [current, running]);

  const answer = useCallback((a: Approval, d: "allow-once" | "allow-in-chat" | "deny") => {
    setApprovals((list) => list.filter((x) => x.approvalId !== a.approvalId));
    api.resolveApproval(a.approvalId, d).catch((e) => setError(`Could not answer the approval: ${e}`));
  }, []);

  // Follow new output unless the reader has scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const shown = (current && items[current]) || [];
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick) el.scrollTop = el.scrollHeight;
  }, [shown, stick, approvals]);
  useEffect(() => { setStick(true); }, [current]);

  if (!ready) {
    return <StatusScreen status={status} onRetry={() => { setStatus({ state: "starting", step: "Checking" }); void api.restartAgent(); }} />;
  }

  const busy = !!(current && running[current]);
  const title = current ? sessionTitle(sessions.find((s) => s.id === current) ?? { id: current, title: null }) : "New chat";
  const llama = status.state === "ready" ? status.llama : null;
  const mine = approvals.filter((a) => !current || a.sessionId === current);
  const elsewhere = approvals.length - mine.length;

  return (
    <div className="flex h-full bg-ink">
      {sidebar && (
        <Sidebar sessions={sessions} current={current} running={new Set(Object.keys(running))}
          onSelect={open} onNew={() => { setCurrent(null); setError(null); }} onCollapse={() => setSidebar(false)} />
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          {!sidebar && (
            <button aria-label="Show sidebar" title="Show sidebar" onClick={() => setSidebar(true)} className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-text">
              <IconSidebar className="h-5 w-5" />
            </button>
          )}
          <h1 className="truncate text-sm font-medium">{title}</h1>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted" title={llama?.url ?? ""}>
            <span className={`h-2 w-2 rounded-full ${llama?.reachable ? "bg-accent" : "bg-warn"}`} />
            {llama?.reachable ? "Local model ready" : "Local model not reachable"}
          </span>
        </header>

        <div ref={scroller} className="relative flex-1 overflow-y-auto"
          onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80); }}>
          <div className="mx-auto flex max-w-3xl flex-col gap-5 px-5 py-8">
            {shown.length === 0 && (
              <div className="mt-[18vh] text-center">
                <h2 className="text-2xl font-semibold">What are we building?</h2>
                <p className="mt-2 text-sm text-muted">Chats here use the same agent, tools and history as Forgeworks AI.</p>
              </div>
            )}
            {shown.map((it, i) => <MessageView key={it.id} item={it} live={busy && i === shown.length - 1} />)}
            {busy && shown.at(-1)?.kind === "user" && <div className="fw-pulse h-2 w-2 rounded-full bg-accent" aria-label="Working" />}
            {mine.map((a) => <ApprovalCard key={a.approvalId} a={a} onAnswer={(d) => answer(a, d)} />)}
            {elsewhere > 0 && <div className="text-[13px] text-warn">{elsewhere} approval{elsewhere === 1 ? "" : "s"} waiting in another chat.</div>}
            {error && <div className="rounded-lg border border-danger/40 bg-[#1a0d0d] px-3 py-2 text-[13px] text-danger">{error}</div>}
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-3xl px-5 pb-5">
          {!stick && (
            <button aria-label="Jump to latest" onClick={() => setStick(true)}
              className="absolute -top-12 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-panel text-muted hover:text-text">
              <IconArrowDown className="h-4 w-4" />
            </button>
          )}
          <Composer busy={busy} disabled={!ready} onSend={send} onSteer={steer} onStop={stop} />
        </div>
      </main>
    </div>
  );
}
