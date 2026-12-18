/**
 * Each time the page in the canvas reports where things are (its `rects`, sent as it scrolls or changes), heard by
 * whatever is listening now (#6828): Insert's click destination, measured once by request, listens while it shows so it
 * is measured again once the page stops moving. Kept out of the stores, so a page scrolling draws nothing else again.
 */
const listeners = new Set<() => void>();

/** The page reported. */
export function pageReported(): void {
  for (const listen of listeners) listen();
}

/** Hear each report until the returned function is called. */
export function onPageReport(listen: () => void): () => void {
  listeners.add(listen);
  return () => void listeners.delete(listen);
}
