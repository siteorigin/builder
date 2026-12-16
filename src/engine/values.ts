import type {
  AudioValue,
  ChoiceOption,
  Collection,
  ComponentDefinition,
  ImageValue,
  LinkCount,
  LinkRel,
  LinkValue,
  ListItem,
  ProjectState,
  PropSchema,
  RichBlock,
  RichListType,
  RichSpan,
  RichText,
  ScalarPropSchema,
  VideoValue
} from '@shared/types';
import { isLinkedFileKind } from '@shared/document-files';
import { MAX_FILE_URL } from '@shared/video';
import { canonicalRels } from '@shared/link-rel';
import { eventText, linkEventProblem, readCount, withCount } from '@shared/link-count';
import { MAX_AUDIO_URL, audioUrlProblem } from '@shared/audio';
import {
  asPlainLine,
  articleLines,
  articleOnly,
  cleanBlocks,
  cleanSpans,
  MAX_TABLE_CELLS,
  MAX_TABLE_COLUMNS,
  isTableBlock,
  startsAfresh,
  tableFits,
  type ArticleLinesState,
  COLLECTION_LINK_PREFIX,
  DOCUMENT_LINK_PREFIX,
  documentTarget,
  linkFragment,
  MAX_LINK_FRAGMENT,
  ENTRY_LINK_PREFIX,
  STOREFRONT_LINK_PREFIX,
  linkQuery,
  entryTarget,
  MAX_LINK_QUERY,
  isImageBlock,
  AUTHOR_LINK_FOLDER,
  HEADING_ID_RE,
  isListBlock,
  isRichBlock,
  isTelephone,
  linkFromTarget,
  mergeLists,
  parseRichText,
  spanRuns,
  type RichRoutes
} from '@shared/richtext';
import { sameValue } from '@shared/same';
import { collectionRoutes, findEntry, isArchiveGrouping, isTermId } from '@shared/collections';
import { projectAuthors } from '@shared/authors';
import { archivePages, collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { readablePath } from '@shared/routes';
import { formerPage } from '@shared/former-pages';
import { RSS_HREF } from '@shared/rss-files';
import { isShopifyConnection } from '@shared/shopify/connection';
import { storefrontPath, storefrontTarget } from '@shared/storefront/routes';
import { PAYMENT_PRICE_MAX, paymentLinkProblem, priceText } from '@shared/payment-links';
import { newId } from '@shared/ids';
import { isCalendarDate } from '@shared/dates';
import { fail, topLevelCount } from './tree';
import { ICON_NAMES } from '@shared/icon-names';
import { unknownIconMessage } from '@shared/icon-suggest';
import { ASSET_ICON_PREFIX, assetIconProblem, parseAssetIcon } from '@shared/asset-icons';
import { normalizeTable, TABLE_LIMITS, type CellReader } from './table';
import { declaredTokens } from './tokens';
import { CAPTION_MAX, ENTRY_TEXT_LIMITS, TEXT_LIMITS, tooLongMessage } from '@shared/text-limits';
import { shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import { REQUIRED_REFUSAL, isEmptyPropValue, requiredMessage, shownValue } from '@shared/required';
import { siteKeyTooLong } from '@shared/form-contract';
import { GRID_COLUMNS, isGroupValue } from '@shared/site-grid';

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);

/** Where a link is stored decides what it may go to. */
export interface LinkScope {
  /** The collections' index addresses (collectionIndexRoutes), worked out once for a whole text rather than per link. */
  indexRoutes?: () => Record<string, string>;
  /**
   * Whether rich text is an article (an entry's own text): section headings, pictures between paragraphs, and an
   * article's length. An entry's rich text field is not.
   */
  article?: boolean;
  /** The link as it is stored, while an edit changes it: a count sent back as it was is read for what it can say. */
  was?: unknown;
  /** The text as it is stored, while an edit changes it: a link of its own to a destination since gone stays as it is. */
  held?: RichText;
}

/**
 * Whether a link goes to a page, entry or collection the project no longer has. A page a redesign left behind (#5933)
 * is not one: a link to it is kept wherever it goes, cut and pasted words included.
 */
function destinationGone(l: LinkValue, state: ProjectState): boolean {
  if (l.type === 'page') return !Object.hasOwn(state.pages, l.target) && !formerPage(state, l.target);
  if (l.type === 'entry') return !findEntry(state, l.target);
  return l.type === 'collection' && !Object.hasOwn(state.collections ?? {}, l.target);
}

/**
 * The link of `held` that `link` sends back, when its destination is gone. An edit of the words around it keeps it for
 * the author to replace or remove (#5934); a link the text did not already have is checked as any other.
 */
function heldGoneLink(link: unknown, state: ProjectState, held: RichText = []): LinkValue | undefined {
  if (!link || typeof link !== 'object' || !destinationGone(link as LinkValue, state)) return undefined;
  for (const block of held) for (const span of spanRuns(block).flat()) if (span.link && sameValue(span.link, link)) return { ...span.link };
  return undefined;
}

/**
 * `text` without the links to destinations since gone that `held`, the stored text, does not have: a link whose page or
 * entry was removed before it was ever saved leaves its words, rather than the whole text being refused.
 */
export function withoutUnheldLinks(text: RichText, state: ProjectState, held: RichText = []): RichText {
  const out = structuredClone(text);
  let dropped = false;
  for (const block of out)
    for (const span of spanRuns(block).flat()) {
      if (!span.link || !destinationGone(span.link, state) || heldGoneLink(span.link, state, held)) continue;
      delete span.link;
      dropped = true;
    }
  return dropped ? cleanBlocks(out) : text;
}

/**
 * The collection index, or a category's or tag's archive (#3140), at `path` (as written, or escaped as a browser copies
 * it), while the website has it: the first page of either, found in one reading of the archive pages.
 */
function archiveAt(state: ProjectState, path: string): LinkValue | undefined {
  if (!path.startsWith('/') || path.startsWith('//')) return undefined;
  const wanted = `/${readablePath(path).replace(/^\/+|\/+$/g, '')}/`.toLowerCase();
  const found = archivePages(state).find((p) => p.page === 1 && p.route.toLowerCase() === wanted);
  if (!found) return undefined;
  // An author's archive (#4339) is a link to the collection naming them.
  if (found.authorId) return { type: 'collection', target: found.collectionId, authorId: found.authorId };
  return found.term
    ? { type: 'collection', target: found.collectionId, term: { taxonomy: found.term.taxonomy, id: found.term.id } }
    : { type: 'collection', target: found.collectionId };
}

/** A page link's section, written after its route or ID: empty or not an ID, there is no section to go to. */
function anchorOf(anchor: string, label: string): string {
  if (!/^[A-Za-z][\w-]*$/.test(anchor)) fail(`${label}: "${anchor.slice(0, 40)}" is not a valid anchor.`);
  return anchor;
}

/**
 * A link's term of `c`'s groupings, as text keeps one: undefined when it names none, or one the collection no longer
 * has (renamed or removed while a copy of the text was elsewhere), whose link then goes to the index as the live links
 * to it went (see settleTermLinks).
 */
function collectionTerm(c: Collection, raw: unknown, label: string): { taxonomy: string; id: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { taxonomy, id } = (raw && typeof raw === 'object' ? raw : {}) as { taxonomy?: unknown; id?: unknown };
  if (typeof taxonomy !== 'string' || typeof id !== 'string')
    fail(`${label}: a link to a term's archive names its grouping and term as { taxonomy, id }.`);
  const t =
    isArchiveGrouping(taxonomy) && c.settings.taxonomies && Object.hasOwn(c.settings.taxonomies, taxonomy)
      ? c.settings.taxonomies[taxonomy]
      : undefined;
  return t?.terms && Object.hasOwn(t.terms, id as string) && isTermId(id) ? { taxonomy: taxonomy as string, id: id as string } : undefined;
}

/**
 * A link's query ("?…") as an entry's or a page's link keeps it (see linkQuery), or "" when it has none. `what` names
 * the kind of link in what a query it can't keep says.
 */
function queryOf(raw: unknown, what: string, label: string): string {
  const q = raw ?? '';
  if (typeof q !== 'string' || (q && !q.startsWith('?')) || q.includes('#'))
    fail(`${label}: ${what} link's query starts with "?" and holds no "#".`);
  const query = linkQuery(q as string);
  if (query.length > MAX_LINK_QUERY) fail(`${label}: ${what} link's query is at most ${MAX_LINK_QUERY} characters.`);
  return query;
}
/**
 * Whether a link is counted, and under what name: `count` as a value, or as the text form says it (`"count"`,
 * `"count=Name"`). What an edit writes is checked, so a name that cannot be used is refused, saying why, never cut
 * short or swapped for the link's words. A link an edit leaves as it was is not written again (normalizeScalar keeps an
 * unchanged one), a count sent back as it was while the edit changes the rest of its link (LinkScope.was) and the links
 * of rich text, which every edit of its words sends back, are read as a rel is, for what they can say (readCount).
 * Whether the link can be counted at all is its kind's to say (withCount).
 */
function linkCountOf(raw: unknown, label: string): LinkCount | undefined {
  if (raw === undefined || raw === null || raw === false) return undefined;
  if (raw === true) return {};
  const shape = `${label}: count is { event?: "name" } (the event's name, or left out for the link's own words), or left out when clicks are not counted.`;
  if (typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some((k) => k !== 'event')) fail(shape);
  const given: unknown = (raw as LinkCount).event;
  if (given !== undefined && given !== null && typeof given !== 'string') fail(shape);
  const event = eventText(given);
  const problem = event ? linkEventProblem(event) : null;
  if (problem) fail(`${label}: ${problem}`);
  return event ? { event } : {};
}

export function normalizeLink(v: unknown, state: ProjectState, label: string, scope: LinkScope = {}): LinkValue {
  if (v === null || v === undefined || v === '') return { type: 'none', target: '' };
  if (typeof v === 'string') {
    // Accept shorthand strings from simpler callers.
    if (/^https?:\/\//i.test(v)) return normalizeLink({ type: 'url', target: v }, state, label);
    if (/^mailto:/i.test(v)) return normalizeLink({ type: 'email', target: v.slice(7) }, state, label);
    if (/^tel:/i.test(v)) return normalizeLink({ type: 'tel', target: v.slice(4) }, state, label);
    if (v.startsWith('#')) return normalizeLink({ type: 'anchor', target: v.slice(1) }, state, label);
    // A collection's index, or one of its terms' archive written after it: `collection:posts/categories/soil` (#3140).
    if (v.startsWith(COLLECTION_LINK_PREFIX)) {
      const [target, taxonomy, term, ...rest] = v
        .slice(COLLECTION_LINK_PREFIX.length)
        .split('/')
        .map((x) => x.trim());
      if (taxonomy === undefined) return normalizeLink({ type: 'collection', target }, state, label, scope);
      // An author's archive (#4339): `collection:posts/author/au_…`, as rich text writes it.
      if (taxonomy === AUTHOR_LINK_FOLDER && term && !rest.length)
        return normalizeLink({ type: 'collection', target, authorId: term }, state, label, scope);
      if (!target || !taxonomy || !term || rest.length)
        fail(`${label}: "${v.slice(0, 60)}" is not collection:<ID> or collection:<ID>/<grouping>/<term>.`);
      return normalizeLink({ type: 'collection', target, term: { taxonomy, id: term } }, state, label, scope);
    }
    if (v.startsWith(DOCUMENT_LINK_PREFIX)) {
      const to = documentTarget(v.slice(DOCUMENT_LINK_PREFIX.length));
      if (!to) fail(`${label}: a document link's query and fragment are at most ${MAX_LINK_QUERY} characters each.`);
      return normalizeLink({ type: 'document', ...to! }, state, label);
    }
    // An entry's page by the entry's ID, with an optional ?query and #place in its text.
    if (v.startsWith(ENTRY_LINK_PREFIX))
      return normalizeLink({ type: 'entry', ...entryTarget(v.slice(ENTRY_LINK_PREFIX.length)) }, state, label);
    // A page of the store's storefront (#3219): storefront:shop, storefront:products/<handle>.
    if (v.startsWith(STOREFRONT_LINK_PREFIX))
      return normalizeLink({ type: 'storefront', target: v.slice(STOREFRONT_LINK_PREFIX.length) }, state, label);
    // The site's RSS feed, at its address on this site (#3139).
    if (v.toLowerCase() === RSS_HREF) return { type: 'feed', target: RSS_HREF };
    // A page by its ID or route, with an optional #anchor for a section on it, as rich text links take one, and an
    // optional ?query before it, as a link field writes one (#6136).
    const hash = v.indexOf('#');
    const whole = hash < 0 ? v : v.slice(0, hash);
    const q = whole.indexOf('?');
    const path = q < 0 ? whole : whole.slice(0, q);
    const route = readablePath(path);
    const page = Object.hasOwn(state.pages, path)
      ? path
      : Object.values(state.pages).find((p) => p.route === route || p.route === `/${route.replace(/^\/|\/$/g, '')}/`)?.id;
    if (page && hash < 0 && q < 0) return { type: 'page', target: page };
    if (page)
      return normalizeLink(
        {
          type: 'page',
          target: page,
          ...(hash < 0 ? {} : { anchor: anchorOf(v.slice(hash + 1), label) }),
          ...(q < 0 ? {} : { query: whole.slice(q) })
        },
        state,
        label
      );
    // Or a collection's index, by its address (the list of posts at /blog/), or one of its terms' archive: neither
    // with a query.
    const archive = hash < 0 && q < 0 ? archiveAt(state, path) : undefined;
    if (archive) return archive;
    // Or of the storefront, while the site is connected to a store.
    const store = hash < 0 && q < 0 && isShopifyConnection(state.site.shopify) && v.startsWith('/') ? storefrontTarget(route) : null;
    if (store) return { type: 'storefront', target: store };
    fail(
      `${label}: "${v}" is not a page ID, route (with an optional #anchor), the address of a collection's index, entry:<entry ID>, /rss.xml (the site's RSS feed), storefront:<page> (a connected Shopify store's), https URL, mailto:, tel: or #anchor.`
    );
  }
  if (typeof v !== 'object') fail(`${label}: expected a link object.`);
  const l = v as Partial<LinkValue>;
  const old = scope.was && typeof scope.was === 'object' ? (scope.was as LinkValue).count : undefined;
  // The same as stored, or a plain { event? } whose name only had its spacing made tidy, as the link field sends it.
  const plain = (c: unknown) =>
    !!c &&
    typeof c === 'object' &&
    !Array.isArray(c) &&
    Object.keys(c).every((k) => k === 'event') &&
    ['string', 'undefined'].includes(typeof (c as LinkCount).event);
  const kept =
    l.count !== undefined &&
    old !== undefined &&
    (JSON.stringify(l.count) === JSON.stringify(old) ||
      (plain(l.count) && plain(old) && eventText((l.count as LinkCount).event) === eventText((old as LinkCount).event)));
  const count = kept ? readCount(l.count) : linkCountOf(l.count, label);
  const type = l.type ?? 'none';
  const target = String(l.target ?? '').trim();
  // A page or web link whose target is really an internal address (`pg_x#team`, `/about/#team`, `/#team`, `#team`) is
  // read as the string shorthand is, so the section lands in `anchor` and the link stays on this site.
  const internal =
    type === 'page'
      ? target.includes('#') || (target.startsWith('/') && !Object.hasOwn(state.pages, target))
      : type === 'url'
        ? (target.startsWith('/') && !target.startsWith('//')) || target.startsWith('#')
        : false;
  if (internal) {
    const r = normalizeLink(target, state, label, scope);
    // A page link points at a page: an address that turns out to be anything else is not one.
    if (type === 'page' && r.type !== 'page') fail(`${label}: page "${target.slice(0, 60)}" does not exist.`);
    // The explicit anchor field fills in a section the address did not name, and the query field goes with it.
    if (r.type === 'page' && !r.anchor && l.anchor) r.anchor = anchorOf(String(l.anchor).replace(/^#/, ''), label);
    const query = type === 'page' ? queryOf(l.query, 'a page', label) : '';
    if (query) r.query = query;
    return l.newTab ? { ...r, newTab: true } : r;
  }
  switch (type) {
    case 'none':
      return { type: 'none', target: '' };
    case 'page':
      // A link a redesign left with no page here (#5933) is kept through other edits until the author chooses one.
      if (!Object.hasOwn(state.pages, target) && !formerPage(state, target)) fail(`${label}: page "${target}" does not exist.`);
      break;
    case 'url':
      if (!/^https?:\/\/[^\s<>"]+$/i.test(target)) fail(`${label}: external links must be full http(s) URLs.`);
      break;
    case 'email':
      if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(target)) fail(`${label}: "${target}" is not a valid email address.`);
      break;
    case 'tel':
      if (!isTelephone(target)) fail(`${label}: "${target}" is not a valid telephone number.`);
      break;
    case 'anchor':
      if (!/^[A-Za-z][\w-]*$/.test(target.replace(/^#/, ''))) fail(`${label}: "${target}" is not a valid anchor.`);
      break;
    case 'document':
      if (!isLinkedFileKind(own(state.assets.assets, target)?.kind))
        fail(`${label}: document "${target.slice(0, 60)}" is not in the library.`);
      // The file's address may say more to the browser (#6192): a query, and a fragment a PDF viewer reads ("page=2").
      // Neither is part of which file it is. Only one that opens in the browser, rather than downloading, opens a tab.
      const rawQuery: unknown = l.query ?? '';
      if (typeof rawQuery !== 'string' || (rawQuery && !rawQuery.startsWith('?')) || rawQuery.includes('#'))
        fail(`${label}: a document link's query starts with "?" and holds no "#".`);
      const rawFragment: unknown = l.fragment ?? '';
      if (typeof rawFragment !== 'string') fail(`${label}: a document link's fragment is text, such as "page=2".`);
      const query = linkQuery(rawQuery as string);
      const fragment = linkFragment(rawFragment as string);
      if (query.length > MAX_LINK_QUERY) fail(`${label}: a document link's query is at most ${MAX_LINK_QUERY} characters.`);
      if (fragment.length > MAX_LINK_FRAGMENT) fail(`${label}: a document link's fragment is at most ${MAX_LINK_FRAGMENT} characters.`);
      return withCount(
        {
          type,
          target,
          ...(l.open === true ? { open: true as const } : {}),
          ...(query ? { query } : {}),
          ...(fragment ? { fragment } : {}),
          ...(l.open === true && l.newTab ? { newTab: true } : {})
        },
        count
      );
    case 'collection': {
      const c = own(state.collections ?? {}, target);
      if (!c) fail(`${label}: collection "${target.slice(0, 60)}" does not exist.`);
      // Only an index the website has is somewhere to go: not a collection of records alone, nor one with its index off.
      if (!Object.hasOwn(scope.indexRoutes ? scope.indexRoutes() : collectionIndexRoutes(state), target))
        fail(`${label}: the ${c!.settings.name} collection has no index on the website to link to.`);
      // Or to one of its terms' archive instead, in text or a link field (#2278, #3140), which shows the term's words
      // alone while it has no published entry: the term must be one of the collection's.
      const term = collectionTerm(c!, l.term, label);
      // Or to one of the site's authors' archive in it (#4339), while the author is in the directory: never both.
      const authorId = !term && typeof l.authorId === 'string' && Object.hasOwn(projectAuthors(state), l.authorId) ? l.authorId : undefined;
      // An index is one list from its top: it has no sections to jump to, and opens a tab of its own when asked to.
      return { type, target, ...(term ? { term } : {}), ...(authorId ? { authorId } : {}), ...(l.newTab ? { newTab: true } : {}) };
    }
    case 'feed':
      // The site's RSS feed, which has one address: it goes there while the site has a feed, and shows its words alone
      // while it has none (no Public URL, or no published entry listed in it), as a link to an unpublished entry does.
      if (target.toLowerCase() !== RSS_HREF) fail(`${label}: a feed link goes to "${RSS_HREF}", the site's RSS feed.`);
      // A file to read, from its top: no section or query, and a tab of its own when asked for.
      return { type, target: RSS_HREF, ...(l.newTab ? { newTab: true } : {}) };
    case 'storefront':
      // A page of the connected store's storefront: what it names is the store's to have, and only its form is checked.
      if (!isShopifyConnection(state.site.shopify))
        fail(`${label}: the site is not connected to a Shopify store, so it has no storefront to link to.`);
      if (!storefrontPath(target))
        fail(`${label}: a storefront link goes to shop, search, cart, products/<handle> or collections/<handle>.`);
      return { type, target, ...(l.newTab ? { newTab: true } : {}) };
    case 'payment': {
      // A hosted checkout page (#5508): only an https:// address on a payment provider's own checkout host. A stand-in
      // or a test-mode link is kept, and Project health says so before the site goes out.
      const problem = paymentLinkProblem(target);
      if (problem) fail(`${label}: ${problem}`);
      const raw: unknown = l.price;
      if (raw !== undefined && raw !== null && typeof raw !== 'string') fail(`${label}: a payment link's price is text, such as "USD 50".`);
      const price = priceText(raw);
      if (price.length > PAYMENT_PRICE_MAX) fail(`${label}: a payment link's price is at most ${PAYMENT_PRICE_MAX} characters.`);
      // A checkout page is one page from its top: no section, relationship or query, and a tab of its own when asked.
      return { type, target, ...(price ? { price } : {}), ...(l.newTab ? { newTab: true } : {}) };
    }
    case 'entry': {
      if (!findEntry(state, target)) fail(`${label}: entry "${target.slice(0, 60)}" does not exist.`);
      // A place in its text to go to (#6187): whether its page has it is Project health's to say, as a page's section is.
      const anchor = l.anchor ? anchorOf(String(l.anchor).replace(/^#/, ''), label) : '';
      const query = queryOf(l.query, 'an entry', label);
      return { type, target, ...(anchor ? { anchor } : {}), ...(query ? { query } : {}), ...(l.newTab ? { newTab: true } : {}) };
    }
    default:
      fail(`${label}: unknown link type "${type}".`);
  }
  const out: LinkValue = { type, target: type === 'anchor' ? target.replace(/^#/, '') : target };
  if (l.anchor) {
    out.anchor = String(l.anchor).replace(/^#/, '');
    if (!/^[A-Za-z][\w-]*$/.test(out.anchor)) fail(`${label}: "${out.anchor.slice(0, 40)}" is not a valid anchor.`);
  }
  // A page's query goes with it as an entry's does (#6136): a listing's reference on a viewing request, say.
  const query = type === 'page' ? queryOf(l.query, 'a page', label) : '';
  if (query) out.query = query;
  if (l.newTab) out.newTab = true;
  // A relationship describes another site: kept on a web address only, so a change of link type lets it go. Only the
  // three an author declares are stored, as a list; anything else (a new tab's security tokens, the site's to add, or
  // a hand edit) is read for what it can say and never refuses the edit, which may not even be about this link.
  const rels = type === 'url' ? canonicalRels(l.rel) : [];
  if (rels.length) out.rel = rels;
  // Counted clicks are a web address's or a document's: any other kind of link lets the mark go.
  return withCount(out, count);
}

/** `storedAlt` is the description already saved for this image: one longer than the limit, saved before it had one,
 *  stays while it is not being changed, so toggling Decorative or picking another picture never fails on it. */
export function normalizeImage(v: unknown, state: ProjectState, label: string, storedAlt?: string): ImageValue {
  if (v === null || v === undefined) return { assetId: null, alt: '' };
  // A document or a font in the library is no picture to show.
  const notImage = (id: string) => {
    const a = own(state.assets.assets, id);
    if (!a) fail(`${label}: asset "${id}" does not exist.`);
    if (a!.kind !== 'image') fail(`${label}: "${a!.name}" is not an image.`);
  };
  // Refused whole, like any other text over its limit: a description cut short loses its end without a word.
  const described = (alt: string, from: string) => {
    if (alt.length > TEXT_LIMITS.imageAlt) fail(`${label}: ${from}: ${tooLongMessage(alt.length, TEXT_LIMITS.imageAlt)}`);
    return alt;
  };
  if (typeof v === 'string') {
    notImage(v);
    const a = state.assets.assets[v];
    return { assetId: v, alt: described(a.altSuggestion ?? '', `the suggested alt text of "${a.name}" (shorten it in Assets)`) };
  }
  const i = v as Partial<ImageValue>;
  // An ID is text: anything else would look up a library image without being one (an array reads as its text).
  if (i.assetId !== undefined && i.assetId !== null && typeof i.assetId !== 'string')
    fail(`${label}: an image's assetId must be an asset ID or null.`);
  if (i.assetId) notImage(i.assetId);
  const alt = String(i.alt ?? '');
  // No image is null, however it was sent.
  const out: ImageValue = { assetId: i.assetId || null, alt: alt === storedAlt ? alt : described(alt, 'alt text') };
  if (i.decorative) out.decorative = true;
  return out;
}

/**
 * A video property's value (#1899): a library video, as `{ assetId }` (or `{ assetId: null }`, no video), or an
 * address as `{ url }`, kept as written, on one line, whether or not it is a video the page can play (the inspector and
 * the page checks say when it is not). Never both: the value says which plays. Plain text is a library asset's ID when
 * the library has one by that ID, as a picture's value may be given, and otherwise an address.
 */
/** A library asset's ID as asset.add takes one: no address looks like this. */
const ASSET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/;

export function normalizeVideo(v: unknown, state: ProjectState, label: string): VideoValue {
  const address = (s: string): VideoValue => {
    const url = s.replace(/\s*\n\s*/g, ' ').trim();
    if (url.length > MAX_FILE_URL) fail(`${label}: the address is longer than ${MAX_FILE_URL} characters.`);
    return { url };
  };
  if (v === null || v === undefined) return { url: '' };
  if (typeof v === 'string') {
    const id = v.trim();
    if (own(state.assets.assets, id)) return normalizeVideo({ assetId: id }, state, label);
    // Text shaped like a library ID (no dot, slash or colon, as every address has) is none the library has: a video's
    // ID on its host alone is no address either.
    if (ASSET_ID.test(id))
      fail(
        `${label}: "${id.slice(0, 60)}" is not a video in the library or a whole address. Use the assetId search_assets gives, or the video's whole address.`
      );
    return address(v);
  }
  if (typeof v !== 'object' || Array.isArray(v))
    fail(`${label}: expected a video, as { "assetId": "<id of a library video>" } or { "url": "<address>" }.`);
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'assetId' && k !== 'url')) fail(`${label}: a video takes only assetId or url.`);
  if (!('assetId' in o) && !('url' in o))
    fail(`${label}: expected a video, as { "assetId": "<id of a library video>" } or { "url": "<address>" }; { "url": "" } is no video.`);
  // A key sent empty (null, or "") says nothing, as a schema that sends every key does.
  const id = o.assetId === null || o.assetId === undefined || o.assetId === '' ? undefined : o.assetId;
  const url = o.url === null || o.url === undefined ? undefined : o.url;
  if (url !== undefined && typeof url !== 'string') fail(`${label}: a video's url must be text.`);
  if (id !== undefined && typeof url === 'string' && url.trim())
    fail(`${label}: a video is either a library video (assetId) or an address (url), not both.`);
  if (id === undefined) return address((url as string | undefined) ?? '');
  if (typeof id !== 'string') fail(`${label}: a video's assetId must be the ID of a library video.`);
  const a = own(state.assets.assets, id as string);
  if (!a) fail(`${label}: asset "${String(id).slice(0, 60)}" does not exist.`);
  if (a!.kind !== 'video') fail(`${label}: "${a!.name}" is not a video. Choose an MP4 or WebM video from Assets.`);
  return { assetId: id as string };
}

/**
 * An audio property's value (#1945): a library recording, as `{ assetId }`, or an address as `{ url }` or as plain
 * text, kept as written on one line (the inspector and the page checks say when it is not one a page can play). Never
 * both: the value says which plays. Nothing, or an empty ID, is `{ url: '' }`.
 */
export function normalizeAudio(v: unknown, state: ProjectState, label: string): AudioValue {
  const address = (s: string): AudioValue => {
    const url = s.replace(/\s*\n\s*/g, ' ').trim();
    if (url.length > MAX_AUDIO_URL) fail(`${label}: the address is longer than ${MAX_AUDIO_URL} characters.`);
    // An address no page can play would leave the player empty on the site: refused, saying what is wanted.
    const problem = audioUrlProblem(url);
    if (problem) fail(`${label}: ${problem}`);
    return { url };
  };
  if (v === null || v === undefined) return { url: '' };
  if (typeof v === 'string') return address(v);
  if (typeof v !== 'object' || Array.isArray(v))
    fail(`${label}: expected a recording, as { "assetId": "<id of a library recording>" } or { "url": "<https:// address>" }.`);
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'assetId' && k !== 'url')) fail(`${label}: a recording takes only assetId or url.`);
  // A key sent empty (null, or "") says nothing, as a schema that sends every key does.
  const id = o.assetId === null || o.assetId === undefined || o.assetId === '' ? undefined : o.assetId;
  const url = o.url === null || o.url === undefined ? undefined : o.url;
  if (url !== undefined && typeof url !== 'string') fail(`${label}: a recording's url must be text.`);
  if (id !== undefined && typeof url === 'string' && url.trim())
    fail(`${label}: a recording is either a library recording (assetId) or an address (url), not both.`);
  if (id === undefined) return address((url as string | undefined) ?? '');
  if (typeof id !== 'string') fail(`${label}: a recording's assetId must be the ID of a library recording.`);
  const a = own(state.assets.assets, id as string);
  if (!a) fail(`${label}: asset "${String(id).slice(0, 60)}" does not exist.`);
  if (a!.kind !== 'audio') fail(`${label}: "${a!.name}" is not a recording. Choose an MP3, M4A, Ogg, Opus or WAV recording from Assets.`);
  return { assetId: id as string };
}

export const MAX_RICH_CHARS = 20000;
/** The most characters a plain text property takes when its schema sets no `maxLength`. */
export const DEFAULT_TEXT_MAX = 2000;
export const MAX_RICH_BLOCKS = 500;
/** A collection entry's text is a whole article, so it has room for one: a long read of 20,000 words and more, with its pictures. */
export const MAX_ENTRY_CHARS = ENTRY_TEXT_LIMITS.chars;
export const MAX_ENTRY_BLOCKS = ENTRY_TEXT_LIMITS.blocks;
/** The longest caption a picture in an article has. */
export const MAX_CAPTION = CAPTION_MAX;

/**
 * Rich text in its stored form, from anything callers may send: a string (one block per line, with **bold**, *italic*,
 * [label](/route/), and "- ", "1. ", "- [x] ", "### ", "#### " and "> " line markers), an array of such strings, or
 * structured blocks. Every link is validated, and a link to a page stores the page's ID.
 */
/** How long a text is, as its limit counts it: every character, the line breaks inside a block included; the gaps between blocks do not. */
export function richTextChars(blocks: RichText): number {
  return blocks.reduce(
    (n, b) =>
      n +
      (isImageBlock(b)
        ? String(b.alt ?? '').length + String(b.caption ?? '').length
        : spanRuns(b)
            .flat()
            .reduce((m, sp) => m + sp.text.length, 0)),
    0
  );
}

export function normalizeRichText(
  v: unknown,
  state: ProjectState,
  label: string,
  plainAs?: RichListType,
  textScope: LinkScope = {}
): RichText {
  // Any text can link to an entry's page or a term's archive (#2278); only an article has an article's forms.
  const isArticle = !!textScope.article;
  let indexes: Record<string, string> | undefined;
  const scope: LinkScope = { ...textScope, indexRoutes: () => (indexes ??= collectionIndexRoutes(state)) };
  let routes: RichRoutes | undefined;
  // A link written in the text form, with the count it names checked as a link object's is (a name too long refused).
  const link = (target: string, newTab: boolean, rel: LinkRel[] = [], count?: LinkCount): LinkValue | null => {
    const found = writtenLink(target, newTab, rel);
    return found && withCount(found, linkCountOf(count, label));
  };
  const writtenLink = (target: string, newTab: boolean, rel: LinkRel[]): LinkValue | null => {
    const t = target.trim();
    // A download as a link field writes it (#1924): text cannot keep one, and it never stays behind as plain text. One
    // that opens in the browser keeps a new tab it asks for (#6192).
    if (t.startsWith(DOCUMENT_LINK_PREFIX)) {
      const doc = normalizeLink(t, state, label);
      return newTab && doc.type === 'document' && doc.open ? normalizeLink({ ...doc, newTab }, state, label) : doc;
    }
    // An entry by its ID, refused where entry links are not kept, so it never stays behind as plain text.
    if (t.startsWith(ENTRY_LINK_PREFIX))
      return normalizeLink({ type: 'entry', ...entryTarget(t.slice(ENTRY_LINK_PREFIX.length)), newTab }, state, label, scope);
    // Or by its address (a path of this site, never a //host one), while no page has it.
    if (/^\/(?!\/)/.test(t)) {
      const route = `/${readablePath(t).replace(/^\/+|\/+$/g, '')}/`;
      const owner = collectionRoutes(state).find((o) => o.kind === 'entry' && o.route === route);
      if (owner?.kind === 'entry') return normalizeLink({ type: 'entry', target: owner.entryId, newTab }, state, label, scope);
    }
    // A page of the site this one was redesigned from, by its ID: kept as a link object's is.
    const [former, section] = t.split('#', 2);
    if (formerPage(state, former)) return normalizeLink({ type: 'page', target: former, anchor: section, newTab }, state, label, scope);
    // The indexes' addresses are worked out only for a link to an address of this site, once per text.
    const local = /^\/(?!\/)/.test(t);
    const found = linkFromTarget(
      target,
      state.pages,
      newTab,
      rel,
      local ? (indexes ??= collectionIndexRoutes(state)) : {},
      local ? (routes ??= linkRoutes(state)) : {}
    );
    // A collection or entry named by its ID is checked as any other link to one: it must be in the project.
    const out =
      found?.type === 'collection' || found?.type === 'entry' || found?.type === 'storefront' || found?.type === 'document'
        ? normalizeLink(found, state, label, scope)
        : found;
    if (!out && target.startsWith('/')) fail(`${label}: no page or entry has the route "${target.slice(0, 60)}".`);
    // A number that dials nothing (one saved before numbers needed three digits) is refused, never kept as its markup.
    if (!out && /^tel:/i.test(t)) fail(`${label}: "${t.slice(4, 44)}" is not a valid telephone number.`);
    return out;
  };
  const fromText = (s: string | string[]) => parseRichText(s, { markdown: true, link, plainAs, articles: isArticle });
  const span = (raw: unknown): RichSpan => {
    if (typeof raw === 'string') return { text: raw };
    if (!raw || typeof raw !== 'object' || typeof (raw as RichSpan).text !== 'string')
      fail(`${label}: a span needs { text, strong?, em?, link? }.`);
    const s = raw as RichSpan;
    const out: RichSpan = { text: s.text };
    if (s.strong) out.strong = true;
    if (s.em) out.em = true;
    if (s.code) out.code = true;
    // A place links go to (#6187), named as a heading's ID is: where it begins is cleanSpans' to say.
    if (s.id !== undefined) {
      if (typeof s.id !== 'string' || !HEADING_ID_RE.test(s.id))
        fail(`${label}: "${String(s.id).slice(0, 40)}" is not an ID a link can go to: a letter, then letters, digits, "-" or "_".`);
      out.id = s.id;
    }
    const gone = s.link ? heldGoneLink(s.link, state, textScope.held) : undefined;
    if (gone) out.link = gone;
    else if (s.link) {
      // Every edit of the words sends their links back as they are: a count a hand edit left is read, never refused.
      const given = typeof s.link === 'object' && Object.hasOwn(s.link, 'count') ? { ...s.link, count: readCount(s.link.count) } : s.link;
      const l = normalizeLink(given, state, label, scope);
      // A checkout is a button's or a link field's (#5508): the text form writes no price or kind, so words can't keep one.
      if (l.type === 'payment')
        fail(`${label}: a payment link goes on a button or a link field, not on words in text. Use a web address link in text.`);
      if (l.type !== 'none') out.link = l;
    }
    return out;
  };
  // Section headings and pictures between paragraphs belong to an article: an entry's text has them, and nothing else
  // shows them yet (a component's text sits under headings of its own).
  const article = (type: string) => {
    if (!isArticle)
      fail(`${label}: ${type === 'h2' ? 'section headings (h2)' : 'pictures'} can only be placed in a collection entry's text.`);
  };
  const figure = (raw: Record<string, unknown>): RichBlock => {
    article('image');
    const { assetId, alt, caption, decorative } = raw;
    if (typeof assetId !== 'string' || !assetId) fail(`${label}: a picture needs the assetId of a library image.`);
    if (alt !== undefined && typeof alt !== 'string') fail(`${label}: a picture's alt text must be text.`);
    if (caption !== undefined && caption !== null && typeof caption !== 'string') fail(`${label}: a picture's caption must be text.`);
    // The library and the description's length, checked as any other picture's are.
    const img = normalizeImage({ assetId, alt: alt ?? '' }, state, label);
    const text = String(caption ?? '').trim();
    if (text.length > MAX_CAPTION) fail(`${label}: a picture's caption: ${tooLongMessage(text.length, MAX_CAPTION)}`);
    return {
      type: 'image',
      assetId: img.assetId!,
      alt: img.alt,
      ...(text ? { caption: text } : {}),
      ...(decorative ? { decorative: true as const } : {})
    };
  };
  const run = (it: unknown) => (Array.isArray(it) ? it : [it]).map(span);
  const block = (raw: RichBlock): RichBlock => {
    if (isImageBlock(raw)) return figure(raw as unknown as Record<string, unknown>);
    if (raw.type === 'hr') return { type: 'hr' };
    if (raw.type === 'table') {
      return { type: 'table', rows: raw.rows.map((r) => r.map(run)), ...(raw.head ? { head: true as const } : {}) };
    }
    if (isListBlock(raw))
      return {
        type: raw.type,
        items: raw.items.map(run),
        ...(raw.depth ? { depth: raw.depth } : {}),
        ...(raw.start !== undefined ? { start: raw.start } : {})
      };
    if (raw.type === 'h2') article('h2');
    if (raw.type === 'pre') {
      // A block of code is its text alone: no marks and no links.
      const spans = raw.spans.map(span);
      if (spans.some((s) => s.strong || s.em || s.code || s.link))
        fail(`${label}: a block of code holds plain text only: no bold, italic or links.`);
      // isRichBlock has already turned away a language no fence could name.
      return { type: 'pre', spans: [{ text: spans.map((s) => s.text).join('') }], ...(raw.lang ? { lang: raw.lang } : {}) };
    }
    // isRichBlock has already turned away an ID on anything but a heading, and one no link could name (#6258).
    return { type: raw.type, spans: raw.spans.map(span), ...(raw.id ? { id: raw.id } : {}) };
  };
  let blocks: RichBlock[];
  if (typeof v === 'string') blocks = fromText(v);
  else if (Array.isArray(v)) {
    // In an article, lines side by side are read together: a fenced block of code or a table takes several, and an
    // item indented under another belongs to it. A line that ends in a break, or a table that starts with its line of
    // dashes (one without headings), still starts afresh, as it did on its own.
    const parts: unknown[] = [];
    let at: ArticleLinesState | null = null;
    for (const x of v) {
      const text = typeof x === 'string' || typeof x === 'number' ? String(x) : null;
      if (isArticle && text !== null && at && typeof parts[parts.length - 1] === 'string')
        parts[parts.length - 1] += `${startsAfresh(at, text) ? '\n\n' : '\n'}${text}`;
      else parts.push(text ?? x);
      // Only the lines just added are read: a long text is read once.
      at = isArticle && text !== null ? articleLines(text, at ?? undefined) : null;
    }
    blocks = parts.flatMap((x, i) => {
      // Lines side by side are read as one text, so a numbered list that begins again after another is seen to.
      if (typeof x === 'string') {
        if (typeof parts[i - 1] === 'string') return [];
        const end = parts.findIndex((y, j) => j > i && typeof y !== 'string');
        return fromText(parts.slice(i, end < 0 ? parts.length : end) as string[]);
      }
      if (isRichBlock(x)) return [block(x)];
      return fail(`${label}: expected text or blocks such as { type: "p", spans: [{ text }] } or { type: "ul", items: [[{ text }]] }.`);
    });
  } else fail(`${label}: expected text, paragraphs or rich text blocks.`);
  const out = mergeLists(cleanBlocks(blocks!));
  // A table's size is counted with every row as wide as the widest, as it is kept.
  if (out.some((b) => isTableBlock(b) && !tableFits(b.rows)))
    fail(`${label}: a table has at most ${MAX_TABLE_COLUMNS} columns and ${MAX_TABLE_CELLS} cells.`);
  // Code, tables, rules and lists inside lists belong to an article, as its headings and pictures do.
  if (!isArticle)
    for (const b of out) {
      const what = articleOnly(b);
      if (what) fail(`${label}: ${what} can only be placed in a collection entry's text.`);
    }
  const chars = richTextChars(out);
  // Said with the limit, so text refused on the canvas says how far to shorten it (#1447).
  const maxBlocks = isArticle ? MAX_ENTRY_BLOCKS : MAX_RICH_BLOCKS;
  const maxChars = isArticle ? MAX_ENTRY_CHARS : MAX_RICH_CHARS;
  if (out.length > maxBlocks) fail(`${label}: text is too long: it has more than ${maxBlocks} paragraphs, headings and lists.`);
  if (chars > maxChars) fail(`${label}: text is too long: it is longer than ${maxChars} characters.`);
  return out;
}

/**
 * A table cell in its stored form, its words as spans: from the text form (one line with **bold**, *italic* and
 * [label](/route/) links; a line marker such as "- " is its words), a number, or spans. Links are checked as rich
 * text's are, a page's stored by its ID, and may also download a library document. A cell is one line: a line break
 * becomes a space.
 */
export function tableCell(state: ProjectState): CellReader {
  return (raw, what) => {
    if (raw === undefined || raw === null || raw === '') return [];
    let blocks: RichText;
    // A cell's link may download a library document ([Menu](document:<asset ID>)), as any text's may.
    if (typeof raw === 'string' || typeof raw === 'number')
      blocks = normalizeRichText(asPlainLine(String(raw).replace(/\s*\n\s*/g, ' ')), state, what);
    else if (Array.isArray(raw)) blocks = normalizeRichText([{ type: 'p', spans: raw }], state, what);
    else return fail(`${what}: expected text, or spans such as [{ text: "Book", link: "/visit/" }].`);
    const spans = cleanSpans(blocks.flatMap((b) => spanRuns(b).flat()).map((sp) => ({ ...sp, text: sp.text.replace(/\n/g, ' ') })));
    const chars = spans.reduce((n, sp) => n + sp.text.length, 0);
    if (chars > TABLE_LIMITS.cell) fail(`${what}: text is longer than ${TABLE_LIMITS.cell} characters.`);
    return spans;
  };
}

/** The most answers one set of choices offers, and the longest label one of them has. */
export const MAX_CHOICES = 24;
const MAX_CHOICE_TEXT = 200;

function isChoice(o: unknown): o is ChoiceOption {
  const c = o as ChoiceOption;
  return !!c && typeof c === 'object' && typeof c.id === 'string' && typeof c.label === 'string' && typeof c.value === 'string';
}

/** The first `length` UTF-16 units of `text`, never half of a character that takes two. */
const cut = (text: string, length: number) =>
  /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? text.slice(0, length - 1) : text.slice(0, length);

/** Two labels or values a visitor (or whoever reads the answers) would take for the same one. */
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A set of choices as stored: `{ id, label, value }` in the order shown. `stored` is the set saved before this edit.
 * A choice keeps the value it is sent as for as long as it keeps its id, whatever its label becomes. A choice sent
 * without a saved id is the saved one with that label, if there is one; otherwise it is new and is sent as its label,
 * numbered past the values the set already sends. A plain string is a choice's label.
 */
export function normalizeChoices(v: unknown, label: string, stored?: unknown): ChoiceOption[] {
  // A set saved under older rules stays while it is not being changed.
  if (Array.isArray(v) && Array.isArray(stored) && JSON.stringify(v) === JSON.stringify(stored)) return v as ChoiceOption[];
  if (!Array.isArray(v)) fail(`${label}: expected a list of choices, such as ["Kitchen", "Lighting"].`);
  if (v.length > MAX_CHOICES) fail(`${label}: at most ${MAX_CHOICES} choices.`);
  const saved = (Array.isArray(stored) ? stored : []).filter(isChoice);
  const byId = new Map(saved.map((o) => [o.id, o]));
  const rows = v.map((raw, i) => {
    const o = (typeof raw === 'string' || typeof raw === 'number' ? { label: raw } : raw) as Record<string, unknown> | null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) fail(`${label}: choice ${i + 1} should be its label, or { id, label }.`);
    const text = typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label).replace(/\s+/g, ' ').trim() : '';
    if (!text) fail(`${label}: choice ${i + 1} needs a label.`);
    if (text.length > MAX_CHOICE_TEXT) fail(`${label}: “${text.slice(0, 40)}…” is longer than ${MAX_CHOICE_TEXT} characters.`);
    const value =
      o.value === undefined || o.value === null
        ? undefined
        : typeof o.value === 'string' || typeof o.value === 'number'
          ? String(o.value).replace(/\s+/g, ' ').trim()
          : fail(`${label}: “${text}” has a value that is not text.`);
    return {
      id: typeof o.id === 'string' && o.id ? o.id : undefined,
      label: text,
      value: value || undefined,
      was: undefined as ChoiceOption | undefined
    };
  });
  rows.forEach((r, i) => {
    const twin = rows.findIndex((x, j) => j < i && same(x.label, r.label));
    if (twin >= 0) fail(`${label}: “${r.label}” is offered twice. Give each choice its own label.`);
    if (r.id && rows.some((x, j) => j < i && x.id === r.id)) fail(`${label}: two choices share the id "${r.id}".`);
  });
  // A saved id is that choice. Its value is what earlier answers to it were sent as, so it never changes.
  for (const r of rows) {
    const was = r.id ? byId.get(r.id) : undefined;
    if (!was) continue;
    if (r.value !== undefined && r.value !== was.value)
      fail(`${label}: “${was.label}” is sent as “${was.value}”, which cannot change. Add a new choice to send something else.`);
    r.was = was;
  }
  const claimed = () => new Set(rows.flatMap((r) => (r.was ? [r.was.id] : [])));
  // Otherwise a choice still offered under its label is that choice: rewriting a set as labels keeps every value.
  for (const r of rows) {
    if (r.was) continue;
    const taken = claimed();
    r.was = saved.find((o) => !taken.has(o.id) && same(o.label, r.label));
    if (r.was && r.value !== undefined && r.value !== r.was.value)
      fail(`${label}: “${r.was.label}” is sent as “${r.was.value}”, which cannot change. Add a new choice to send something else.`);
  }
  const gone = saved.filter((o) => !claimed().has(o.id));
  const added = rows.filter((r) => !r.was);
  // A new label where a saved one went missing may be a rename, which only the choice's id can say.
  if (gone.length && added.length)
    fail(
      `${label}: “${added[0].label}” is new and “${gone[0].label}” is no longer offered. To rename a choice, send it with its id, so it keeps the value its answers are sent as. To replace it, remove it in one edit and add the new choice in another.`
    );
  // So may a removal among choices known only by label: of "Starter" and "Basic", ["Basic"] may keep either one.
  const byLabel = rows.find((r) => r.was && r.id !== r.was.id);
  if (gone.length && byLabel)
    fail(
      `${label}: “${gone[0].label}” is no longer offered and “${byLabel.label}” was sent without its id. To remove a choice, send the ones you keep with their ids, so each keeps the value its answers are sent as.`
    );
  // A value given for a new choice is checked like a label; a saved one stays as it is.
  for (const r of added)
    if (r.value !== undefined && r.value.length > MAX_CHOICE_TEXT)
      fail(`${label}: “${r.label}” has a value longer than ${MAX_CHOICE_TEXT} characters.`);
  const used = rows.flatMap((r) => (r.was ? [r.was.value] : []));
  const ids = new Set([...rows.flatMap((r) => (r.was ? [r.was.id] : [])), ...saved.map((o) => o.id)]);
  return rows.map((r) => {
    if (r.was) return { id: r.was.id, label: r.label, value: r.was.value };
    const base = r.value ?? r.label;
    let value = base;
    // Numbered within the length a value may have, so the choice can always be sent back as it is.
    for (let n = 2; used.some((u) => same(u, value)); n++) value = `${cut(base, MAX_CHOICE_TEXT - ` (${n})`.length).trimEnd()} (${n})`;
    used.push(value);
    // A new choice keeps an id it brings (a copied set), unless another choice already has it.
    const id = r.id && /^[\w-]{1,64}$/.test(r.id) && !ids.has(r.id) ? r.id : newId('c');
    ids.add(id);
    return { id, label: r.label, value };
  });
}

/** The description of an image value already saved, if it is one. */
export const storedAlt = (stored: unknown): string | undefined =>
  stored && typeof stored === 'object' && typeof (stored as ImageValue).alt === 'string' ? (stored as ImageValue).alt : undefined;

/**
 * `stored` is the value already saved for this field, if any. A value that was valid under older rules is
 * kept when it is not being changed, so editing one field never fails on another.
 */
export function normalizeScalar(schema: ScalarPropSchema, v: unknown, state: ProjectState, label: string, stored?: unknown): unknown {
  // Number(null) and Number("") are 0: clearing a required number is refused, not read as zero.
  if (
    schema.required &&
    schema.type === 'number' &&
    (v === null || v === undefined || (typeof v === 'string' && !v.trim())) &&
    !wasEmpty(schema, stored)
  )
    fail(requiredMessage(schema, label), REQUIRED_REFUSAL);
  // Checked on the value as it is kept, whichever way it was kept: a value saved under older rules stays only while it
  // is not empty.
  return requireValue(schema, scalarValue(schema, v, state, label, stored), label, stored);
}

/**
 * Whether `stored`, the value saved before an edit, was already empty: one the project reports, not one the edit
 * empties. An object's left-out fields show its defaults, so they count as what it held.
 */
const wasEmpty = (schema: PropSchema, stored: unknown): boolean =>
  stored !== undefined && isEmptyPropValue(schema, shownValue(schema, stored));

/**
 * `v` itself when `schema` is not required or `v` is not empty; otherwise the edit fails with the property's path. A
 * value that was empty already (`stored`: a property made required after it was left empty, or an empty default) may
 * stay empty, so an edit of something else beside it still goes through: the project reports it until it is filled.
 */
/**
 * Refuses a menu list (`after`) showing more top-level links than its `maxTopLevel` allows, when it shows more than it
 * did (`before`): a list over the limit can still be edited down to it (#1931).
 */
export function refuseTopLevelGrowth(
  schema: Extract<PropSchema, { type: 'list' }>,
  before: unknown,
  after: ReadonlyArray<unknown>,
  label: string
): void {
  const most = schema.maxTopLevel;
  if (most === undefined) return;
  const now = topLevelCount(schema, after);
  if (now <= most || now <= (Array.isArray(before) ? topLevelCount(schema, before) : 0)) return;
  const sub = schema.fields.sub?.type === 'boolean' ? ' Show the rest under a link above (sub: true).' : '';
  fail(`${label}: at most ${most} items at the top level.${sub}`);
}

export function requireValue<T>(schema: PropSchema, v: T, label: string, stored?: unknown): T {
  if (schema.required && isEmptyPropValue(schema, v) && !wasEmpty(schema, stored)) fail(requiredMessage(schema, label), REQUIRED_REFUSAL);
  return v;
}

/**
 * Why `v` can't be an icon, or undefined when it can: one of the bundled icons by name, or a single-colour SVG from the
 * project's Assets as `asset:<assetId>` (#2112). Every place that takes an icon checks it here, so the rule is one rule.
 */
export function iconProblem(state: ProjectState, v: unknown): string | undefined {
  if (typeof v === 'string' && ICON_NAMES.has(v)) return undefined;
  if (typeof v === 'string' && v.startsWith(ASSET_ICON_PREFIX)) return assetIconProblem(state.assets.assets, v);
  return unknownIconMessage(v);
}

function scalarValue(schema: ScalarPropSchema, v: unknown, state: ProjectState, label: string, stored?: unknown): unknown {
  switch (schema.type) {
    case 'string': {
      if (typeof v !== 'string' && typeof v !== 'number') fail(`${label}: expected text.`);
      const s = String(v);
      const max = schema.maxLength ?? DEFAULT_TEXT_MAX;
      if (s.length > max) fail(`${label}: text is longer than ${max} characters.`);
      if (schema.format === 'date') {
        if (s.trim() && !isCalendarDate(s.trim())) fail(`${label}: expected a date written as YYYY-MM-DD, or "" for none.`);
        return s.trim();
      }
      return schema.multiline ? s : s.replace(/\s*\n\s*/g, ' ');
    }
    case 'richtext':
      // Content saved under older limits stays valid while it is not being changed.
      if (stored !== undefined && JSON.stringify(v) === JSON.stringify(stored)) return v;
      return normalizeRichText(v, state, label, schema.plainAs);
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) fail(`${label}: expected a number.`);
      if (schema.min !== undefined && n < schema.min) fail(`${label}: must be at least ${schema.min}.`);
      if (schema.max !== undefined && n > schema.max) fail(`${label}: must be at most ${schema.max}.`);
      return n;
    }
    case 'boolean':
      if (typeof v !== 'boolean') fail(`${label}: expected true or false.`);
      return v;
    case 'enum':
      if (!schema.options.some((o) => o.value === v)) fail(`${label}: must be one of ${schema.options.map((o) => o.value).join(', ')}.`);
      return v;
    case 'link':
    case 'image':
      // A link or image whose page or asset has gone missing stays while it is not being changed, so editing
      // another field of the same item never fails on it.
      if (stored !== undefined && v && typeof v === 'object' && JSON.stringify(v) === JSON.stringify(stored)) return v;
      return schema.type === 'link' ? normalizeLink(v, state, label, { was: stored }) : normalizeImage(v, state, label, storedAlt(stored));
    case 'video':
      // A library video that has gone stays while it is not being changed, as a missing picture does.
      if (stored !== undefined && v && typeof v === 'object' && JSON.stringify(v) === JSON.stringify(stored)) return v;
      return normalizeVideo(v, state, label);
    case 'audio':
      // A library recording that has gone stays while it is not being changed, as a missing picture does.
      if (stored !== undefined && v && typeof v === 'object' && JSON.stringify(v) === JSON.stringify(stored)) return v;
      return normalizeAudio(v, state, label);
    case 'icon':
      // An unknown name would silently render a fallback icon, so a new one is refused with close valid names.
      // A library SVG (#2112) that has gone, or been given a file that is no SVG, stays while it is not being changed too.
      if (typeof v === 'string' && v === stored && (/^[a-z0-9-]{1,40}$/.test(v) || parseAssetIcon(v) !== undefined)) return v;
      {
        const problem = iconProblem(state, v);
        if (problem) fail(`${label}: ${problem}`);
      }
      return v;
    case 'choices':
      return normalizeChoices(v, label, stored);
    case 'token':
      return normalizeTokenRef(schema.tokenGroup, v, state, label, stored);
    case 'shopify':
      return normalizeShopifyBinding(schema.bindingKind, v, label);
  }
}

/**
 * A Shopify property's value: a product or collection of the kind it takes, or null for none. Only its form is checked:
 * one that names a store the site is not (or no longer) connected to is kept for its author to choose again, and the
 * project reports it (pipeline/validate.ts).
 */
export function normalizeShopifyBinding(kind: ShopifyBinding['kind'], v: unknown, label: string): ShopifyBinding | null {
  if (v === null || v === undefined) return null;
  const problem = shopifyBindingProblem(v);
  if (problem) fail(`${label}: expected a Shopify ${kind} chosen from the store, or null for none, but ${problem}`);
  const b = v as ShopifyBinding;
  if (b.kind !== kind) fail(`${label}: expected a Shopify ${kind}, not a ${b.kind}.`);
  return { kind: b.kind, connectionId: b.connectionId, id: b.id, handle: b.handle } as ShopifyBinding;
}

/**
 * A token property's value: a reference to a declared token of its group, sent as `{ token }` or as the token's ID.
 * A reference saved before its token was lost (a theme switch) stays while it is not being changed.
 */
export function normalizeTokenRef(group: string, v: unknown, state: ProjectState, label: string, stored?: unknown): { token: string } {
  const id =
    typeof v === 'string'
      ? v
      : v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { token?: unknown }).token === 'string'
        ? (v as { token: string }).token
        : undefined;
  if (id === undefined)
    fail(
      `${label}: expected a ${group} token, such as { "token": "${declaredTokens(state).find((t) => isGroupValue(t, group))?.id ?? `${group}.name`}" }.`
    );
  // The site's column count is no size, even kept from before (#4899).
  if (id === GRID_COLUMNS) fail(`${label}: "${id}" is the site's column count, not a ${group} size.`);
  if (stored && typeof stored === 'object' && (stored as { token?: unknown }).token === id) return { token: id };
  const t = declaredTokens(state).find((x) => x.id === id);
  const choices = () =>
    declaredTokens(state)
      .filter((x) => isGroupValue(x, group))
      .map((x) => x.id)
      .join(', ');
  if (!t) fail(`${label}: there is no token "${id.slice(0, 60)}". Use one of: ${choices()}.`);
  if (t.group !== group) fail(`${label}: "${t.label}" is a ${t.group} token; choose a ${group} token (${choices()}).`);
  if (!isGroupValue(t, group)) fail(`${label}: "${t.label}" is the site's column count, not a ${group} size; choose one of: ${choices()}.`);
  return { token: id };
}

/**
 * An object property's value: every field, each checked as its own type. Fields left out keep their stored value
 * (or their default), so one field can be changed alone; a field the object does not have is refused.
 */
export function normalizeObject(
  schema: Extract<PropSchema, { type: 'object' }>,
  v: unknown,
  state: ProjectState,
  label: string,
  stored?: unknown
): Record<string, unknown> {
  const names = Object.keys(schema.fields);
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(`${label}: expected an object with the fields ${names.join(', ')}.`);
  const extra = Object.keys(v).find((k) => !Object.hasOwn(schema.fields, k));
  if (extra !== undefined) fail(`${label}: "${extra.slice(0, 40)}" is not one of its fields (${names.join(', ')}).`);
  const before = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : undefined;
  const given = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(schema.fields)) {
    const raw = Object.hasOwn(given, k)
      ? given[k]
      : before && Object.hasOwn(before, k)
        ? before[k]
        : Object.hasOwn(schema.default ?? {}, k)
          ? structuredClone(schema.default[k])
          : structuredClone(f.default);
    out[k] = normalizeScalar(f, raw, state, `${label} → ${f.label}`, before && Object.hasOwn(before, k) ? before[k] : undefined);
  }
  return out;
}

/** Where one item of a list is, for messages: "Hero → Cards → Card 2". */
export const itemPath = (schema: Extract<PropSchema, { type: 'list' }>, label: string, index: number) =>
  `${label} → ${schema.itemLabel} ${index + 1}`;

export function normalizeItem(
  schema: Extract<PropSchema, { type: 'list' }>,
  item: Record<string, unknown> | undefined,
  state: ProjectState,
  label: string,
  base?: ListItem,
  stored?: Record<string, unknown>
): ListItem {
  const out: ListItem = { id: base?.id ?? newId('i') };
  for (const [k, f] of Object.entries(schema.fields)) {
    // Choices left out of an edited item stay as saved: their values cannot be made again from their labels.
    const raw =
      item && k in item
        ? item[k]
        : base && k in base
          ? base[k]
          : f.type === 'choices' && stored && Object.hasOwn(stored, k)
            ? stored[k]
            : structuredClone(f.default);
    out[k] = normalizeScalar(f, raw, state, `${label} → ${f.label}`, stored?.[k]);
  }
  return out;
}

/** `stored` is the property's current value, so unchanged legacy values inside it stay accepted. */
export function normalizeProp(schema: PropSchema, v: unknown, state: ProjectState, label: string, stored?: unknown): unknown {
  if (schema.type === 'table') return requireValue(schema, normalizeTable(v, label, tableCell(state)), label, stored);
  if (schema.type === 'object') return requireValue(schema, normalizeObject(schema, v, state, label, stored), label, stored);
  if (schema.type === 'list') {
    if (!Array.isArray(v)) fail(`${label}: expected a list.`);
    if (schema.feed) {
      // Its items are a collection's entries, worked out where it is placed; there is nothing to store.
      if (v.length)
        fail(
          `${label} fills itself from a collection's published entries; choose which with its collection, category, tag and count (or pin one entry with entry) instead of items.`
        );
      return [];
    }
    if (schema.max !== undefined && v.length > schema.max) fail(`${label}: at most ${schema.max} items.`);
    if (schema.min !== undefined && v.length < schema.min) fail(`${label}: at least ${schema.min} items.`);
    const seen = new Set<string>();
    const before = new Map(
      Array.isArray(stored) ? (stored as ListItem[]).filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]) : []
    );
    const items = v.map((it, i) => {
      const base =
        it && typeof it === 'object' && typeof (it as ListItem).id === 'string' && !seen.has((it as ListItem).id)
          ? (it as ListItem)
          : undefined;
      const n = normalizeItem(
        schema,
        it as Record<string, unknown>,
        state,
        itemPath(schema, label, i),
        base ? ({ id: base.id } as ListItem) : undefined,
        base ? before.get(base.id) : undefined
      );
      seen.add(n.id);
      return n;
    });
    refuseTopLevelGrowth(schema, stored, items, label);
    return requireValue(schema, items, label, stored);
  }
  return normalizeScalar(schema, v, state, label, stored);
}

/**
 * `normalizeProp` for property `prop` of a placed `def`: a Turnstile site key over its limit is refused with what it
 * most likely is, the secret key, rather than told to be shortened (#3683).
 */
export function normalizePlacedProp(
  def: ComponentDefinition,
  prop: string,
  schema: PropSchema,
  v: unknown,
  state: ProjectState,
  label: string,
  stored?: unknown
): unknown {
  const secret = siteKeyTooLong(def, prop, v);
  if (secret) fail(`${label}: ${secret}`);
  return normalizeProp(schema, v, state, label, stored);
}
