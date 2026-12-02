/**
 * The writer's place on screen kept across a change of its width (focus writing mode, #3028). The prose keeps its
 * measure, but what sits above it in the writer is laid out for the writer's width, so the same scrollTop would show
 * another part of the article: the line being written (or, with the caret out of sight, the one at the top) is put
 * back where it was.
 */
import { flushSync } from 'react-dom';

/** The element to hold in place: the caret's, while it is in view in the writer, else the block at the writer's top. */
function anchorIn(scroller: HTMLElement): Element | null {
  const view = scroller.getBoundingClientRect();
  const node = getSelection()?.focusNode;
  const caret = node instanceof Element ? node : (node?.parentElement ?? null);
  if (caret && scroller.contains(caret)) {
    const r = caret.getBoundingClientRect();
    if (r.bottom > view.top && r.top < view.bottom) return caret;
  }
  // The first of the article's blocks wholly below the sticky formatting bar, which stays put whatever the scroll.
  const clear = view.top + (scroller.querySelector('.post-tools')?.getBoundingClientRect().height ?? 0);
  for (const el of scroller.querySelectorAll('.post-page > *, .post-body > *')) if (!el.contains(scroller.querySelector('.post-tools')) && el.getBoundingClientRect().top >= clear) return el;
  return null;
}

/** Frames the place is held for after the change: what lays itself out again for the new width settles in them. */
const SETTLE_FRAMES = 3;

/**
 * Make `change` (rendered at once) with the writer's place held where it is on screen, then for the few frames in which
 * what measures the writer's width lays itself out again. The browser's own scroll anchoring is off meanwhile: it would
 * pick another element to keep still, and move the place this keeps.
 */
export function holdingWriterPlace(change: () => void): void {
  const scroller = document.querySelector<HTMLElement>('.post-writer-holder:not([hidden]) .post-scroll');
  const anchor = scroller ? anchorIn(scroller) : null;
  const at = anchor?.getBoundingClientRect().top;
  if (!scroller || !anchor || at === undefined) return flushSync(change);
  const anchoring = scroller.style.overflowAnchor;
  scroller.style.overflowAnchor = 'none';
  const hold = () => {
    if (anchor.isConnected) scroller.scrollTop += anchor.getBoundingClientRect().top - at;
  };
  flushSync(change);
  hold();
  let frames = SETTLE_FRAMES;
  const next = () =>
    requestAnimationFrame(() => {
      hold();
      if (--frames > 0) next();
      else scroller.style.overflowAnchor = anchoring;
    });
  next();
}
