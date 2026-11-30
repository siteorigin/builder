/**
 * Another thing the assistant never does without the author's say (#2269): point the website's Site search at a
 * SearchSocket service (shared/site-search.ts). Every visitor's search query then goes from the published website to
 * that address, so an address the model made up, or one pasted copy talked it into, would otherwise collect them
 * unseen. Checked at commit with the form and head code changes (engine/form-routing.ts, main/project/session.ts),
 * against the project as the batch would leave it, and asked about in the same review: the author allows exactly the
 * address shown.
 *
 * Only an address searches come to be sent to is asked about: choosing SearchSocket with one that works, switching back
 * to it while one is kept, or changing it. Switching to the site's own index, clearing the address, or changing only
 * the section results come from sends no search anywhere new.
 */
import type { ProjectState } from '@shared/types';
import { searchService } from '@shared/site-search';

/** A change to where Site search sends visitors' searches: the address before the batch (null: none) and after it. */
export interface SearchServiceChange {
  before: string | null;
  after: string;
  /** The change itself, as a grant names it: the same address from the same address has the same key. */
  key: string;
}

/** The address the website sends visitors' searches to, or null while it searches its own index or has none. */
const sentTo = (state: ProjectState): string | null => searchService(state.site)?.endpoint ?? null;

/** Where a request to the address goes: the address without its fragment, which a browser never sends. */
const destination = (address: string | null): string | null => address?.split('#')[0] ?? null;

/** The change a batch makes to where Site search sends visitors' searches, or null when it sends them nowhere new. */
export function searchServiceChange(before: ProjectState, after: ProjectState): SearchServiceChange | null {
  const was = sentTo(before);
  const now = sentTo(after);
  if (!now || destination(now) === destination(was)) return null;
  return { before: was, after: now, key: `search\u0000${JSON.stringify([was, now])}` };
}

/** The review a refusal carries names its Site search change in these words, the app's and never the model's. */
export const searchServiceText = (change: Pick<SearchServiceChange, 'after'>): string =>
  `Site search on the published website sends every visitor’s search to ${change.after}.`;
