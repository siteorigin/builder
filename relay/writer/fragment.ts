/**
 * The link's secret is in the address's fragment, which the browser never sends to the relay. main.ts imports this
 * module first, and it imports nothing, so the browser runs it before any other code of the page: the fragment is taken
 * into memory and out of the address bar at once, so it is not left in the tab's history, a bookmark or a screenshot of
 * the address. A link pasted into the same tab later changes only the fragment, so the page is not reloaded; the page
 * takes that one the same way (takeFragment, on `hashchange`).
 */

/** The fragment the address bar holds now, without its `#`, taken out of the address bar; null when there is none. */
export function takeFragment(): string | null {
  const hash = location.hash;
  // The query too: a mail tool's tracking parameters have no business staying in the address.
  if (hash || location.search) history.replaceState(history.state, '', location.pathname);
  return hash.length > 1 ? hash.slice(1) : null;
}

/** The fragment the page was opened with. */
export const openedWith: string | null = takeFragment();
