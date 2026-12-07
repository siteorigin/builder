import type { PageDoc, ProjectState } from '@shared/types';
import { collectionLanguage, languageDirection, languageKey, pageLanguage, siteLanguage } from '@shared/languages';
import { siteEntries } from '@shared/collections';
import { archivePages } from '@shared/archives';
import { visitorTextLanguage } from '@shared/visitor-text';
// index imports this module too: only its functions are used here, at generation time, never while loading.
import { collectionVersionsOf, routeId, translationVersions } from './index';
import { isDraftPage } from '@engine/published-state';

/**
 * The language switcher (SiteDoc.languageSwitcher): links at the end of the shared header's menu from the page a
 * visitor is on to the same page in each of the site's other languages (its translation set, page.translationGroup),
 * and to that language's Home where the page has no version in it. A language with neither is left out, and so is the
 * page's own. Each link is named in its own language ("Español", "العربية"), as a visitor looking for it reads it.
 */

/** One link of the switcher, as a menu item of the shared header takes it. */
export interface SwitcherLink {
  id: string;
  label: string;
  link: { href: string };
  /** The language the link leads to, so a reader and a crawler know it (Language of Parts, WCAG 3.1.2). */
  lang: string;
  /**
   * The way that language is written. Always set: the link's name is in that language and the header it sits in
   * inherits whatever direction the page, the site's override or a shared header gives, so the name says its own.
   */
  dir: 'ltr' | 'rtl';
  sub?: false;
}

/** Where the switcher leads from each page and language, worked out once for the layout. */
export interface LanguageSwitch {
  /** By route ID, the links of each page with a version in another language. */
  routes: Record<string, SwitcherLink[]>;
  /**
   * By the lower-case code of each language the site's pages are in, the links from a page in it that has no version
   * in another language (and from an entry's, archive's or the not-found page): each other language's Home.
   */
  homes: Record<string, SwitcherLink[]>;
}

/** A language's own name for itself, starting with a capital where its script has them ("Español"), else the code. */
export function nativeLanguageName(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language', languageDisplay: 'standard' }).of(code);
    if (!name || name.toLowerCase() === code.toLowerCase()) return code;
    return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return code;
  }
}

/** The published pages of the site, in page order, each once, without those whose address an archive page has. */
function publishedPages(state: ProjectState, archived: ReadonlySet<string>): PageDoc[] {
  const out: PageDoc[] = [];
  for (const id of new Set(state.site.pageOrder)) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (page && !isDraftPage(state, page) && !archived.has(routeId(page.route))) out.push(page);
  }
  return out;
}

/**
 * Where the switcher leads, for a site whose pages are in more than one language; null for a site in one. `taken` are
 * the item IDs the header's own menu links already have, which no switcher link takes.
 */
export function languageSwitch(
  state: ProjectState,
  archived: ReadonlySet<string>,
  taken: ReadonlySet<string> = new Set()
): LanguageSwitch | null {
  const pages = publishedPages(state, archived);
  // The languages offered, by key, in the order their first page comes in, each named by that page's code.
  const languages = new Map<string, string>();
  for (const page of pages) {
    const code = pageLanguage(state.site, page);
    if (!languages.has(languageKey(code))) languages.set(languageKey(code), code);
  }
  // Then each language a collection's pages are in, by collection ID: its index's, archives' and entries' (#2126).
  const archives = archivePages(state);
  const entries = siteEntries(state);
  const paged = new Set([...archives.map((a) => a.collectionId), ...entries.map((e) => e.collection.settings.id)]);
  const collectionCodes = [...paged].sort().map((id) => collectionLanguage(state, state.collections[id].settings));
  for (const code of collectionCodes) if (!languages.has(languageKey(code))) languages.set(languageKey(code), code);
  if (languages.size < 2) return null;
  // Every destination is one of those pages: a version an archive page has the address of is not where it leads.
  const live = new Set(pages.map((p) => p.id));
  const versionsOf = (page: PageDoc) => translationVersions(state, page).filter((v) => live.has(v.pageId));
  // Each language's Home: the version of Home in it, else, for Home's own language, Home itself.
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  const homes = new Map<string, { route: string; language: string }>();
  if (home) {
    const versions = versionsOf(home);
    for (const v of versions.length ? versions : [{ route: home.route, language: pageLanguage(state.site, home) }])
      if (!homes.has(languageKey(v.language))) homes.set(languageKey(v.language), v);
  }
  // A link's ID: the language's, kept apart from every link the header's menu has of its own.
  const ids = new Map<string, string>();
  const idFor = (key: string) => {
    let id = ids.get(key);
    if (id) return id;
    const base = `so-language-${key}`;
    id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    ids.set(key, id);
    return id;
  };
  const link = (key: string, to: { route: string; language: string }): SwitcherLink => ({
    id: idFor(key),
    label: nativeLanguageName(to.language),
    link: { href: to.route },
    lang: to.language,
    dir: languageDirection(to.language),
    sub: false
  });
  /** The links from a page in the language keyed `own`, to `direct` (its versions, by language key) or to Home. */
  const linksFrom = (own: string, direct: ReadonlyMap<string, { route: string; language: string }>) => {
    const out: SwitcherLink[] = [];
    for (const key of languages.keys()) {
      if (key === own) continue;
      const to = direct.get(key) ?? homes.get(key);
      if (to) out.push(link(key, to));
    }
    return out;
  };
  const switch_: LanguageSwitch = { routes: {}, homes: {} };
  // From every language a page is in (each code it is written as, in lower case, as the layout names it), and the
  // site's own (an entry's or archive's page).
  const codes = new Set(
    [siteLanguage(state.site), ...Object.values(state.pages).map((p) => pageLanguage(state.site, p)), ...collectionCodes].map(
      visitorTextLanguage
    )
  );
  for (const code of [...codes].sort()) switch_.homes[code] = linksFrom(languageKey(code), new Map());
  for (const page of pages) {
    const versions = versionsOf(page);
    if (!versions.length) continue;
    const own = languageKey(pageLanguage(state.site, page));
    const direct = new Map(versions.filter((v) => v.pageId !== page.id).map((v) => [languageKey(v.language), v] as const));
    switch_.routes[routeId(page.route)] = linksFrom(own, direct);
  }
  // A linked collection's pages (every page of its index and of its terms' archives) lead to each other version's
  // index, and a linked entry's page to each other version of it; their other languages to that language's Home. A
  // term has no version of its own in another language: its archive leads to the other version's index.
  const docs = collectionVersionsOf(state);
  const otherVersions = (key: string) => (Object.hasOwn(docs, key) ? docs[key].filter((v) => v.key !== key) : []);
  const from = (keys: string[], language: string, route: string) => {
    // The first key's versions first (a term's own), then the next's (its collection's index) for the languages left.
    const direct = new Map<string, { route: string; language: string }>();
    for (const key of keys)
      for (const v of otherVersions(key)) if (!direct.has(languageKey(v.language))) direct.set(languageKey(v.language), v);
    if (direct.size) switch_.routes[routeId(route)] = linksFrom(languageKey(language), direct);
  };
  // An author's archive leads to the author's in the other versions that have one, then to their indexes (#4333).
  for (const a of archives)
    from(
      [...(a.authorId ? [`author:${a.collectionId}:${a.authorId}`] : []), `collection:${a.collectionId}`],
      collectionLanguage(state, state.collections[a.collectionId].settings),
      a.route
    );
  for (const { collection, entry, route } of entries) from([`entry:${entry.id}`], collectionLanguage(state, collection.settings), route);
  return switch_;
}
