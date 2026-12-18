import type { LlmProvider } from "../llm-provider.js";

/**
 * Which provider instances a running turn still sends through, so the
 * registry closes an instance only once nothing holds it (ATO-3920).
 *
 * A turn keeps the provider it started on (`TurnPrimaryPins`): switching
 * the active provider, rebuilding it for another model, or removing it
 * lands for the next turn, while the turn in flight finishes on the old
 * instance. The registry used to close the previous instance at the
 * switch itself. Every built-in `close()` is a no-op today, so this is a
 * guarantee for the provider that is not: an instance a turn holds is
 * closed when the last holder lets go, never under it.
 */
export class ProviderHolds {
  private readonly counts = new Map<LlmProvider, number>();
  private readonly closeWhenReleased = new Set<LlmProvider>();

  /**
   * Hold `provider` until the returned release runs. Releasing twice is
   * a no-op, so a `finally` and an error path can both call it.
   */
  hold(provider: LlmProvider): () => void {
    this.counts.set(provider, (this.counts.get(provider) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.counts.get(provider) ?? 1) - 1;
      if (left > 0) {
        this.counts.set(provider, left);
        return;
      }
      this.counts.delete(provider);
      if (this.closeWhenReleased.delete(provider)) {
        void provider.close().catch(() => undefined);
      }
    };
  }

  /** Whether a running turn holds `provider`. */
  isHeld(provider: LlmProvider): boolean {
    return (this.counts.get(provider) ?? 0) > 0;
  }

  /**
   * Close `provider` now, or once its last holder releases it. A close
   * failure is swallowed, as the registry always did.
   */
  async close(provider: LlmProvider): Promise<void> {
    if (this.isHeld(provider)) {
      this.closeWhenReleased.add(provider);
      return;
    }
    await provider.close().catch(() => undefined);
  }

  /**
   * Forget a deferred close: `provider` is in use again (it was made
   * active once more before its holders let go).
   */
  keep(provider: LlmProvider): void {
    this.closeWhenReleased.delete(provider);
  }
}
