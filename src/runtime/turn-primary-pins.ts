import type { ProviderFallbackChain } from "../llm/fallback/index.js";
import type { ProviderRegistry } from "../llm/provider/index.js";

/** What a turn started on: the active provider and its chat model then. */
export interface TurnPrimary {
  providerId: string;
  /** The entry's chat model at the turn's start; null when it names none. */
  chatModel: string | null;
}

export interface TurnPrimaryPinsDeps {
  registry: Pick<ProviderRegistry, "holdForTurn" | "activeTextProviderId">;
  chain: Pick<ProviderFallbackChain, "freezeTurnPrimary">;
  /** The chat model the live config names for `providerId`, or null. */
  liveChatModel: (providerId: string) => string | null;
}

/**
 * The primary each running turn started on (ATO-3920). The active
 * provider is one setting for the whole agent, re-read per inference, so
 * a switch used to land under every running turn at its next step: a
 * task begun on one model went on on another, and the HTTP route and
 * `/model` refused to switch at all while any turn ran. Now a turn keeps
 * the provider and model it started with, and a switch applies from the
 * next message, the way Claude Code applies a model pick.
 *
 * `begin` does three things for the turn: it freezes the session's
 * fallback partition on that provider (`freezeTurnPrimary`, so the chain
 * still falls over to its other links), holds the provider's instance in
 * the registry (so a switch does not close it under the turn), and
 * remembers the pair for the step builders, which ask the two
 * `diverged*` readers below. Both answer only once the live setting
 * moved away from what the turn started on; until then every reader
 * resolves exactly what it resolved before.
 *
 * Keyed by session id, the key the main loop's fallback partition uses;
 * memory sub-calls run under prefixed ids and keep the live provider.
 * A pinned turn (`RunTurnOptions.providerId`, a Fusion worker) is never
 * begun here: its pin already decides every request.
 */
export class TurnPrimaryPins {
  private readonly pins = new Map<string, TurnPrimary>();

  constructor(private readonly deps: TurnPrimaryPinsDeps) {}

  /**
   * Pin `sessionId`'s running turn to `primary`. The returned end
   * unpins it; ending twice is a no-op.
   */
  begin(sessionId: string, primary: TurnPrimary): () => void {
    const pin: TurnPrimary = { ...primary };
    const release = this.deps.registry.holdForTurn(pin.providerId);
    this.pins.set(sessionId, pin);
    this.deps.chain.freezeTurnPrimary(sessionId, pin.providerId);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (this.pins.get(sessionId) === pin) {
        this.pins.delete(sessionId);
        this.deps.chain.freezeTurnPrimary(sessionId, null);
      }
      release();
    };
  }

  /** What `sessionId`'s running turn started on, if it is pinned. */
  get(sessionId: string | undefined): TurnPrimary | undefined {
    return sessionId === undefined ? undefined : this.pins.get(sessionId);
  }

  /**
   * The provider `sessionId`'s turn started on, once it is no longer the
   * active one; undefined while nothing moved (or no turn is pinned).
   */
  divergedProviderFor(sessionId: string | undefined): string | undefined {
    const pin = this.get(sessionId);
    return pin && pin.providerId !== this.deps.registry.activeTextProviderId
      ? pin.providerId
      : undefined;
  }

  /**
   * The chat model `sessionId`'s turn started on, for a request to
   * `providerId`, once the live entry names another one (a model switch
   * on the same provider mid-turn); undefined otherwise.
   */
  divergedModelFor(sessionId: string | undefined, providerId: string): string | undefined {
    const pin = this.get(sessionId);
    if (!pin || pin.providerId !== providerId || pin.chatModel === null) return undefined;
    return this.deps.liveChatModel(providerId) === pin.chatModel ? undefined : pin.chatModel;
  }
}
