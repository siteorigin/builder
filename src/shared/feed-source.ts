/**
 * A blog or news feed (RSS or Atom) as a source (#4557): the settings it takes, and the feeds a website's page names,
 * which a Test shows so the author can choose one. Read in the sync worker by src/main/sources/feed.ts.
 */

/** Where an entry's address is made from: its post's link, its GUID (Atom's ID), or its title. */
export type FeedSlugFrom = 'link' | 'guid' | 'title';
export const FEED_SLUG_FROM: readonly FeedSlugFrom[] = ['link', 'guid', 'title'];

/** How many of a feed's newest items a sync keeps, at least, at most, and when the settings don't say. */
export const FEED_ITEMS = Object.freeze({ min: 10, max: 200, default: 50 });

/** The most feeds a page's list is read for. */
export const MAX_FEED_LINKS = 20;

/** The kind of feed a page names, by the type its `<link rel="alternate">` gives. */
export type FeedFormat = 'rss' | 'atom' | 'rdf';

/** A feed a website's page names in its head (`<link rel="alternate" type="application/rss+xml">`). */
export interface FeedLink {
  /** Its whole address, resolved against the page. */
  url: string;
  format: FeedFormat;
  /** What the page calls it, when it does. */
  title?: string;
}

/**
 * What a Test of a website's address found (#4557): the address its page was read at, and the feeds it names, for
 * the author to choose one, which is then saved in the website's place.
 */
export interface FeedChoice {
  page: string;
  feeds: FeedLink[];
}

const FORMATS: ReadonlySet<string> = new Set(['rss', 'atom', 'rdf']);
const isWebUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > 2048) return false;
  try {
    const u = new URL(v);
    // As a source's settings may keep it (sourceUrlProblem): no sign-in, and no # part.
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.hash && !v.includes('${');
  } catch {
    return false;
  }
};

/** Whether `v` is a FeedChoice as the worker sends it: checked at the edge, since it crosses a process. */
export function isFeedChoice(v: unknown): v is FeedChoice {
  if (!v || typeof v !== 'object') return false;
  const c = v as Partial<FeedChoice>;
  return (
    isWebUrl(c.page) &&
    Array.isArray(c.feeds) &&
    c.feeds.length > 0 &&
    c.feeds.length <= MAX_FEED_LINKS &&
    c.feeds.every(
      (f) =>
        !!f &&
        typeof f === 'object' &&
        isWebUrl(f.url) &&
        FORMATS.has(f.format) &&
        (f.title === undefined || (typeof f.title === 'string' && f.title.length <= 200))
    )
  );
}

/** A FeedChoice copied to plain data, keeping nothing else it carried. */
export const copyFeedChoice = (c: FeedChoice): FeedChoice => ({
  page: c.page,
  feeds: c.feeds.map((f) => ({ url: f.url, format: f.format, ...(f.title !== undefined ? { title: f.title } : {}) }))
});

/** Why a feed's settings can't be read, or null: its count of items and where its addresses come from. */
export function feedSettingsProblem(config: { maxItems?: unknown; slugFrom?: unknown }): string | null {
  const n = config.maxItems;
  if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < FEED_ITEMS.min || n > FEED_ITEMS.max))
    return `it keeps a number of items that isn’t a whole number from ${FEED_ITEMS.min} to ${FEED_ITEMS.max}.`;
  const s = config.slugFrom;
  if (s !== undefined && !(FEED_SLUG_FROM as readonly unknown[]).includes(s))
    return 'it makes entry addresses from something other than the link, the GUID or the title.';
  return null;
}
