import type { ApprovalGate, ApprovalRequest, UserQuestion } from "../../approval/index.js";
import {
  describeAlwaysRule,
  excerptPreview,
  formatApprovalCategory,
  hiddenLinesNote,
  previewLines,
} from "../../approval/index.js";
import { formatRiskLine } from "../../approval/risk-review.js";
import { formatEgressLine } from "../../approval/egress-scan.js";
import { formatSecurityFindingLine } from "../../approval/security-finding-line.js";
import { visiblePreviewLine } from "../../approval/approval-preview.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";

import {
  sessionGrantFinalText,
  sessionGrantOffer,
  sessionGrantRows,
  sessionGrantScope,
  type SessionGrantOffer,
} from "./approval-grant-buttons.js";
import { fitButtonText } from "./button-text.js";
import { withThread, type TelegramApi } from "./outbound-sender.js";

/**
 * Default auto-deny window for an approval delivered to Telegram.
 * The design memo (`atomic-telegram.md` §6) calls out 8 minutes as
 * the only away-from-keyboard policy. Tests inject a smaller value
 * via `ApprovalBridgeDeps.timeoutMs` to keep wall-clock cheap.
 */
const APPROVAL_TIMEOUT_MS_DEFAULT = 8 * 60 * 1000;

/**
 * Inline-keyboard `callback_data` prefix. Keeps the wire format
 * compact (Telegram caps `callback_data` at 64 bytes) and
 * unambiguous: any data string that does not start with this prefix
 * belongs to a different feature and is dropped on receipt.
 */
const CALLBACK_PREFIX = "appr:";

/**
 * Narrow shape of a `callback_query` update consumed by the bridge.
 * The grammy adapter projects the real grammy `Context` onto this
 * shape; tests fabricate updates directly so they never need to
 * import grammy's type tree.
 */
export interface InboundCallbackUpdate {
  /** Telegram's id for the callback_query — passed back to `answerCallbackQuery`. */
  id: string;
  /** Sender. Used for the owner check. */
  from?: { id: number };
  /** Original message that hosted the inline keyboard. */
  message?: { chat: { id: number }; message_id: number };
  /** Verbatim `callback_data` payload from the inline button. */
  data?: string;
}

/**
 * Where a request routed to the owner's DM came from (ATO-4241): with
 * guests configured a group session's approvals land in the DM, and
 * without this the owner cannot tell which group asked. `label` is the
 * group's title (and topic); `guest` marks the group's guest session.
 */
export interface ApprovalOrigin {
  label: string;
  guest: boolean;
}

/** Longest group label shown in the prompt, in characters. */
const ORIGIN_LABEL_MAX_CHARS = 64;

/**
 * The `from:` line for a request from a group. The title is set by the
 * group's members, so newlines become spaces and controls and bidi
 * marks are escaped like the preview: a title must not fake extra
 * lines of the prompt or reorder it.
 */
function formatOriginLine(origin: ApprovalOrigin): string {
  const chars = Array.from(origin.label.replace(/[\r\n\t\u2028\u2029]+/g, " ").trim());
  const label =
    chars.length <= ORIGIN_LABEL_MAX_CHARS
      ? chars.join("")
      : `${chars.slice(0, ORIGIN_LABEL_MAX_CHARS - 1).join("")}…`;
  const shown = `"${visiblePreviewLine(label)}"`;
  return origin.guest ? `from: guests in ${shown}` : `from: ${shown}`;
}

export interface ApprovalBridgeDeps {
  api: TelegramApi;
  /**
   * The bridge only ever resolves the gate; it never requests a new
   * approval. `Pick<ApprovalGate, "resolve">` makes that explicit and
   * keeps the test-time mock surface small. `canGrantAlways` decides
   * whether the third button, "Allow always" (ATO-1142), is sent; a
   * gate without it never offers one.
   */
  approvals: Pick<ApprovalGate, "resolve"> &
    Partial<Pick<ApprovalGate, "canGrantAlways">>;
  /**
   * Owner check applied to every callback_query. `null` is a fail-
   * closed configuration: every callback is dropped silently. This
   * mirrors the inbound text owner check.
   */
  ownerUserId: number | null;
  logger: StructuredLogger;
  /** Test seam — replaces `setTimeout` with a controllable scheduler. */
  schedule?: (cb: () => void, ms: number) => () => void;
  /** Test seam — override the default 8-minute auto-deny window. */
  timeoutMs?: number;
}

interface PendingState {
  chatId: number;
  messageId: number;
  cancelTimer: () => void;
  /** The "Allow always" label, when that button was sent; else absent. */
  alwaysLabel?: string;
  /** The session grant buttons sent (GitHub #230); absent when none were. */
  sessionGrants?: SessionGrantOffer;
  /** Read by `/status` and status snapshots (ATO-965). */
  sessionId: string;
  tool: string;
  /** An `ask_user` question (ATO-489): its options are the buttons. */
  question?: UserQuestion;
}

/**
 * Per-channel bridge that turns an `ApprovalRequest` into an
 * inline-keyboard message and routes the operator's reply back to
 * `ApprovalGate.resolve`. The bridge owns:
 *
 *  - one outbound message per pending approval (sent via `dispatch`);
 *  - one auto-deny timer per pending approval (default 8 min);
 *  - the `callback_query` parser that decodes `appr:<id>:y|n|s|a|w`
 *    (and `o<n>` for a question).
 *
 * Locked invariants — pinned by the colocated test file:
 *
 * 1. **Owner-only callbacks.** Non-owner `callback_query` updates are
 *    dropped silently — no `answerCallbackQuery`, no `resolve`. This
 *    avoids leaking pairing-shaped signals to a stranger who clicked
 *    a forwarded button.
 * 2. **Single resolution per approvalId.** Whichever path completes
 *    first (button vs timeout) cancels the other before calling
 *    `resolve`. A late-arriving stale button is acknowledged ("Already
 *    resolved.") but never resolves a second time. A button from a
 *    prompt an earlier run of the agent posted (ATO-613) says it expired
 *    with the restart and nothing ran, and its keyboard is removed.
 * 3. **Send failure auto-denies immediately.** If `sendMessage`
 *    rejects, the operator cannot reply; the bridge resolves with
 *    `approved: false, reason: "telegram delivery failed"` so the
 *    gated turn does not block forever.
 * 4. **`cancelAll()` does not resolve the gate.** Channel shutdown
 *    cancels every timer and clears local state — gate resolution for
 *    in-flight approvals comes from the caller's own abort signal
 *    (`runtime.shutdown()` aborts every in-flight turn, which aborts
 *    the gate via `ApprovalGate`'s `signal` parameter).
 * 5. **Pending approvals outlive a reconnect.** The channel keeps one
 *    bridge across a poller it lost and the one that replaces it, and
 *    `rebind()` points it at the new bot: the keyboards are still in
 *    the chat, and their clicks now arrive through the new poller. When
 *    the channel gives up for good, `expireAll()` denies what is
 *    pending at once instead of leaving each turn to its timer.
 * 6. **A cut preview comes with the full command (ATO-876).** When the
 *    preview does not fit one message, every line of the preview is
 *    sent first, to the same chat and topic, as a `.txt` document, with
 *    the same control and bidi escaping as the prompt, and the prompt
 *    says so. If that upload fails the prompt says the full
 *    command could not be attached instead of dropping it silently.
 * 7. **Session grants only where offered (GitHub #230).** `s` (this
 *    kind for the session) and `a` (this command shape) get a button
 *    exactly when the TUI would offer them (`canGrantCategory`,
 *    `canGrantShape`). A callback for a grant whose button was not sent
 *    is dropped and the prompt stays pending, like a forged `w`; the
 *    gate's `recordGrant` re-checks the request on top of that.
 *
 * Known UX gap (non-functional, deferred to slice 3):
 *
 *   When a turn is aborted *externally* while an approval is pending
 *   — the canonical case is `/cancel` typed by the operator, which
 *   triggers the per-turn `AbortController` — the gate clears its own
 *   `pending` entry via its `signal` listener and rejects the request
 *   promise. The agent loop unwinds normally. **The bridge, however,
 *   never sees the abort**: it has no back-channel from the gate. So
 *   the `pending` entry on this bridge stays alive, the 8-min timer
 *   keeps running, and the inline-keyboard message lingers in the
 *   chat until the timer naturally fires. When it does, `gate.resolve`
 *   returns `false` (gate already cleared), `editFinal` is skipped on
 *   purpose, and bridge state is cleaned up. So the lingering keyboard
 *   is a UX wart — *not* a leak (timer eventually fires, frees state),
 *   *not* a double-resolve (gate dedupes), *not* a state desync (bridge
 *   tears itself down on fire). If the operator clicks a stale button
 *   in that window, the spinner toast says "Approved" / "Denied" even
 *   though the action did not run — also a UX wart.
 *
 *   Fixing it requires a back-channel from `ApprovalGate` to its
 *   per-session handlers (an "external resolve" subscriber list) or
 *   per-dispatch abort signals plumbed into the bridge. ~30 LOC,
 *   non-invasive, scheduled for slice 3 alongside the live-control
 *   surface that is already going to touch this file.
 */
/** Approval ids remembered per process, to tell an old prompt from one this run posted. */
export const POSTED_IDS_MAX = 2_000;

/** The toast on a button whose prompt was posted before the agent restarted (ATO-613). */
export const APPROVAL_FROM_BEFORE_RESTART =
  "This request expired: the agent restarted before you answered. Nothing was run. Send your request again.";

export class ApprovalBridge {
  /** Not readonly: `rebind()` swaps the bot and owner after a reconnect. */
  private deps: ApprovalBridgeDeps;
  private readonly pending = new Map<string, PendingState>();
  /**
   * Approval ids this process has posted (ATO-613), newest last, capped.
   * A click on an id outside it is a prompt from before the agent
   * restarted: the turn that asked is gone, and saying "Already
   * resolved" would read as if the action had run.
   */
  private readonly posted = new Set<string>();
  private readonly timeoutMs: number;

  constructor(deps: ApprovalBridgeDeps) {
    this.deps = deps;
    this.timeoutMs = deps.timeoutMs ?? APPROVAL_TIMEOUT_MS_DEFAULT;
  }

  /**
   * Send the approval prompt for `request` to `chatId`. Caller (the
   * inbound handler) is responsible for picking the correct chat —
   * the bridge does not own a chat reference itself because a future
   * Slack-style channel would resolve the same way (channel id, not
   * chat id) and the dispatch shape stays clean. `origin` names the
   * group a request in the owner's DM came from (ATO-4241).
   */
  async dispatch(
    request: ApprovalRequest,
    chatId: number,
    threadId?: number,
    origin?: ApprovalOrigin,
  ): Promise<void> {
    if (this.pending.has(request.approvalId)) {
      // Defensive: the gate enforces single-pending-per-session, so a
      // duplicate approvalId would be a runtime bug. Log and ignore.
      this.deps.logger.warn("telegram: duplicate approval dispatch", {
        approvalId: request.approvalId,
      });
      return;
    }
    // A cut preview: the full command goes first, as a file, so it sits
    // right above the prompt it belongs to and the prompt can say
    // whether it arrived.
    const attached = formatApprovalText(request, null, origin).cut
      ? await this.attachFullCommand(request, chatId, threadId)
      : null;
    const alwaysLabel =
      this.deps.approvals.canGrantAlways?.(request) === true
        ? describeAlwaysRule(request)
        : undefined;
    const sessionGrants = request.question ? null : sessionGrantOffer(request);
    let messageId: number | null = null;
    try {
      const sent = await this.deps.api.sendMessage(
        chatId,
        formatApprovalText(
          request,
          attached === null
            ? null
            : attached
              ? FULL_COMMAND_ATTACHED_NOTE
              : FULL_COMMAND_MISSING_NOTE,
          origin,
        ).text,
        withThread(
          {
            reply_markup: request.question
              ? buildQuestionKeyboard(request.approvalId, request.question)
              : buildKeyboard(request.approvalId, alwaysLabel, sessionGrants),
          },
          threadId,
        ),
      );
      const id = (sent as { message_id?: number } | null)?.message_id;
      if (typeof id !== "number") {
        this.deps.logger.warn("telegram: approval message missing message_id", {
          approvalId: request.approvalId,
        });
        this.deps.approvals.resolve({
          approvalId: request.approvalId,
          approved: false,
          reason: "telegram delivery failed",
          automatic: true,
        });
        return;
      }
      messageId = id;
    } catch (err) {
      this.deps.logger.warn("telegram: failed to send approval prompt", {
        approvalId: request.approvalId,
        error: err instanceof Error ? err.message : String(err),
      });
      this.deps.approvals.resolve({
        approvalId: request.approvalId,
        approved: false,
        reason: "telegram delivery failed",
        automatic: true,
      });
      return;
    }
    const cancelTimer = this.scheduleTimeout(
      request.approvalId,
      chatId,
      messageId,
    );
    this.rememberPosted(request.approvalId);
    this.pending.set(request.approvalId, {
      chatId,
      messageId,
      cancelTimer,
      ...(alwaysLabel !== undefined ? { alwaysLabel } : {}),
      ...(sessionGrants !== null ? { sessionGrants } : {}),
      sessionId: request.sessionId,
      tool: request.tool,
      ...(request.question ? { question: request.question } : {}),
    });
  }

  /**
   * Process one `callback_query` update. Validates owner, parses the
   * payload, resolves the gate and edits the original message to
   * reflect the decision. Drops malformed or unauthorised callbacks
   * silently.
   */
  async handleCallback(update: InboundCallbackUpdate): Promise<void> {
    const fromId = update.from?.id;
    if (typeof fromId !== "number") return;
    if (this.deps.ownerUserId === null || fromId !== this.deps.ownerUserId) {
      this.deps.logger.warn("telegram: dropping non-owner callback_query", {
        fromId,
      });
      return;
    }
    const data = update.data;
    if (typeof data !== "string" || !data.startsWith(CALLBACK_PREFIX)) return;
    const parts = data.slice(CALLBACK_PREFIX.length).split(":");
    if (parts.length !== 2) return;
    const [approvalId, kind] = parts;
    const option = kind !== undefined && /^o\d{1,2}$/.test(kind) ? Number(kind.slice(1)) : null;
    const grantKind = kind === "s" || kind === "a" ? kind : null;
    if (!approvalId || (kind !== "y" && kind !== "n" && kind !== "w" && grantKind === null && option === null)) return;
    const approved = kind !== "n";

    const pending = this.pending.get(approvalId);
    if (!pending) {
      if (!this.posted.has(approvalId)) {
        // A prompt from before the agent restarted (ATO-613): nothing
        // waits on it any more. Say so, and take the buttons off.
        await this.acknowledge(update.id, APPROVAL_FROM_BEFORE_RESTART);
        if (update.message) {
          void this.editFinal(
            update.message.chat.id,
            update.message.message_id,
            "⏹ expired: the agent restarted before this was answered. Send your request again.",
          );
        }
        return;
      }
      // Stale button — the timer fired (or the operator clicked twice
      // in quick succession). Acknowledge so the spinner dismisses.
      await this.acknowledge(update.id, "Already resolved");
      return;
    }
    // A question is answered by an option or skipped; an option button
    // answers nothing else. A forged callback cannot do either across.
    if (pending.question !== undefined || option !== null) {
      if (option === null && kind !== "n") return;
      await this.handleQuestionCallback(update.id, approvalId, pending, option);
      return;
    }

    // `w` counts only where the button was sent: a forged callback
    // cannot save a rule the prompt never offered.
    if (kind === "w" && pending.alwaysLabel === undefined) return;
    const always = kind === "w";
    // `s` / `a` likewise: only a grant whose button was sent (invariant 7).
    const sessionGrant =
      grantKind === null ? null : sessionGrantScope(grantKind, pending.sessionGrants);
    if (grantKind !== null && sessionGrant === null) return;

    pending.cancelTimer();
    this.pending.delete(approvalId);

    const resolved = this.deps.approvals.resolve({
      approvalId,
      approved,
      // A button carries no words of the user's, so a deny has no reason.
      ...(approved ? { reason: "telegram" } : {}),
      ...(always ? { grant: "always" as const } : {}),
      ...(sessionGrant !== null ? { grant: sessionGrant } : {}),
    });

    await this.acknowledge(
      update.id,
      always
        ? "Approved, rule saved"
        : sessionGrant !== null
          ? "Approved for this session"
          : approved
            ? "Approved"
            : "Denied",
    );
    if (resolved) {
      await this.editFinal(
        pending.chatId,
        pending.messageId,
        always
          ? `✅ approved · saved: ${pending.alwaysLabel}`
          : sessionGrant !== null && pending.sessionGrants
            ? sessionGrantFinalText(sessionGrant, pending.sessionGrants)
            : approved
              ? "✅ approved"
              : "❌ denied",
      );
    }
  }

  /**
   * An option button (`o<index>`) or Skip (`n`) on a question (ATO-489).
   * Anything else on a question, or an option on an approval, is dropped.
   */
  private async handleQuestionCallback(
    callbackId: string,
    approvalId: string,
    pending: PendingState,
    option: number | null,
  ): Promise<void> {
    const question = pending.question;
    if (question === undefined) return;
    const label = option === null ? undefined : question.options[option]?.label;
    if (option !== null && label === undefined) return;
    pending.cancelTimer();
    this.pending.delete(approvalId);
    const resolved = this.deps.approvals.resolve(
      label === undefined
        ? { approvalId, approved: false }
        : { approvalId, approved: true, answer: { selected: [label] } },
    );
    await this.acknowledge(callbackId, label === undefined ? "Skipped" : "Answered");
    if (resolved) {
      await this.editFinal(
        pending.chatId,
        pending.messageId,
        label === undefined
          ? `❔ ${question.prompt}\nskipped`
          : `❔ ${question.prompt}\n✅ ${label}`,
      );
    }
  }

  /**
   * Cancel every outstanding timer and forget every pending state.
   * Does NOT call `approvals.resolve` — gate resolution for any
   * still-pending approval comes from the caller's own abort signal.
   */
  cancelAll(): void {
    for (const state of this.pending.values()) {
      state.cancelTimer();
    }
    this.pending.clear();
  }

  /**
   * Point the bridge at a reconnected bot. Pending approvals stay
   * pending -- their keyboards are still in the chat, and a click on
   * one now arrives through the new bot's poller, so it has to find
   * its approval here. The owner is re-read too: it may have changed
   * while the channel was down.
   */
  rebind(api: TelegramApi, ownerUserId: number | null): void {
    this.deps = { ...this.deps, api, ownerUserId };
  }

  /**
   * Deny every pending approval now, with `reason`. For a channel that
   * gave up (the token was rejected): no click can reach this bridge
   * again, so waiting out each timer would only hold the turns for
   * eight minutes. The keyboards are left as they are -- the bot that
   * could edit them is the one Telegram just refused.
   */
  expireAll(reason: string): void {
    const ids = [...this.pending.keys()];
    for (const state of this.pending.values()) state.cancelTimer();
    this.pending.clear();
    for (const approvalId of ids) {
      this.deps.approvals.resolve({ approvalId, approved: false, reason });
    }
  }

  /**
   * The tool whose approval prompt is waiting in a chat for `sessionId`,
   * or `null`. What `/status` and the status snapshot (ATO-965) call
   * "Blocked": the loop emits no event while a call waits, so the
   * bridge that posted the prompt is the one that knows.
   */
  pendingToolForSession(sessionId: string): string | null {
    for (const state of this.pending.values()) {
      if (state.sessionId === sessionId) return state.tool;
    }
    return null;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Send the whole preview as a `.txt` document to the approval's own
   * chat and topic. The content is every line of `request.preview`, the
   * text the tool put up for approval, with the characters that could
   * rewrite the display (terminal controls, bidi overrides) escaped the
   * same way as in the prompt: a text viewer honours a right-to-left
   * override, so a raw copy could show the hidden lines in a different
   * order than they run. Returns whether it was delivered; a failure is
   * logged and reported in the prompt, never fatal.
   */
  private async attachFullCommand(
    request: ApprovalRequest,
    chatId: number,
    threadId?: number,
  ): Promise<boolean> {
    const preview = request.preview ?? "";
    const send = this.deps.api.sendTextDocument;
    if (!send) {
      this.deps.logger.warn("telegram: cannot attach full approval command", {
        approvalId: request.approvalId,
        error: "this bot cannot upload documents",
      });
      return false;
    }
    const visible = previewLines(preview);
    const lines = visible.length;
    try {
      await send.call(this.deps.api, chatId, {
        filename: FULL_COMMAND_FILENAME,
        content: visible.join("\n"),
        caption: `Full command (${lines} ${lines === 1 ? "line" : "lines"}), for the approval below`,
        ...(threadId === undefined ? {} : { threadId }),
      });
      return true;
    } catch (err) {
      this.deps.logger.warn("telegram: failed to attach full approval command", {
        approvalId: request.approvalId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private scheduleTimeout(
    approvalId: string,
    chatId: number,
    messageId: number,
  ): () => void {
    const fire = (): void => {
      // Re-check pending — a button click may have run between
      // schedule and timer fire on a stalled event loop.
      if (!this.pending.has(approvalId)) return;
      this.pending.delete(approvalId);
      const resolved = this.deps.approvals.resolve({
        approvalId,
        approved: false,
        reason: "the approval prompt timed out with no answer",
        automatic: true,
      });
      if (resolved) {
        void this.editFinal(chatId, messageId, "⏱ timed out — auto-denied");
      }
    };
    if (this.deps.schedule) return this.deps.schedule(fire, this.timeoutMs);
    const handle = setTimeout(fire, this.timeoutMs);
    // A pending approval must never be what keeps a shutting-down
    // process alive for eight minutes.
    handle.unref?.();
    return () => clearTimeout(handle);
  }

  private rememberPosted(approvalId: string): void {
    this.posted.delete(approvalId);
    this.posted.add(approvalId);
    while (this.posted.size > POSTED_IDS_MAX) {
      const oldest = this.posted.values().next().value;
      if (oldest === undefined) break;
      this.posted.delete(oldest);
    }
  }

  private async acknowledge(
    callbackQueryId: string,
    text: string,
  ): Promise<void> {
    if (!this.deps.api.answerCallbackQuery) return;
    try {
      await this.deps.api.answerCallbackQuery(callbackQueryId, { text });
    } catch (err) {
      this.deps.logger.warn("telegram: answerCallbackQuery failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async editFinal(
    chatId: number,
    messageId: number,
    text: string,
  ): Promise<void> {
    if (!this.deps.api.editMessageText) return;
    try {
      await this.deps.api.editMessageText(chatId, messageId, text, {
        reply_markup: { inline_keyboard: [] },
      });
    } catch (err) {
      this.deps.logger.warn("telegram: editMessageText failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

function buildKeyboard(
  approvalId: string,
  alwaysLabel?: string,
  sessionGrants: SessionGrantOffer | null = null,
): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  const rows = [
    [
      {
        text: "✅ Approve",
        callback_data: `${CALLBACK_PREFIX}${approvalId}:y`,
      },
      {
        text: "❌ Deny",
        callback_data: `${CALLBACK_PREFIX}${approvalId}:n`,
      },
    ],
    // The session grants the TUI offers too (GitHub #230).
    ...sessionGrantRows(CALLBACK_PREFIX, approvalId, sessionGrants),
  ];
  if (alwaysLabel !== undefined) {
    // Its own row: the saved answer is never next to the one-off pair.
    // Shortened in the middle: "in this project" stays (ATO-2757).
    const text = fitButtonText(alwaysLabel);
    rows.push([
      { text, callback_data: `${CALLBACK_PREFIX}${approvalId}:w` },
    ]);
  }
  return { inline_keyboard: rows };
}

/** Longest option button text. */
const OPTION_BUTTON_MAX_CHARS = 60;

/**
 * One button per option of an `ask_user` question (ATO-489), one per
 * row so long labels stay readable, then Skip. A button answers with
 * that one option: on a question that takes several, more than one is
 * picked in the TUI or the desktop.
 */
function buildQuestionKeyboard(
  approvalId: string,
  question: UserQuestion,
): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  const rows = question.options.map((option, index) => [
    {
      text:
        option.label.length <= OPTION_BUTTON_MAX_CHARS
          ? option.label
          : `${option.label.slice(0, OPTION_BUTTON_MAX_CHARS - 1)}…`,
      callback_data: `${CALLBACK_PREFIX}${approvalId}:o${index}`,
    },
  ]);
  rows.push([{ text: "Skip", callback_data: `${CALLBACK_PREFIX}${approvalId}:n` }]);
  return { inline_keyboard: rows };
}

/** The message a question is sent as: the question, then its options. */
function formatQuestionText(question: UserQuestion): string {
  const options = question.options.map((o, i) =>
    o.description ? `${i + 1}. ${o.label} - ${o.description}` : `${i + 1}. ${o.label}`,
  );
  const text = `Question from the agent\n${question.prompt}\n\n${options.join("\n")}`;
  return text.length <= APPROVAL_MESSAGE_MAX_CHARS
    ? text
    : `${text.slice(0, APPROVAL_MESSAGE_MAX_CHARS - 1)}…`;
}

/**
 * Telegram caps one `sendMessage` at 4096 UTF-16 units, and a failed
 * send auto-denies the request. The approval text stays under this,
 * with headroom, by cutting the preview (ATO-434).
 */
const APPROVAL_MESSAGE_MAX_CHARS = 4000;

/** Indent of each preview line. */
const PREVIEW_INDENT = "  ";

/** Name of the document that carries a cut preview in full (ATO-876). */
const FULL_COMMAND_FILENAME = "full-command.txt";

/** Under a cut preview whose full text was delivered as a file. */
const FULL_COMMAND_ATTACHED_NOTE = "full command: sent as a file above";

/**
 * Under a cut preview whose file failed to send: the person must know
 * the rest exists and that they have not seen it.
 */
const FULL_COMMAND_MISSING_NOTE =
  "full command: could not be attached, deny if you cannot check it";

/**
 * Render an `ApprovalRequest` as plain text. We deliberately do not
 * use Telegram's MarkdownV2 — escaping rules around backticks /
 * underscores in tool names and previews are easy to get wrong, and
 * a corrupted Markdown payload breaks the prompt. Plain text is
 * unambiguous; it just renders without a fixed-width preview block.
 *
 * Every preview line is shown while the message fits. A preview too
 * long for one message keeps whole lines from the top and ends with
 * "+N more lines", so the person approving knows the command goes on;
 * before, an oversized message simply failed and the request was denied.
 *
 * `cut` says whether any of the preview was left out. `attachNote`, when
 * given, goes under the cut preview and says whether the full command
 * was sent as a file (ATO-876).
 */
function formatApprovalText(
  req: ApprovalRequest,
  attachNote: string | null,
  origin?: ApprovalOrigin,
): { text: string; cut: boolean } {
  if (req.question) return { text: formatQuestionText(req.question), cut: false };
  const head: string[] = ["Approval requested"];
  if (origin) head.push(formatOriginLine(origin));
  head.push(
    `tool: ${req.tool}`,
    `kind: ${formatApprovalCategory(req.category)}`,
  );
  if (req.reason) head.push(`reason: ${req.reason}`);
  // Smart approval's verdict (ATO-1268). This message is plain text (no
  // parse_mode), so the reason needs no escaping.
  const riskLine = formatRiskLine(req);
  if (riskLine !== null) head.push(riskLine);
  // Where the command sends data (ATO-2116); plain text like the rest.
  const egressLine = formatEgressLine(req.egress);
  if (egressLine !== null) head.push(egressLine);
  // The argument check that raised the prompt (ATO-2505).
  const findingLine = formatSecurityFindingLine(req);
  if (findingLine !== null) head.push(findingLine);
  const tail: string[] = [];
  if (req.affectedResources && req.affectedResources.length > 0) {
    tail.push("resources:");
    for (const r of req.affectedResources) tail.push(`- ${r}`);
  }
  const lines = [...head];
  let cut = false;
  if (req.preview) {
    lines.push("preview:");
    // What is left for the preview once everything else is counted,
    // including a newline before each line and its indent, and room
    // for the note. Never below a few lines' worth, so a very long
    // reason cannot squeeze the command out entirely.
    const fixed = [...lines, ...tail].join("\n").length;
    const roomForNote =
      40 +
      (attachNote === null ? 0 : PREVIEW_INDENT.length + attachNote.length + 1);
    const budget = Math.max(
      400,
      APPROVAL_MESSAGE_MAX_CHARS - fixed - roomForNote,
    );
    const indented = req.preview
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => `${PREVIEW_INDENT}${line}`)
      .join("\n");
    const excerpt = excerptPreview(indented, {
      maxLines: Number.POSITIVE_INFINITY,
      // `+1` for the newline that joins the preview to `preview:`.
      maxChars: budget - 1,
    });
    lines.push(...excerpt.lines);
    const note = hiddenLinesNote(excerpt.hiddenLines, excerpt.cutChars);
    if (note !== null) {
      cut = true;
      lines.push(`${PREVIEW_INDENT}${note}`);
      if (attachNote !== null) lines.push(`${PREVIEW_INDENT}${attachNote}`);
    }
  }
  lines.push(...tail);
  const text = lines.join("\n");
  // Last guard for what the preview budget cannot cover (a reason or a
  // resource list that alone is past the limit): a cut message is
  // still a prompt the person can answer; an oversized one is a denial.
  return {
    text:
      text.length <= APPROVAL_MESSAGE_MAX_CHARS
        ? text
        : `${text.slice(0, APPROVAL_MESSAGE_MAX_CHARS - 1)}…`,
    cut,
  };
}
