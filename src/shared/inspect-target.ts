/**
 * What a layout check measures (#2738): a page, by its ID, a published collection entry's own page, by its address, or
 * a collection's index, by its address (#2850). An entry's page shows its collection's shared entry layout, and an
 * index its index layout, so a check of one entry, or of the index, is how a change to that layout is measured. Project
 * health names an entry by its ID instead (#6369), a draft among them, since the preview shows it.
 */
import type { Collection, ProjectState } from './types';
import { isDraftEntry, siteEntries, type SiteEntry } from './collections';
import { archivePages, collectionIndexRoutes } from './archives';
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

/**
 * The entry with this ID, when the preview has a page for it (drafts and scheduled entries included), or null. Its
 * address is read each time, so a check asked of an entry follows it to a new one.
 */
export function previewedEntry(state: ProjectState, entryId: string): SiteEntry | null {
  return siteEntries(state).find((e) => e.entry.id === entryId) ?? null;
}

/** The first published entry with a page of its own in a collection, in its order: the one a check of its entry layout measures. */
export function sampleEntry(state: ProjectState, collectionId: string): SiteEntry | null {
  return siteEntries(state).find((e) => e.collection.settings.id === collectionId && !isDraftEntry(e.entry)) ?? null;
}

/** A public archive and its precise address, including filtered and later pages. */
export interface CollectionIndex {
  collectionId: string;
  collection: Collection;
  route: string;
}

/**
 * The address of a collection's index (its first page, unfiltered), or null when the website has none: a collection
 * with no index, data only, or whose address something else holds (see collectionIndexRoutes).
 */
export function indexRoute(state: ProjectState, collectionId: string): string | null {
  const routes = collectionIndexRoutes(state);
  return Object.hasOwn(routes, collectionId) ? routes[collectionId] : null;
}

/** The collection whose index is at `ref` (an address, spelled as a browser shows it or as routes are stored), or null. */
export function collectionIndexAt(state: ProjectState, ref: string): CollectionIndex | null {
  const trimmed = typeof ref === 'string' ? ref.trim() : '';
  if (!trimmed.startsWith('/')) return null;
  const route = normalizeRoute(trimmed).toLowerCase();
  // Use the same public addresses as project validation. Guessing a prefix would also match
  // hidden categories, drafts and page numbers past the end of a series.
  const page = archivePages(state).find((p) => p.route.toLowerCase() === route);
  return page ? { collectionId: page.collectionId, collection: state.collections[page.collectionId], route: page.route } : null;
}

/** How a check of a collection's index names it, on the card and in the activity: "the Studies index". */
export function indexName(state: ProjectState, ref: string): string | undefined {
  const index = collectionIndexAt(state, ref);
  if (!index) return undefined;
  const name = typeof index.collection.settings.name === 'string' ? index.collection.settings.name.trim() : '';
  if (index.route !== index.collection.settings.route) return `the ${name || index.collectionId} archive for ${index.route}`;
  return `the ${name || index.collectionId} index`;
}
