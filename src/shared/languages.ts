import type { Collection, EntryDoc, PageDoc, ProjectState, SiteDoc } from './types';

/** A language code of the shape a page or site accepts: "en", "fr", "en-AU", "zh-Hant-TW". */
export const LANGUAGE_CODE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

export const LANGUAGE_CODE_ERROR = 'Language must be a code such as "en" or "en-AU".';

export function isLanguageCode(value: unknown): value is string {
  return typeof value === 'string' && LANGUAGE_CODE.test(value);
}

/** The site's language as documents declare it; a missing or malformed one reads as English. */
export function siteLanguage(site: Pick<SiteDoc, 'language'>): string {
  return isLanguageCode(site.language) ? site.language : 'en';
}

/** The language a page is written in: its own when it names a valid one, otherwise the site's. */
export function pageLanguage(site: Pick<SiteDoc, 'language'>, page: Pick<PageDoc, 'language'>): string {
  return isLanguageCode(page.language) ? page.language : siteLanguage(site);
}

/** Which way text runs: left to right, or right to left. */
export type TextDirection = 'ltr' | 'rtl';

/** Languages written right to left in their usual script, Arabic's regional varieties under their own codes ("arz", "ary") included (Hebrew and Yiddish also under their old codes). */
const RTL_LANGUAGES = new Set(['ar', 'aao', 'abh', 'abv', 'acm', 'acq', 'acw', 'acx', 'adf', 'aeb', 'aec', 'afb', 'ajp', 'apc', 'apd', 'arb', 'arq', 'ars', 'ary', 'arz', 'auz', 'avl', 'ayh', 'ayl', 'ayn', 'ayp', 'shu', 'ssh', 'bgn', 'haz', 'hnd', 'lki', 'mey', 'jrb', 'aju', 'jye', 'yhd', 'yud', 'arc', 'azb', 'bal', 'bqi', 'ckb', 'dv', 'fa', 'glk', 'he', 'iw', 'ji', 'khw', 'ks', 'lrc', 'mzn', 'nqo', 'pnb', 'prs', 'ps', 'sd', 'sdh', 'skr', 'syr', 'ug', 'ur', 'yi']);
/** Scripts written right to left. A code that names its script ("az-Arab", "ku-Latn") goes the script's way. */
const RTL_SCRIPTS = new Set(['adlm', 'arab', 'aran', 'hebr', 'mand', 'mend', 'nkoo', 'rohg', 'samr', 'syrc', 'thaa', 'yezi']);

/**
 * Languages whose usual script in a region differs from the one it has elsewhere (Unicode's likely subtags):
 * Punjabi in Pakistan is written in Arabic script, Sindhi in India in Devanagari.
 */
const REGION_DIRECTIONS: Record<string, TextDirection> = { 'pa-pk': 'rtl', 'az-ir': 'rtl', 'ku-iq': 'rtl', 'ku-ir': 'rtl', 'uz-af': 'rtl', 'tg-pk': 'rtl', 'kk-cn': 'rtl', 'ky-cn': 'rtl', 'sd-in': 'ltr', 'mey-sn': 'ltr' };

/** The way a language is written: right to left for Arabic, Hebrew and the like, left to right otherwise. */
export function languageDirection(code: string): TextDirection {
  const [primary = '', ...rest] = code.toLowerCase().split('-');
  const script = rest.find((s) => /^[a-z]{4}$/.test(s));
  if (script) return RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
  const region = rest.find((s) => /^([a-z]{2}|\d{3})$/.test(s));
  const regional = region ? REGION_DIRECTIONS[`${primary}-${region}`] : undefined;
  return regional ?? (RTL_LANGUAGES.has(primary) ? 'rtl' : 'ltr');
}

/** The way the site's language runs: the site's own choice when it makes one, otherwise its language's way. */
export function siteDirection(site: Pick<SiteDoc, 'language' | 'direction'>): TextDirection {
  return site.direction === 'ltr' || site.direction === 'rtl' ? site.direction : languageDirection(siteLanguage(site));
}

/**
 * The way a page's text runs. A page in the site's language follows the site, its choice included; a page in
 * another language runs the way that language is written.
 */
export function pageDirection(site: Pick<SiteDoc, 'language' | 'direction'>, page: Pick<PageDoc, 'language'>): TextDirection {
  return directionIn(site, pageLanguage(site, page));
}

/** The way text in a language runs on this site: the site's own way for its language, that language's way otherwise. */
export function directionIn(site: Pick<SiteDoc, 'language' | 'direction'>, language: string): TextDirection {
  return sameLanguage(language, siteLanguage(site)) ? siteDirection(site) : languageDirection(language);
}

/** Language codes are case-insensitive: "en-AU" and "en-au" name the same language. */
export function sameLanguage(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Registered whole tags the platform does not replace itself, with the code the IANA registry prefers. */
const LEGACY_TAGS: Record<string, string> = { 'no-bok': 'nb', 'no-nyn': 'nn', 'zh-hakka': 'hak', 'zh-min-nan': 'nan', 'zh-xiang': 'hsn' };
/** An extended language written after its macrolanguage ("zh-yue"), which the registry prefers alone ("yue"); "zh-min" is no such pair. */
const EXTLANG_PREFIX = /^(?:ar|kok|lv|ms|sgn|sw|uz|zh)-(?=(?!min\b)[a-z]{3}(?:-|$))/;

/**
 * What the versions in a translation set are told apart by: the canonical code in lower case, so a deprecated code
 * ("iw", "in") is the language that replaced it ("he", "id"). A code the platform cannot canonicalize is compared
 * as written. Only translation sets compare this way: the website keeps each code, and the wording filed under it,
 * as the author wrote it (sameLanguage).
 */
export function languageKey(code: string): string {
  const lower = code.toLowerCase();
  const current = (LEGACY_TAGS[lower] ?? lower).replace(EXTLANG_PREFIX, '');
  try {
    return Intl.getCanonicalLocales(current)[0].toLowerCase();
  } catch {
    return current;
  }
}

/** The translation group a page belongs to, if any. Only a string names one. */
export function translationGroup(page: Pick<PageDoc, 'translationGroup'>): string | undefined {
  return typeof page.translationGroup === 'string' && page.translationGroup ? page.translationGroup : undefined;
}

/** Every page in a translation group, in page order (pages missing from the order last). */
export function translationMembers(state: Pick<ProjectState, 'site' | 'pages'>, group: string): PageDoc[] {
  const ordered = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id));
  const listed = new Set(ordered);
  const rest = Object.keys(state.pages).filter((id) => !listed.has(id));
  return [...ordered, ...rest].map((id) => state.pages[id]).filter((p) => p && translationGroup(p) === group);
}

/** The other versions of a page in other languages, in page order. */
export function translationPeers(state: Pick<ProjectState, 'site' | 'pages'>, page: PageDoc): PageDoc[] {
  const group = translationGroup(page);
  return group ? translationMembers(state, group).filter((p) => p.id !== page.id) : [];
}

/** Whether a page is the Home page, or the Home page in another language: a version in the Home page's translation group. */
export function isHomeVersion(state: Pick<ProjectState, 'site' | 'pages'>, pageId: string): boolean {
  if (pageId === state.site.homePageId) return true;
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  const group = home && translationGroup(home);
  return !!group && Object.hasOwn(state.pages, pageId) && translationGroup(state.pages[pageId]) === group;
}

/** A language section of the website: a published version of Home other than the default Home, at its own address. */
export interface HomeSection {
  /** The version's route ("/ar"): every address under it is in the section. */
  route: string;
  /** Its language, as the page names it. */
  language: string;
  /** The version's page. */
  pageId: string;
}

/** The segments of a route, as an address under it starts with them. */
const routeSegments = (route: string) => route.split('/').filter(Boolean);

/**
 * The website's language sections (HomeSection), deepest first, so the first one an address is under is the one it
 * belongs to. Only a translated Home makes a section, and only while its set of versions can name each other (each
 * published, no two in one language): a version of Home at the root is the default Home's own place, which every
 * other address is under.
 */
export function homeSections(state: Pick<ProjectState, 'site' | 'pages'>): HomeSection[] {
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  const group = home && translationGroup(home);
  if (!home || !group) return [];
  const members = [...new Set(translationMembers(state, group))].filter((p) => state.site.pageOrder.includes(p.id) && !(p.draft === true && p.id !== state.site.homePageId));
  if (members.length < 2 || new Set(members.map((p) => languageKey(pageLanguage(state.site, p)))).size < members.length) return [];
  return members
    .filter((p) => p.route !== home.route && routeSegments(p.route).length > 0)
    .map((p) => ({ route: p.route, language: pageLanguage(state.site, p), pageId: p.id }))
    .sort((a, b) => routeSegments(b.route).length - routeSegments(a.route).length || (a.route < b.route ? -1 : a.route > b.route ? 1 : 0));
}

/** What a collection's language is read from: its own, and the address its pages are under. */
type CollectionPlace = { language?: unknown; route?: unknown } | undefined;

/**
 * The language a collection's index, archives and entries are written in: its own when it names a valid one, else that
 * of the deepest language section (a translated Home) its address is under, else the site's.
 */
export function collectionLanguage(state: Pick<ProjectState, 'site' | 'pages'>, settings: CollectionPlace): string {
  if (settings && isLanguageCode(settings.language)) return settings.language;
  return inheritedCollectionLanguage(state, settings);
}

/** The language a collection without one of its own is in: its address's language section's, else the site's. */
export function inheritedCollectionLanguage(state: Pick<ProjectState, 'site' | 'pages'>, settings: CollectionPlace): string {
  const route = settings?.route;
  if (typeof route === 'string') {
    const own = routeSegments(route.toLowerCase());
    for (const s of homeSections(state)) {
      const section = routeSegments(s.route.toLowerCase());
      if (section.length <= own.length && section.every((seg, i) => seg === own[i])) return s.language;
    }
  }
  return siteLanguage(state.site);
}

/** The way a collection's text runs: the site's own way for its language, that language's way otherwise. */
export function collectionDirection(state: Pick<ProjectState, 'site' | 'pages'>, settings: CollectionPlace): TextDirection {
  return directionIn(state.site, collectionLanguage(state, settings));
}

/** The collections in a translation group, by ID. */
export function collectionTranslationMembers(state: Pick<ProjectState, 'collections'>, group: string): Collection[] {
  return Object.keys(state.collections ?? {})
    .sort()
    .map((id) => state.collections[id])
    .filter((c) => c?.settings && translationGroup(c.settings) === group);
}

/** The entries in a translation group, across every collection, by collection ID and then in each one's own order of keys. */
export function entryTranslationMembers(state: Pick<ProjectState, 'collections'>, group: string): Array<{ collection: Collection; entry: EntryDoc }> {
  const out: Array<{ collection: Collection; entry: EntryDoc }> = [];
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[id];
    for (const entry of Object.values(collection?.entries ?? {})) if (entry && typeof entry === 'object' && translationGroup(entry) === group) out.push({ collection, entry });
  }
  return out;
}

/** Two collections, or two entries, of one translation group in the same language: their names, and that language. */
export interface CollectionTranslationClash {
  a: string;
  b: string;
  language: string;
}

/** The first two of `members` (each named and in a language) that are in the same language, if any. */
function firstNamedClash(members: Array<{ name: string; language: string }>): CollectionTranslationClash | null {
  const seen = new Map<string, string>();
  for (const m of members) {
    const key = languageKey(m.language);
    const first = seen.get(key);
    if (first !== undefined) return { a: first, b: m.name, language: m.language };
    seen.set(key, m.name);
  }
  return null;
}

/** Two collections of a translation group in the same language, the first such pair, if any. */
export function collectionTranslationClash(state: Pick<ProjectState, 'site' | 'pages' | 'collections'>, group: string): CollectionTranslationClash | null {
  return firstNamedClash(collectionTranslationMembers(state, group).map((c) => ({ name: String(c.settings.name ?? c.settings.id), language: collectionLanguage(state, c.settings) })));
}

/** Two entries of a translation group in the same language (their collections'), the first such pair, if any. */
export function entryTranslationClash(state: Pick<ProjectState, 'site' | 'pages' | 'collections'>, group: string): CollectionTranslationClash | null {
  return firstNamedClash(entryTranslationMembers(state, group).map(({ collection, entry }) => ({ name: String(entry.title ?? entry.id), language: collectionLanguage(state, collection.settings) })));
}

/**
 * Every set of linked collections, and of linked entries, with two versions in one language: its first such pair, keyed
 * by what the set is (`collection` or `entry`, and its group key). None for a site that links neither.
 */
export function collectionTranslationClashes(state: Pick<ProjectState, 'site' | 'pages' | 'collections'>): Array<{ key: string; clash: CollectionTranslationClash }> {
  const collections = new Set<string>();
  const entries = new Set<string>();
  for (const c of Object.values(state.collections ?? {})) {
    const group = c?.settings && translationGroup(c.settings);
    if (group) collections.add(group);
    for (const e of Object.values(c?.entries ?? {})) {
      const key = e && typeof e === 'object' ? translationGroup(e) : undefined;
      if (key) entries.add(key);
    }
  }
  const out: Array<{ key: string; clash: CollectionTranslationClash }> = [];
  for (const group of [...collections].sort()) {
    const clash = collectionTranslationClash(state, group);
    if (clash) out.push({ key: `collection\n${group}`, clash });
  }
  for (const group of [...entries].sort()) {
    const clash = entryTranslationClash(state, group);
    if (clash) out.push({ key: `entry\n${group}`, clash });
  }
  return out;
}

/** How a clash of collections or entries reads to the author. */
export function collectionClashMessage(clash: CollectionTranslationClash): string {
  return `“${clash.a}” and “${clash.b}” are translations of each other and would both be in “${clash.language}”. Give one of them its own language, or unlink them.`;
}

/**
 * The pages whose title and language read the same as another's in `pages`: a picker row can't tell them apart by
 * those words, so each shows its address.
 */
export function lookAlikePages(state: Pick<ProjectState, 'site' | 'pages'>, pages: PageDoc[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const p of pages) {
    const key = `${p.title}\u0000${languageKey(pageLanguage(state.site, p))}`;
    seen.set(key, [...(seen.get(key) ?? []), p.id]);
  }
  return new Set([...seen.values()].filter((ids) => ids.length > 1).flat());
}

/** The set a page is in: its group key when another page shares it, so a key left on one page alone counts as none. */
export function linkedGroup(state: Pick<ProjectState, 'site' | 'pages'>, page: PageDoc): string | undefined {
  return translationPeers(state, page).length ? translationGroup(page) : undefined;
}

/** A value from a document, as it reads in a message: hand-written JSON may hold anything. */
export function shownValue(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

/** Two pages of one translation group in the same language. */
export interface TranslationClash {
  group: string;
  a: PageDoc;
  b: PageDoc;
  language: string;
}

/** The first two pages of a set of pages that are in the same language, if any. */
function firstClash(site: Pick<SiteDoc, 'language'>, pages: PageDoc[], group: string): TranslationClash | null {
  const seen = new Map<string, PageDoc>();
  for (const p of pages) {
    const language = pageLanguage(site, p);
    const key = languageKey(language);
    const first = seen.get(key);
    if (first) return { group, a: first, b: p, language };
    seen.set(key, p);
  }
  return null;
}

/** Every translation group with two pages in the same language: its first such pair. */
export function translationClashes(state: Pick<ProjectState, 'site' | 'pages'>): TranslationClash[] {
  const groups = [...new Set(Object.values(state.pages).map((p) => p && translationGroup(p)).filter((g): g is string => !!g))];
  return groups.flatMap((g) => firstClash(state.site, translationMembers(state, g), g) ?? []);
}

/** Two pages of one translation group (or of any group) that are in the same language, the first such pair found. */
export function translationClash(state: Pick<ProjectState, 'site' | 'pages'>, group?: string): TranslationClash | null {
  return group ? firstClash(state.site, translationMembers(state, group), group) : (translationClashes(state)[0] ?? null);
}

/**
 * Whether linking two pages would put two versions in the same language: the pages of both sets, together. A
 * group key no other page shares is no set at all.
 */
export function linkClash(state: Pick<ProjectState, 'site' | 'pages'>, page: PageDoc, other: PageDoc): TranslationClash | null {
  const pages = [page, ...translationPeers(state, page), other, ...translationPeers(state, other)].filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i);
  return firstClash(state.site, pages, translationGroup(page) ?? translationGroup(other) ?? '');
}

/** How a clash reads to the author. */
export function translationClashMessage(clash: Pick<TranslationClash, 'a' | 'b' | 'language'>): string {
  return `“${clash.a.title}” and “${clash.b.title}” are translations of each other and would both be in “${clash.language}”. Give one of them its own language, or unlink them.`;
}

/**
 * A document's opening <html> tag, after any doctype, comments and white space before it: what comes before, the tag
 * name as written, its attributes, and the end of the tag. Quoted attribute values may hold anything, ">" included.
 * Each comment ends at its first "-->", so a document without the tag is turned down in one pass.
 */
export const HTML_START = /^((?:\s|<!--(?:(?!-->)[\s\S])*-->|<!doctype[^>]*>)*)<(html)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)(\s*\/?>)/i;

/** One attribute of a tag: the white space before it, its name, and its value as written (with any quotes). */
export const HTML_ATTR = /(\s+)([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

/** An attribute an HTML document's opening <html> tag declares, or null when it declares none. */
function rootAttribute(html: string, attribute: string): string | null {
  // The opening tag is near the start; a page's whole body is never searched.
  const attrs = html.slice(0, 65536).match(HTML_START)?.[3] ?? '';
  for (const [, , name, value] of attrs.matchAll(HTML_ATTR)) if (name.toLowerCase() === attribute) return value === undefined ? '' : value.replace(/^["']|["']$/g, '');
  return null;
}

/** The lang an HTML document's opening <html> tag declares, or null when it declares none. */
export const declaredLanguage = (html: string): string | null => rootAttribute(html, 'lang');

/** The dir an HTML document's opening <html> tag declares, or null when it declares none. */
export const declaredDirection = (html: string): string | null => rootAttribute(html, 'dir');

/**
 * The first page a change of the site's language would put in the language of one of its translations: a page that
 * uses the site language, and another version that names the new language as its own. Sets that already had two
 * versions in one language before are not this change's doing.
 */
export function siteLanguageClash(state: Pick<ProjectState, 'site' | 'pages'>, language: string): TranslationClash | null {
  const key = languageKey(language);
  if (languageKey(siteLanguage(state.site)) === key) return null;
  const groups = [...new Set(Object.values(state.pages).map((p) => p && translationGroup(p)).filter((g): g is string => !!g))];
  for (const group of groups) {
    const members = translationMembers(state, group);
    const named = members.find((p) => isLanguageCode(p.language) && languageKey(p.language) === key);
    const follows = members.find((p) => !isLanguageCode(p.language));
    if (named && follows) return { group, a: named, b: follows, language };
  }
  return null;
}

/** Why the site can't take this language, or null when it can: the engine refuses it, and Site details says so
 *  beside the field before anything is sent. */
export function siteLanguageProblem(state: Pick<ProjectState, 'site' | 'pages'>, language: string): string | null {
  if (!isLanguageCode(language)) return LANGUAGE_CODE_ERROR;
  // Pages that use the site language follow it: none may end up in the language of one of its translations. A set
  // that already had two versions in one language (written by hand) is reported elsewhere and does not stop this.
  const clash = siteLanguageClash(state, language);
  return clash ? `${translationClashMessage(clash)} Pages without a language of their own use the site language.` : null;
}
