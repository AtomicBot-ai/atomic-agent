/**
 * ATO-4757: the last few things the person did, for `app_closed.last_actions`.
 *
 * One job: a fixed-size ring of short action names, in memory only, never
 * written to disk. It is fed from core.ts AFTER validate.ts has cleaned the
 * event, so only catalogue values can enter: a `ui_action` id, a slash
 * command name, a settings pane, a turn outcome (and its error category), a
 * download result, an onboarding step. Nothing else is recorded, and an entry
 * that does not fit the list's own shape is dropped rather than shortened.
 *
 * Pure: no Electron, no fs; the unit tests drive it straight.
 */

/** How many actions `app_closed` carries. */
export const LAST_ACTIONS_MAX = 15;
/** The longest single entry; a longer one is dropped, not cut. */
export const LAST_ACTION_MAX_LEN = 48;
/** What an entry may be made of (the same check validate.ts applies to `last_actions`). */
export const LAST_ACTION_RE = /^[a-z0-9_:/.-]+$/i;

export function lastActionOk(a: unknown): a is string {
  return typeof a === "string" && a.length > 0 && a.length <= LAST_ACTION_MAX_LEN && LAST_ACTION_RE.test(a);
}

/**
 * The ring's name for a validated event, or null when the event is not one
 * the ring records. `props` must be validate.ts's output, never raw input.
 */
export function lastActionFor(event: string, props: Record<string, unknown>): string | null {
  const s = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  let name: string | null = null;
  switch (event) {
    case "ui_action": {
      const a = s(props.action);
      name = a && a !== "other" ? a : null;
      break;
    }
    case "slash_command_used": {
      const c = s(props.command);
      name = c ? `cmd:${c}` : null;
      break;
    }
    case "settings_pane_viewed": {
      const p = s(props.pane);
      name = p ? `settings:${p}` : null;
      break;
    }
    case "chat_turn_ui": {
      const o = s(props.outcome);
      const cat = s(props.error_category);
      name = o ? `turn:${o}${cat ? `/${cat}` : ""}` : null;
      break;
    }
    case "model_download_finished": {
      const r = s(props.result);
      name = r ? `download:${r}` : null;
      break;
    }
    case "onboarding_step": {
      const st = s(props.step);
      name = st ? `onb:${st}` : null;
      break;
    }
    default:
      return null;
  }
  return name && lastActionOk(name) ? name : null;
}

export class LastActions {
  private items: string[] = [];

  constructor(private readonly max = LAST_ACTIONS_MAX) {}

  /** Record a validated event; anything the ring does not know is ignored. */
  note(event: string, props: Record<string, unknown>): void {
    const name = lastActionFor(event, props);
    if (name === null) return;
    this.items.push(name);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
  }

  /** Oldest first, newest last; a copy. */
  snapshot(): string[] {
    return [...this.items];
  }

  clear(): void {
    this.items = [];
  }
}
