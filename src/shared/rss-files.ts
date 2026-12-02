/**
 * Where the website's RSS feeds are (see generator/rss.ts): the site's at `/rss.xml`, and each collection's own at
 * `/rss/<collection ID>.xml`. Kept apart from the generator so the main process can tell a feed's file by its path alone.
 */

import type { ProjectState } from './types';
import { hasDetailPages, inSiteFeed, isCollectionId, isDraftEntry, siteEntries } from './collections';
import { publicUrl } from './public-url';

/** The site's feed's file name, at the root of the website. */
export const RSS_FILE = 'rss.xml';
/** Its address on the website, which a `feed` link holds as its target and the link picker offers (#3139). */
export const RSS_HREF = `/${RSS_FILE}`;
/** Where the generator writes it in the project. */
export const RSS_PATH = `static/${RSS_FILE}`;
/** The folder of each collection's own feed, at the root of the website. */
export const COLLECTION_FEEDS_DIR = 'rss';

/** A collection's own feed's address on the website, without its leading slash ("rss/posts.xml"). */
export const collectionFeedFile = (collectionId: string) => `${COLLECTION_FEEDS_DIR}/${collectionId}.xml`;
/** Where the generator writes a collection's own feed in the project. */
export const collectionFeedPath = (collectionId: string) => `static/${collectionFeedFile(collectionId)}`;
/** Whether a project file is at the address of a feed the generator writes: the site's, or a collection's own. */
export function isRssPath(path: string): boolean {
  if (path === RSS_PATH) return true;
  const m = /^static\/rss\/([^/]+)\.xml$/.exec(path);
  return !!m && isCollectionId(m[1]);
}

/** Whether a collection's entries go in the site's feed: they have pages of their own, and it lists them. */
export const listedInFeed = (settings: { pages?: unknown; kind?: unknown; rss?: unknown } | undefined): boolean => hasDetailPages(settings) && inSiteFeed(settings);

/**
 * Whether the site has its feed, as the editor reads it (generator/rss.ts feedLink says it for the website): a public
 * URL to give its addresses, and a published entry it lists. A `feed` link goes to it only then, and shows its words
 * alone otherwise (#3139).
 */
export function siteHasFeed(state: ProjectState): boolean {
  return siteFeedGap(state) === null;
}

/** What the site's feed still waits for (a public URL, then a published entry it lists), or null when it has one. */
export function siteFeedGap(state: ProjectState): 'public-url' | 'entries' | null {
  if (!publicUrl(state.site)) return 'public-url';
  return siteEntries(state).some(({ collection, entry }) => !isDraftEntry(entry) && inSiteFeed(collection.settings)) ? null : 'entries';
}
