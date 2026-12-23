import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "./api";
import type { AgentStatus, Approval, CodingMode, ReasoningLevel, SessionRow } from "./api";
import { applyEvent, displayedRequest, itemsFromSession, sessionTitle, type ChatEvent, type Item } from "./model";
import { Sidebar } from "./components/Sidebar";
import { MessageView, Worked } from "./components/Message";
import { finishedRuns } from "./run";
import { ResumeCard } from "./components/ResumeCard";
import { Composer } from "./components/Composer";
import { ApprovalCard, StatusScreen } from "./components/Cards";
import { Dialog, NewProjectDialog, ProjectPage } from "./components/ProjectPage";
import { ChatMenu } from "./components/ChatMenu";
import { guardStep, type GuardTurn } from "./guard";
import { EditDialog, PreviousDialog, RewindDialog, UserTools, VersionsDialog } from "./components/ChatTools";
import type { RewindPoint, VersionedQuestion } from "./api";
import { Select } from "./components/Select";
import type { Projects } from "./projects";
import { IconArrowDown, IconPanel, IconSidebar } from "./icons";
import { DevelopmentTab, FactorioPanel, type TurnInfo } from "./components/DevPanel";
import { buildTurn, continuation } from "./development";
import { appendMentionBlock } from "./mentions";
import * as prefs from "./prefs";
import { acceptanceBlock, checkpointBlock } from "./factorio";
import { FindBar } from "./components/FindBar";
import { SettingsPage, type SettingsSection } from "./components/SettingsPage";
import { PluginDirectory } from "./components/PluginDirectory";

type PanelTab = "development" | "factorio";
function remembered(): PanelTab | null {
  try { const v = localStorage.getItem("fw-panel"); return v === "development" || v === "factorio" ? v : null; } catch { return null; }
}
/** Each chat's reasoning level (a per-viewer convenience; Auto when unknown). */
function rememberedLevels(): Record<string, ReasoningLevel> {
  try { const v = JSON.parse(localStorage.getItem("fw-reasoning") || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** A chat window opened from the main one (`?chat=<id>`): starts on that chat, without the sidebar. */
const WINDOW_CHAT = new URLSearchParams(window.location.search).get("chat");

export default function App() {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [allSessions, setSessions] = useState<SessionRow[]>([]);
  const sessions = allSessions.filter((s) => !s.trashed);
  const trash = allSessions.filter((s) => s.trashed);
  const [current, setCurrent] = useState<string | null>(WINDOW_CHAT);
  const [items, setItems] = useState<Record<string, Item[]>>({});
  /** sessionId → running turnId. */
  const [running, setRunning] = useState<Record<string, string>>({});
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [sidebar, setSidebar] = useState(!WINDOW_CHAT);
  const [pinned, setPinned] = useState<string[]>(() => prefs.pins());
  const [zoom, setZoom] = useState(() => prefs.zoom());
  useEffect(() => { prefs.applyZoom(zoom); }, [zoom]);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Projects>({ version: 1, projects: [], chats: {} });
  /** The project page on screen, or null for the chat view. */
  const [projectPage, setProjectPage] = useState<string | null>(null);
  /** The project a new chat (current === null) will join on its first message. */
  const [draftProject, setDraftProject] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);
  /** The right-hand panel, or null when closed. */
  const [panel, setPanelState] = useState<PanelTab | null>(remembered);
  const setPanel = (p: PanelTab | null) => { setPanelState(p); try { localStorage.setItem("fw-panel", p ?? ""); } catch { /* per-viewer convenience only */ } };
  /** What the last turn sent from this app carried, per chat. */
  const [turnInfo, setTurnInfo] = useState<Record<string, TurnInfo>>({});
  const turnSession = useRef(new Map<string, string>());
  // Turns other windows started: found through the app's live turn list, then followed here.
  const adopting = useRef(false);
  const adopted = useRef(new Set<string>());
  const adopt = useRef<(turnId: string) => void>(() => {});
  adopt.current = () => {
    if (adopting.current) return;
    adopting.current = true;
    setTimeout(() => {
      api.liveTurns().then((live) => {
        const fresh = Object.entries(live).filter(([t]) => !turnSession.current.has(t));
        for (const [t, sid] of fresh) { turnSession.current.set(t, sid); adopted.current.add(t); }
        if (fresh.length) setRunning((r) => ({ ...r, ...Object.fromEntries(fresh.map(([t, s]) => [s, t])) }));
        for (const [, sid] of fresh) api.loadSession(sid).then((turns) => setItems((all) => ({ ...all, [sid]: itemsFromSession(turns) }))).catch(() => {});
        if (fresh.length) refreshSessions();
      }).catch(() => {}).finally(() => { adopting.current = false; });
    }, 150);
  };
  /** After a turn: refresh versions and earlier answers when that chat is open. */
  const extrasFor = useRef<(sid: string) => void>(() => {});
  /** Live turns the Guard watches, by turn id. */
  const guarded = useRef(new Map<string, GuardTurn>());
  const [settings, setSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const [addServer, setAddServer] = useState(0);
  const [pluginsPage, setPluginsPage] = useState(false);
  const openSettings = (section?: SettingsSection) => { if (section) setSettingsSection(section); setSettings(true); setPluginsPage(false); setError(null); };
  const [confirmClose, setConfirmClose] = useState(false);
  /** The reasoning levels the active model takes (from the agent), and each chat's pick. */
  const [levels, setLevelsAvailable] = useState<ReasoningLevel[]>([]);
  const [chatLevels, setChatLevels] = useState<Record<string, ReasoningLevel>>(rememberedLevels);
  /** Each chat's coding mode, as the agent holds it ("new" for a chat not started yet). */
  const [modes, setModes] = useState<Record<string, CodingMode>>({});
  /** The next new chat is private (the agent keeps it out of memory and the list); chats made private here. */
  const [privateNext, setPrivateNext] = useState(false);
  const [privateChats, setPrivateChats] = useState<Set<string>>(new Set());
  /** The open chat's message versions and Regenerate's earlier answers. */
  const [versions, setVersions] = useState<VersionedQuestion[]>([]);
  const [previous, setPrevious] = useState<Array<{ index: number; text: string; at: number }>>([]);
  const [dialog, setDialog] = useState<
    | { kind: "edit"; text: string; point: RewindPoint }
    | { kind: "rewind"; point: RewindPoint }
    | { kind: "versions"; question: VersionedQuestion }
    | { kind: "previous" }
    | null>(null);
  const [prefill, setPrefill] = useState<{ text: string; n: number } | undefined>(undefined);
  const [insert, setInsert] = useState<{ text: string; n: number } | undefined>(undefined);
  /** Messages queued per chat while its turn runs; the first goes out when the turn ends. */
  const [queued, setQueued] = useState<Record<string, string[]>>({});
  /** A selection in an answer, offered for quoting. */
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);
  const ready = status?.state === "ready";

  const refreshSessions = useCallback(() => {
    api.listSessions().then(setSessions).catch((e) => setError(String(e)));
    api.listProjects().then(setProjects).catch((e) => setError(String(e)));
  }, []);

  // Agent lifecycle, live turn frames and approval requests.
  useEffect(() => {
    const offs = [
      api.onStatus(setStatus),
      api.onChat((ev: ChatEvent) => {
        const sid = turnSession.current.get(ev.turnId);
        // A turn started in another window: learn its chat (no Guard here; the sending window runs it).
        if (!sid) { if (ev.event !== "done" && ev.event !== "aborted") adopt.current(ev.turnId); return; }
        setItems((all) => ({ ...all, [sid]: applyEvent(all[sid] ?? [], ev) }));
        const watched = guarded.current.get(ev.turnId);
        if (watched) runGuard(watched, ev);
        if (ev.event === "done" || ev.event === "aborted") {
          // Followed from another window: the store has the whole turn, including what was asked.
          if (adopted.current.delete(ev.turnId)) {
            setTimeout(() => api.loadSession(sid).then((turns) => setItems((all) => ({ ...all, [sid]: itemsFromSession(turns) }))).catch(() => {}), 300);
          }
          turnSession.current.delete(ev.turnId);
          guarded.current.delete(ev.turnId);
          setRunning((r) => { if (r[sid] !== ev.turnId) return r; const n = { ...r }; delete n[sid]; return n; });
          setApprovals((list) => list.filter((a) => a.sessionId !== sid));
          refreshSessions();
          extrasFor.current(sid);
        }
      }),
      api.onApproval(({ event, data }) => {
        if (event !== "approval_request" || !data?.approvalId) return;
        setApprovals((list) => (list.some((a) => a.approvalId === data.approvalId) ? list : [...list, data as Approval]));
      }),
    ];
    if (!WINDOW_CHAT) offs.push(api.onCloseRequested(() => setConfirmClose(true)));
    api.agentStatus().then((s) => s && setStatus(s));
    return () => { offs.forEach((p) => p.then((off) => off())); };
  }, [refreshSessions]);

  useEffect(() => { if (ready) refreshSessions(); }, [ready, refreshSessions]);
  // A reloaded window: follow turns the app is still running.
  useEffect(() => {
    if (!ready) return;
    api.liveTurns().then((live) => {
      const entries = Object.entries(live);
      if (!entries.length) return;
      for (const [turnId, sid] of entries) {
        turnSession.current.set(turnId, sid);
        // Only the main window picks up the Guard for turns it finds running.
        if (!WINDOW_CHAT) guarded.current.set(turnId, { turnId, sessionId: sid, project: "local", local: true });
      }
      setRunning((r) => ({ ...r, ...Object.fromEntries(entries.map(([t, s]) => [s, t])) }));
      for (const [, sid] of entries) {
        api.loadSession(sid).then((turns) => setItems((all) => (all[sid] ? all : { ...all, [sid]: itemsFromSession(turns) }))).catch(() => {});
      }
    }).catch(() => {});
  }, [ready]);
  const recheckLevels = useCallback(async () => {
    const c = await api.capabilities();
    const l = c.reasoning?.levels?.length ? c.reasoning.levels : [];
    setLevelsAvailable(l);
    return l.length;
  }, []);
  useEffect(() => {
    if (!ready) return;
    recheckLevels().catch(() => setLevelsAvailable([]));
  }, [ready, settings, JSON.stringify(status && "llama" in status ? status.llama : null)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the model indicator current: llama.cpp may be started or stopped while the app is open.
  useEffect(() => {
    if (!ready) return;
    const tick = () => api.health().then((h) => setStatus((s) => (s?.state === "ready" ? { ...s, llama: h.llama ?? null } : s))).catch(() => {});
    const timer = setInterval(tick, 20_000);
    return () => clearInterval(timer);
  }, [ready]);

  /** Versions and earlier answers of a chat (refreshed when it opens and after each turn). */
  const loadExtras = useCallback((id: string) => {
    api.messageVersions(id).then(setVersions).catch(() => setVersions([]));
    api.previousReplies(id).then(setPrevious).catch(() => setPrevious([]));
  }, []);
  const reload = useCallback(async (id: string) => {
    const turns = await api.loadSession(id);
    setItems((all) => ({ ...all, [id]: itemsFromSession(turns) }));
    loadExtras(id);
    refreshSessions();
  }, [loadExtras, refreshSessions]);

  const open = useCallback((id: string) => {
    setCurrent(id);
    setProjectPage(null);
    setSettings(false); setPluginsPage(false);
    setError(null);
    api.getCodingMode(id).then((r) => {
      const m = r.mode === "plan" || r.mode === "auto" ? r.mode : "default";
      setModes((x) => ({ ...x, [id]: m }));
    }).catch(() => {});
    setVersions([]); setPrevious([]); setDialog(null);
    loadExtras(id);
    if (running[id] && items[id]) return; // a live turn's items are newer than the store
    api.loadSession(id)
      .then((turns) => setItems((all) => ({ ...all, [id]: itemsFromSession(turns) })))
      .catch((e) => setError(String(e)));
  }, [running, loadExtras, items]);

  // A queued message goes out once its chat's turn is over (while that chat is open).
  useEffect(() => {
    if (!current || running[current] || !ready) return;
    const next = queued[current]?.[0];
    if (next === undefined) return;
    setQueued((q) => ({ ...q, [current]: (q[current] ?? []).slice(1) }));
    void send(next);
  }, [current, running, queued, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chat window loads its chat once the agent is ready.
  useEffect(() => { if (ready && WINDOW_CHAT) open(WINDOW_CHAT); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = useCallback(async (text: string) => {
    setError(null);
    const sid = current ?? (await api.newId());
    const turnId = await api.newId();
    const joining = current ? null : draftProject;
    const isPrivate = current ? privateChats.has(current) : privateNext;
    if (!current) setCurrent(sid);
    turnSession.current.set(turnId, sid);
    const projectOfTurn = current ? projects.chats[current] ?? null : draftProject;
    const mode = modes[current ?? "new"] ?? "default";
    // The desktop keeps no Guard records for a private chat.
    guarded.current.set(turnId, { turnId, sessionId: sid, project: projectOfTurn ?? "local", local: mode !== "plan" && !isPrivate });
    const level = chatLevels[current ?? "new"] ?? "auto";
    setRunning((r) => ({ ...r, [sid]: turnId }));
    setItems((all) => ({ ...all, [sid]: [...(all[sid] ?? []), { kind: "user", id: `u-${turnId}`, text }] }));
    try {
      // As Forgeworks AI does: excerpts for project chats, and the development
      // continuation with the Guard's notes for a cont.
      // `@file` mentions are read from the chat's folder and appended under the message;
      // continuation and excerpts look at what was typed, as on the desktop.
      const mentioned = await api.mentionRead(current, joining, text).catch(() => []);
      if (mentioned.length) {
        const shownText = appendMentionBlock(text, mentioned);
        setItems((all) => ({ ...all, [sid]: (all[sid] ?? []).map((x) => x.id === `u-${turnId}` && x.kind === "user" ? { ...x, text: shownText } : x) }));
      }
      const ctx = await api.turnContext(turnId, current, joining);
      const session = !isPrivate && current && continuation(text) ? { turns: await api.loadSession(current).catch(() => []) } : null;
      const built = isPrivate
        ? { ...buildTurn(text, { ...ctx, project: null, knowledge: null, guardHistory: "", guardMemo: "" }, null, null, true), prefix: "", development: false, resume: false }
        : buildTurn(text, ctx, current, session, mode === "plan");
      // Development turns carry the saved bridge checkpoint (on by default) and, opt-in per project, the native acceptance list.
      if (built.development && projectOfTurn && !isPrivate && (prefs.sendCheckpoint(projectOfTurn) || prefs.sendAcceptance(projectOfTurn))) {
        const block = (prefs.sendCheckpoint(projectOfTurn) ? checkpointBlock(await api.projectObjectives(projectOfTurn).catch(() => []), undefined, text) : "")
          + (prefs.sendAcceptance(projectOfTurn) ? acceptanceBlock(await api.acceptanceGet(projectOfTurn).catch(() => [])) : "");
        // Before the "User request:" line the prefix ends with, so the request stays last.
        const marker = "\n\nUser request:\n";
        if (block) built.prefix = built.prefix.endsWith(marker) ? built.prefix.slice(0, -marker.length) + "\n\n" + block.trimEnd() + marker : built.prefix + block;
      }
      built.text = built.prefix + appendMentionBlock(text, mentioned);
      // A new chat takes the mode picked before its first message.
      if (!current && mode !== "default") {
        await api.setCodingMode(sid, mode);
        setModes((x) => ({ ...x, [sid]: mode, new: "default" }));
      }
      setTurnInfo((m) => ({ ...m, [sid]: { ...built, at: Date.now() } }));
      await api.sendChat(turnId, sid, built.text, joining, levels.includes(level) ? level : "auto", !current && isPrivate);
      if (!current && isPrivate) { setPrivateChats((p) => new Set(p).add(sid)); setPrivateNext(false); }
      if (!current && level !== "auto") pickLevel(sid, level);
      if (joining) { setDraftProject(null); setProjects((p) => ({ ...p, chats: { ...p.chats, [sid]: joining } })); }
    } catch (e) {
      turnSession.current.delete(turnId);
      setRunning((r) => { const n = { ...r }; delete n[sid]; return n; });
      setError(String(e));
    }
  }, [current, draftProject, projects, chatLevels, levels, modes, privateNext, privateChats]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Take back the last question and its answer, then ask it again (desktop "Regenerate"). */
  const regenerate = useCallback(async () => {
    if (!current || running[current]) return;
    setError(null);
    try {
      const r = await api.rollbackLastTurn(current);
      const turns = await api.loadSession(current);
      setItems((all) => ({ ...all, [current]: itemsFromSession(turns) }));
      if (r.text) await send(displayedRequest(r.text));
    } catch (e) { setError(`Could not regenerate: ${e}`); }
  }, [current, running, send]);

  extrasFor.current = (sid: string) => { if (sid === current) loadExtras(sid); };

  /** The agent's rewind point for the k-th question on screen (by its text, as the agent names it). */
  const pointFor = async (text: string, k: number): Promise<RewindPoint> => {
    const points = await api.rewindPoints(current!);
    const exact = points.find((p) => p.priorQuestions === k && displayedRequest(p.text) === text);
    if (exact) return exact;
    const same = points.filter((p) => displayedRequest(p.text) === text);
    // The same question can be asked twice ("cont"): take the one at the same place among equals.
    const asked = all.flatMap((it) => (it.kind === "user" && !it.steered ? [it.text] : []));
    const before = asked.slice(0, k).filter((t) => t === text).length;
    const p = same[Math.min(before, same.length - 1)];
    if (!p) throw new Error("That message can no longer be reached here (it may be inside a compacted part of the chat).");
    return p;
  };
  const userAction = async (kind: "edit" | "rewind" | "fork", text: string, k: number) => {
    if (!current) return;
    setError(null);
    try {
      const point = await pointFor(text, k);
      if (kind === "edit") setDialog({ kind: "edit", text, point });
      else if (kind === "rewind") setDialog({ kind: "rewind", point });
      else {
        const r = await api.forkChat(current, point);
        const pid = projects.chats[current];
        if (pid) await api.assignChat(r.id, pid).catch(() => {});
        refreshSessions();
        open(r.id);
      }
    } catch (e) { setError(String(e)); }
  };

  const pickMode = (m: CodingMode) => {
    const key = current ?? "new";
    setModes((x) => ({ ...x, [key]: m }));
    if (current) api.setCodingMode(current, m).catch((e) => setError(`Could not change the mode: ${e}`));
  };

  /** A note in a live turn, from this app (the Guard). */
  const note = (turnId: string, text: string) => {
    const sid = turnSession.current.get(turnId);
    if (sid) setItems((all) => ({ ...all, [sid]: applyEvent(all[sid] ?? [], { turnId, event: "progress_note", data: { text, guard: true } }) }));
  };
  // The Guard, as Forgeworks AI runs it: record outcomes, steer once, warn, then stop a repeating turn.
  function runGuard(rec: GuardTurn, ev: ChatEvent) {
    for (const a of guardStep(rec, ev.event, ev.data)) {
      if (a.kind === "record") void api.guardRecord(rec.project, a.tool, a.status).catch(() => {});
      else if (a.kind === "note") note(rec.turnId, a.text);
      else if (a.kind === "steer") {
        api.steer(rec.sessionId, a.text)
          .then((r) => note(rec.turnId, r?.steered ? "Recovery guidance queued." : "Recovery guidance was not accepted."))
          .catch(() => note(rec.turnId, "Could not queue guidance. Loop protection remains active."));
      } else if (a.kind === "memo") void api.guardMemo(rec.project, rec.sessionId, a).catch(() => {});
      else if (a.kind === "cancel") {
        api.cancelChat(rec.turnId).then((ok) => { if (!ok) note(rec.turnId, "Stop could not be confirmed. Use the square Stop button."); })
          .catch(() => note(rec.turnId, "Stop could not be confirmed. Use the square Stop button."));
      }
    }
  }
  const pickLevel = (chat: string, level: ReasoningLevel) => setChatLevels((m) => {
    const next = { ...m, [chat]: level };
    try { localStorage.setItem("fw-reasoning", JSON.stringify(next)); } catch { /* convenience only */ }
    return next;
  });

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

  // Shortcuts: Ctrl+N new chat, Ctrl+K search, Ctrl+Shift+D panel, Ctrl+, connections, Esc stops a running turn.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "n") { e.preventDefault(); setCurrent(null); setDraftProject(null); setProjectPage(null); setSettings(false); setPluginsPage(false); }
    else if (mod && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setSidebar(true); setTimeout(() => (document.querySelector('input[placeholder="Search chats and projects"]') as HTMLInputElement | null)?.focus(), 0); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === "d") { e.preventDefault(); setPanel(panel ? null : "development"); }
    else if (mod && e.key === ",") { e.preventDefault(); openSettings(); }
    else if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); setZoom((z) => prefs.stepZoom(z, 1)); }
    else if (mod && e.key === "-") { e.preventDefault(); setZoom((z) => prefs.stepZoom(z, -1)); }
    else if (mod && e.key === "0") { e.preventDefault(); setZoom(1); }
    else if (mod && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); setFinding(true); }
    else if (e.key === "Escape" && !dialog && !confirmClose && current && running[current] && !document.querySelector('[role="dialog"]')) { stop(); }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // Follow new output unless the reader has scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const all = (current && items[current]) || [];
  /** Long chats draw their last messages first; the rest on request. */
  const [fullChat, setFullChat] = useState<string | null>(null);
  const LIMIT = 80;
  const hidden = current && fullChat !== current ? Math.max(0, all.length - LIMIT) : 0;
  const shown = hidden ? all.slice(hidden) : all;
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
  const page = !settings && !pluginsPage && projectPage ? projects.projects.find((p) => p.id === projectPage) ?? null : null;
  const chatView = !page && !settings && !pluginsPage;
  const runs = finishedRuns(shown, busy);
  const lastAnswer = (() => { for (let i = shown.length - 1; i >= 0; i--) { if (shown[i].kind === "user") return -1; if (shown[i].kind === "assistant") return i; } return -1; })();
  const level = chatLevels[current ?? "new"] ?? "auto";
  const row = current ? allSessions.find((s) => s.id === current) : undefined;
  const sessionTitleOf = (id: string) => sessionTitle(allSessions.find((s) => s.id === id) ?? { id, title: null });
  const manage = async (what: "rename" | "archive" | "unarchive" | "trash" | "export" | "compact" | "pin" | "window", title?: string) => {
    if (!current) return;
    if (what === "window") { api.openChatWindow(current, sessionTitleOf(current)).catch((e) => setError(String(e))); return; }
    if (what === "pin") { const next = prefs.togglePin(pinned, current); setPinned(next); prefs.setPins(next); return; }
    setError(null);
    try {
      if (what === "rename" && title) await api.renameChat(current, title);
      if (what === "archive" || what === "unarchive") await api.archiveChat(current, what === "archive");
      if (what === "trash") { await api.trashChat(current, true); newChat(null); }
      if (what === "export") await api.exportChat(current);
      if (what === "compact") { await api.compactChat(current); await reload(current); setError(null); }
      refreshSessions();
    } catch (e) { setError(String(e)); }
  };
  const chatProject = projects.projects.find((p) => p.id === (current ? projects.chats[current] : draftProject)) ?? null;
  const newChat = (projectId: string | null) => { setCurrent(null); setDraftProject(projectId); setProjectPage(null); setSettings(false); setPluginsPage(false); setError(null); };
  const move = (projectId: string) => {
    if (!current) return;
    const target = projectId || null;
    api.assignChat(current, target)
      .then(() => setProjects((p) => { const chats = { ...p.chats }; if (target) chats[current] = target; else delete chats[current]; return { ...p, chats }; }))
      .catch((e) => setError(String(e)));
  };

  return (
    <div className="flex h-full bg-ink">
      {sidebar && (
        <Sidebar sessions={sessions} trash={trash} projects={projects} currentChat={chatView ? current : null} currentProject={page?.id ?? null}
          running={new Set(Object.keys(running))} settingsOpen={settings} pinned={pinned} pluginsOpen={pluginsPage}
          onPlugins={() => { setPluginsPage(true); setSettings(false); setError(null); }}
          onSelect={open} onOpenProject={(id) => { setProjectPage(id); setSettings(false); setPluginsPage(false); setError(null); }}
          onRestore={(id) => { api.trashChat(id, false).then(refreshSessions).catch((e) => setError(String(e))); }}
          onSettings={() => openSettings()}
          onNew={() => newChat(null)} onNewProject={() => setNewProject(true)} onCollapse={() => setSidebar(false)} />
      )}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          {!sidebar && (
            <button aria-label="Show sidebar" title="Show sidebar" onClick={() => setSidebar(true)} className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-text">
              <IconSidebar className="h-5 w-5" />
            </button>
          )}
          {settings ? <h1 className="truncate text-sm font-medium">Settings</h1> : pluginsPage ? <h1 className="truncate text-sm font-medium">Plugins</h1> : page ? <h1 className="truncate text-sm font-medium">Project</h1> : (
            <div className="flex min-w-0 items-center gap-1.5 text-sm">
              {chatProject && (
                <>
                  <button onClick={() => setProjectPage(chatProject.id)} className="shrink-0 truncate text-muted hover:text-text">{chatProject.name}</button>
                  <span className="text-dim">/</span>
                </>
              )}
              <h1 className="truncate font-medium">{title}</h1>
              {row?.archived && <span className="shrink-0 rounded-full bg-raised px-2 text-[11px] text-dim">archived</span>}
              {current && privateChats.has(current) && <span className="shrink-0 rounded-full bg-[#1f2a44] px-2 text-[11px] text-[#9db8ff]">private</span>}
            </div>
          )}
          <div className="ml-auto flex items-center gap-3">
            {chatView && current && !busy && (
              <Select label="Move chat to a project" value={projects.chats[current] ?? ""} onChange={move} className={`${panel ? "w-32" : "w-44"} shrink-0 text-xs`}>
                <option value="">No project</option>
                {projects.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            )}
            <span className="flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted" title={llama?.url ?? ""}>
              <span title={llama?.reachable ? llama.url : [llama?.url, llama?.error].filter(Boolean).join(": ")} className={`h-2 w-2 rounded-full ${llama?.reachable ? "bg-accent" : "bg-warn"}`} />
              <span title={llama?.reachable ? llama.url : [llama?.url, llama?.error].filter(Boolean).join(": ")}>{llama?.reachable ? "Local model ready" : "Local model not reachable"}</span>
            </span>
            {chatView && current && !busy && (
              <ChatMenu title={title} archived={!!row?.archived} pinned={!!current && pinned.includes(current)} onAction={(a, t) => void manage(a, t)} />
            )}
            {chatView && (
              <button aria-label={panel ? "Hide development panel" : "Show development panel"} title={panel ? "Hide development panel" : "Development and Factorio"}
                aria-pressed={!!panel} onClick={() => setPanel(panel ? null : "development")}
                className={`rounded-lg p-1.5 hover:bg-raised hover:text-text ${panel ? "text-accent" : "text-muted"}`}>
                <IconPanel className="h-5 w-5" />
              </button>
            )}
          </div>
        </header>

        {settings ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {error && <div className="mx-6 mt-3 rounded-lg border border-danger/40 bg-[#1a0d0d] px-3 py-2 text-[13px] text-danger">{error}</div>}
            <div className="min-h-0 flex-1">
              <SettingsPage busy={Object.keys(running).length > 0} onError={setError} section={settingsSection} onSection={setSettingsSection}
                zoom={zoom} onZoom={setZoom} sessions={allSessions} onOpenChat={open} onChanged={refreshSessions} addServer={addServer}
                onBack={() => { setSettings(false); setPluginsPage(false); }} />
            </div>
          </div>
        ) : pluginsPage ? (
          <div className="flex-1 overflow-y-auto">
            <PluginDirectory onManage={() => openSettings("plugins")} onAddServer={() => { openSettings("mcp"); setAddServer(Date.now()); }} />
          </div>
        ) : page ? (
          <div className="flex-1 overflow-y-auto">
            <ProjectPage project={page} projects={projects} sessions={sessions}
              onOpenChat={open} onNewChat={() => newChat(page.id)}
              onChanged={refreshSessions} onDeleted={() => { setProjectPage(null); refreshSessions(); }} />
          </div>
        ) : (
          <>
            {finding && <FindBar root={scroller} onClose={() => setFinding(false)} />}
            {quote && (
              <button className="fixed z-40 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs text-text shadow-xl hover:border-accent"
                style={{ left: quote.x, top: quote.y }} onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setInsert({ text: prefs.quoteBlock(quote.text), n: Date.now() }); setQuote(null); window.getSelection()?.removeAllRanges(); }}>
                Quote
              </button>
            )}
            <div ref={scroller} className="relative flex-1 overflow-y-auto"
              onMouseUp={() => setTimeout(() => {
                const sel = window.getSelection();
                const text = sel?.toString() ?? "";
                const node = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement;
                if (!sel || sel.rangeCount === 0 || !text.trim() || !node?.closest("[data-answer]")) { setQuote(null); return; }
                const rect = sel.getRangeAt(0).getBoundingClientRect();
                setQuote({ text: text.slice(0, 4000), x: Math.max(8, rect.left + rect.width / 2 - 28), y: Math.max(56, rect.top - 34) });
              }, 0)}
              onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80); }}>
              <div className="mx-auto flex max-w-3xl flex-col gap-5 px-5 py-8">
                {hidden > 0 && (
                  <button onClick={() => setFullChat(current)} className="self-center rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:text-text">
                    Show {hidden} earlier {hidden === 1 ? "item" : "items"}
                  </button>
                )}
                {shown.length === 0 && (
                  <div className="mt-[18vh] text-center">
                    <h2 className="text-2xl font-semibold">{chatProject ? `New chat in ${chatProject.name}` : "What are we building?"}</h2>
                    <p className="mt-2 text-sm text-muted">{chatProject ? "It follows this project's instructions and works in its folder." : "Chats here use the same agent, tools and history as Forgeworks AI."}</p>
                    {!current && chatProject && <ResumeCard projectId={chatProject.id} onResume={(cmd) => void send(cmd)} />}
                    {!current && chatProject && (
                      <div className="mx-auto mt-6 flex max-w-xl flex-wrap justify-center gap-2">
                        {prefs.starters(chatProject.id).map((st) => (
                          <button key={st.name} title={st.text}
                            className="rounded-full border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-text"
                            onClick={() => { if (st.mode) pickMode(st.mode); setPrefill({ text: st.text, n: Date.now() }); }}>{st.name}</button>
                        ))}
                      </div>
                    )}
                    {!current && (
                      <label className="mt-5 inline-flex cursor-pointer items-center gap-2 text-xs text-muted">
                        <input type="checkbox" checked={privateNext} onChange={(e) => setPrivateNext(e.target.checked)} className="accent-[#22c55e]" />
                        Private chat: nothing goes to memory, project sources or the chat list
                      </label>
                    )}
                  </div>
                )}
                {shown.map((it, i) => {
                  const run = runs.find((x) => i >= x.from && i <= x.answer);
                  if (run && i > run.from && i < run.answer) return null;
                  if (run && i === run.from) {
                    return <Worked key={it.id} run={run}>{shown.slice(run.from, run.answer).map((x) => <MessageView key={x.id} item={x} sessionId={current} live={false} />)}</Worked>;
                  }
                  let tools: React.ReactNode = null;
                  if (!busy && current && it.kind === "user" && !it.steered) {
                    const k = all.slice(0, hidden + i).filter((x) => x.kind === "user" && !x.steered).length;
                    const q = versions.find((v) => v.priorQuestions === k);
                    tools = <UserTools versions={q?.versions.length ?? 0} onVersions={() => q && setDialog({ kind: "versions", question: q })}
                      onEdit={() => void userAction("edit", it.text, k)} onRewind={() => void userAction("rewind", it.text, k)} onFork={() => void userAction("fork", it.text, k)} />;
                  } else if (!busy && current && it.kind === "assistant" && i === lastAnswer && previous.length > 0) {
                    tools = <button className="rounded-lg px-2 py-1 text-xs text-dim hover:bg-raised hover:text-text" onClick={() => setDialog({ kind: "previous" })}>Earlier answers ({previous.length})</button>;
                  }
                  return (
                    <MessageView key={it.id} item={it} sessionId={current} live={busy && i === shown.length - 1} tools={tools} steps={run?.steps} onContinue={!busy && current && i === lastAnswer ? (cmd) => void send(cmd) : undefined}
                      onRegenerate={!busy && it.kind === "assistant" && !it.note && i === lastAnswer ? () => void regenerate() : undefined} />
                  );
                })}
                {busy && (() => {
                  // Between steps (the model is choosing what to do next) say so, as ChatGPT does.
                  const l = shown.at(-1);
                  const quiet = !l || l.kind === "user" || (l.kind === "assistant" && !l.streaming) || (l.kind === "activity" && !l.steps.some((x) => x.status === "running")) || l.kind === "notice";
                  return quiet ? <div className="flex items-center gap-2 text-[13.5px]" aria-label="Working"><span className="flex h-4 w-4 items-center justify-center"><span className="fw-pulse h-2 w-2 rounded-full bg-accent" /></span><span className="fw-shimmer">Thinking</span></div> : null;
                })()}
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
              <Composer busy={busy} disabled={!ready} onSend={send} insert={insert} onRecheckLevels={recheckLevels}
                queued={current ? queued[current] ?? [] : []}
                onQueue={current ? (t) => setQueued((q) => ({ ...q, [current]: [...(q[current] ?? []), t] })) : undefined}
                onUnqueue={(i) => current && setQueued((q) => ({ ...q, [current]: (q[current] ?? []).filter((_, j) => j !== i) }))} onSteer={steer} onStop={stop}
                levels={levels} level={level} onLevel={(l) => pickLevel(current ?? "new", l)}
                projectId={chatProject?.id ?? null} sessionId={current} mode={modes[current ?? "new"] ?? "default"} onMode={pickMode} prefill={prefill} isPrivate={current ? privateChats.has(current) : privateNext}
                hint={(t) => (!busy && chatProject && continuation(t) && (modes[current ?? "new"] ?? "default") !== "plan" ? `Development continuation in ${chatProject.name}` : null)} />
            </div>
          </>
        )}
      </main>
      {panel && chatView && (
        <aside className="flex w-[360px] shrink-0 flex-col border-l border-line bg-ink" aria-label="Development panel">
          <div className="flex h-12 shrink-0 items-end gap-1 border-b border-line px-3" role="tablist">
            {(["development", "factorio"] as const).map((t) => (
              <button key={t} role="tab" aria-selected={panel === t} onClick={() => setPanel(t)}
                className={`-mb-px border-b-2 px-3 pb-2.5 text-sm ${panel === t ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}>
                {t === "development" ? "Development" : "Factorio"}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {panel === "development"
              ? <DevelopmentTab sessionId={current} project={chatProject} last={current ? turnInfo[current] : undefined} />
              : <FactorioPanel project={chatProject} items={all} chatTitle={title} onOpenChat={open} onChanged={refreshSessions} />}
          </div>
        </aside>
      )}
      {dialog && current && dialog.kind === "edit" && (
        <EditDialog text={dialog.text} onClose={() => setDialog(null)} onSend={async (t) => {
          await api.rewind(current, dialog.point, { files: false, conversation: true });
          setDialog(null);
          await reload(current);
          await send(t);
        }} />
      )}
      {dialog && current && dialog.kind === "rewind" && (
        <RewindDialog sessionId={current} point={dialog.point} onClose={() => setDialog(null)}
          onDone={(text) => { setDialog(null); void reload(current); if (text) setPrefill({ text, n: Date.now() }); }} />
      )}
      {dialog && current && dialog.kind === "versions" && (
        <VersionsDialog sessionId={current} question={dialog.question} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(current); }} />
      )}
      {dialog && current && dialog.kind === "previous" && (
        <PreviousDialog sessionId={current} previous={previous} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(current); }} />
      )}
      {confirmClose && (
        <Dialog title="A reply is still being written" onClose={() => setConfirmClose(false)}>
          <p className="text-sm text-muted">Closing stops the agent and the running turn. What it has done so far stays in the chat.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button className="rounded-lg border border-line px-3.5 py-2 text-sm text-muted hover:text-text" onClick={() => setConfirmClose(false)}>Keep working</button>
            <button className="rounded-lg border border-danger px-3.5 py-2 text-sm text-danger hover:bg-danger/10" onClick={() => void api.quitNow()}>Stop and close</button>
          </div>
        </Dialog>
      )}
      {newProject && (
        <NewProjectDialog onClose={() => setNewProject(false)}
          onCreated={(p) => { setNewProject(false); setProjects((d) => ({ ...d, projects: [p, ...d.projects] })); setProjectPage(p.id); }} />
      )}
    </div>
  );
}
