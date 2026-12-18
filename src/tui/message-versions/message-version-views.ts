import type { QuestionVersions } from "../../session/session-message-versions.js";
import type { ChatMessage } from "../tui-state.js";

/**
 * ATO-3924: the "‹ 2/3 ›" switchers in the terminal, the same views the
 * desktop draws (`desktop/renderer/message-versions.js`, ATO-2470).
 *
 * The data is the agent's: `listMessageVersions` (session-message-versions.ts)
 * lists every question that has another version, an earlier text an edit
 * kept (a branch, `b<i>`) or an answer `[try again]` / Regenerate kept
 * (`r<i>`). Two views are drawn from it, as in the desktop:
 *
 *   - `edit`: on a question whose text differs between versions, its
 *     different texts, oldest first;
 *   - `answer`: under the answer to a question that has other answers to
 *     the same text, oldest first, the one on screen among them. Also on
 *     the failed-turn notice of the last question, the failed try being
 *     the newest version.
 */

export type VersionKind = "edit" | "answer";

interface EditEntry {
  readonly text: string;
  readonly at: number;
  readonly live: boolean;
  /** The newest kept version with this text: what a step to it switches to. */
  readonly ref: string | null;
}

interface AnswerEntry {
  readonly ref: string | null;
  readonly at: number;
}

/** A switcher's list; `pos` is the one on screen, 1-based. */
export interface VersionView {
  readonly refs: readonly (string | null)[];
  readonly pos: number;
  readonly total: number;
}

const norm = (text: string | null | undefined): string => String(text ?? "").trim();

const order = <T extends { at: number }>(isLive: (entry: T) => boolean) =>
  (a: T, b: T): number => (a.at !== b.at ? a.at - b.at : isLive(a) ? 1 : isLive(b) ? -1 : 0);

/** The question's different texts, oldest first; null when there is only one. */
export function editView(question: QuestionVersions, shownText: string): VersionView | null {
  const groups = new Map<string, { text: string; at: number; live: boolean; ref: string | null; keptAt: number }>();
  const group = (text: string) => {
    let entry = groups.get(text);
    if (!entry) {
      entry = { text, at: Infinity, live: false, ref: null, keptAt: -Infinity };
      groups.set(text, entry);
    }
    return entry;
  };
  for (const version of question.versions) {
    const entry = group(norm(version.text));
    entry.at = Math.min(entry.at, version.at);
    if (version.keptAt > entry.keptAt) {
      entry.keptAt = version.keptAt;
      entry.ref = version.ref;
    }
  }
  const live = group(norm(question.live ? question.live.text : shownText));
  live.live = true;
  if (question.live) live.at = Math.min(live.at, question.live.at);
  const list: EditEntry[] = [...groups.values()].sort(order<EditEntry>((e) => e.live));
  if (list.length < 2) return null;
  return {
    refs: list.map((e) => (e.live ? null : e.ref)),
    pos: list.findIndex((e) => e.live) + 1,
    total: list.length,
  };
}

/** The answers to the text in the chat, oldest first, the one on screen among them; null when there is only one. */
export function answerView(question: QuestionVersions, shownText: string): VersionView | null {
  const text = norm(question.live ? question.live.text : shownText);
  const kept: AnswerEntry[] = question.versions
    .filter((version) => norm(version.text) === text)
    .map((version) => ({ ref: version.ref, at: version.answerAt ?? version.keptAt }));
  if (kept.length === 0) return null;
  // The one on screen: its answer's time, or the newest when it has none (a failed try).
  const current: AnswerEntry = { ref: null, at: question.live?.answerAt ?? Infinity };
  const list = [...kept, current].sort(order<AnswerEntry>((e) => e === current));
  return { refs: list.map((e) => e.ref), pos: list.indexOf(current) + 1, total: list.length };
}

/** The ref one step back (`-1`) or forward (`1`); null at either end. */
export function stepRef(view: VersionView, dir: -1 | 1): string | null {
  return view.refs[view.pos - 1 + dir] ?? null;
}

/** One switcher, keyed by the message it sits under. */
export interface VersionSwitcher {
  readonly kind: VersionKind;
  readonly view: VersionView;
  /** Questions before it, as the session counts them. */
  readonly priorQuestions: number;
  /** The question text the switch names, so a changed chat refuses. */
  readonly expectText: string | undefined;
}

const isQuestion = (m: ChatMessage): boolean => m.role === "user" && m.steered !== true;
const isAnswer = (m: ChatMessage): boolean =>
  m.role === "assistant" && m.progressNote !== true && norm(m.text).length > 0;

/** The question an answer belongs to, when it is that turn's last answer. */
function questionOfAnswer(messages: readonly ChatMessage[], at: number): number {
  for (let i = at + 1; i < messages.length; i += 1) {
    if (isQuestion(messages[i]!)) break;
    if (isAnswer(messages[i]!)) return -1;
  }
  return previousQuestion(messages, at);
}

/** The question a failed-turn notice belongs to: the chat's last, with no answer on screen. */
function questionOfFailure(messages: readonly ChatMessage[], at: number): number {
  if (messages.slice(at + 1).some(isQuestion)) return -1;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (isAnswer(messages[i]!)) return -1;
    if (isQuestion(messages[i]!)) return i;
  }
  return -1;
}

function previousQuestion(messages: readonly ChatMessage[], at: number): number {
  for (let i = at - 1; i >= 0; i -= 1) if (isQuestion(messages[i]!)) return i;
  return -1;
}

/**
 * Every switcher for the chat on screen. `clearedQuestions`: the
 * questions `/clear` took off the screen that the session still holds
 * (ATO-1420), so positions are the session's, not the screen's.
 */
export function buildVersionSwitchers(
  messages: readonly ChatMessage[],
  questions: readonly QuestionVersions[],
  clearedQuestions: number,
): ReadonlyMap<string, VersionSwitcher> {
  const out = new Map<string, VersionSwitcher>();
  if (questions.length === 0) return out;
  const byPosition = new Map(questions.map((q) => [q.priorQuestions, q]));
  const positions = new Map<number, number>();
  let count = clearedQuestions;
  messages.forEach((m, i) => {
    if (!isQuestion(m)) return;
    positions.set(i, count);
    count += 1;
  });
  const add = (messageId: string, kind: VersionKind, at: number): void => {
    const p = positions.get(at);
    const question = p === undefined ? undefined : byPosition.get(p);
    if (!question || question.compacted || p === undefined) return;
    const shown = messages[at]!.text;
    const view = kind === "edit" ? editView(question, shown) : answerView(question, shown);
    if (view) out.set(messageId, { kind, view, priorQuestions: p, expectText: question.live?.text });
  };
  messages.forEach((m, i) => {
    if (isQuestion(m)) add(m.id, "edit", i);
    else if (isAnswer(m)) {
      const q = questionOfAnswer(messages, i);
      if (q >= 0) add(m.id, "answer", q);
    } else if (m.role === "system" && m.retryText !== undefined) {
      const q = questionOfFailure(messages, i);
      if (q >= 0) add(m.id, "answer", q);
    }
  });
  return out;
}
