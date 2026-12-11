/**
 * The languages of the site's routes: which language and direction each route is in, the visitor-text module that says so at run time, and the other versions of a page or collection.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { Collection, PageDoc, ProjectState } from '@shared/types';
import { routeUrl } from '@shared/routes';
import {
  collectionDirection,
  collectionLanguage,
  homeSections,
  languageKey,
  pageDirection,
  pageLanguage,
  sameLanguage,
  siteDirection,
  siteLanguage,
  translationGroup,
  type TextDirection
} from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { VISITOR_TEXT_KEYS, resolveVisitorText, visitorTextLanguage } from '@shared/visitor-text';
import { findEntry, isDraftEntry, siteEntries } from '@shared/collections';
import { siteArchives } from './archive';
import { collectionIndexRoutes } from '@shared/archives';
import { derived } from './cache';
import { entryMetadata, pageMetadata, routeClosed, sameAddress } from './seo-metadata';
import { siteNoindex } from '@shared/seo';
import { TURNSTILE_KEYS, showsTurnstile } from './turnstile';
import { STOREFRONT_TEXT_PREFIX } from './storefront';
import { CART_TEXT_KEYS, sellsOnline } from './shopify-cart';
import { usesThemeToggle } from './color-scheme';
import { CONSENT_KEYS, showsConsent, widgetHosts } from './privacy-consent';
import { searchPageRoutes } from './structured-data';
import { js, routeId } from './primitives';
import { translationVersions, usesLanguageSelector, distinctVersions, publishedVersions } from './translations';

/**
 * Route IDs of the pages written in another language than the site's, with that language, sorted by route. Empty
 * for a site in one language: it then has no page-language files at all.
 */
export function routeLanguages(state: ProjectState): Array<[string, string]> {
  const site = siteLanguage(state.site);
  const out: Array<[string, string]> = [];
  const archived = archiveRouteIds(state);
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    // A draft whose address an archive page has is not what shows there.
    if (!page || archived.has(routeId(page.route))) continue;
    const language = pageLanguage(state.site, page);
    if (!sameLanguage(language, site)) out.push([routeId(page.route), language]);
  }
  for (const [id, language] of collectionRouteLanguages(state)) if (!sameLanguage(language, site)) out.push([id, language]);
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The route ID of every page a collection has (each page of its index and its terms' archives, and each entry's), with
 * the collection's language and the way its text runs (shared/languages.ts collectionLanguage).
 */
function collectionRouteLanguages(state: ProjectState): Array<[string, string, TextDirection]> {
  const of = new Map<string, [string, TextDirection]>();
  const locale = (c: Collection): [string, TextDirection] => {
    let found = of.get(c.settings.id);
    if (!found) of.set(c.settings.id, (found = [collectionLanguage(state, c.settings), collectionDirection(state, c.settings)]));
    return found;
  };
  const out: Array<[string, string, TextDirection]> = [];
  for (const a of siteArchives(state)) out.push([routeId(a.route), ...locale(state.collections[a.collectionId])]);
  for (const { collection, route } of siteEntries(state)) out.push([routeId(route), ...locale(collection)]);
  return out;
}

/** The languages of pages in another language than the site's, by route ID, as a script expression. */
export function routeLanguagesJs(state: ProjectState, indent = ''): string {
  return JSON.stringify(Object.fromEntries(languagesByRoute(state)), null, '\t').replace(/\n/g, '\n' + indent);
}

/** The route IDs of the site's archive pages (see shared/archives.ts), worked out once per state in a cached run. */
export const archiveRouteIds = (state: ProjectState): ReadonlySet<string> =>
  new Set(derived(state, 'archiveRouteIds', (s) => siteArchives(s).map((p) => routeId(p.route))));

/** routeLanguages as a file depends on it: on the list alone, not on every page that goes into it. */
export const languagesByRoute = (state: ProjectState) => derived(state, 'routeLanguages', routeLanguages);

/**
 * Route IDs of the pages whose text runs the other way from the site's, with their direction, sorted by route: pages
 * in a language written the other way. Each is also a page in another language than the site's (routeLanguages).
 */
export function routeDirections(state: ProjectState): Array<[string, string]> {
  const site = siteDirection(state.site);
  const out: Array<[string, string]> = [];
  const archived = archiveRouteIds(state);
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    if (!page || archived.has(routeId(page.route))) continue;
    const dir = pageDirection(state.site, page);
    if (dir !== site) out.push([routeId(page.route), dir]);
  }
  for (const [id, , dir] of collectionRouteLanguages(state)) if (dir !== site) out.push([id, dir]);
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The directions of pages whose text runs the other way from the site's, by route ID, as a script expression. */
export function routeDirectionsJs(state: ProjectState, indent = ''): string {
  return JSON.stringify(Object.fromEntries(derived(state, 'routeDirections', routeDirections)), null, '\t').replace(/\n/g, '\n' + indent);
}

/**
 * What the site says on its own (the skip link, the menu button, a form's progress) in every language its pages are
 * in, with the way components get the wording for the page they are on. The site's layout tells the components
 * below it which language that is (speak); a component shown without the layout, as in the editor's preview of one
 * component, speaks the site's language.
 */
/**
 * Home in each language the site's pages are in, where Home has a published version in it other than the default
 * Home: by the language's code in lower case, as the site's layout names a page's language (issue #1845). The shared
 * header's brand leads there from a page in that language, and to the default Home from every other page.
 */
export function homeRoutes(state: ProjectState): Record<string, string> {
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  const versions = home ? translationVersions(state, home) : [];
  const out: Record<string, string> = {};
  if (!home || !versions.length) return out;
  for (const code of [siteLanguage(state.site), ...languagesByRoute(state).map(([, language]) => language)]) {
    const version = versions.find((v) => languageKey(v.language) === languageKey(code));
    if (version && version.route !== home.route) out[code.toLowerCase()] = version.route;
  }
  return out;
}

/** A language section of the website: a published version of Home other than the default Home, at its own address. */
export interface LanguageSection {
  /** The version's route ("/ar"): every address under it is in the section. */
  route: string;
  /** Its language, as the page names it. */
  language: string;
  /** The way its text runs. */
  dir: TextDirection;
}

/**
 * The website's language sections (LanguageSection), deepest first, so the first one an address is under is the one it
 * belongs to: a missing address there gets the not-found page in the section's language, leading to its Home (#1910).
 * Only a translated Home makes a section: a translated page elsewhere says nothing about the addresses beside it, and
 * a version of Home at the root is the default Home's own place, which every other address is under.
 */
export function notFoundLanguageSections(state: ProjectState): LanguageSection[] {
  return homeSections(state).map((s) => ({ route: s.route, language: s.language, dir: pageDirection(state.site, state.pages[s.pageId]) }));
}

/** notFoundLanguageSections as a file depends on it: on the list alone. */
export const languageSections = (state: ProjectState) => derived(state, 'notFoundLanguageSections', notFoundLanguageSections);

/** The languages visitor-text.js has wording for, by lower-case code, sorted: the site's and every page's. */
export function visitorTextCodes(state: ProjectState): string[] {
  return [
    ...new Set([siteLanguage(state.site), ...languagesByRoute(state).map(([, language]) => language)].map(visitorTextLanguage))
  ].sort();
}

const withoutKeys = <T extends object>(o: T, keys: string[]): Partial<T> =>
  keys.length ? (Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as Partial<T>) : o;

export function generateVisitorTextJs(state: ProjectState): string {
  const site = siteLanguage(state.site);
  const codes = visitorTextCodes(state);
  // The Light/Dark switch's name goes only to a site that has the switch, and the consent banner's words only to a site
  // that shows it.
  const toggle = usesThemeToggle(state);
  // So do the words of a form's Turnstile check, to a site with a form that shows one.
  // So does the language selector's, to a site that shows one.
  // And the cart's and the storefront's, to a site that sells.
  const dropped = [
    ...(toggle ? [] : ['themeToggle']),
    ...(showsConsent(state) ? [] : CONSENT_KEYS),
    // And the words an embedded widget says while it waits for the visitor's yes, to a site with one that waits (#5511).
    ...(showsConsent(state) && widgetHosts(state).length ? [] : ['embedConsent']),
    ...(showsTurnstile(state) ? [] : TURNSTILE_KEYS),
    ...(usesLanguageSelector(state) ? [] : ['languages']),
    ...(sellsOnline(state) ? [] : [...CART_TEXT_KEYS, ...VISITOR_TEXT_KEYS.filter((k) => k.startsWith(STOREFRONT_TEXT_PREFIX))])
  ];
  const resolved = codes.map((code) => [code, resolveVisitorText(state.site, code)] as const);
  const text = Object.fromEntries(resolved.map(([code, { words }]) => [code, withoutKeys(words, dropped)]));
  const english = Object.fromEntries(
    resolved.map(([code, r]) => [code, r.english.filter((key) => !dropped.includes(key))] as const).filter(([, keys]) => keys.length)
  );
  const home = derived(state, 'homeRoutes', homeRoutes);
  const search = searchPageRoutes(state);
  return `// Generated by SiteOrigin Builder from siteorigin/site.json and siteorigin/pages/*.json. What the site says on its
// own, around its content, in each language its pages are in. Site settings > Visitor text and not-found page > Visitor text changes the wording.
import { getContext, setContext } from 'svelte';

/** The site's language, which pages without a language of their own are in. */
const SITE = ${js(visitorTextLanguage(site))};

/** The wording in each language, by lower-case language code. */
const TEXT = ${JSON.stringify(text, null, '\t')};

/** The pieces of each language's wording that are English, because the site has no wording of that language for them. */
const ENGLISH = ${JSON.stringify(english)};

/** Home in each language it has a version in besides the default Home, by lower-case language code. */
const HOME = ${JSON.stringify(home, null, '\t')};

/**
 * The page that searches the site for the words in its address ("?q="), where the header's search link leads, or null;
 * and, by lower-case language code, the one for visitors reading each language that has its own.
 */
const SEARCH = ${js(search.route)};
const SEARCH_IN = ${JSON.stringify(search.languages, null, '\t')};

/**
 * The website's language sections, deepest first: the address of each version of Home besides the default Home, with
 * its language and the way that runs. A missing address under one is in its section (missingSection).
 */
const SECTIONS = ${JSON.stringify(languageSections(state), null, '\t')};

const LANGUAGE = 'siteorigin:visitor-language';
const AROUND = 'siteorigin:language-around';
const MISSING = 'siteorigin:missing-section';

/** Makes the components below the caller speak the language \`language()\` gives. The site's layout calls it. */
export function speak(language) {
	setContext(LANGUAGE, language);
}

/**
 * Tells the components below the caller that the markup around them says it is in the language \`language()\` gives,
 * or in the page's while it gives none: a shared header or footer in the site's language on a page in another
 * (ShellLanguage.svelte).
 */
export function speakAround(language) {
	setContext(AROUND, language);
}

/**
 * The wording for the page a component is on, as a function to call wherever the wording is used, so it follows the
 * visitor from page to page. Like getContext, visitorText() itself is called while the component starts.
 */
export function visitorText() {
	const language = getContext(LANGUAGE);
	return () => TEXT[current(language)];
}

/**
 * The language a piece of the wording is in when it is not the one the markup around it says: 'en' for a piece in
 * English on a page in another language, the page's language for its wording inside a shared header in the site's
 * language (speakAround), to mark it with (lang={textLang('menu')}); and undefined otherwise, which leaves the
 * attribute out. \`around()\` gives that language instead, for markup outside the components (the theme switch).
 * Called while the component starts, like visitorText().
 */
export function visitorTextLang(around = getContext(AROUND)) {
	const language = getContext(LANGUAGE);
	return (key) => {
		const code = current(language);
		const said = ENGLISH[code]?.includes(key) ? 'en' : code;
		const declared = around?.();
		return said === (declared ? String(declared).toLowerCase() : code) ? undefined : said;
	};
}

/**
 * The address of Home for the page a component is on, as a function to call wherever it is used, so it follows the
 * visitor from page to page: Home in the page's language when it has a version in it, and the default Home otherwise.
 * Called while the component starts, like visitorText(); the address goes through resolve() from $app/paths.
 */
export function visitorHome() {
	const language = getContext(LANGUAGE);
	return () => {
		const code = String(language?.() ?? SITE).toLowerCase();
		return Object.hasOwn(HOME, code) ? HOME[code] : '/';
	};
}

/**
 * The address of the search page for the page a component is on (structured-data.ts searchPageRoutes), as a function to
 * call wherever it is used, so it follows the visitor from page to page: the search page in the page's language when
 * the site has one, else the first page in site order that shows a search reading the words in its address, or null
 * while there is none. Called while the component starts, like visitorText(); the address goes through resolve()
 * from $app/paths.
 */
export function visitorSearch() {
	const language = getContext(LANGUAGE);
	return () => {
		const code = String(language?.() ?? SITE).toLowerCase();
		return Object.hasOwn(SEARCH_IN, code) ? SEARCH_IN[code] : SEARCH;
	};
}

/**
 * The language the page's wording is in, by lower-case code, as a function to call wherever it is used. Called while
 * the component starts, like visitorText().
 */
export function visitorLanguage() {
	const language = getContext(LANGUAGE);
	return () => current(language);
}

/**
 * The site's layout: \`show(section)\` is called by the not-found page with the language section the missing address is
 * in, to show the page around it in that section's language, and with null once the page has gone.
 */
export function hearMissing(show) {
	setContext(MISSING, show);
}

/**
 * The not-found page: a function that tells the site's layout which language section the missing address is in (or
 * null). Called while the component starts, like visitorText(); does nothing outside the layout.
 */
export function tellMissing() {
	const show = getContext(MISSING);
	return (section) => show?.(section);
}

/** An address segment as the page's route names it: decoded, or as it is when it is not valid percent-encoding. */
function segment(part) {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/**
 * The language section (from SECTIONS) a missing address is in, or null: the deepest whose address, as \`resolve\`
 * gives it under the site's root, starts the path whole segment by whole segment. \`/ar-news/x\` is not under \`/ar\`.
 */
export function missingSection(pathname, resolve) {
	// Only the slashes at either end are dropped (and a leading "." of an address relative to the page): an empty
	// segment inside the path (\`/ar//eg/\`) is part of the address, as the host has it.
	const parts = (path) => String(path).replace(/^[.]?[/]+|[/]+$/g, '').split('/').map(segment);
	const path = parts(pathname);
	for (const section of SECTIONS) {
		const prefix = parts(resolve(section.route));
		if (prefix.length <= path.length && prefix.every((part, i) => part === path[i])) return section;
	}
	return null;
}

/** The language whose wording the page uses: its own, or the site's when the site has none in it. */
function current(language) {
	const code = String(language?.() ?? SITE).toLowerCase();
	return Object.hasOwn(TEXT, code) ? code : SITE;
}

/** Wording with each {name} in it replaced by that value. What goes in is never read for names itself. */
export function fill(text, values) {
	return text.replace(/\\{(\\w+)\\}/g, (whole, name) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}

/**
 * Wording filled in as fill() does, in pieces: its own words, and each value with the name it filled, so markup can
 * set a value apart (in a <bdi>, to keep its own direction).
 */
export function fillParts(text, values) {
	const parts = [];
	let at = 0;
	for (const match of text.matchAll(/\\{(\\w+)\\}/g)) {
		if (!Object.hasOwn(values, match[1])) continue;
		if (match.index > at) parts.push({ text: text.slice(at, match.index) });
		parts.push({ text: String(values[match[1]]), name: match[1] });
		at = match.index + match[0].length;
	}
	if (at < text.length) parts.push({ text: text.slice(at) });
	return parts;
}
`;
}

/**
 * The versions a page's alternate-language links name, in its head and in the sitemap alike: the published versions
 * that search engines may list, each naming the same set (itself among them), then `x-default` naming the version in
 * the site's language when that one is among them. A version hidden from search engines, a copy of another address,
 * or one under a path robots.txt closes to every crawler is named by none, and a page that is one lists none, so a set left with one version has no links, and a set whose
 * listed versions clash on language has none either.
 */
export function pageAlternates(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  const searchable = (id: string) => {
    const meta = pageMetadata(state, id);
    // A version under a path robots.txt closes is one no crawler may fetch, so no other version points crawlers to it.
    return (
      !!meta &&
      !meta.noindex &&
      !siteNoindex(state.site) &&
      (!meta.url || sameAddress(meta.canonical, meta.url)) &&
      !routeClosed(state, meta.route)
    );
  };
  if (!searchable(page.id)) return [];
  const members = distinctVersions(publishedVersions(state, page).filter((m) => searchable(m.pageId)));
  const fallback = members.find((m) => languageKey(m.language) === languageKey(siteLanguage(state.site)));
  return fallback ? [...members, { ...fallback, language: 'x-default' }] : members;
}

/** One version, in one language, of a collection's index, of an author's archive in it or of an entry's page. */
export interface CollectionVersion {
  language: string;
  route: string;
  /**
   * What it is a version of: `collection:<id>` for a collection's index, `author:<collection ID>:<author ID>` for an
   * author's archive in it (#4333), `entry:<id>` for an entry's page.
   */
  key: string;
}

/**
 * The published versions of each linked collection's index and of each linked entry's page, by the key of each version
 * (CollectionVersion): every version of its set, itself among them, in the order of the collections' IDs. A collection
 * without an index, a draft entry and an entry without a page of its own are none, and a set left without two versions
 * that can name each other (as for pages, no two in one language) has none.
 */
export function collectionVersions(state: ProjectState): Record<string, CollectionVersion[]> {
  // Most sites link none: nothing to work out, and an index is looked for only where a collection is linked.
  const collections = Object.values(state.collections ?? {});
  const linkedCollections = collections.some((c) => !!c?.settings && !!translationGroup(c.settings));
  const linkedEntries = collections.some((c) =>
    Object.values(c?.entries ?? {}).some((e) => !!e && typeof e === 'object' && !!translationGroup(e))
  );
  if (!linkedCollections && !linkedEntries) return {};
  const sets = new Map<string, CollectionVersion[]>();
  const add = (set: string, v: CollectionVersion) => sets.set(set, [...(sets.get(set) ?? []), v]);
  if (linkedCollections) {
    const indexes = collectionIndexRoutes(state);
    for (const id of Object.keys(state.collections).sort()) {
      const settings = state.collections[id]?.settings;
      const group = settings && translationGroup(settings);
      if (group && Object.hasOwn(indexes, id))
        add(`collection\n${group}`, { language: collectionLanguage(state, settings), route: indexes[id], key: `collection:${id}` });
    }
    // Each author's archive in the linked collections that have one for them (#4333), the first page of each.
    for (const a of siteArchives(state)) {
      const settings = a.authorId && a.page === 1 ? state.collections[a.collectionId]?.settings : undefined;
      const group = settings && translationGroup(settings);
      if (group)
        add(`author\n${group}\n${a.authorId}`, {
          language: collectionLanguage(state, settings),
          route: a.route,
          key: `author:${a.collectionId}:${a.authorId}`
        });
    }
  }
  if (linkedEntries)
    for (const { collection, entry, route } of siteEntries(state)) {
      const group = translationGroup(entry);
      if (group && !isDraftEntry(entry))
        add(`entry\n${group}`, { language: collectionLanguage(state, collection.settings), route, key: `entry:${entry.id}` });
    }
  const out: Record<string, CollectionVersion[]> = {};
  for (const members of sets.values()) {
    const versions = distinctVersions(members);
    for (const m of versions) out[m.key] = versions;
  }
  return out;
}

/** collectionVersions as a file depends on it: on the sets alone, not on every entry that goes into them. */
export const collectionVersionsOf = (state: ProjectState): Record<string, CollectionVersion[]> =>
  derived(state, 'collectionVersions', collectionVersions);

/**
 * The versions a collection's index (`collection:<id>`) or an entry's page (`entry:<id>`) names in its alternate-language
 * links, in its head and in the sitemap alike, as pageAlternates has them for a page: the versions search engines may
 * list, then `x-default` naming the one in the site's language when that one is among them.
 */
export function collectionAlternates(
  state: ProjectState,
  key: string,
  /** The site's translation sets, when a caller asking for many keys has worked them out once (the sitemap). */
  versionsOf: () => Record<string, CollectionVersion[]> = () => collectionVersionsOf(state)
): CollectionVersion[] {
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  // One that is linked to nothing names nothing: the site's versions are not worked out for it.
  const found = kind === 'entry' ? findEntry(state, id) : undefined;
  // An author's archive is linked with its collection (`<collection ID>:<author ID>`).
  const collectionId = kind === 'author' ? id.slice(0, id.indexOf(':')) : id;
  const linked =
    kind === 'entry'
      ? !!found && !!translationGroup(found.entry)
      : Object.hasOwn(state.collections ?? {}, collectionId) && !!translationGroup(state.collections[collectionId].settings);
  if (!linked) return [];
  const versions = versionsOf();
  const all = Object.hasOwn(versions, key) ? versions[key] : undefined;
  if (!all) return [];
  const searchable = (v: CollectionVersion) => {
    if (!v.key.startsWith('entry:')) return !routeClosed(state, v.route);
    const entryId = v.key.slice('entry:'.length);
    const at = v.key === key ? found : findEntry(state, entryId);
    const meta = at && entryMetadata(state, at.collection.settings.id, entryId, v.route);
    return !!meta && !meta.noindex && (!meta.url || sameAddress(meta.canonical, meta.url)) && !routeClosed(state, meta.route);
  };
  if (!searchable(all.find((v) => v.key === key)!)) return [];
  const members = distinctVersions(all.filter(searchable));
  const fallback = members.find((m) => languageKey(m.language) === languageKey(siteLanguage(state.site)));
  return fallback ? [...members, { ...fallback, language: 'x-default' }] : members;
}

/** A collection's index's or an entry's alternate-language links, as its head names them while the site has a public URL. */
export function collectionAlternateTags(state: ProjectState, key: string): string[] {
  const base = publicUrl(state.site);
  return base
    ? collectionAlternates(state, key).map(
        (alt) => `\t<link rel="alternate" hreflang=${js(alt.language)} href={${js(base + routeUrl(alt.route))}} />`
      )
    : [];
}
