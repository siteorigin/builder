/**
 * Whether an element is on screen or about to be (#5143): inside the window and every panel it scrolls in, or within
 * NEAR_VIEW_MARGIN below their bottom edge, so a gallery card asks for its cover a little before it is scrolled to.
 * Only below: a row just above, met when jumping down, would otherwise ask ahead of the rows a person now sees.
 */
import { useEffect, useState, type RefObject } from 'react';

/** How far below the window, and each panel that scrolls, counts as about to be seen, as CSS margins (top right bottom left). */
export const NEAR_VIEW_MARGIN = '0px 0px 200px 0px';

/** One observer for every element watched. */
let observer: IntersectionObserver | null = null;
const watched = new Map<Element, (near: boolean) => void>();

function watch(el: Element, near: (on: boolean) => void): () => void {
  // Without an observer (an old engine), everything counts as in view, as before there was one.
  if (typeof IntersectionObserver === 'undefined') {
    near(true);
    return () => undefined;
  }
  // `scrollMargin` widens the edge of each panel that scrolls, which `rootMargin` (the window's) doesn't reach.
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) watched.get(e.target)?.(e.isIntersecting);
    },
    { rootMargin: NEAR_VIEW_MARGIN, scrollMargin: NEAR_VIEW_MARGIN }
  );
  watched.set(el, near);
  observer.observe(el);
  return () => {
    watched.delete(el);
    observer?.unobserve(el);
    if (!watched.size) {
      observer?.disconnect();
      observer = null;
    }
  };
}

/**
 * Whether the element `ref` holds is on screen or about to be: null until it has been placed (the observer's first
 * report comes after the first paint), and while `enabled` is false, when it is not watched.
 */
export function useNearView(ref: RefObject<Element | null>, enabled = true): boolean | null {
  const [near, setNear] = useState<boolean | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const stop = watch(el, setNear);
    return () => {
      stop();
      setNear(null);
    };
  }, [ref, enabled]);
  return near;
}
