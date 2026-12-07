/**
 * ATO-4757: whether the quit under way was started by the last window's close
 * (Windows and Linux quit with it, at once or after the tray wait of
 * close-while-working.ts). before-quit reads it for `app_closed.how`; a quit
 * the person cancels in its dialog forgets it, so a later Quit from the tray
 * reads as their own Quit.
 *
 * Pure: no Electron; the unit tests drive it straight.
 */
export class LastWindowQuit {
  private armed = false;

  /** Quit because the last window closed. */
  quit(doQuit: () => void): void {
    this.armed = true;
    doQuit();
  }

  /** The quit's dialog was cancelled: the app stays, and this quit is over. */
  cancelled(): void {
    this.armed = false;
  }

  get active(): boolean {
    return this.armed;
  }
}
