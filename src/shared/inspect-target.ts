/**
 * What a layout check measures (#2738): a page, by its ID, or a published collection entry's own page, by its address.
 * An entry's page shows its collection's shared entry layout, so a check of one entry is how a change to that layout
 * is measured.
 */
import type { ProjectState } from './types';
import { isDraftEntry, siteEntries, type SiteEntry } from './collections';
import { normalizeRoute } from './routes';

/**
 * The published entry whose page is at `ref` (an address, spelled as a browser shows it or as routes are stored), or
 * null. A draft's page is left out of the website, so there is none to measure.
 */
export function publishedEntryAt(state: ProjectState, ref: string): SiteEntry | null {
  const trimmed = typeof ref === 'string' ? ref.trim() : '';
  if (!trimmed.startsWith('/')) return null;
  const route = normalizeRoute(trimmed).toLowerCase();
  return siteEntries(state).find((e) => !isDraftEntry(e.entry) && e.route.toLowerCase() === route) ?? null;
}

/** The first published entry with a page of its own in a collection, in its order: the one a check of its entry layout measures. */
export function sampleEntry(state: ProjectState, collectionId: string): SiteEntry | null {
  return siteEntries(state).find((e) => e.collection.settings.id === collectionId && !isDraftEntry(e.entry)) ?? null;
}
