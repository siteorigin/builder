/**
 * The links between the articles of a source, brought home when its collection is detached (#6187). While a collection
 * is synced, a link in an entry's text to another article goes where the source's own site has it: the source is still
 * the original. Once it is detached the owner may shut that site down, so each link to an article this project has
 * becomes a link to its entry, which follows the entry wherever it moves, keeping its query and the place in the text it
 * goes to. What cannot come (a file there, an article never synced, a place the text does not have) stays as it is and
 * is named, so the owner can see to it first.
 */
import type { Collection, EntryDoc, LinkValue, ProjectState } from './types';
import { isEntryBinding } from './types';
import { archivePages } from './archives';
import { collectionHasBody, findEntry, isDraftEntry, isEntryPath, isSyncedCollection, siteEntries } from './collections';
import { linkQuery, localPlaceId, MAX_LINK_QUERY, textPlaces } from './richtext';
import { publicUrl, siteMount } from './public-url';

/** Whether a value is an article's web address as a sync keeps it: a whole http(s) one, no longer than a link can be. */
export const isArticleAddress = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 2000 && /^https?:\/\/[^\s<>"]+$/i.test(v) && URL.canParse(v);

/** The web address of the article an entry was synced from, kept once its collection is detached (see EntryImport). */
export const articleAddress = (e: EntryDoc): string | undefined =>
  e.source ? e.source.address : e.imported?.kind === 'source' ? e.imported.url : undefined;

/**
 * `entry` as detaching its collection leaves it: local, with nothing to say a source writes it. The address its article
 * had stays, so links to it can still be told from any other, by a collection detached later and by Project health.
 */
export function detachedEntry(entry: EntryDoc): EntryDoc {
  const { source, ...local } = entry;
  return source?.address !== undefined && local.imported === undefined
    ? { ...local, imported: { kind: 'source', url: source.address } }
    : local;
}

/** A web address in the parts that say which page it is. `http` and `https` are one site: an old link often has the other. */
interface WebPlace {
  site: string;
  path: string;
  /** Its query's parts, as written, without the "?". */
  query: string[];
  fragment: string;
}

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** One part of a query however its letters are escaped, its name still apart from its value. */
const queryPart = (q: string): string => JSON.stringify([...new URLSearchParams(q)]);

function webPlace(address: unknown): WebPlace | null {
  if (typeof address !== 'string' || !/^https?:\/\//i.test(address)) return null;
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    return null;
  }
  return {
    site: u.hostname.replace(/\.$/, '') + (u.port ? `:${u.port}` : ''),
    // However its letters are escaped, and with or without the slash at its end. An escaped "/" stays apart from a real one.
    path: u.pathname
      .split('/')
      .map((s) => encodeURIComponent(decoded(s)))
      .join('/')
      .replace(/\/+$/, ''),
    query: u.search.slice(1).split('&').filter(Boolean),
    fragment: u.hash.slice(1)
  };
}

/** The IDs a link's fragment can mean in a text here: as written, or as it reads unescaped. None for the top of the page. */
function placesNamed(fragment: string): string[] {
  const words = fragment.split(':~:')[0];
  return [...new Set([words, decoded(words)])].flatMap((f) => localPlaceId(f) ?? []);
}

interface Article {
  collection: Collection;
  entry: EntryDoc;
  place: WebPlace;
}

const articlesOf = (collection: Collection): Article[] =>
  Object.values(collection?.entries ?? {}).flatMap((entry) => {
    const place = entry && typeof entry === 'object' ? webPlace(articleAddress(entry)) : null;
    return place ? [{ collection, entry, place }] : [];
  });

/**
 * The site a collection's articles are on: the one most of them have. Undefined where no site has more than half, as for
 * a feed of links to other people's pages, whose addresses are theirs and never this publication's own.
 */
function homeSite(articles: readonly Article[]): string | undefined {
  const count = new Map<string, number>();
  for (const a of articles) count.set(a.place.site, (count.get(a.place.site) ?? 0) + 1);
  return [...count].find(([, n]) => n * 2 > articles.length)?.[0];
}

/** Every article the project has of any source, by its address without its query. With `any`, those off their collection's own site too. */
function articleIndex(state: ProjectState, any = false): { at: Map<string, Article[]>; homes: Map<string, string> } {
  const at = new Map<string, Article[]>();
  const homes = new Map<string, string>();
  for (const collection of Object.values(state.collections ?? {})) {
    const articles = articlesOf(collection);
    const home = homeSite(articles);
    if (home !== undefined) homes.set(collection.settings.id, home);
    for (const a of articles) {
      if (!any && a.place.site !== home) continue;
      const key = a.place.site + a.place.path;
      const held = at.get(key);
      if (held) held.push(a);
      else at.set(key, [a]);
    }
  }
  return { at, homes };
}

/** The articles `place` is the address of. One told by its query (`?p=12`) is asked for with it, whatever else the link adds. */
function claimsOf(at: ReadonlyMap<string, Article[]>, place: WebPlace): Article[] {
  const asked = new Set(place.query.map(queryPart));
  const all = (at.get(place.site + place.path) ?? []).filter((a) => a.place.query.every((q) => asked.has(queryPart(q))));
  const most = Math.max(0, ...all.map((a) => a.place.query.length));
  return all.filter((a) => a.place.query.length === most);
}

/** The link to `article` that `link` becomes, going to the place `anchor` in its text. */
function homeLink(link: LinkValue, place: WebPlace, article: Article, anchor: string | undefined): LinkValue {
  const own = new Set(article.place.query.map(queryPart));
  const rest = place.query.filter((q) => !own.has(queryPart(q)));
  const query = rest.length ? linkQuery(`?${rest.join('&')}`) : '';
  return {
    type: 'entry',
    target: article.entry.id,
    ...(anchor ? { anchor } : {}),
    ...(query ? { query } : {}),
    ...(link.newTab ? { newTab: true } : {})
  };
}

const isWebLink = (v: object): v is LinkValue => (v as LinkValue).type === 'url' && typeof (v as LinkValue).target === 'string';

/** `value` with each link to a web address in it as `fn` gives it: the same value when every one is as it was. */
function mapWebLinks<T>(value: T, fn: (link: LinkValue) => LinkValue): T {
  if (!value || typeof value !== 'object') return value;
  if (isWebLink(value)) return fn(value) as T;
  if (Array.isArray(value)) {
    const out = value.map((x) => mapWebLinks(x, fn));
    return out.some((x, i) => x !== value[i]) ? (out as T) : value;
  }
  let out: Record<string, unknown> | null = null;
  for (const [k, x] of Object.entries(value)) {
    const next = mapWebLinks(x, fn);
    if (next !== x) (out ??= { ...(value as Record<string, unknown>) })[k] = next;
  }
  return (out as T) ?? value;
}

/** Whether an address on the site's own Public URL is one this website answers: the publication kept its domain. */
function answeredHere(state: ProjectState): (place: WebPlace) => boolean {
  const own = webPlace(publicUrl(state.site));
  let routes: Set<string> | undefined;
  return (place) => {
    if (!own || place.site !== own.site) return false;
    routes ??= new Set(
      [
        ...Object.values(state.pages).map((p) => p.route),
        ...siteEntries(state).map((e) => e.route),
        ...archivePages(state).map((p) => p.route),
        ...(state.site.redirects ?? []).map((r) => r.from)
      ].flatMap(
        (route) => (typeof route === 'string' ? webPlace(`https://x${siteMount(state.site)}${route}`)?.path.toLowerCase() : undefined) ?? []
      )
    );
    return routes.has(place.path.toLowerCase());
  };
}

/** A link left going to the site its entry's source was on. */
export interface LeftLink {
  entryId: string;
  url: string;
}

export interface LinksHome {
  /** What of each entry changes, by its ID: only those with a link that comes home. */
  entries: Record<string, Partial<Pick<EntryDoc, 'body' | 'values'>>>;
  /** How many links come home. */
  links: number;
  left: LeftLink[];
}

/**
 * The links of `collectionId`'s entries as they come home, and those to its source's site that cannot, worked out from
 * the project as it is before the collection is detached. A link comes home only where it goes on leading to just what it
 * led to: one entry is at that address, it has a page, visitors reach it wherever they can read the link, and its text
 * has the place the link names.
 */
export function linksHome(state: ProjectState, collectionId: string): LinksHome {
  const out: LinksHome = { entries: {}, links: 0, left: [] };
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  if (!c) return out;
  const { at, homes } = articleIndex(state);
  if (!at.size) return out;
  const home = homes.get(collectionId);
  const here = answeredHere(state);
  const places = new Map<string, Set<string>>();
  const hasPlace = (a: Article, id: string) => {
    if (!places.has(a.entry.id)) places.set(a.entry.id, new Set(showsText(a.collection) ? textPlaces(a.entry.body).map((p) => p.id) : []));
    return places.get(a.entry.id)!.has(id);
  };
  const broughtHome = (link: LinkValue, entry: EntryDoc, inBody: boolean): LinkValue | null => {
    const place = webPlace(link.target);
    // Another publication's article stays a link to that publication, though the project has a copy of it too.
    const claims = place && place.site === home ? claimsOf(at, place) : [];
    if (!place || claims.length !== 1) return null;
    const [to] = claims;
    if (!isEntryPath(to.collection, to.entry)) return null;
    // The website leaves a draft out, and stops on a published link to one.
    if (to.entry.id !== entry.id && entry.draft === false && isDraftEntry(to.entry)) return null;
    const named = placesNamed(place.fragment);
    const anchor = named.find((id) => hasPlace(to, id));
    // "#top" is every page's, unless the text has a place of that name.
    if (named.length && !anchor && !/^top$/i.test(place.fragment)) return null;
    const next = homeLink(link, place, to, anchor);
    if ((next.query?.length ?? 0) > MAX_LINK_QUERY) return null;
    // A footnote's number and the link back from it stay on the page they are on.
    return inBody && anchor && !next.query && to.entry.id === entry.id ? { type: 'anchor', target: anchor } : next;
  };
  for (const entry of Object.values(c.entries)) {
    for (const key of ['body', 'values'] as const) {
      const was = entry[key];
      const now = mapWebLinks(was, (link) => {
        const next = broughtHome(link, entry, key === 'body');
        if (next) {
          out.links++;
          return next;
        }
        const place = webPlace(link.target)!;
        if (place && place.site === home && !here(place)) out.left.push({ entryId: entry.id, url: link.target });
        return link;
      });
      if (now !== was) out.entries[entry.id] = { ...out.entries[entry.id], [key]: now };
    }
  }
  return out;
}

/** Whether a collection's entry pages can show its entries' text: its layout places it. */
function showsText(collection: Collection): boolean {
  if (!collectionHasBody(collection.settings)) return false;
  const isText = (v: unknown) => isEntryBinding(v) && v.$entry === 'body';
  // An element shown on some entries alone, for more than having text, may leave it off this one's page.
  const sometimes = (v: object) => 'unless' in v || ('when' in v && !isText(v.when));
  const reads = (v: unknown): boolean =>
    !!v && typeof v === 'object' && !sometimes(v) && (isText(v) || Object.entries(v).some(([k, x]) => k !== 'when' && reads(x)));
  return reads(collection.settings.template?.nodes);
}

/**
 * The links of each detached collection's entries that still go to the site its source was on, by entry ID: what stops
 * working when that site is shut down. An address this website answers itself is none of them.
 */
export function linksLeftBehind(state: ProjectState): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const detached = Object.values(state.collections ?? {}).filter((c) => c?.settings && !isSyncedCollection(c.settings));
  const homes = new Set(detached.flatMap((c) => homeSite(articlesOf(c)) ?? []));
  if (!homes.size) return out;
  const here = answeredHere(state);
  for (const c of detached)
    for (const entry of Object.values(c.entries ?? {})) {
      const urls = new Set<string>();
      mapWebLinks([entry?.body, entry?.values], (link) => {
        const place = webPlace(link.target);
        if (place && homes.has(place.site) && !here(place)) urls.add(link.target);
        return link;
      });
      if (urls.size) out.set(entry.id, [...urls]);
    }
  return out;
}

/**
 * Whether `local` is `synced`, an entry of `state` a source writes, as detaching its collection left it: what an undo of
 * Detach takes back, whether its links came home or stayed. A link may only have become one to the article it goes to;
 * which of them could was the detach's to say, and another source's sync since may have changed that.
 */
export function detachedFrom(state: ProjectState): (synced: EntryDoc, local: EntryDoc) => boolean {
  let at: Map<string, Article[]> | undefined;
  const siteOf = (id: string) => webPlace(articleAddress(findEntry(state, id)?.entry ?? ({} as EntryDoc)))?.site;
  const wentHome = (link: LinkValue, now: object, own: string): boolean => {
    const place = webPlace(link.target);
    if (!place) return false;
    const claims = claimsOf((at ??= articleIndex(state, true).at), place);
    // Its article has another address since, or is gone: which entry it was can no longer be told.
    if (!claims.length) return (now as LinkValue).type === 'entry' && place.site === siteOf(own);
    const named = placesNamed(place.fragment);
    const anchors = !named.length || /^top$/i.test(place.fragment) ? [undefined, ...named] : named;
    return claims.some((to) =>
      anchors.some(
        (anchor) =>
          same(homeLink(link, place, to, anchor), now) || (!!anchor && to.entry.id === own && same({ type: 'anchor', target: anchor }, now))
      )
    );
  };
  /** Whether two values are the same, but for the links of entry `own` that came home, when it is given. */
  const same = (a: unknown, b: unknown, own?: string): boolean => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const [ka, kb] = [Object.keys(a), Object.keys(b)];
    if (
      ka.length === kb.length &&
      ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], own))
    )
      return true;
    return own !== undefined && isWebLink(a) && wentHome(a, b, own);
  };
  return (synced, local) => same(detachedEntry(synced), local, synced.id);
}
