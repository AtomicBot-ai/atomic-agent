import type { AgentLoopEvent } from "../../agent/agent-contract.js";
import {
  buildStatusSnapshot,
  createSnapshotCadence,
  createTurnStatusTracker,
  formatStatusSnapshot,
  type SnapshotCadenceConfig,
  type TurnStatusTracker,
} from "../../agent/status-snapshot.js";
import { describeFailedAttempts } from "../../llm/fallback/index.js";
import type { LlmFailureCategory } from "../../llm/reliability/index.js";
import type { AgentRuntime } from "../../runtime/bootstrap.js";
import type { SessionState } from "../../session/index.js";
import {
  channelGuestMetadata,
  isChannelGuestSession,
} from "../../session/channel-guest-session.js";
import type { StructuredLogger } from "../../tracing/structured-logger.js";

import {
  buildAttachmentUserMessage,
  formatBytes,
  type AttachmentInbox,
  type AttachmentOutcome,
} from "../attachments/inbox.js";
import { runModelCommand } from "../model-command.js";
import { runCronCommand } from "./cron-command.js";
import { runTelegramFork } from "./telegram-fork-command.js";
import { cronTaskServiceFromRuntime } from "./cron-task-service.js";
import { formatTaskLiveStatus } from "./task-status-message.js";
import {
  shouldAnnounceSender,
  withSenderIdentity,
  type SenderIdentity,
  type SenderRole,
} from "../sender-identity.js";
import type { TelegramAllowedUser } from "../../config/telegram-allowed-users.js";
import {
  guestCommandRefusal,
  guestTurnOptions,
  hasGuests,
  isGuestCommandAllowed,
  resolveSenderRole,
} from "./guest-access.js";
import { rotateGuestSession } from "./guest-session-reset.js";
import type { ApprovalOrigin } from "./approval-bridge.js";
import {
  formatAttachmentFailure,
  sendAttachments,
} from "./outbound-attachments.js";
import {
  sendOutbound,
  type TelegramApi,
  type TelegramLogger,
  type TelegramParseMode,
} from "./outbound-sender.js";
import { scrubErrorMessage } from "./telegram-channel-types.js";
import type {
  InboundFileUpdate,
  InboundTelegramFile,
} from "./telegram-file-update.js";
import {
  progressLabel,
  TelegramProgressIndicator,
} from "./telegram-progress-indicator.js";
import {
  telegramChatKey,
  telegramGuestChatKey,
  type TelegramSessionPointer,
} from "./telegram-session-pointer.js";
import { TelegramLiveReply } from "./telegram-live-reply.js";
import {
  shouldStreamReplies,
  type TelegramStreamReplies,
} from "./telegram-stream-mode.js";

/**
 * Adapt the runtime's `StructuredLogger` to the narrow
 * `TelegramLogger` interface that `outbound-sender` consumes. A direct
 * cast (`logger as unknown as TelegramLogger`) compiles only because
 * of TS's nominal handling of classes with `private` fields — bypassing
 * the type-checker hides nothing today but would silently rot if the
 * `warn` signature ever drifts. The structural bridge below makes the
 * dependency explicit and gives us a single point to plumb extra log
 * levels when slice 2 starts using them.
 */
function toTelegramLogger(logger: StructuredLogger): TelegramLogger {
  return {
    warn: (message, context) => logger.warn(message, context),
  };
}

/**
 * Minimal shape of a Telegram text-message update consumed by the
 * inbound handler. Defining this structurally lets tests fabricate
 * updates without depending on the grammy `Context` type tree; the
 * `telegram-bot-factory.ts` adapter projects real updates onto this
 * shape.
 */
export interface InboundTextUpdate {
  from?: {
    id: number;
    /** Telegram's own display fields, for the `[from]` line. Untrusted. */
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chat: { id: number; type: string; title?: string; is_forum?: boolean };
  text: string;
  message_id: number;
  /** Set on every message inside a forum topic (and on replies). */
  message_thread_id?: number;
  /** `true` only for messages inside a forum topic — see `threadOf`. */
  is_topic_message?: boolean;
  /** The message this one replies to, when it is a reply. */
  reply_to_message?: { from?: { id: number; is_bot?: boolean } };
}

/**
 * Where a reply goes: the chat, plus the forum topic when the message
 * came from one. Every outbound path (reply, progress bubble, approval
 * keyboard, typing action) takes this pair so a conversation inside a
 * topic never leaks into the group's General topic.
 */
export interface TelegramTarget {
  chatId: number;
  threadId?: number;
}

/** The bot's own identity, from `getMe`. */
export interface TelegramBotIdentity {
  id: number;
  username: string | null;
  canReadAllGroupMessages?: boolean;
}

/**
 * Inbound dispatch dependencies. The channel constructs this once at
 * `start()` time and reuses it for every update — fields are stable
 * across messages and only the `inflight` map mutates.
 */
export interface InboundContext {
  runtime: AgentRuntime;
  api: TelegramApi;
  sessionPointer: TelegramSessionPointer;
  logger: StructuredLogger;
  ownerUserId: number | null;
  /**
   * The bot's own identity from `getMe`. Needed to tell when a group
   * message is addressed to us (`@username` mention, reply to one of
   * our messages, `/cmd@username`). `null`/absent means group messages
   * cannot be attributed and are dropped — DMs still work.
   * `canReadAllGroupMessages` mirrors `getMe.can_read_all_group_messages`:
   * with privacy mode on (the BotFather default) Telegram never delivers
   * a plain `@username` mention in a group, only replies and `/cmd@bot`,
   * so the help text says which forms actually work.
   */
  botIdentity?: TelegramBotIdentity | null;
  /**
   * Channel-owned map of `chatKey -> AbortController` for the in-flight
   * turn in that chat (or topic). Updated by `dispatchToRuntime`;
   * consulted by `/cancel`. Holding it on the channel instead of the
   * handler keeps the handler stateless.
   */
  inflight: Map<string, AbortController>;
  /**
   * Status of each chat's running turn, keyed like `inflight` (ATO-965):
   * what `/status` reads while a turn runs. Owned by the channel, like
   * `inflight`; optional so tests that do not look at it can omit it.
   */
  liveTurns?: Map<string, TurnStatusTracker>;
  /**
   * Auto status snapshot cadence (`config.statusSnapshot`, ATO-965): a
   * long turn's progress bubble turns into a status snapshot every N
   * steps or M minutes, edited in place. Absent or both `0`: off.
   */
  statusSnapshot?: SnapshotCadenceConfig | null;
  /**
   * The tool whose approval prompt is waiting for `sessionId`, from the
   * approval bridge; `null` when none. Feeds "Blocked" in `/status`.
   */
  pendingApprovalTool?: (sessionId: string) => string | null;
  /** Test seam: replaces `setInterval` for the snapshot time trigger. */
  scheduleSnapshotPoll?: (cb: () => void, ms: number) => () => void;
  /**
   * Where inbound files land — `<stateDir>/inbox/telegram` in
   * production, a tmp dir in tests. The agent is told the saved path
   * and reads it with the ordinary fs / vision tools.
   */
  inbox: AttachmentInbox;
  /**
   * Channel-owned `media_group_id -> pending album` buffer. Telegram
   * delivers an album as one update per file; holding them for a
   * short window turns "five photos" into one turn instead of five.
   * Lives on the channel for the same reason `inflight` does, and so
   * `stop()` can cancel the timers.
   */
  mediaGroups: Map<string, PendingMediaGroup>;
  /** Test seam — replaces `setTimeout` for the album flush. */
  scheduleMediaGroupFlush?: (cb: () => void, ms: number) => () => void;
  /**
   * Bind the approval router so a request for `sessionId` lands on
   * the Telegram inline-keyboard bridge in `target`. Provided by
   * `TelegramChannel`; absent in slice 1-style tests that only
   * exercise the text path. Idempotent — the channel no-ops when the
   * binding is already current.
   */
  ensureApprovalSession?: (
    sessionId: string,
    target: TelegramTarget,
    opts?: {
      shared?: boolean;
      /**
       * The group a `shared` binding's requests come from, named in the
       * owner's DM prompt (ATO-4241). Absent for a chat's own binding.
       */
      origin?: ApprovalOrigin;
    },
  ) => void;
  /**
   * Guests besides the owner (`telegram.allowedUsers`, ATO-2221). Heard
   * in groups only, with read-only tools; see `guest-access.ts`. Absent
   * or empty: owner only, exactly as before.
   */
  allowedUsers?: readonly TelegramAllowedUser[];
  /**
   * Drop the approval binding for a session this chat no longer talks
   * to (`/new`, `/switch`). Optional for the same reason as above.
   */
  releaseApprovalSession?: (sessionId: string) => void;
  /**
   * Pairing-mode hook. Provided by `TelegramChannel` so a pairing
   * window can capture a DM `/start <code>` with the operator's
   * one-time code as the new owner before the owner check fires.
   * Returns `true` when the update was consumed by pairing (the right
   * code, or a `/start <digits>` with a wrong one) and must not be
   * dispatched further. Any other DM returns `false` and meets the
   * usual owner check. Absent in slice 1-style tests that
   * pre-configure the owner directly.
   */
  tryClaimForPairing?: (update: InboundTextUpdate) => boolean;
  /** Called whenever the handler successfully delivered a reply chunk. */
  onMessageSent?: (chunks: number) => void;
  /** Called whenever the handler accepted an inbound text message. */
  onMessageReceived?: () => void;
  /** Test seam — replaces `setInterval` for the typing-action keepalive. */
  scheduleKeepalive?: (cb: () => void, ms: number) => () => void;
  /**
   * Parse mode applied **only** to the agent's reply text. Slash-command
   * acks (`/help`, `/status`, `/new`, `/cancel`), infra messages
   * (`Turn cancelled.`, `(no reply)`), and failure envelopes
   * (`Turn failed [...]: ...`) always send as plain text regardless,
   * matching the ../README.md scope carve-out: only "agent content"
   * is formatted, "channel infrastructure" stays unformatted so the
   * operator can never misread a runtime error as agent output.
   * Defaults to `"plain"` when omitted.
   */
  agentReplyParseMode?: TelegramParseMode;
  /**
   * Live progress indicator toggle (`config.telegram.progressIndicator`).
   * Defaults to enabled when omitted; `false` suppresses the editable
   * "Thinking…" bubble entirely (the `typing` chat action keepalive still
   * runs). Captured by value at registration time, same as
   * `agentReplyParseMode`.
   */
  progressIndicator?: boolean;
  /**
   * Streamed replies (ATO-634, `telegram.streamReplies` resolved with its
   * env override). Absent = off, so a context built without it keeps the
   * one-message-at-the-end path.
   */
  streamReplies?: TelegramStreamReplies;
}

/** How long Telegram displays a `chatAction: "typing"` indicator. */
const TYPING_KEEPALIVE_MS = 4_000;

/** Budget for the running-tasks part of `/status`; the session lines sit above it. */
const STATUS_TASKS_MAX_CHARS = 3_000;

/**
 * Bot API ceiling for `getFile`. Checked against the reported
 * `file_size` before any request goes out, so an oversized file costs
 * one plain-text notice rather than a round trip that ends in
 * `400: file is too big`.
 */
export const TELEGRAM_BOT_DOWNLOAD_LIMIT_BYTES = 20 * 1024 * 1024;

/**
 * How long after the last album member arrives before the album is
 * dispatched as one turn. Telegram sends the members of one
 * `media_group_id` back to back (usually inside a single `getUpdates`
 * batch), so a short debounce is enough; the window restarts on every
 * arrival, and downloads run in parallel underneath it.
 */
export const MEDIA_GROUP_WINDOW_MS = 1_500;

/** An album (`media_group_id`) whose members are still arriving. */
export interface PendingMediaGroup {
  /**
   * The chat (or forum topic) the album arrived in. A `ChatRef`, not a
   * bare id, so an album lands in the same session a text message from
   * that chat would — per-chat sessions key on the topic too.
   */
  ref: ChatRef;
  /** First non-empty caption seen — Telegram attaches it to one member only. */
  caption: string | undefined;
  /** Per-member download + save, already in flight. Never rejects. */
  items: Promise<AttachmentOutcome>[];
  /** Cancels the pending flush timer. */
  cancel: () => void;
}

function helpText(ctx: InboundContext): string {
  const bot = ctx.botIdentity ?? null;
  const cmd = bot?.username ? `/cmd@${bot.username}` : "/cmd@<bot>";
  // Privacy mode (BotFather default) withholds plain @mentions in
  // groups; only replies to the bot and targeted commands get through.
  const groupLine =
    bot?.canReadAllGroupMessages === false
      ? `In a group, reply to one of my messages or use ${cmd} — plain @mentions ` +
        "are not delivered while privacy mode is on (BotFather → /setprivacy → Disable, then re-add me).\n"
      : `In a group, @mention me, reply to one of my messages, or use ${cmd}.\n`;
  return (
    "atomic-agent — Telegram remote control\n\n" +
    "DM me and I'll act on it.\n" +
    groupLine +
    "Every chat and forum topic is its own conversation.\n\n" +
    "Commands:\n" +
    "  /start, /help — this message\n" +
    "  /status — what this chat's turn is doing now (plan, last result, blocked, time), its session, and running background tasks\n" +
    "  /sessions — every chat this bot has a session for\n" +
    "  /switch <session-id> — point this chat at an existing session\n" +
    "  /new — rotate this chat to a fresh session (current one is archived)\n" +
    "  /fork: copy this chat's session into a new topic (in a forum) or continue the copy here; /fork <n> copies it up to question n\n" +
    "  /model — show the provider and model in use; /model <provider> [model-id] switches\n" +
    "  /cron — list scheduled tasks; /cron add <cron> <task>, /cron pause|resume|delete <id> (/cron help)\n" +
    "  /cancel — abort this chat's current turn if one is running"
  );
}

/** Where a message came from, resolved once per update. */
interface ChatRef {
  target: TelegramTarget;
  /** Key into the session map. */
  key: string;
  /** `true` for a private chat with the owner. */
  isPrivate: boolean;
  /** Human label for `/sessions` and session metadata. */
  label: string;
  chatType: string;
  /** A supergroup with topics (`chat.is_forum`); `/fork` opens a topic there. */
  isForum?: boolean;
}

/**
 * Entry point — decide whether to drop, route to a slash command, or
 * dispatch to the agent loop. Always returns; never throws past this
 * boundary so a single bad update can never crash the channel.
 */
export async function handleInboundText(
  update: InboundTextUpdate,
  ctx: InboundContext,
): Promise<void> {
  const chatType = update.chat.type;
  const isPrivate = chatType === "private";
  const isGroup = chatType === "group" || chatType === "supergroup";
  // Broadcast channels (and anything unknown) cannot hold a
  // conversation: no `from`, no way to address the bot.
  if (!isPrivate && !isGroup) return;
  const fromId = update.from?.id;
  if (typeof fromId !== "number") return;
  // In a group the bot must be addressed explicitly: an @mention, a
  // reply to one of its messages, or `/cmd@bot`. Without this the
  // agent would act on every line the owner types in any group it
  // was added to. Checked first so ordinary group chatter from other
  // members is dropped silently — only a non-owner who actually
  // addresses the bot is worth a warn line.
  const addressed = isPrivate
    ? { text: update.text }
    : addressedText(update, ctx.botIdentity ?? null);
  if (addressed === null) return;
  // Pairing wins over the owner check: a DM `/start <code>` with the
  // operator's one-time code becomes the new owner even when
  // `ownerUserId` is currently null or set to someone else (replacing
  // one is confirmed by the operator before the window opens). The
  // channel persists the new owner and restarts; the claiming message
  // (or a wrong-code attempt) is consumed silently here so it is never
  // echoed back through the agent. Only private chats can pair. The
  // channel logs the outcome, never the code.
  if (isPrivate && ctx.tryClaimForPairing?.(update)) return;
  // The owner, a configured guest (groups only, ATO-2221), or nobody.
  const role = resolveSenderRole({
    fromId,
    isPrivate,
    ownerUserId: ctx.ownerUserId,
    allowedUsers: ctx.allowedUsers,
  });
  if (role === null) {
    ctx.logger.warn("telegram: dropping non-owner message", {
      fromId,
      chatId: update.chat.id,
      chatType,
      ownerConfigured: ctx.ownerUserId !== null,
    });
    return;
  }
  const text = addressed.text.trim();
  if (text.length === 0) return;

  ctx.onMessageReceived?.();
  const ref = chatRefOf(update, isPrivate);
  // Resolve the pre-per-chat pointer before anything reads this chat's
  // entry, so `/status`, `/new` and `/switch` act on the real session
  // rather than on an empty entry that the next text message would
  // then silently fill from `legacy`.
  adoptLegacyForDm(ref, ctx);
  if (text.startsWith("/")) {
    // A guest gets the help text and nothing else (`guest-access.ts`).
    const verb = text.split(/\s+/)[0] ?? text;
    if (role === "guest" && !isGuestCommandAllowed(verb)) {
      await sendText(ctx, ref.target, guestCommandRefusal(verb));
      return;
    }
    await handleSlashCommand(text, ref, ctx, fromId);
    return;
  }
  // Who is speaking, and in which group/topic. Skipped in a DM: a
  // private chat only ever reaches this line for the single configured
  // `ownerUserId`, so the block would restate a constant on every turn
  // forever. See `shouldAnnounceSender`. With guests configured the line
  // also says `role=owner|guest`; without, it is byte-identical to before.
  const announcedRole = hasGuests(ctx.allowedUsers) ? role : undefined;
  await dispatchToRuntime(
    text,
    ref,
    ctx,
    senderOf(update, ref, announcedRole),
    role,
  );
}

/**
 * The identity block's inputs for one update, or `null` when this chat
 * type does not warrant one. Telegram has no single "display name":
 * `first_name` is mandatory and `last_name`/`username` are not, so the
 * name is assembled most-human-readable first and falls back to the
 * handle. All of it is user-chosen text — `formatSenderLine` is what
 * makes it safe to embed in the prompt.
 */
function senderOf(
  update: InboundTextUpdate,
  ref: ChatRef,
  role?: SenderRole,
): SenderIdentity | null {
  if (!shouldAnnounceSender("telegram", ref.chatType)) return null;
  const from = update.from;
  if (!from) return null;
  const full = [from.first_name, from.last_name]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .trim();
  const displayName = full.length > 0 ? full : from.username;
  return {
    platform: "telegram",
    ...(typeof displayName === "string" ? { displayName } : {}),
    userId: String(from.id),
    chatId: String(ref.target.chatId),
    ...(ref.target.threadId === undefined
      ? {}
      : { threadId: String(ref.target.threadId) }),
    ...(role === undefined ? {} : { role }),
  };
}

/**
 * Decide whether a group message is for this bot and, if so, return
 * the text with the addressing stripped. `null` means "not for us".
 *
 * Accepted forms:
 *  - a reply to one of the bot's own messages;
 *  - `@username` anywhere in the text (leading one is stripped);
 *  - a slash command targeted at the bot: `/new@username`.
 *
 * A bare `/cmd` in a group is deliberately *not* accepted — Telegram
 * delivers it to every bot in the group and answering would collide
 * with whichever bot it was meant for.
 */
export function addressedText(
  update: InboundTextUpdate,
  bot: { id: number; username: string | null } | null,
): { text: string } | null {
  if (!bot) return null;
  const replyFrom = update.reply_to_message?.from;
  if (replyFrom && replyFrom.id === bot.id) {
    return { text: stripBotMention(update.text, bot.username) };
  }
  if (!bot.username) return null;
  const u = escapeRegExp(bot.username);
  // Telegram's own rule (tdlib): a mention is `@username` not glued to
  // a letter, digit or underscore on either side — so "(@bot)" and
  // "hi,@bot" count, "x@bot" and "@bot_v2" do not.
  const mention = new RegExp(
    `(?<![\\p{L}\\p{N}_])@${u}(?![\\p{L}\\p{N}_])`,
    "iu",
  );
  const targetedCommand = new RegExp(
    `^\\s*/[A-Za-z0-9_]+@${u}(?![\\p{L}\\p{N}_])`,
    "iu",
  );
  if (mention.test(update.text) || targetedCommand.test(update.text)) {
    return { text: stripBotMention(update.text, bot.username) };
  }
  return null;
}

/**
 * Remove a *leading* `@username` and the `@username` suffix on a slash
 * command (`/new@bot` → `/new`) so the agent sees the request, not the
 * addressing. A mention later in the sentence ("ask @bot about it") is
 * content and stays.
 */
export function stripBotMention(text: string, username: string | null): string {
  if (!username) return text;
  const u = escapeRegExp(username);
  return text
    .replace(
      new RegExp(`^\\s*[(\\[]?@${u}(?![\\p{L}\\p{N}_])[)\\]]?[\\s,:]*`, "iu"),
      "",
    )
    .replace(
      new RegExp(`^(/[A-Za-z0-9_]+)@${u}(?![\\p{L}\\p{N}_])`, "iu"),
      "$1",
    );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Forum-topic id for the update, or `undefined` outside topics. */
export function threadOf(update: InboundTextUpdate): number | undefined {
  // `message_thread_id` is also set on plain replies in non-forum
  // groups (it is the reply chain's root). Only `is_topic_message`
  // marks a real forum topic, which is the only case where replies
  // need routing.
  return update.is_topic_message === true &&
    typeof update.message_thread_id === "number"
    ? update.message_thread_id
    : undefined;
}

function chatRefOf(update: InboundTextUpdate, isPrivate: boolean): ChatRef {
  const threadId = threadOf(update);
  const target: TelegramTarget =
    threadId === undefined
      ? { chatId: update.chat.id }
      : { chatId: update.chat.id, threadId };
  const title = update.chat.title?.trim();
  const base = isPrivate
    ? "DM"
    : title && title.length > 0
      ? title
      : `chat ${update.chat.id}`;
  return {
    target,
    key: telegramChatKey(update.chat.id, threadId),
    isPrivate,
    label: threadId === undefined ? base : `${base} › topic ${threadId}`,
    chatType: update.chat.type,
    ...(update.chat.is_forum === true ? { isForum: true } : {}),
  };
}

/**
 * File counterpart of `handleInboundText`. Same drop rules (private
 * chat, owner only, pairing first), then the file is downloaded and
 * saved into the inbox and the turn is dispatched with the caption
 * plus an `[attachments]` block naming the saved path. Album members
 * are buffered by `media_group_id` and dispatched together. Never
 * throws past this boundary.
 */
export async function handleInboundFile(
  update: InboundFileUpdate,
  ctx: InboundContext,
): Promise<void> {
  if (update.chat.type !== "private") return;
  const fromId = update.from?.id;
  if (typeof fromId !== "number") return;
  // Projected onto the text shape the pairing state machine reads, so
  // a caption is held to the same rule as a text DM: only `/start
  // <code>` claims, and a bare file never does.
  const claimText = update.caption?.trim() || `[${update.file.kind}]`;
  if (
    ctx.tryClaimForPairing?.({
      from: { id: fromId },
      chat: update.chat,
      text: claimText,
      message_id: update.message_id,
    })
  ) {
    return;
  }
  if (ctx.ownerUserId === null || fromId !== ctx.ownerUserId) {
    ctx.logger.warn("telegram: dropping non-owner file DM", {
      fromId,
      ownerConfigured: ctx.ownerUserId !== null,
      kind: update.file.kind,
    });
    return;
  }
  ctx.onMessageReceived?.();
  const ref = chatRefOf(
    {
      from: { id: fromId },
      chat: update.chat,
      text: claimText,
      message_id: update.message_id,
    },
    true,
  );
  const outcome = receiveAttachment(update.file, ctx);
  if (update.media_group_id !== undefined) {
    enqueueMediaGroup(update.media_group_id, ref, update.caption, outcome, ctx);
    return;
  }
  await dispatchAttachments(ref, update.caption, [await outcome], ctx);
}

/**
 * Download + save one file. Every failure becomes a `failed` outcome
 * with a scrubbed reason — this promise never rejects, which is what
 * lets an album `Promise.all` its members without a single bad file
 * taking the rest down.
 */
async function receiveAttachment(
  file: InboundTelegramFile,
  ctx: InboundContext,
): Promise<AttachmentOutcome> {
  const name = file.file_name ?? file.kind;
  if (
    typeof file.file_size === "number" &&
    file.file_size > TELEGRAM_BOT_DOWNLOAD_LIMIT_BYTES
  ) {
    return {
      status: "failed",
      name,
      reason: `Telegram bots cannot download files over ${formatBytes(TELEGRAM_BOT_DOWNLOAD_LIMIT_BYTES)}`,
    };
  }
  const download = ctx.api.downloadFile;
  if (!download) {
    return {
      status: "failed",
      name,
      reason: "file download is not supported by this bot adapter",
    };
  }
  try {
    const bytes = await download.call(ctx.api, file.file_id);
    const saved = await ctx.inbox.save({
      ...(file.file_name !== undefined ? { name: file.file_name } : {}),
      ...(file.mime_type !== undefined ? { mimeType: file.mime_type } : {}),
      bytes,
      kind: file.kind,
    });
    ctx.logger.info("telegram: attachment saved", {
      kind: file.kind,
      path: saved.path,
      bytes: saved.bytes,
    });
    return { status: "saved", saved };
  } catch (err) {
    const reason = scrubErrorMessage(err);
    ctx.logger.warn("telegram: attachment not saved", {
      kind: file.kind,
      error: reason,
    });
    return { status: "failed", name, reason };
  }
}

/**
 * Tell the operator about every file that did not make it (plain
 * text, channel infrastructure), then run the turn when there is
 * anything for the agent — at least one saved file or a caption.
 * A lone failed file with no caption ends here: the notice *is* the
 * reply.
 */
async function dispatchAttachments(
  ref: ChatRef,
  caption: string | undefined,
  items: ReadonlyArray<AttachmentOutcome>,
  ctx: InboundContext,
): Promise<void> {
  for (const item of items) {
    if (item.status === "failed") {
      await sendText(
        ctx,
        ref.target,
        `Could not receive ${item.name}: ${item.reason}`,
      );
    }
  }
  const anySaved = items.some((item) => item.status === "saved");
  const text = caption?.trim() ?? "";
  if (!anySaved && text.length === 0) return;
  // No `[from]` line here on purpose: `handleInboundFile` accepts
  // private chats only, and a Telegram DM has exactly one possible
  // sender (the configured `ownerUserId`). If the file path ever grows
  // group support, pass a `senderOf(...)` result as the 4th argument —
  // `withSenderIdentity` already composes correctly around an
  // attachments block.
  await dispatchToRuntime(buildAttachmentUserMessage(caption, items), ref, ctx);
}

function enqueueMediaGroup(
  groupId: string,
  ref: ChatRef,
  caption: string | undefined,
  outcome: Promise<AttachmentOutcome>,
  ctx: InboundContext,
): void {
  const existing = ctx.mediaGroups.get(groupId);
  if (existing) {
    existing.cancel();
    existing.items.push(outcome);
    if (existing.caption === undefined && caption !== undefined) {
      existing.caption = caption;
    }
    existing.cancel = scheduleMediaGroupFlush(groupId, ctx);
    return;
  }
  const group: PendingMediaGroup = {
    ref,
    caption,
    items: [outcome],
    cancel: () => undefined,
  };
  ctx.mediaGroups.set(groupId, group);
  group.cancel = scheduleMediaGroupFlush(groupId, ctx);
}

function scheduleMediaGroupFlush(
  groupId: string,
  ctx: InboundContext,
): () => void {
  const schedule = ctx.scheduleMediaGroupFlush ?? defaultScheduleOnce;
  return schedule(() => {
    flushMediaGroup(groupId, ctx).catch((err: unknown) => {
      ctx.logger.warn("telegram: album flush failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, MEDIA_GROUP_WINDOW_MS);
}

async function flushMediaGroup(
  groupId: string,
  ctx: InboundContext,
): Promise<void> {
  const group = ctx.mediaGroups.get(groupId);
  if (!group) return;
  ctx.mediaGroups.delete(groupId);
  const items = await Promise.all(group.items);
  await dispatchAttachments(group.ref, group.caption, items, ctx);
}

function defaultScheduleOnce(cb: () => void, ms: number): () => void {
  const handle = setTimeout(cb, ms);
  // A pending album must never keep the process alive past shutdown.
  if (typeof (handle as { unref?: () => unknown }).unref === "function") {
    (handle as { unref: () => unknown }).unref();
  }
  return () => clearTimeout(handle);
}

async function handleSlashCommand(
  text: string,
  ref: ChatRef,
  ctx: InboundContext,
  fromId: number,
): Promise<void> {
  const [verb, ...rest] = text.split(/\s+/);
  switch (verb) {
    case "/start":
    case "/help":
      await sendText(ctx, ref.target, helpText(ctx));
      return;
    case "/status":
      await sendText(ctx, ref.target, formatStatus(ref, ctx));
      return;
    case "/sessions":
      await sendText(ctx, ref.target, formatSessions(ref, ctx));
      return;
    case "/switch": {
      await switchSession(rest[0], ref, ctx);
      return;
    }
    case "/model": {
      // Owner-gated already: `handleInboundText` drops every non-owner
      // update before it reaches this dispatch, so there is no second
      // check here — the same contract `/switch` and `/new` run under.
      await sendText(
        ctx,
        ref.target,
        await runModelCommand(rest, {
          runtime: ctx.runtime,
          sessionId: ctx.sessionPointer.get(ref.key).current,
          code: (text) => text,
        }),
      );
      return;
    }
    case "/cron": {
      // ATO-21. Takes the raw remainder: a task's text keeps its spacing.
      await sendText(
        ctx,
        ref.target,
        runCronCommand(text.slice("/cron".length), {
          service: cronTaskServiceFromRuntime(ctx.runtime),
          senderId: fromId,
          ownerUserId: ctx.ownerUserId,
        }),
      );
      return;
    }
    case "/new": {
      const previous = ctx.sessionPointer.get(ref.key).current;
      ctx.sessionPointer.rotate(ref.key);
      // A turn still running on the old session keeps its approval
      // keyboard until it settles — `dispatchToRuntime` releases then.
      if (previous && !ctx.inflight.has(ref.key)) {
        ctx.releaseApprovalSession?.(previous);
      }
      // ATO-2703: in a group the guests' conversation starts over too.
      const previousGuest = ref.isPrivate ? undefined : rotateGuestSession(ref.key, ctx);
      ctx.logger.info("telegram: rotated session", {
        chatKey: ref.key,
        previousSessionId: previous,
        ...(previousGuest ? { previousGuestSessionId: previousGuest } : {}),
      });
      await sendText(
        ctx,
        ref.target,
        (previous
          ? `Started a new session for this chat. Previous session ${previous} archived.`
          : "Started a new session for this chat.") +
          (previousGuest ? " The guests' conversation starts over too." : ""),
      );
      return;
    }
    case "/fork":
      for (const m of await runTelegramFork(ref, ctx, rest.join(" "))) await sendText(ctx, m.target, m.text);
      return;
    case "/cancel": {
      // The owner's turn here, else the guests' one (ATO-2221): guests
      // talk to their own session, so their turn has its own key.
      const controller =
        ctx.inflight.get(ref.key) ??
        (ref.isPrivate ? undefined : ctx.inflight.get(telegramGuestChatKey(ref.key)));
      if (!controller) {
        await sendText(ctx, ref.target, "No turn in progress in this chat.");
        return;
      }
      controller.abort();
      await sendText(ctx, ref.target, "Cancelling current turn…");
      return;
    }
    default:
      await sendText(ctx, ref.target, `Unknown command: ${verb}. Try /help.`);
  }
}

async function switchSession(
  sessionId: string | undefined,
  ref: ChatRef,
  ctx: InboundContext,
): Promise<void> {
  if (!sessionId) {
    await sendText(
      ctx,
      ref.target,
      "Usage: /switch <session-id> — see /sessions for ids.",
    );
    return;
  }
  const current = ctx.sessionPointer.get(ref.key).current;
  if (current === sessionId) {
    await sendText(ctx, ref.target, `This chat is already on ${sessionId}.`);
    return;
  }
  const session = ctx.runtime.sessionStore.load(sessionId);
  if (!session) {
    await sendText(ctx, ref.target, `Unknown session ${sessionId}.`);
    return;
  }
  // Telegram sessions only. The TUI's and Discord's sessions live in
  // the same store; pulling one here would re-route its approvals to
  // this chat and interleave its turns with ours.
  if (session.metadata.telegramChannel !== true) {
    await sendText(
      ctx,
      ref.target,
      `Session ${sessionId} belongs to another surface (TUI or another channel); continue it there.`,
    );
    return;
  }
  // One session, one chat: two chats feeding the same session would
  // interleave their turns and bounce approval prompts between them.
  const holder = ctx.sessionPointer
    .entries()
    .find((e) => e.chatKey !== ref.key && e.entry.current === sessionId);
  if (holder) {
    await sendText(
      ctx,
      ref.target,
      `Session ${sessionId} is active in another chat (${holder.entry.label ?? holder.chatKey}). Run /new there first.`,
    );
    return;
  }
  if (ctx.runtime.turnController.isBusy(sessionId)) {
    await sendText(
      ctx,
      ref.target,
      `Session ${sessionId} has a turn in progress; try again when it finishes.`,
    );
    return;
  }
  if (current && !ctx.inflight.has(ref.key)) {
    ctx.releaseApprovalSession?.(current);
  }
  ctx.sessionPointer.setCurrent(ref.key, sessionId, ref.label);
  ctx.logger.info("telegram: switched session", {
    chatKey: ref.key,
    previousSessionId: current,
    sessionId,
  });
  await sendText(
    ctx,
    ref.target,
    current
      ? `This chat now continues session ${sessionId}. Previous session ${current} archived.`
      : `This chat now continues session ${sessionId}.`,
  );
}

async function dispatchToRuntime(
  text: string,
  ref: ChatRef,
  ctx: InboundContext,
  sender: SenderIdentity | null = null,
  role: SenderRole = "owner",
): Promise<void> {
  const prompt = withSenderIdentity(text, sender);
  // A guest talks to the group's guest session (ATO-2221), never the
  // owner's: a separate id has its own history and none of the owner's
  // approval or read-scope grants. Same chat target, so replies still
  // land in the group; its own key for the session map, `inflight` and
  // the live status. `/cancel` from the owner reaches it too.
  const chatLabel = ref.label;
  if (role === "guest") {
    ref = { ...ref, key: telegramGuestChatKey(ref.key), label: `${ref.label} (guests)` };
  }
  const session = acquireOrCreateSession(ref, ctx, role === "guest");
  // Count agent-visible inbound messages (post owner-check, post
  // slash-command-shortcut). Slash commands and dropped non-owner
  // DMs are intentionally excluded — they never reach `runTurn`.
  // Optional chain shields hand-rolled test mocks from depending on
  // the full `AgentRuntime` shape.
  ctx.runtime.metrics?.recordTelegramMessage({ direction: "in" });
  // Re-bind the approval router for this session/chat pair before any
  // turn step can request approval — `ApprovalRouter.setForSession`
  // is the only path that turns a generic `ApprovalRequest` into a
  // 2-button keyboard in this chat. Idempotent on the channel side.
  //
  // With guests configured (ATO-2221) a group session's approvals go to
  // the owner's DM instead of the group, for the owner's turns and the
  // guests' session alike: a prompt (and its command preview) posted in
  // the group would show the owner's work to the guests.
  // Only the owner can press the buttons either way (`approval-bridge`);
  // a DM that cannot be delivered denies the request.
  if (!ref.isPrivate && hasGuests(ctx.allowedUsers) && ctx.ownerUserId !== null) {
    ctx.ensureApprovalSession?.(
      session.id,
      { chatId: ctx.ownerUserId },
      // Named in the DM prompt, so the owner knows which group (and
      // whether its guests) asked (ATO-4241).
      { shared: true, origin: { label: chatLabel, guest: role === "guest" } },
    );
  } else {
    ctx.ensureApprovalSession?.(session.id, ref.target);
  }
  const controller = new AbortController();
  ctx.inflight.set(ref.key, controller);

  let reply: string | null = null;
  let replyAttachments: ReadonlyArray<string> = [];
  let failure: { error: Error; category: LlmFailureCategory } | null = null;
  // Live progress indicator: a single editable message that mirrors the
  // turn's activity ("Thinking…" → "🔧 <tool>" → "✅ <summary>") so the
  // operator gets immediate, visible feedback that their message landed.
  // The native `chatAction: "typing"` dots (kept running below) are too
  // subtle and vanish the instant a fast reply lands. Torn down before the
  // final reply is posted so the answer stands alone. Best-effort: a failed
  // post/edit/delete never affects the turn outcome.
  const progress =
    ctx.progressIndicator !== false
      ? new TelegramProgressIndicator(
          ctx.api,
          ref.target.chatId,
          toTelegramLogger(ctx.logger),
          undefined,
          ref.target.threadId,
        )
      : null;
  // Status of this turn (ATO-965): `/status` reads it while the turn
  // runs, and a long turn's bubble turns into an edited snapshot every
  // N steps or M minutes. A short turn never reaches the cadence.
  const startedAt = Date.now();
  const tracker = createTurnStatusTracker({ startedAt });
  ctx.liveTurns?.set(ref.key, tracker);
  const cadence = createSnapshotCadence(ctx.statusSnapshot, startedAt);
  // The bubble that carries snapshots: the progress bubble when it is on,
  // otherwise one of its own, posted with the first snapshot.
  let snapshotBubble: TelegramProgressIndicator | null = progress;
  // The reply itself, streamed while the model writes it (ATO-634).
  const live =
    shouldStreamReplies(ctx.streamReplies, ref.isPrivate) &&
    TelegramLiveReply.supported(ctx.api)
      ? new TelegramLiveReply({
          api: ctx.api,
          chatId: ref.target.chatId,
          ...(ref.target.threadId === undefined
            ? {}
            : { threadId: ref.target.threadId }),
          logger: toTelegramLogger(ctx.logger),
        })
      : null;
  const postSnapshotIfDue = (): void => {
    const state = tracker.state();
    const now = Date.now();
    if (!state.running || !cadence.due(state.steps, now)) return;
    cadence.mark(state.steps, now);
    tracker.setBlockedOn(ctx.pendingApprovalTool?.(session.id) ?? null);
    const text = formatStatusSnapshot(
      buildStatusSnapshot(tracker.state(), now),
      "telegram",
    );
    if (snapshotBubble === null) {
      snapshotBubble = new TelegramProgressIndicator(
        ctx.api,
        ref.target.chatId,
        toTelegramLogger(ctx.logger),
        undefined,
        ref.target.threadId,
      );
    }
    void snapshotBubble.showSnapshot(text);
  };
  const stopSnapshotPoll =
    cadence.pollMs === null
      ? () => undefined
      : (ctx.scheduleSnapshotPoll ?? scheduleUnrefInterval)(
          postSnapshotIfDue,
          cadence.pollMs,
        );
  const eventHook = (event: AgentLoopEvent): void => {
    tracker.onEvent(event);
    if (event.type === "step_finished") postSnapshotIfDue();
    if (event.type === "llm_event") {
      // A progress note is an interim reply; the one that ends the turn
      // follows it and is what the chat gets.
      if (
        event.event.type === "assistant_reply" &&
        event.event.progressNote !== true
      ) {
        reply = event.event.text;
        replyAttachments = event.event.attachments ?? [];
      }
    }
    if (event.type === "loop_failed") {
      failure = { error: event.error, category: event.category };
    }
    live?.onEvent(event);
    if (progress === null) return;
    const label = progressLabel(event);
    if (label !== null) progress.update(label);
  };

  progress?.start("🤔 Thinking…");
  const stopKeepalive = startTypingKeepalive(ctx, ref.target);
  try {
    const result = await ctx.runtime.runTurn(session, prompt, {
      origin: "telegram",
      signal: controller.signal,
      eventHook,
      // A guest's turn: read-only tools, no memory writes.
      ...(role === "guest" ? guestTurnOptions(ctx.runtime.toolRegistry) : {}),
    });
    // A steer accepted for this turn but never delivered: the chat is
    // the host here, so tell it rather than dropping the text silently.
    if (result.undelivered !== undefined && result.undelivered.length > 0) {
      const lines = result.undelivered
        .map((t) => `• ${t.length > 120 ? `${t.slice(0, 119)}…` : t}`)
        .join("\n");
      await sendText(
        ctx,
        ref.target,
        `A message arrived too late for that turn and was not applied:\n${lines}`,
      );
    }
  } catch (err) {
    failure = {
      error: err instanceof Error ? err : new Error(String(err)),
      category: "tool",
    };
  } finally {
    stopKeepalive();
    stopSnapshotPoll();
    if (ctx.inflight.get(ref.key) === controller) {
      ctx.inflight.delete(ref.key);
    }
    if (ctx.liveTurns?.get(ref.key) === tracker) {
      ctx.liveTurns.delete(ref.key);
    }
    releaseIfMovedOn(ref, session.id, ctx);
  }

  // Remove the progress indicator before posting the final text so the
  // reply (or infra message) stands alone rather than appearing above a
  // stale "Thinking…" bubble. Awaits the internal chain so a fast turn
  // whose `start()` send is still in flight is cleaned up before we send.
  // A snapshot bubble goes the same way: the reply supersedes it.
  await progress?.remove();
  if (snapshotBubble !== null && snapshotBubble !== progress) {
    await snapshotBubble.remove();
  }

  // A cancelled turn's half-written answer is deleted; a failed one's
  // stays above the failure line.
  if (controller.signal.aborted) await live?.discard();
  else if (reply === null) await live?.close();

  // Only the agent's natural-language reply gets parse-mode
  // formatting. Cancellation acks, the empty-reply marker, and
  // failure envelopes are channel infrastructure and stay plain so
  // the operator never confuses runtime telemetry with agent
  // content (and so a stray `<` in an error message can never
  // collide with the HTML grammar).
  if (controller.signal.aborted) {
    await sendText(ctx, ref.target, "Turn cancelled.");
  } else if (reply !== null) {
    const parseMode = ctx.agentReplyParseMode ?? "plain";
    const streamed = await live?.finalize(reply, parseMode);
    if (streamed?.delivered) {
      if (streamed.messages > 0) ctx.onMessageSent?.(streamed.messages);
    } else {
      await sendText(ctx, ref.target, reply, parseMode);
    }
    // Files follow the text, one message each. A file that could not
    // be delivered is announced in plain text — the operator asked for
    // the file, not for the sentence saying it was sent.
    if (replyAttachments.length > 0) {
      const delivery = await sendAttachments({
        api: ctx.api,
        chatId: ref.target.chatId,
        ...(ref.target.threadId === undefined
          ? {}
          : { threadId: ref.target.threadId }),
        paths: replyAttachments,
        logger: toTelegramLogger(ctx.logger),
      });
      for (const failed of delivery.failed) {
        await sendText(ctx, ref.target, formatAttachmentFailure(failed));
      }
    }
  } else if (failure) {
    await sendText(ctx, ref.target, formatFailure(failure));
  } else {
    await sendText(ctx, ref.target, "(no reply)");
  }
  // Count one outbound message per logical agent reply (not per
  // sendMessage chunk). Status-only confirmations from slash
  // commands (`/help`, `/status`, etc.) are excluded — they are
  // not agent-driven. Optional chain matches the inbound counter.
  ctx.runtime.metrics?.recordTelegramMessage({ direction: "out" });
}

/**
 * The session this chat talks to. Order of preference: the chat's own
 * entry; the pre-per-chat v1 pointer (DMs only — that shared session
 * was the owner's DM in practice); a fresh session stamped with where
 * it came from.
 */
function acquireOrCreateSession(
  ref: ChatRef,
  ctx: InboundContext,
  guest = false,
): SessionState {
  const current = ctx.sessionPointer.get(ref.key).current;
  if (current) {
    const existing = ctx.runtime.sessionStore.load(current);
    // A guest key only ever runs a guest session: an entry pointing
    // anywhere else (a hand-edited map) is replaced, never reused.
    if (existing && (!guest || isChannelGuestSession(existing))) return existing;
    ctx.logger.warn(
      existing
        ? "telegram: guest pointer references a non-guest session, recreating"
        : "telegram: pointer references missing session, recreating",
      {
        chatKey: ref.key,
        sessionId: current,
      },
    );
    // Nothing can ever request approval for a session that is gone. A
    // live non-guest session keeps its binding: it is someone's chat.
    if (!existing) ctx.releaseApprovalSession?.(current);
  }
  const chat: Record<string, unknown> = {
    id: ref.target.chatId,
    type: ref.chatType,
    label: ref.label,
  };
  if (ref.target.threadId !== undefined) chat.threadId = ref.target.threadId;
  const fresh = ctx.runtime.createSession({
    metadata: {
      telegramChannel: true,
      telegramChat: chat,
      ...(guest ? channelGuestMetadata() : {}),
    },
  });
  ctx.sessionPointer.setCurrent(ref.key, fresh.id, ref.label);
  return fresh;
}

/**
 * Hand the pre-per-chat v1 pointer to the owner's DM the first time the
 * DM is heard from after the upgrade — whatever the message is. Groups
 * never inherit it: the old shared session was the DM in practice.
 */
function adoptLegacyForDm(ref: ChatRef, ctx: InboundContext): void {
  if (!ref.isPrivate) return;
  const adopted = ctx.sessionPointer.adoptLegacy(ref.key, ref.label);
  if (adopted) {
    ctx.logger.info("telegram: adopted pre-per-chat session for DM", {
      chatKey: ref.key,
      sessionId: adopted,
    });
  }
}

/**
 * After a turn settles: if the chat has meanwhile moved to another
 * session (`/new`, `/switch`) and no other chat picked this one up,
 * drop its approval binding. Deferred to here so a `/new` typed while
 * the turn was running never cut the keyboard off from the turn.
 */
function releaseIfMovedOn(
  ref: ChatRef,
  sessionId: string,
  ctx: InboundContext,
): void {
  if (ctx.sessionPointer.get(ref.key).current === sessionId) return;
  const heldElsewhere = ctx.sessionPointer
    .entries()
    .some((e) => e.entry.current === sessionId);
  if (heldElsewhere) return;
  ctx.releaseApprovalSession?.(sessionId);
}

function startTypingKeepalive(
  ctx: InboundContext,
  target: TelegramTarget,
): () => void {
  const sendTyping = (): void => {
    void Promise.resolve(
      ctx.api.sendChatAction?.(
        target.chatId,
        "typing",
        target.threadId === undefined
          ? undefined
          : { message_thread_id: target.threadId },
      ),
    ).catch(() => undefined);
  };
  sendTyping();
  if (ctx.scheduleKeepalive) {
    return ctx.scheduleKeepalive(sendTyping, TYPING_KEEPALIVE_MS);
  }
  const handle = setInterval(sendTyping, TYPING_KEEPALIVE_MS);
  return () => clearInterval(handle);
}

function formatStatus(ref: ChatRef, ctx: InboundContext): string {
  const tasks = runningTasksBlock(ctx);
  const turn = runningTurnBlock(ref, ctx);
  const withTasks = (text: string): string =>
    [turn, text, tasks].filter((part): part is string => part !== null).join("\n\n");
  const entry = ctx.sessionPointer.get(ref.key);
  if (!entry.current) {
    return withTasks(
      "No active session for this chat — your next message starts a fresh one.",
    );
  }
  const session = ctx.runtime.sessionStore.load(entry.current);
  if (!session) {
    return withTasks(`Pointer references missing session ${entry.current}.`);
  }
  const busy = ctx.runtime.turnController.isBusy(session.id);
  const lines = [
    `Session: ${session.id}`,
    `Status: ${session.status}${busy ? " (turn in progress)" : ""}`,
    `Turns: ${session.turnCount}, steps: ${session.stepCount}`,
  ];
  if (session.lastError) lines.push(`Last error: ${session.lastError}`);
  return withTasks(lines.join("\n"));
}

/**
 * This chat's running turn as a status snapshot (ATO-965): plan
 * progress when the turn has a plan, what it is doing, the last result,
 * whether it waits on an approval, elapsed time and steps. `null` when
 * no turn runs here (the session lines below say the rest).
 */
function runningTurnBlock(ref: ChatRef, ctx: InboundContext): string | null {
  const tracker = ctx.liveTurns?.get(ref.key);
  if (!tracker || !ctx.inflight.has(ref.key)) return null;
  const sessionId = ctx.sessionPointer.get(ref.key).current;
  if (sessionId) tracker.setBlockedOn(ctx.pendingApprovalTool?.(sessionId) ?? null);
  const snapshot = buildStatusSnapshot(tracker.state(), Date.now());
  return `This chat's turn:\n${formatStatusSnapshot(snapshot, "telegram")}`;
}

/** `setInterval` that never keeps the process alive on its own. */
function scheduleUnrefInterval(cb: () => void, ms: number): () => void {
  const handle = setInterval(cb, ms);
  if (typeof (handle as { unref?: () => unknown }).unref === "function") {
    (handle as { unref: () => unknown }).unref();
  }
  return () => clearInterval(handle);
}

/**
 * Background tasks that report to this channel and are running now
 * (ATO-965), or `null` when there are none. Read defensively: a
 * runtime without a task runner (tests, a stripped host) shows the
 * session status alone.
 */
function runningTasksBlock(ctx: InboundContext): string | null {
  const live = ctx.runtime.taskRunner?.liveStatus?.() ?? [];
  if (live.length === 0) return null;
  return formatTaskLiveStatus(live, Date.now(), STATUS_TASKS_MAX_CHARS);
}

function formatSessions(ref: ChatRef, ctx: InboundContext): string {
  const entries = ctx.sessionPointer.entries();
  const lines = entries
    .filter((e) => e.entry.current || (e.entry.history?.length ?? 0) > 0)
    .map((e) => {
      const here = e.chatKey === ref.key ? " (this chat)" : "";
      const label = e.entry.label ?? e.chatKey;
      const current = e.entry.current ?? "no active session";
      const archived = e.entry.history?.length ?? 0;
      const tail = archived > 0 ? `, ${archived} archived` : "";
      return `• ${label}${here}: ${current}${tail}`;
    });
  if (lines.length === 0) {
    return "No sessions yet — send a message to start one.";
  }
  return [
    "Sessions by chat:",
    ...lines,
    "",
    "/switch <session-id> points this chat at one of them.",
  ].join("\n");
}

function formatFailure(failure: {
  error: Error;
  category: LlmFailureCategory;
}): string {
  return `Turn failed [${failure.category}]: ${failure.error.message}${describeFailedAttempts(failure.error)}`;
}

async function sendText(
  ctx: InboundContext,
  target: TelegramTarget,
  text: string,
  parseMode: TelegramParseMode = "plain",
): Promise<void> {
  const result = await sendOutbound({
    api: ctx.api,
    chatId: target.chatId,
    ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
    text,
    parseMode,
    logger: toTelegramLogger(ctx.logger),
  });
  if (result.chunks > result.dropped) {
    ctx.onMessageSent?.(result.chunks - result.dropped);
  }
}
