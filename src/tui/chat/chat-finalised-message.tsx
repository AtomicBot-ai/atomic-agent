import { Box } from "ink";
import type { ReactElement } from "react";
import type { CodingMode } from "../coding-mode/coding-mode.js";
import type { ChatMessage } from "../tui-state.js";
import { AssistantBubble } from "./assistant-bubble.js";
import { ChatCopyButton } from "./chat-copy-button.js";
import { ChatLinkButtons } from "./chat-link-buttons.js";
import { ChatTryAgainButton } from "./chat-try-again-button.js";
import { ChatVersionSwitcher } from "./chat-version-switcher.js";
import type { VersionSwitcher } from "../message-versions/message-version-views.js";
import { PlanHandoff } from "../coding-mode/plan-handoff.js";
import { ReasoningBubble } from "./reasoning-bubble.js";
import { ChatCheckKeyButton } from "./chat-check-key-button.js";
import { ChatConfigureFallbackButton } from "./chat-configure-fallback-button.js";
import { ChatAddCloudProviderButton } from "./chat-add-cloud-provider-button.js";
import { ChatSwitchBackButton } from "./chat-switch-back-button.js";
import { SystemBubble } from "./system-bubble.js";
import { ToolCard, ToolCardsAnnotationLine } from "./tool-card.js";
import { UserBubble } from "./user-bubble.js";
import { TurnFoldLine } from "./turn-fold-line.js";
import type { TurnFold } from "../render/turn-collapse.js";

/**
 * Tools whose only "output" is the assistant reply itself. Their tool
 * cards duplicate the `AssistantBubble` body verbatim and add zero
 * information — hide them from the chat surface. The full-fidelity
 * trace still records them.
 */
const HIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set(["reply"]);

export function isVisibleToolCard(card: { tool: string }): boolean {
  return !HIDDEN_TOOL_NAMES.has(card.tool);
}

export interface FinalisedMessageProps {
  message: ChatMessage;
  toolsExpandedById: Readonly<Record<string, boolean>>;
  /** Present only on the message that *is* the plan. */
  planHandoff: {
    onExecute: (mode: CodingMode) => void;
    onDismiss: () => void;
  } | null;
  /** Tint the bubbles for the Fusion run mode — see `fusion-tint.ts`. */
  fusion?: boolean;
  /**
   * This finished turn folds into one summary line (ATO-963); `null` or
   * absent draws it as it always was. See `render/turn-collapse.ts`.
   */
  fold?: TurnFold | null;
  /** The operator opened the folded turn: its steps show under the line. */
  turnOpen?: boolean;
  /** `/verbose` (ATO-34): a plain note under each tool card. */
  verbose?: boolean;
  /** ATO-3924: "‹ 2/3 ›" at the start of the footer row, when the message has other versions. */
  versionSwitcher?: VersionSwitcher | null;
}

/** One finalised chat message with its footer row, by role. */
export function FinalisedMessage({
  message,
  toolsExpandedById,
  planHandoff,
  fusion = false,
  fold = null,
  turnOpen = false,
  verbose = false,
  versionSwitcher = null,
}: FinalisedMessageProps): ReactElement {
  const versions = versionSwitcher ? <ChatVersionSwitcher switcher={versionSwitcher} /> : null;
  if (message.role === "user") {
    const steered = message.steered === true;
    return (
      <Box flexDirection="column">
        <UserBubble text={message.text} fusion={fusion} steered={steered} />
        <Box flexDirection="row">
          {versions}
          <ChatCopyButton text={message.text} />
          {/*
            No `[try again]` on a steer. It was a correction to the turn
            it joined, and re-sending it alone opens a new turn on the
            correction without the request it corrected. That turn's
            opening message, when it is in the chat, carries its own
            `[try again]`.
          */}
          {steered ? null : (
            <ChatTryAgainButton text={message.text} messageId={message.id} />
          )}
          <ChatLinkButtons text={message.text} />
        </Box>
      </Box>
    );
  }
  if (message.role === "assistant") {
    // A folded turn hides its reasoning and tool cards behind one line
    // until the operator opens it; an unfolded one draws them as before.
    const showSteps = fold === null || turnOpen;
    return (
      <Box flexDirection="column">
        {fold ? <TurnFoldLine fold={fold} open={turnOpen} /> : null}
        {showSteps && message.reasoningBlocks && message.reasoningBlocks.length > 0 ? (
          <ReasoningBubble blocks={message.reasoningBlocks} expanded={false} />
        ) : null}
        {showSteps && message.toolCards && message.toolCards.length > 0
          ? (() => {
              const visible = message.toolCards.filter(isVisibleToolCard);
              if (visible.length === 0) return null;
              return (
                <Box flexDirection="column" marginLeft={2}>
                  {visible.map((card) => (
                    <ToolCard
                      key={card.id}
                      card={card}
                      expanded={toolsExpandedById[card.id] ?? false}
                      // An opened fold keeps large output out of sight:
                      // only a failure shows its result line.
                      preview={fold ? "errors" : "always"}
                      verbose={verbose}
                    />
                  ))}
                  <ToolCardsAnnotationLine cards={visible} />
                </Box>
              );
            })()
          : null}
        <AssistantBubble
          text={message.text}
          // The fold line already counts the tools; a second "N tool
          // steps" under the reply would say it twice.
          toolSteps={fold ? 0 : (message.toolSteps ?? 0)}
          {...(message.attachments ? { attachments: message.attachments } : {})}
          fusion={fusion}
        />
        {/* Link chips ride the copy row on user and assistant messages
            only: those carry the URLs someone means to follow. System
            bubbles are TUI runtime output, and their occasional URL is
            documentation, not a destination. */}
        <Box flexDirection="row">
          {versions}
          <ChatCopyButton text={message.text} />
          <ChatLinkButtons text={message.text} toolCards={message.toolCards} />
        </Box>
        {planHandoff ? (
          <PlanHandoff
            onExecute={planHandoff.onExecute}
            onDismiss={planHandoff.onDismiss}
          />
        ) : null}
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <SystemBubble text={message.text} warn={message.variant === "warn"} />
      <Box flexDirection="row">
        {versions}
        <ChatCopyButton text={message.text} />
        {/*
          Only the stopped and failed turn notices set `retryText`, and
          the button resends THAT (the dead turn's user prompt), not the
          notice's own text. Same shared footer row as every other role, so
          `estimateMessageHeight` stays role-blind.
        */}
        {message.retryText !== undefined ? (
          <ChatTryAgainButton text={message.retryText} />
        ) : null}
        {message.action === "configure-fallback" ? (
          <ChatConfigureFallbackButton />
        ) : null}
        {message.action === "add-cloud-provider" ? (
          <ChatAddCloudProviderButton />
        ) : null}
        {/* A refused key (ATO-1457): the failed turn, or a fallover away from it. */}
        {message.action === "fix-key" || message.fixKeyProviderId !== undefined ? (
          <ChatCheckKeyButton providerId={message.fixKeyProviderId} />
        ) : null}
        {/*
          The notices a mid-turn switch leaves behind name the thread
          they are about — detached, finished, failed — and each one
          tells the operator to go there. The button is the way.
        */}
        {message.switchToSessionId !== undefined ? (
          <ChatSwitchBackButton sessionId={message.switchToSessionId} />
        ) : null}
      </Box>
    </Box>
  );
}
