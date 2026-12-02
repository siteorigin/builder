/**
 * The writer's place on screen kept across a change of its width (focus writing mode, #3028). The prose keeps its
 * measure, but what sits above it in the writer is laid out for the writer's width, so the same scrollTop would show
 * another part of the article: the caret (or the field being typed in, or, with neither in view, the block at the
 * writer's top) is put back where it was on screen.
 */
import { flushSync } from 'react-dom';

/** What stays put on the writer's top while it scrolls: its bar and the formatting bar under it. */
const STICKY = '.post-bar, .post-tools';

/** Frames the place is held for after the change: what lays itself out again for the new width settles in them. */
const SETTLE_FRAMES = 3;

/** The correction still settling in each writer: one at a time, with the inline style it found, to put back. */
const settling = new WeakMap<HTMLElement, { frame: number; anchoring: string }>();

/** Ends a writer's settling correction, putting its scroll anchoring back as it found it. */
function settle(scroller: HTMLElement) {
  const pending = settling.get(scroller);
  if (!pending) return;
  cancelAnimationFrame(pending.frame);
  scroller.style.overflowAnchor = pending.anchoring;
  settling.delete(scroller);
}

/** Where the writer's place is on screen now, measured afresh each time; null once it can no longer be measured. */
type Place = () => number | null;

/** The place to hold: the caret in the prose or the field being typed in, while in view, else the block at the top. */
function placeIn(scroller: HTMLElement): Place | null {
  const view = scroller.getBoundingClientRect();
  // Clear of the sticky bars stuck at the writer's top, which stay put whatever the scroll; one further down (the
  // formatting bar above the prose, scrolled to) hides nothing.
  let clear = view.top;
  for (const el of scroller.querySelectorAll(STICKY)) {
    const r = el.getBoundingClientRect();
    if (r.top <= clear + 1 && r.bottom > clear) clear = r.bottom;
  }
  const seen = (top: number, bottom: number) => bottom > clear && top < view.bottom;
  const held = (el: Element) => scroller.contains(el) && !el.closest(STICKY);
  const of =
    (el: Element): Place =>
    () =>
      el.isConnected && el.getClientRects().length ? el.getBoundingClientRect().top : null;

  // A field being typed in (the title, a detail): its own box, since the document's selection says nothing of its text.
  const active = document.activeElement;
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && held(active)) {
    const r = active.getBoundingClientRect();
    if (seen(r.top, r.bottom)) return of(active);
  }
  // The caret in the prose: the line it is on, not its whole paragraph, which may reach off screen.
  const sel = getSelection();
  const node = sel?.focusNode;
  const at = node instanceof Element ? node : (node?.parentElement ?? null);
  if (sel && node && at && held(at) && at.closest('.post-body')) {
    const range = document.createRange();
    range.setStart(node, sel.focusOffset);
    range.collapse(true);
    const line: Place = () => (at.isConnected ? (range.getClientRects()[0] ?? at.getBoundingClientRect()).top : null);
    const top = line();
    if (top !== null && seen(top, top + 1)) return line;
  }
  // The first of the article's blocks starting below the sticky bars, else (one block filling the view) the one showing.
  let partly: Element | null = null;
  for (const el of scroller.querySelectorAll('.post-page > *, .post-body > *')) {
    if (!held(el) || el.querySelector(STICKY)) continue;
    const r = el.getBoundingClientRect();
    if (!seen(r.top, r.bottom)) continue;
    if (r.top >= clear) return of(el);
    partly ??= el;
  }
  return partly && of(partly);
}

/**
 * Make `change` (rendered at once) with the writer's place held where it is on screen, then for the few frames in which
 * what measures the writer's width lays itself out again. The browser's own scroll anchoring is off meanwhile: it would
 * keep another element still, and move the place this keeps. A scroll of the author's own, or the writer going out of
 * sight, lets the place go.
 */
export function holdingWriterPlace(change: () => void): void {
  const scroller = document.querySelector<HTMLElement>('.post-writer-holder:not([hidden]) .post-scroll');
  // A correction still settling from a toggle a moment ago ends first: this one holds the place from here.
  if (scroller) settle(scroller);
  const place = scroller ? placeIn(scroller) : null;
  const at = place?.() ?? null;
  if (!scroller || !place || at === null) return flushSync(change);
  const pending = { frame: 0, anchoring: scroller.style.overflowAnchor };
  settling.set(scroller, pending);
  scroller.style.overflowAnchor = 'none';
  let set = -1;
  /** Puts the place back; false once it is the author's again. */
  const hold = (): boolean => {
    const now = place();
    // Out of sight (the writer hidden, the article gone), or scrolled since this last set it: no longer this one's.
    if (now === null || !scroller.getClientRects().length || (set >= 0 && scroller.scrollTop !== set)) return false;
    scroller.scrollTop += now - at;
    set = scroller.scrollTop;
    return true;
  };
  try {
    flushSync(change);
  } catch (e) {
    settle(scroller);
    throw e;
  }
  if (!hold()) return settle(scroller);
  let frames = SETTLE_FRAMES;
  const next = () => {
    pending.frame = requestAnimationFrame(() => {
      if (settling.get(scroller) !== pending) return;
      if (!hold() || --frames <= 0) settle(scroller);
      else next();
    });
  };
  next();
}
