/**
 * Which recent project the author is about to open, read from Welcome's cards so its preview can start before the
 * click (#1767). A pointer that comes to rest on a card, or keyboard focus that stays on one, usually comes a few hundred
 * milliseconds before the click: that project is sent to the main process, which starts its preview for the open to
 * take over. Moving across the list sends nothing, a card that comes to rest replaces the one before it, and nothing
 * pointed at or focused for a while lets it go.
 */

/** How long the pointer stays put on one card, or focus on one, before it says that project. */
export const REST_MS = 100;
/** How far the pointer may drift from where it came to rest and still be at rest, in CSS pixels. */
export const REST_SLOP_PX = 4;
/** How long nothing may be pointed at or focused before the project sent is let go. */
export const LEAVE_MS = 2000;

export interface IntentClock {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const timers: IntentClock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

export class RecentPreviewIntent {
  /** The card the pointer is over and where on it it came to rest; null over anything else. */
  private at: { dir: string; x: number; y: number } | null = null;
  /** The card keyboard focus is on; null when focus is anywhere else. */
  private focused: string | null = null;
  /** The card coming to rest now. */
  private rest: { dir: string; handle: unknown } | null = null;
  private leaving: unknown = null;
  /** The project last sent; null when none is, or an open has made it the main process's to keep or let go. */
  private sent: string | null = null;
  /** An open is under way: nothing is read or sent until Welcome is back (resume). */
  private paused = false;

  constructor(
    private send: (dir: string | null) => void,
    private clock: IntentClock = timers
  ) {}

  /** The pointer moved, over the card for `dir` (null: over no card, or out of the list) at `x`, `y`. */
  pointer(dir: string | null, x = 0, y = 0) {
    if (this.paused) return;
    if (dir === null) {
      this.at = null;
      return this.settle();
    }
    const at = this.at;
    // Still at rest: a small drift from where it stopped is not a move, however many events it takes.
    if (at?.dir === dir && Math.hypot(x - at.x, y - at.y) <= REST_SLOP_PX) return;
    this.at = { dir, x, y };
    // Moving, on this card or onto it: it comes to rest REST_MS from now, unless focus is already resting there.
    this.toward(dir, this.focused !== dir);
  }

  /** Keyboard focus arrived on the card for `dir`, or (null) left the cards. */
  focus(dir: string | null) {
    if (this.paused) return;
    this.focused = dir;
    if (dir !== null) return this.toward(dir, false);
    this.settle();
  }

  /** The author left Welcome without moving the pointer (the window lost focus): as if nothing were pointed at or focused. */
  leave() {
    if (this.paused) return;
    this.at = null;
    this.focused = null;
    this.settle();
  }

  /**
   * The cards shown now are those of `dirs`: one the pointer or focus was on that has gone (filtered out, removed) is
   * left, as if the pointer had moved off it.
   */
  shown(dirs: ReadonlySet<string>) {
    if (this.paused) return;
    const at = this.at && !dirs.has(this.at.dir);
    const focused = this.focused !== null && !dirs.has(this.focused);
    if (at) this.at = null;
    if (focused) this.focused = null;
    if (at || focused || (this.rest && !dirs.has(this.rest.dir))) this.settle();
  }

  /**
   * A project is being opened. A preview started for it is the open's to take over, and any other is stopped by the
   * open itself; either way nothing more is sent, and nothing is let go, until `resume`.
   */
  opening() {
    this.paused = true;
    this.stopRest();
    this.stopLeave();
    this.sent = null;
    this.at = null;
    this.focused = null;
  }

  /** Welcome is back after an open that did not happen: the cards are read again from the next move. */
  resume() {
    this.paused = false;
  }

  /** Welcome goes: whatever was sent is let go, unless an open has it. */
  dispose() {
    this.stopRest();
    this.stopLeave();
    if (!this.paused && this.sent !== null) this.send(null);
    this.sent = null;
    this.paused = true;
  }

  /** `dir` is coming to rest: from now, or (`restart` false) still from when it began to, if it already had. */
  private toward(dir: string, restart: boolean) {
    this.stopLeave();
    if (!restart && this.rest?.dir === dir) return;
    this.stopRest();
    // Back on the project already sent: it stays, and the one on the way to replacing it does not.
    if (dir === this.sent) return;
    const handle = this.clock.set(() => {
      this.rest = null;
      if (this.sent === dir) return;
      this.sent = dir;
      this.send(dir);
    }, REST_MS);
    this.rest = { dir, handle };
  }

  /**
   * The pointer or focus left a card. A card still coming to rest stops unless the other is on it, and a card the other
   * is still on comes to rest in its place, from now: it is what the author is at. With nothing pointed at or focused,
   * the project sent goes once that has lasted LEAVE_MS.
   */
  private settle() {
    if (this.rest && this.rest.dir !== this.at?.dir && this.rest.dir !== this.focused) this.stopRest();
    const still = this.at?.dir ?? this.focused;
    if (still !== null && !this.rest && still !== this.sent) return this.toward(still, true);
    if (this.at || this.focused !== null || this.sent === null || this.leaving !== null) return;
    this.leaving = this.clock.set(() => {
      this.leaving = null;
      if (this.sent === null) return;
      this.sent = null;
      this.send(null);
    }, LEAVE_MS);
  }

  private stopRest() {
    if (this.rest) this.clock.clear(this.rest.handle);
    this.rest = null;
  }

  private stopLeave() {
    if (this.leaving !== null) this.clock.clear(this.leaving);
    this.leaving = null;
  }
}
