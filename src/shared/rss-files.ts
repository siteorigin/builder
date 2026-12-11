/**
 * Where the website's RSS feeds are (see generator/rss.ts): the site's at `/rss.xml`, and each collection's own at
 * `/rss/<collection ID>.xml`. Kept apart from the generator so the main process can tell a feed's file by its path alone.
 */

import { hasDetailPages, inSiteFeed, isCollectionId, isDraftEntry, siteEntries } from './collections';
import { publicUrl } from './public-url';
import type { ProjectState } from './types';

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

/**
 * Whether the feeds list a collection's entries: it is in the site's feed, and it is not password protected (#5515),
 * whose entries a feed, a public file, would give away.
 */
export const feedsCollection = (settings: { kind?: unknown; rss?: unknown; passwordProtected?: unknown } | undefined): boolean =>
  inSiteFeed(settings) && settings?.passwordProtected !== true;

/** Whether a collection's entries go in the site's feed: they have pages of their own, and it lists them. */
export const listedInFeed = (
  settings: { pages?: unknown; kind?: unknown; rss?: unknown; passwordProtected?: unknown } | undefined
): boolean => hasDetailPages(settings) && feedsCollection(settings);

/**
 * Whether the website's feed lists an entry: a published entry with a page of its own whose collection is in the feed.
 * Drafts are left out before the entries share out addresses, as the website leaves them out, so an entry a draft holds
 * the address of in the editor counts. Worked out without the site's old addresses, which can lead to the feed
 * (shared/redirects.ts): the feed never depends on them.
 */
export function hasFeedEntries(state: ProjectState): boolean {
  const pages = Object.fromEntries(Object.entries(state.pages).filter(([, p]) => p.draft !== true || p.id === state.site.homePageId));
  const collections = Object.fromEntries(
    Object.entries(state.collections ?? {}).map(([id, c]) => [
      id,
      c?.entries && typeof c.entries === 'object'
        ? {
            ...c,
            entries: Object.fromEntries(Object.entries(c.entries).filter(([, e]) => !!e && typeof e === 'object' && !isDraftEntry(e)))
          }
        : c
    ])
  );
  return siteEntries({ ...state, pages, collections }).some(({ collection }) => feedsCollection(collection.settings));
}

/**
 * What the site's feed still waits for, a public URL and then a published entry it lists, or null when the website has
 * it: a `feed` link goes to it only then, and so does an old address kept for it; the link picker says which (#3139).
 */
export function siteFeedGap(state: ProjectState): 'public-url' | 'entries' | null {
  if (!publicUrl(state.site)) return 'public-url';
  return hasFeedEntries(state) ? null : 'entries';
}
