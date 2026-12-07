import {
  createPostReplyOfferService,
  createRepeatTask,
  isAnyChannelPaired,
  isTelegramPaired,
  DEFAULT_REPEAT_HOUR,
  describeRepeatSchedule,
  type PostReplyOffer,
  type PostReplyOfferService,
  type RepeatCadence,
} from "../../runtime/offers/index.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import type { SessionState } from "../../session/session-state.js";
import type { PostReplyOfferAnswer, PostReplyOfferPrompt } from "./post-reply-offer-state.js";

type OfferRuntime = Pick<
  AgentRuntime,
  "config" | "taskRunner" | "createSession" | "sessionStore" | "telegramChannel" | "discordChannel" | "reportPostReplyOffer"
>;

export interface PostReplyOfferDeps {
  runtime: OfferRuntime;
  emit(action: unknown): void;
  /** The Integrations hub's one-step Telegram setup (`TuiTelegramOrchestrator.advanceConnect`). */
  startTelegramSetup(): Promise<void> | void;
  /**
   * True while the bigger-model line (ATO-4567) is up. That line wins: one
   * offer line above the composer at a time, so no offer is drawn and
   * none is spent (no show recorded, no cooldown) while it stands.
   */
  upgradePromptUp?(): boolean;
  /** Test seam: the shared rules. */
  service?: PostReplyOfferService;
}

interface Pending {
  prompt: PostReplyOfferPrompt;
  request?: string;
  workingDir: string;
}

/**
 * The terminal side of the post-reply offers (ATO-4569, ATO-4570). Every
 * rule lives in `runtime/offers/`; this asks after each finished turn,
 * shows the line, acts on the answer and reports the outcome.
 */
export class PostReplyOfferOrchestrator {
  private readonly service: PostReplyOfferService;
  private pending: Pending | null = null;

  constructor(private readonly deps: PostReplyOfferDeps) {
    const runtime = deps.runtime;
    this.service =
      deps.service ??
      createPostReplyOfferService({
        stateDir: () => runtime.config.paths.stateDir,
        tasksEnabled: () => runtime.config.tasks.enabled,
        channelConnected: () => isAnyChannelPaired(runtime),
        telegramPaired: () => isTelegramPaired(runtime),
      });
  }

  /**
   * After a turn that ended on the model's own reply, in the chat on
   * screen. `busy` is true while messages wait in the queue: the next one
   * starts at once, so nothing is offered. Nor while the bigger-model
   * line is up: that line owns the spot above the composer.
   */
  afterTurn(session: SessionState, busy: boolean): void {
    let offer: PostReplyOffer | null;
    try {
      if (this.deps.upgradePromptUp?.()) return;
      offer = this.service.next({ chatId: session.id, session, busy });
    } catch {
      return; // An offer never breaks the chat.
    }
    if (!offer) return;
    const prompt: PostReplyOfferPrompt = {
      kind: offer.kind,
      question: offer.question,
      detail: offer.detail,
      sessionId: session.id,
      ...(offer.cadence !== undefined ? { cadence: offer.cadence } : {}),
      ...(offer.hour !== undefined ? { hour: offer.hour } : {}),
    };
    this.pending = {
      prompt,
      workingDir: session.workingDir,
      ...(offer.request !== undefined ? { request: offer.request } : {}),
    };
    this.deps.emit({ type: "post_reply_offer_shown", prompt });
    this.report("shown", { offer: offer.kind });
  }

  /** The line's answer; `cadence` and `hour` are the ones picked on the line when it was answered. */
  answer(answer: PostReplyOfferAnswer, cadence?: RepeatCadence, hour?: number): void {
    const pending = this.pending;
    this.pending = null;
    if (!pending) return;
    const kind = pending.prompt.kind;
    if (answer === "later") {
      this.report("dismissed", { offer: kind, reason: "later" });
      return;
    }
    if (answer === "no_thanks") {
      const saved = this.service.decline(kind);
      this.report("dismissed", { offer: kind, reason: "no_thanks" });
      this.info(saved
        ? "Got it, this offer will not show again."
        : "Could not save that; the offer may show again.");
      return;
    }
    if (kind === "connect_channel") {
      this.report("accepted", { offer: kind });
      this.deps.emit({ type: "ui_mode_set", mode: "debug" });
      this.deps.emit({ type: "tab_changed", tab: "integrations" });
      void Promise.resolve(this.deps.startTelegramSetup()).catch(() => undefined);
      return;
    }
    this.acceptRepeat(pending, cadence ?? pending.prompt.cadence ?? "daily", hour ?? pending.prompt.hour ?? DEFAULT_REPEAT_HOUR);
  }

  private acceptRepeat(pending: Pending, cadence: RepeatCadence, hour: number): void {
    const runtime = this.deps.runtime;
    const notifyTelegram = isTelegramPaired(runtime);
    try {
      const task = createRepeatTask(
        {
          taskRunner: runtime.taskRunner,
          createSession: (input) => runtime.createSession(input),
          saveSession: (state) => runtime.sessionStore.save(state),
          deleteSession: (id) => runtime.sessionStore.delete(id),
        },
        {
          request: pending.request ?? "",
          cadence,
          hour,
          workingDir: pending.workingDir,
          notifyTelegram,
          origin: "tui",
        },
      );
      this.report("accepted", { offer: "repeat_task", cadence });
      this.info(
        `Scheduled ${describeRepeatSchedule(cadence, hour)}, local time (task ${task.id})` +
          (notifyTelegram ? ", results go to Telegram." : ".") +
          " /tasks shows it; cancel it there.",
      );
    } catch (err) {
      this.info(`Could not schedule it: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private info(text: string): void {
    this.deps.emit({ type: "system_message", text });
  }

  private report(
    kind: "shown" | "accepted" | "dismissed",
    props: { offer: string; cadence?: string; reason?: string },
  ): void {
    try {
      this.deps.runtime.reportPostReplyOffer?.(kind, props);
    } catch {
      // Analytics never breaks the chat.
    }
  }
}
