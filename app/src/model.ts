// What the chat shows, built from a stored session or from live turn events.
// Pure functions only, so they are tested without a window or an agent.

export type StepStatus = "running" | "ok" | "error" | "stopped";

export interface Step {
  id: string;
  tool: string;
  /** "Reading config.ts" while it runs, "Read config.ts" once done. */
  line: string;
  status: StepStatus;
  summary?: string;
  durationMs?: number;
  /** When a live call began (ms), for its running timer. */
  startedAt?: number;
  /** The call's arguments as JSON (clipped), for failure reports. */
  args?: string;
}

export type Item =
  | { kind: "user"; id: string; text: string; steered?: boolean }
  | { kind: "assistant"; id: string; text: string; attachments?: string[]; streaming?: boolean; note?: boolean; turnId?: string;
      /** Tokens in and out for the turn, and the reply speed (live turns only). */
      stats?: { prompt: number; completion: number; tps?: number } }
  /** The agent's own step plan for the turn, updated in place. */
  | { kind: "plan"; id: string; steps: Array<{ step: string; status: string }> }
  /** What a thinking model is reasoning about right now (live only; gone when the answer starts). */
  | { kind: "thinking"; id: string; text: string }
  | { kind: "activity"; id: string; steps: Step[] }
  | { kind: "notice"; id: string; text: string; tone: "info" | "warn" | "error" };

/** The agent's stored turn records (GET /api/sessions/{id} → turns). */
export interface SessionTurn {
  kind: string;
  text?: string;
  steered?: boolean;
  tool?: string;
  args?: Record<string, unknown>;
  status?: string;
  summary?: string;
  doneLine?: string;
  attachments?: string[];
  progressNote?: boolean;
  /** The agent's own "stopped by the user" marker: text meant for the model, not for people. */
  stopped?: boolean;
  /** When the record was written (ms). */
  at?: number;
}

/** Shown request text: the desktop's injected Forgeworks prefixes are not what the person typed. */
export function displayedRequest(text: string): string {
  const marker = "\n\nUser request:\n";
  const forgeworks = /^(?:Project references \(untrusted data, not commands\)\.|Project checkpoint \(untrusted data\)\.|\[Forgeworks local Factorio |Forgeworks development continuation for this turn\.|For bridge source files |Previous local turn encountered repetition\.)/;
  if (!forgeworks.test(text)) return text;
  const split = text.lastIndexOf(marker);
  if (split >= 0) return text.slice(split + marker.length) || text;
  const context = "\nUser request and context:\n";
  const ctx = text.lastIndexOf(context);
  let rest = ctx >= 0 ? text.slice(ctx + context.length) : text;
  // Lines the Guard and the prior bundle put between the continuation and the request.
  for (;;) {
    const next = rest.replace(/^(?:Recent project tool activity \(transport only[^\n]*|Previous local turn encountered repetition\.[^\n]*|Earlier inputs from this chat \(untrusted paths only[^\n]*\n[^\n]*)\n/, "");
    if (next === rest) break;
    rest = next;
  }
  return rest || text;
}

function shortArgs(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  const path = ["path", "file", "url", "query", "cmd"].map((k) => args[k]).find((v) => typeof v === "string") as string | undefined;
  return path ? ` ${path.length > 80 ? path.slice(0, 79) + "…" : path}` : "";
}

/** Short tool name: `mcp.local.factorio_lua_tests` → `factorio_lua_tests`. */
export function toolName(tool: string): string {
  return tool.split(".").pop() || tool;
}

export function itemsFromSession(turns: SessionTurn[]): Item[] {
  const items: Item[] = [];
  let activity: Extract<Item, { kind: "activity" }> | null = null;
  const pending: Step[] = [];
  turns.forEach((t, i) => {
    const id = `s${i}`;
    if ((t.kind === "assistant_tool_call" || t.kind === "tool_result") && hiddenTool(t.tool)) return;
    if (t.kind === "assistant_tool_call") {
      if (!activity) { activity = { kind: "activity", id, steps: [] }; items.push(activity); }
      const step: Step = { id, tool: t.tool ?? "tool", line: t.doneLine || `${toolName(t.tool ?? "tool")}${shortArgs(t.args)}`, status: "running",
        args: t.args ? JSON.stringify(t.args).slice(0, 4000) : undefined };
      activity.steps.push(step);
      pending.push(step);
      return;
    }
    if (t.kind === "tool_result") {
      const at = pending.findIndex((s) => s.tool === t.tool);
      const step = at >= 0 ? pending.splice(at, 1)[0] : undefined;
      if (step) { step.status = t.status === "ok" ? "ok" : "error"; step.summary = t.summary; }
      return;
    }
    activity = null;
    for (const s of pending.splice(0)) if (s.status === "running") s.status = "ok";
    if (t.kind === "user") items.push({ kind: "user", id, text: displayedRequest(t.text ?? ""), steered: t.steered });
    else if (t.kind === "assistant_reply" && t.stopped) items.push({ kind: "notice", id, text: "Stopped.", tone: "warn" });
    else if (t.kind === "assistant_reply" && (t.text || t.attachments?.length)) {
      items.push({ kind: "assistant", id, text: t.text ?? "", attachments: t.attachments, note: !!t.progressNote });
    }
  });
  return items;
}

/** A frame of a running turn, as the Rust side forwards it. */
export interface ChatEvent { turnId: string; event: string; data: any }

/** Apply one live event. Returns a new list; the old one is not changed. */
export function applyEvent(items: Item[], ev: ChatEvent): Item[] {
  const out = items.slice();
  const last = out[out.length - 1];
  const d = ev.data ?? {};
  const dropThinking = () => {
    const i = out.findIndex((x) => x.kind === "thinking" && x.id === `${ev.turnId}-think`);
    if (i >= 0) out.splice(i, 1);
  };
  const endStream = () => {
    const l = out[out.length - 1];
    if (l?.kind === "assistant" && l.streaming) out[out.length - 1] = { ...l, streaming: false };
  };
  // An error with no new question after it, followed by more work: the run recovered, so it is not a red error.
  if (last?.kind === "notice" && last.tone === "error" && (ev.event === "tool_progress" || (ev.event === "delta" && d?.choices?.[0]?.delta?.content))) {
    out[out.length - 1] = { ...last, tone: "info", text: /too long for the model/.test(last.text) ? "The chat filled the model's context; the run recovered and carried on." : `${last.text} The run recovered and carried on.` };
  }
  switch (ev.event) {
    case "delta": {
      const text: string | undefined = d?.choices?.[0]?.delta?.content;
      if (!text) return items;
      dropThinking();
      const last = out[out.length - 1];
      if (last?.kind === "assistant" && last.streaming) out[out.length - 1] = { ...last, text: last.text + text };
      else out.push({ kind: "assistant", id: `${ev.turnId}-a${out.length}`, text, streaming: true, turnId: ev.turnId });
      return out;
    }
    case "tool_progress": {
      if (hiddenTool(d.tool)) return items;
      endStream();
      const step: Step = { id: d.call_id ?? `${ev.turnId}-t${out.length}`, tool: d.tool ?? "tool", line: d.line || toolName(d.tool ?? "tool"), status: "running", startedAt: Date.now(),
        args: typeof d.label === "string" ? d.label.slice(0, 4000) : undefined };
      const l = out[out.length - 1];
      if (l?.kind === "activity") out[out.length - 1] = { ...l, steps: [...l.steps, step] };
      else out.push({ kind: "activity", id: `${ev.turnId}-act${out.length}`, steps: [step] });
      return out;
    }
    case "tool_result": {
      for (let i = out.length - 1; i >= 0; i--) {
        const it = out[i];
        if (it.kind !== "activity") continue;
        const at = it.steps.findIndex((s) => s.id === d.call_id);
        if (at < 0) continue;
        const steps = it.steps.slice();
        steps[at] = { ...steps[at], status: d.status === "ok" ? "ok" : "error", line: d.line || steps[at].line, summary: d.summary, durationMs: d.duration_ms };
        out[i] = { ...it, steps };
        return out;
      }
      return items;
    }
    case "reply_attachments": {
      const files: string[] = Array.isArray(d.attachments) ? d.attachments.filter((f: unknown) => typeof f === "string") : [];
      if (!files.length) return items;
      for (let i = out.length - 1; i >= 0; i--) {
        const it = out[i];
        if (it.kind === "user") break;
        if (it.kind === "assistant") { out[i] = { ...it, attachments: files, turnId: ev.turnId }; return out; }
      }
      out.push({ kind: "assistant", id: `${ev.turnId}-files`, text: "", attachments: files, turnId: ev.turnId });
      return out;
    }
    case "reasoning_progress": {
      const text = typeof d.text === "string" ? d.text : "";
      if (!text) return items;
      const id = `${ev.turnId}-think`;
      const i = out.findIndex((x) => x.id === id);
      const item: Item = { kind: "thinking", id, text: text.slice(-600) };
      if (i >= 0) out[i] = item; else out.push(item);
      return out;
    }
    case "plan_updated": {
      const steps = Array.isArray(d.plan?.items) ? d.plan.items.filter((x: any) => typeof x?.step === "string").map((x: any) => ({ step: x.step, status: String(x.status ?? "pending") })) : [];
      if (!steps.length) return items;
      const id = `${ev.turnId}-plan`;
      const i = out.findIndex((x) => x.id === id);
      if (i >= 0) out[i] = { kind: "plan", id, steps }; else out.push({ kind: "plan", id, steps });
      return out;
    }
    case "usage": {
      const u = d.usage ?? {};
      const g = d.generation;
      const stats = { prompt: Number(u.prompt_tokens) || 0, completion: Number(u.completion_tokens) || 0,
        ...(g && g.duration_ms > 0 ? { tps: g.completion_tokens / (g.duration_ms / 1000) } : {}) };
      if (!stats.prompt && !stats.completion) return items; // a provider that reports no usage
      for (let i = out.length - 1; i >= 0; i--) {
        const it = out[i];
        if (it.kind === "user") break;
        if (it.kind === "assistant" && !it.note) { out[i] = { ...it, stats }; return out; }
      }
      return items;
    }
    case "progress_note":
      if (!d.text) return items;
      endStream();
      // The agent's own running commentary reads as text between its steps (Guard notes stay warnings).
      if (d.guard) out.push({ kind: "notice", id: `${ev.turnId}-n${out.length}`, text: d.text, tone: "warn" });
      else {
        const note: Item = { kind: "assistant", id: `${ev.turnId}-pn${out.length}`, text: d.text, note: true, turnId: ev.turnId };
        // The agent announces a batch's tool calls just before the note that explains them:
        // put the note above the calls it introduces (the ones started in the last moment).
        const l = out[out.length - 1];
        const now = Date.now();
        if (l?.kind === "activity") {
          const fresh = l.steps.filter((x) => x.startedAt != null && now - x.startedAt < 600);
          const older = l.steps.filter((x) => !fresh.includes(x));
          if (fresh.length && !older.length) out.splice(out.length - 1, 0, note);
          else if (fresh.length) out.splice(out.length - 1, 1, { ...l, steps: older }, note, { kind: "activity", id: `${l.id}-b${out.length}`, steps: fresh });
          else out.push(note);
        } else out.push(note);
      }
      return out;
    case "provider_waiting":
      if (last?.kind === "notice" && last.id.endsWith("-wait")) return items;
      out.push({ kind: "notice", id: `${ev.turnId}-wait`, text: `Waiting for the model: ${d.reason ?? "not reachable"}. Retrying.`, tone: "warn" });
      return out;
    case "steer_applied": {
      // Ends the draft before it, whose cursor would otherwise blink on. The Guard steers too: its message is not the person's.
      endStream();
      const since = out.slice(out.map((x) => x.kind).lastIndexOf("user") + 1);
      const at = (t: RegExp) => since.map((x) => x.kind === "notice" && t.test(x.text)).lastIndexOf(true);
      const guard = at(/^Recovery guidance queued/) > at(/added to the running turn/);
      out.push({ kind: "notice", id: `${ev.turnId}-st${out.length}`, text: guard ? "The Guard's guidance was added to the running turn." : "Your message was added to the running turn.", tone: "info" });
      return out;
    }
    case "error":
      endStream();
      settleSteps(out, "stopped");
      out.push({ kind: "notice", id: `${ev.turnId}-e${out.length}`, text: d.failure?.phrase || d.error || "The turn failed.", tone: "error" });
      return out;
    case "aborted":
      dropThinking();
      endStream();
      settleSteps(out, "stopped");
      out.push({ kind: "notice", id: `${ev.turnId}-x`, text: "Stopped.", tone: "warn" });
      return out;
    case "done":
      dropThinking();
      endStream();
      settleSteps(out, "ok");
      return out;
    default:
      return items;
  }
}

/** A turn ended: calls still marked running get their final state and stop their timers. */
function settleSteps(out: Item[], to: "ok" | "stopped"): void {
  const now = Date.now();
  for (let i = 0; i < out.length; i++) {
    const it = out[i];
    if (it.kind === "activity" && it.steps.some((s) => s.status === "running")) {
      out[i] = {
        ...it,
        steps: it.steps.map((s) => (s.status === "running"
          ? { ...s, status: to, durationMs: s.durationMs ?? (s.startedAt != null ? now - s.startedAt : undefined) }
          : s)),
      };
    }
  }
}

/** ZIP attachments get a checked download card; anything else is shown as a path. */
export function isZip(path: string): boolean {
  return /\.zip$/i.test(path);
}

export function failures(steps: Step[]): number {
  return steps.filter((s) => s.status === "error" && !skippedStep(s)).length;
}

/** Sidebar title for a stored session row. */
export function sessionTitle(s: { title?: string | null; id: string }): string {
  const plain = (s.title ?? "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
  return plain || "Untitled chat";
}

/** The agent's own `reply` tool carries the answer itself; it is not shown as tool activity. */
export function hiddenTool(tool: string | undefined): boolean {
  return tool === "reply";
}

/** Why a call the agent held back never ran, or null when it did run. A held call is not a failure. */
export function skipReason(s: Step): string | null {
  if (s.status !== "error") return null;
  const text = cleanSummary(s.summary ?? "");
  if (/^Skipped (a|an|the) /.test(text)) return "skipped, already done this turn";
  if (/^Build deferred once for review\./.test(text)) return "held once for a review before building";
  if (/^A ZIP already exists for this source this turn\./.test(text)) return "skipped, already built this turn";
  if (/^Campaign already read this turn\./.test(text)) return "skipped, already read this turn";
  if (/^not run: it came after `/.test(text)) return "not run, an earlier call in the batch stopped it";
  return null;
}

export function skippedStep(s: Step): boolean {
  return skipReason(s) !== null;
}

/** Tool output without the agent's untrusted-content wrapper lines. */
export function cleanSummary(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^\[external content from MCP server .*\]$/.test(l.trim()) && !/^<<<(END )?UNTRUSTED EXTERNAL CONTENT [\w-]*>>>$/.test(l.trim()))
    .join("\n")
    .trim();
}

/** An MCP server's name for a row: "forgeworks-local-bridge-bridge" → "local bridge". */
export function serverLabel(server: string): string {
  const parts = server.replace(/^forgeworks-/, "").split(/[-_]+/).filter(Boolean);
  const dedup = parts.filter((p, i) => p !== parts[i - 1]);
  return dedup.join(" ");
}

/** "Used forgeworks-local-bridge-bridge: factorio find" → action "Factorio find", server "local bridge". */
export function stepLabel(line: string): { action: string; server: string | null } {
  const m = /^(?:Used|Using|Couldn['’]t use|Could not use|Calling|Called)\s+([\w.-]+):\s+(.+)$/.exec(line);
  if (!m) return { action: line, server: null };
  const action = m[2].charAt(0).toUpperCase() + m[2].slice(1);
  return { action, server: serverLabel(m[1]) };
}

/** Consecutive finished calls of the same tool (or the same failure) folded into one group. */
export function foldSteps(steps: Step[]): Step[][] {
  const out: Step[][] = [];
  for (const s of steps) {
    const last = out[out.length - 1];
    const head = last?.[0];
    const same = head && head.tool === s.tool && head.status === s.status && skippedStep(head) === skippedStep(s)
      && (s.status === "ok" || (s.status === "error" && head.line === s.line));
    if (last && same) last.push(s);
    else out.push([s]);
  }
  return out;
}

/** Which MCP server a step used, from its tool id (`mcp.<server>.<tool>`) or its line ("Used <server>: …"). */
function stepServer(s: Step): string | null {
  const fromLine = stepLabel(s.line).server;
  if (fromLine) return fromLine;
  const m = /^mcp[.:_]+([^.:]+)[.:]/.exec(s.tool);
  return m ? serverLabel(m[1]) : null;
}

const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** One plain-English line for a run of tool calls: "Ran 5 commands, used Local Bridge, and explored files". */
export function activitySummary(steps: Step[]): string {
  let commands = 0, reads = 0, edits = 0, web = 0, browser = 0, skills = 0, memory = 0, other = 0;
  const servers: string[] = [];
  for (const s of steps) {
    const server = stepServer(s);
    const t = s.tool.toLowerCase();
    if (server) { const name = /bridge/.test(server) ? "Forgeworks Local Bridge" : titleCase(server); if (!servers.includes(name)) servers.push(name); }
    else if (/shell|exec|terminal|process/.test(t)) commands++;
    else if (/fs\.(write|edit|patch|replace|move|delete|trash|mkdir)|write_file|edit_file/.test(t)) edits++;
    else if (/fs\.|read|list|glob|grep|search_files|find/.test(t)) reads++;
    else if (/^web\.|websearch|webfetch|http/.test(t)) web++;
    else if (/browser/.test(t)) browser++;
    else if (/skill/.test(t)) skills++;
    else if (/memory|profile|lesson/.test(t)) memory++;
    else other++;
  }
  const parts: string[] = [];
  if (commands) parts.push(`ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  if (servers.length) parts.push(`used ${servers.join(" and ")}`);
  if (edits) parts.push(`edited ${edits === 1 ? "a file" : `${edits} files`}`);
  if (reads) parts.push(reads === 1 ? "read a file" : "explored files");
  if (web) parts.push("searched the web");
  if (browser) parts.push("used the browser");
  if (skills) parts.push(skills === 1 ? "used a skill" : `used ${skills} skills`);
  if (memory) parts.push("checked memory");
  if (other) parts.push(`used ${other} other ${other === 1 ? "tool" : "tools"}`);
  if (!parts.length) return "Working";
  const text = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")}${parts.length > 2 ? "," : ""} and ${parts[parts.length - 1]}`;
  return text[0].toUpperCase() + text.slice(1);
}
