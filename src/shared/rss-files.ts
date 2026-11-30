/**
 * Where the website's RSS feeds are (see generator/rss.ts): the site's at `/rss.xml`, and each collection's own at
 * `/rss/<collection ID>.xml`. Kept apart from the generator so the main process can tell a feed's file by its path alone.
 */

/** The site's feed's file name, at the root of the website. */
export const RSS_FILE = 'rss.xml';
/** Where the generator writes it in the project. */
export const RSS_PATH = `static/${RSS_FILE}`;
/** The folder of each collection's own feed, at the root of the website. */
export const COLLECTION_FEEDS_DIR = 'rss';

/** A collection's own feed's address on the website, without its leading slash ("rss/posts.xml"). */
export const collectionFeedFile = (collectionId: string) => `${COLLECTION_FEEDS_DIR}/${collectionId}.xml`;
/** Where the generator writes a collection's own feed in the project. */
export const collectionFeedPath = (collectionId: string) => `static/${collectionFeedFile(collectionId)}`;
/** Whether a project file is one of the feeds the generator writes: the site's, or a collection's own. */
export const isRssPath = (path: string): boolean => path === RSS_PATH || /^static\/rss\/[^/]+\.xml$/.test(path);
