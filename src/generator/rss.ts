/**
 * The website's RSS 2.0 feed (`/rss.xml`): every published entry of the collections in it, newest first, each with its title, its
 * address, when it was published, who wrote it and its summary (see ./entry-summary). Feed readers need full addresses, so the site has a
 * feed only once it has a public URL; without one the export says the feed was left out. Every page of the website
 * names the feed in its `<head>` (the shared layout), so a reader finds it from any address on the site.
 *
 * Which collections it lists is each collection's own choice, by default its kind's: a blog's posts are in it, and a
 * structured collection's records (staff bios, listings) are not. Which entries it lists follows the website, not
 * search: drafts and entries without a page of their own are left out, while an entry hidden from search engines or
 * from the site's own search is still a published post its
 * subscribers read. An item's link is the entry's own address on this site, and its ID names the project and the
 * entry, so renaming a post, moving the site to another domain or reordering the feed never delivers it twice.
 *
 * An entry that plays a recording (its collection's first audio field holding one, #2207) carries it as the item's
 * enclosure, so podcast apps can subscribe to the feed and play each episode: a library recording at its address on
 * the website with its size and type, or an https:// address with the type its file name says.
 *
 * Each item names its entry's groupings (categories, tags and the collection's own) as `<category>` elements and its
 * featured image as Media RSS content, and a collection that asks for the full article (`rssContent: 'full'`) gives
 * each item its text as HTML too (`<content:encoded>`, see ./article-html), with full addresses for its links and
 * pictures, while its page shows that text.
 *
 * Besides the site's feed, each collection in it has a feed of its own at `/rss/<collection ID>.xml`, so a reader
 * can follow a site's changelog without its essays; its pages (entries and archives) name it in their `<head>`. Its
 * address follows the collection's ID, not its address, so renaming its route never breaks a subscription.
 *
 * The feed is plain XML with a fixed order, and its build date is its posts' newest day rather than the clock's: the
 * same project always gives the same bytes.
 */
import { SCREEN_SIZES, responsiveScopesAt, type ScreenSize } from '@shared/responsive-scopes';
import { customDisplay } from '@shared/styles';
import { entryCreditNames } from '@shared/authors';
import type { Collection, EntryDoc, NodeTree, ProjectState, ResponsiveStyles } from '@shared/types';
import { instantMs, isCalendarDate } from '@shared/dates';
import { compareSameDayEntries, entryTitleKey, siteEntries } from '@shared/collections';
import { collectionLanguage, isLanguageCode, siteLanguage } from '@shared/languages';
import { siteDescriptionIn, siteNameIn } from '@shared/site-text';
import { publicUrl } from '@shared/public-url';
import { routeUrl } from '@shared/routes';
import { audioAssetPath, audioUrlProblem, isAudioValue } from '@shared/audio';
import { audioFormat, isAudioMime } from '@shared/audio-files';
import { collectionIndexRoutes } from '@shared/archives';
import { entryTermLabels, featuredPicture } from '@shared/entry-fields';
import { derived, isTracked } from './cache';
import { entrySummary } from './entry-summary';
import { articleHtml } from './article-html';
import { entryArticle } from './checks';
import { showsBody } from './entry-template';
import { perRun } from './structured-data';
import { publishedState } from '@engine/published-state';
import { RSS_FILE, collectionFeedFile, feedsCollection, hasFeedEntries, siteFeedGap } from '@shared/rss-files';

export { COLLECTION_FEEDS_DIR, RSS_FILE, RSS_HREF, RSS_PATH, collectionFeedFile, collectionFeedPath, isRssPath } from '@shared/rss-files';

/** One post as the feed lists it. */
export interface FeedItem {
  title: string;
  /** Its full address on the website. */
  link: string;
  /** Its ID, which never changes while the entry exists. */
  guid: string;
  /** Its publication day (YYYY-MM-DD), when that is a valid one: what orders the feed. */
  published?: string;
  /**
   * When subscribers get it (ms): midnight UTC of its publication day, or its scheduled release when that comes first, so
   * a post released just after midnight east of UTC is never dated after its release (#6523).
   */
  publishedMs?: number;
  /** Who it is credited to, in its byline's order: each credit's name on one line, none blank (#4338). */
  authors: string[];
  description?: string;
  /** The recording the entry plays, for podcast apps: its full address, size in bytes (0 when not known) and type. */
  enclosure?: FeedEnclosure;
  /** The labels of its terms in each of its collection's groupings, in order, each once. */
  categories: string[];
  /** Its featured image: its full address, type and size when known. */
  image?: FeedImage;
  /** Its text as HTML with full addresses, when its collection's feed carries the full article. */
  content?: string;
  /** The collection it is from. */
  collectionId: string;
}

export interface FeedImage {
  url: string;
  type: string;
  width?: number;
  height?: number;
}

export interface FeedEnclosure {
  url: string;
  length: number;
  type: string;
}

/** The feed as a whole: its channel's details and its items, newest first. */
export interface Feed {
  /** The feed's own address. */
  url: string;
  title: string;
  /** The website's home address. */
  link: string;
  description: string;
  language?: string;
  /** The newest moment (ms) a listed post was published or updated, as its items date them; absent when none has a valid day. */
  built?: number;
  items: FeedItem[];
}

/** Text on one line, or nothing for a value that is not text (a hand-edited document). */
const oneLine = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/**
 * Text as an XML 1.0 document may hold it: each character XML forbids (control characters other than tab and line
 * breaks, a lone half of a surrogate pair, U+FFFE and U+FFFF) becomes U+FFFD, and the five characters with a meaning
 * in XML are written as references, so text never closes or opens anything ("]]>" included).
 */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Text as HTML shows it as written: readers show an item's description as HTML, so a "<" in a summary is a "<". */
const htmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A publication day as RSS dates are written (RFC 822): midnight UTC that day. */
export function rssDate(day: string): string {
  return new Date(dayMs(day)).toUTCString();
}

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

/**
 * When the feed dates a day of an entry: midnight UTC that day, but never after the entry's scheduled release when that
 * day is its publication day. Midnight UTC of a day comes after a release made early that day east of UTC (00:02 in
 * Cape Town is 22:02 UTC the day before), and a reader holding back items dated after the build would hold back a
 * post the website already shows (#6523). Its page keeps its day.
 */
function entryDayMs(entry: EntryDoc, day: string): number {
  const at = dayMs(day);
  const release = day === entry.publishedAt ? instantMs(entry.publishAt) : undefined;
  return release !== undefined && release < at ? release : at;
}

/**
 * The feed the website has, or null without a public URL or without a published entry. In a cached run it is worked
 * out once per state, so a file that reads it depends only on what the feed says.
 */
export function siteFeed(state: ProjectState): Feed | null {
  return derived(state, 'rss-feed', (s) => buildFeed(s));
}

/** One collection's own feed: its entries the site's feed lists, or null when it lists none (see siteFeed). */
export function collectionFeed(state: ProjectState, collectionId: string): Feed | null {
  return derived(state, `rss-feed:${collectionId}`, (s) => buildFeed(s, collectionId));
}

const feedTitle = (state: ProjectState, base: string) => oneLine(state.site.name) || new URL(base).host;

/** The language a collection's own feed is in: the collection's. */
const feedLanguage = (state: ProjectState, collectionId: string) => collectionLanguage(state, state.collections[collectionId]?.settings);

/** What a collection's own feed is called: the site's name in the collection's language (shared/site-text.ts) and the collection's name. */
function collectionFeedTitle(state: ProjectState, base: string, collectionId: string): string {
  const site = oneLine(siteNameIn(state.site, feedLanguage(state, collectionId))) || feedTitle(state, base);
  const name = oneLine(state.collections[collectionId]?.settings.name) || collectionId;
  return `${site} – ${name}`;
}

/** The site's feed, or with `only` one collection's own: the same items, under a channel of its own. */
function buildFeed(state: ProjectState, only?: string): Feed | null {
  const base = publicUrl(state.site);
  if (!base) return null;
  const project = oneLine(state.manifest?.projectId);
  // Drafts leave before addresses are shared out, so a post whose address a draft held first is the one listed.
  const live = publishedState(state);
  const moments: number[] = [];
  const listed = feedEntries(live).filter(({ collection }) => only === undefined || collection.settings.id === only);
  // Each item's entry title, which orders posts of the same day.
  const titles = new Map<FeedItem, string>();
  const items = listed.map(({ collection, entry, route }) => {
    const item: FeedItem = {
      title: oneLine(entry.title) || entry.slug,
      link: base + routeUrl(route),
      guid: project ? `${project}:${entry.id}` : entry.id,
      categories: entryCategories(collection, entry),
      authors: entryCreditNames(live, entry).flatMap(({ name }) => oneLine(name) || []),
      collectionId: collection.settings.id
    };
    titles.set(item, entryTitleKey(entry));
    if (isCalendarDate(entry.publishedAt)) {
      item.published = entry.publishedAt;
      item.publishedMs = entryDayMs(entry, entry.publishedAt);
    }
    // A revision on the publication day is dated as the publication is.
    for (const day of [entry.publishedAt, entry.updatedAt]) if (isCalendarDate(day)) moments.push(entryDayMs(entry, day));
    const description = entrySummary(live, collection, entry);
    if (description) item.description = description;
    const enclosure = entryEnclosure(live, collection, entry, base);
    if (enclosure) item.enclosure = enclosure;
    const image = entryImage(live, entry, base);
    if (image) item.image = image;
    // Only the text the entry's page shows: a layout that leaves it off the website keeps it out of the feed too.
    if (collection.settings.rssContent === 'full' && showsTextToVisitors(live, collection, entry)) {
      const content = articleHtml(live, entry.body, base, item.link);
      if (content) item.content = content;
    }
    return item;
  });
  if (!items.length) return null;
  // Newest first across every collection; posts of the same day by title, as the editor lists them, and any without a
  // valid day last.
  items.sort((a, b) => {
    if (a.published !== b.published) return !a.published ? 1 : !b.published ? -1 : a.published < b.published ? 1 : -1;
    return compareSameDayEntries(titles.get(a)!, a.guid, titles.get(b)!, b.guid);
  });
  // A collection's own feed is in its language; the site's, in the site's.
  const language = only === undefined ? siteLanguage(state.site) : collectionLanguage(live, live.collections[only]?.settings);
  const built = moments.reduce<number | undefined>((newest, ms) => (newest === undefined || ms > newest ? ms : newest), undefined);
  const channel = only === undefined ? siteChannel(state, base) : collectionChannel(live, base, only);
  return {
    ...channel,
    ...(isLanguageCode(language) ? { language } : {}),
    ...(built !== undefined ? { built } : {}),
    items
  };
}

function siteChannel(state: ProjectState, base: string): Pick<Feed, 'url' | 'title' | 'link' | 'description'> {
  const title = feedTitle(state, base);
  return { url: `${base}/${RSS_FILE}`, title, link: `${base}/`, description: oneLine(state.site.description) || title };
}

/**
 * A collection's own feed's channel: its address, its title, the collection's index (or the site's home, for a
 * collection without one) and the index's description, else the site's in the collection's language.
 */
function collectionChannel(live: ProjectState, base: string, collectionId: string): Pick<Feed, 'url' | 'title' | 'link' | 'description'> {
  const title = collectionFeedTitle(live, base, collectionId);
  const indexes = collectionIndexRoutes(live);
  const link = Object.hasOwn(indexes, collectionId) ? base + routeUrl(indexes[collectionId]) : `${base}/`;
  const description =
    oneLine(live.collections[collectionId]?.settings.description) ||
    oneLine(siteDescriptionIn(live.site, feedLanguage(live, collectionId))) ||
    title;
  return { url: `${base}/${collectionFeedFile(collectionId)}`, title, link, description };
}

/**
 * What every page's link to the feed says (its address and title), or null when the website has no feed. In a cached
 * run the layout depends on this alone, so a post's new summary makes the feed again but not the layout.
 */
export function feedLink(state: ProjectState): { url: string; title: string } | null {
  return derived(state, 'rss-link', (s) => {
    const base = publicUrl(s.site);
    // Without building the feed: no post's summary is worked out for its address and title.
    return base && hasFeedEntries(s) ? { url: `${base}/${RSS_FILE}`, title: feedTitle(s, base) } : null;
  });
}

/**
 * What the pages of a collection with a feed of its own say of it (its address and title), or null when it has none.
 * Worked out without building the feed, as feedLink is.
 */
export function collectionFeedLink(state: ProjectState, collectionId: string): { url: string; title: string } | null {
  return derived(state, `rss-link:${collectionId}`, (s) => {
    const base = publicUrl(s.site);
    return base && feedCollectionIds(s).includes(collectionId)
      ? { url: `${base}/${collectionFeedFile(collectionId)}`, title: collectionFeedTitle(s, base, collectionId) }
      : null;
  });
}

/** The collections with a feed of their own, in the order the site lists collections: each one the site's feed lists an entry of. */
export function feedCollectionIds(state: ProjectState): string[] {
  // Every entry's and archive's page asks: once per state in a cached run, and once per run otherwise.
  const ids = (s: ProjectState) => [...new Set(feedEntries(publishedState(s)).map(({ collection }) => collection.settings.id))];
  return isTracked(state) ? derived(state, 'rss-collections', ids) : perRun(state, 'rss-collections', ids);
}

const SIZES = SCREEN_SIZES;
type Size = ScreenSize;

/**
 * Whether a layer's own styles certainly hide it at one size: that size's rule hides it, or the every-size rule does
 * ("Hide at every size") and neither that size's rule nor custom CSS says anything else about its display. Any other
 * mix is read as shown, as site search reads it (see search.ts hiddenEverywhere).
 */
function hiddenAt(styles: ResponsiveStyles | undefined, size: Size): boolean {
  if (!styles) return false;
  // The sizes whose rules reach this one, the wider last (Desktop's reach a Wide screen): the last to say anything of
  // the display decides it.
  // Custom CSS that names no display (a colour) leaves a narrower size's hide reaching it in force.
  const says = (own: ResponsiveStyles['base']) =>
    !!own && (own.hidden !== undefined || own.layout !== undefined || customDisplay(own.customCss) !== undefined);
  const own = responsiveScopesAt(size).reduce<boolean | undefined>(
    (h, s) => (s === 'base' ? h : styles[s]?.hidden === true ? true : says(styles[s]) ? false : h),
    undefined
  );
  if (own !== undefined) return own;
  const baseCss = styles.base?.customCss;
  return styles.base?.hidden === true && !(typeof baseCss === 'string' && /display/i.test(baseCss));
}

/**
 * Whether an entry's page shows its text to visitors: its layout places the text (showsBody) on a path from the page's
 * top that some screen size shows whole, so text whose layers hide it at every size between them (its section on
 * tablets and desktops, itself on phones) is never published whole in a feed.
 */
function showsTextToVisitors(live: ProjectState, collection: Collection, entry: EntryDoc): boolean {
  const article = entryArticle(live, collection, entry);
  const nodes = article.nodes as Record<
    string,
    {
      kind?: string;
      children?: unknown;
      slots?: Record<string, unknown>;
      styles?: ResponsiveStyles;
      overrides?: { root?: ResponsiveStyles };
    }
  >;
  const inside = (n: (typeof nodes)[string]): string[] =>
    [
      ...(Array.isArray(n.children) ? n.children : []),
      ...Object.values(n.slots && typeof n.slots === 'object' ? n.slots : {}).flatMap((ids) => (Array.isArray(ids) ? ids : []))
    ].filter((id): id is string => typeof id === 'string');
  // The sizes each layer is shown at: those its way down from the top shows it at, less those it hides itself at.
  const shownAt = new Map<string, Set<Size>>();
  const visit = (id: string, from: ReadonlySet<Size>) => {
    const n = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    // A repeat writes no element of its own (a bare {#each}), so styles stored on one hide nothing.
    const styles = n?.kind === 'instance' ? n.overrides?.root : n?.kind === 'repeat' ? undefined : n?.styles;
    const here = new Set([...from].filter((size) => !hiddenAt(styles, size)));
    const had = shownAt.get(id) ?? new Set<Size>();
    const more = [...here].filter((size) => !had.has(size));
    if (!more.length) return;
    for (const size of more) had.add(size);
    shownAt.set(id, had);
    if (n) for (const c of inside(n)) visit(c, had);
  };
  for (const id of Array.isArray(article.rootIds) ? article.rootIds : []) visit(id, new Set(SIZES));
  const keep = (ids: unknown) => (Array.isArray(ids) ? ids.filter((id) => shownAt.has(id)) : ids);
  const pruned: Record<string, unknown> = {};
  for (const [id, n] of Object.entries(nodes)) {
    if (!shownAt.has(id)) continue;
    pruned[id] = {
      ...n,
      ...(Array.isArray(n.children) ? { children: keep(n.children) } : {}),
      ...(n.slots && typeof n.slots === 'object'
        ? { slots: Object.fromEntries(Object.entries(n.slots).map(([k, v]) => [k, keep(v)])) }
        : {})
    };
  }
  return showsBody(collection, { rootIds: keep(article.rootIds) as string[], nodes: pruned } as NodeTree);
}

/** The feed's file, or null when the website has no feed. */
export function generateRssFeed(state: ProjectState): string | null {
  return feedXml(siteFeed(state));
}

/** A collection's own feed's file, or null when it has none. */
export function generateCollectionRssFeed(state: ProjectState, collectionId: string): string | null {
  return feedXml(collectionFeed(state, collectionId));
}

function feedXml(feed: Feed | null): string | null {
  if (!feed) return null;
  const el = (name: string, value: string, indent = '\t\t') => `${indent}<${name}>${xmlText(value)}</${name}>`;
  const channel = [
    el('title', feed.title),
    el('link', feed.link),
    el('description', feed.description),
    ...(feed.language ? [el('language', feed.language)] : []),
    ...(feed.built !== undefined ? [el('lastBuildDate', new Date(feed.built).toUTCString())] : []),
    `\t\t<atom:link href="${xmlText(feed.url)}" rel="self" type="application/rss+xml"/>`
  ];
  const items = feed.items.map((item) => {
    const lines = [
      el('title', item.title, '\t\t\t'),
      el('link', item.link, '\t\t\t'),
      `\t\t\t<guid isPermaLink="false">${xmlText(item.guid)}</guid>`,
      ...(item.publishedMs !== undefined ? [el('pubDate', new Date(item.publishedMs).toUTCString(), '\t\t\t')] : []),
      // RSS's own author element must be an email address; each credit is written as Dublin Core's creator, in order.
      ...item.authors.map((name) => el('dc:creator', name, '\t\t\t')),
      ...item.categories.map((label) => el('category', label, '\t\t\t')),
      ...(item.description ? [el('description', htmlText(item.description), '\t\t\t')] : []),
      // The article's HTML as text, every character escaped, so nothing it holds ("]]>" included) ends the element.
      ...(item.content ? [el('content:encoded', item.content, '\t\t\t')] : []),
      ...(item.enclosure
        ? [
            `\t\t\t<enclosure url="${xmlText(item.enclosure.url)}" length="${item.enclosure.length}" type="${xmlText(item.enclosure.type)}"/>`
          ]
        : []),
      ...(item.image ? [mediaContent(item.image)] : [])
    ];
    return `\t\t<item>\n${lines.join('\n')}\n\t\t</item>`;
  });
  // The namespaces the items use, and only those, so a feed without them reads as it always has.
  const namespaces = [
    ' xmlns:atom="http://www.w3.org/2005/Atom"',
    ...(feed.items.some((i) => i.content) ? [' xmlns:content="http://purl.org/rss/1.0/modules/content/"'] : []),
    ' xmlns:dc="http://purl.org/dc/elements/1.1/"',
    ...(feed.items.some((i) => i.image) ? [' xmlns:media="http://search.yahoo.com/mrss/"'] : [])
  ].join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"${namespaces}>\n\t<channel>\n${[...channel, ...items].join('\n')}\n\t</channel>\n</rss>\n`;
}

/** A featured image as Media RSS content: an image, at its full address, with its type and size when known. */
function mediaContent(image: FeedImage): string {
  const size = (image.width ? ` width="${image.width}"` : '') + (image.height ? ` height="${image.height}"` : '');
  return `\t\t\t<media:content url="${xmlText(image.url)}" medium="image" type="${xmlText(image.type)}"${size}/>`;
}

/** The labels of an entry's terms in each of its collection's groupings, in their order, each label once. */
function entryCategories(collection: Collection, entry: EntryDoc): string[] {
  const taxonomies =
    collection.settings.taxonomies && typeof collection.settings.taxonomies === 'object' ? Object.keys(collection.settings.taxonomies) : [];
  return [...new Set(taxonomies.flatMap((t) => entryTermLabels(collection, entry, t).map(oneLine)).filter(Boolean))];
}

/** An entry's featured image, while the library has it as a picture: its original file at its full address. */
function entryImage(live: ProjectState, entry: EntryDoc, base: string): FeedImage | null {
  const { assetId } = featuredPicture(live, entry);
  const a = assetId && Object.hasOwn(live.assets.assets, assetId) ? live.assets.assets[assetId] : undefined;
  if (a?.kind !== 'image' || typeof a.file !== 'string' || !a.file.startsWith('static/') || typeof a.mime !== 'string') return null;
  const dim = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined);
  const width = dim(a.width);
  const height = dim(a.height);
  return { url: base + encodeURI(a.file.slice('static'.length)), type: a.mime, ...(width ? { width } : {}), ...(height ? { height } : {}) };
}

/**
 * The recording an entry's item carries as its enclosure, or null: the first of its collection's audio fields, in their
 * order, that plays one. A library recording is its file on the website, with its size and type as the library has
 * them; an https:// address is as given, with the type its file name says (one it doesn't say plays on the page but
 * isn't an episode a podcast app can tell is audio) and a size of 0, which RSS readers take as not known.
 */
function entryEnclosure(live: ProjectState, collection: Collection, entry: EntryDoc, base: string): FeedEnclosure | null {
  const values = entry.values && typeof entry.values === 'object' ? entry.values : {};
  for (const [name, f] of Object.entries(collection.settings.fields ?? {})) {
    if (f?.type !== 'audio' || !Object.hasOwn(values, name)) continue;
    const v = values[name];
    if (!isAudioValue(v)) continue;
    if ('assetId' in v) {
      const a = Object.hasOwn(live.assets.assets, v.assetId) ? live.assets.assets[v.assetId] : undefined;
      const path = audioAssetPath(a);
      if (!a || !path) continue;
      const type = isAudioMime(a.mime) ? a.mime : audioFormat(a.file)!.mime;
      const length = typeof a.bytes === 'number' && Number.isSafeInteger(a.bytes) && a.bytes > 0 ? a.bytes : 0;
      return { url: base + encodeURI(path), length, type };
    }
    const url = v.url.trim();
    if (!url || audioUrlProblem(url)) continue;
    const format = audioFormat(decodedPath(url));
    if (format) return { url, length: 0, type: format.mime };
  }
  return null;
}

/** An address's path with its escapes undone ("episode%2Emp3" is episode.mp3), or as written when they are not valid. */
function decodedPath(url: string): string {
  const path = new URL(url).pathname;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * The entries the feed lists, of a state without drafts: each published entry with a page of its own whose collection
 * is in the feed (a blog by default, records only when their collection says so). Addresses are shared out across every
 * collection first, so an entry left out of the feed still keeps the address it holds from one listed.
 */
function feedEntries(live: ProjectState) {
  return siteEntries(live).filter(({ collection }) => feedsCollection(collection.settings));
}

// Whether the website has its feed is the shared code's, since an old address can lead to it (shared/redirects.ts).
export { hasFeedEntries, siteFeedGap };

/** Whether the website has its feed, worked out once per state in a run, however many links go to it. */
export function hasSiteFeed(state: ProjectState): boolean {
  const has = (s: ProjectState) => siteFeedGap(s) === null;
  return isTracked(state) ? derived(state, 'rss-has-feed', has) : perRun(state, 'rss-has-feed', has);
}
