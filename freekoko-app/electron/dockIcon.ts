/** The part of `app.dock` used here. */
interface Dock {
  show(): Promise<void>;
  hide(): void;
  isVisible(): boolean;
}

/** Electron ignores `dock.hide()` for a second after `dock.show()`. */
const RETRY_MS = 1_100;

/**
 * The Dock icon, there while the main window is open. It follows opening and
 * closing, not the window's `show` and `hide` events: those also come when
 * another window covers it, and that is when the icon is needed most.
 */
export class DockIcon {
  private shown = false;
  private retry: NodeJS.Timeout | undefined;

  constructor(private dock: Dock | undefined) {}

  show(): void {
    clearTimeout(this.retry);
    // Not twice: `dock.show()` hands the focus to the Dock for a moment.
    if (this.shown) return;
    this.shown = true;
    void this.dock?.show();
  }

  hide(): void {
    clearTimeout(this.retry);
    this.shown = false;
    this.dock?.hide();
    if (this.dock?.isVisible()) this.retry = setTimeout(() => this.hide(), RETRY_MS);
  }
}
