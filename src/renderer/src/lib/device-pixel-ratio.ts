import { useSyncExternalStore } from 'react';

const ratio = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);

// One query per window, even as hundreds of pictures enter and leave a scrolling grid.
const listeners = new Set<() => void>();
let query: MediaQueryList | undefined;

function watch() {
  query?.removeEventListener('change', changed);
  query = listeners.size && typeof window !== 'undefined' ? window.matchMedia?.(`(resolution: ${ratio()}dppx)`) : undefined;
  query?.addEventListener('change', changed);
}

function changed() {
  // The old query no longer matches. Follow the new resolution for the next move.
  watch();
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) watch();
  return () => {
    listeners.delete(notify);
    if (!listeners.size) watch();
  };
}

/** The device pixel ratio, kept current when the window moves to a screen with another one. */
export function useDevicePixelRatio(): number {
  return useSyncExternalStore(subscribe, ratio, ratio);
}
