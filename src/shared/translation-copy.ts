/**
 * A page's version in another language, made in one step (#4164): a copy of the page in that language, linked to it as
 * a translation, at an address in that language's part of the site. The Add translation dialog suggests and checks the
 * language and address with these before anything is sent, and `page.duplicate` refuses with the same reasons.
 */
import type { PageDoc, ProjectState } from './types';
import { isLanguageCode, languageKey, pageLanguage, translationGroup, translationMembers, translationPeers } from './languages';
import { normalizeRoute, validateRoute } from './routes';
import { routeFolder, routeWithin } from './page-tree';
import { redirectRecords, resolveRedirects } from './redirects';
import { collectionRouteOwner, isDraftEntry } from './collections';

/** The longest language code a page can be given, as its Page language field takes it. */
const TRANSLATION_LANGUAGE_MAX = 20;

/** Why the language or the address of a new version can't be used, said beside the field it is about. */
interface TranslationCopyProblem {
  field: 'language' | 'route';
  message: string;
}

/**
 * A language code by its English name ("es" is "Spanish", "fr-CA" is "French (Canada)", the name the language fields
 * take back), or the code itself when the system doesn't know it.
 */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }).of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}

/** The page and its versions in other languages. */
const pageSet = (state: ProjectState, page: PageDoc) => [page, ...translationPeers(state, page)];

/** The languages a page and its versions are in, compared as translation sets compare them (languageKey). */
export function setLanguageKeys(state: ProjectState, page: PageDoc): Set<string> {
  return new Set(pageSet(state, page).map((p) => languageKey(pageLanguage(state.site, p))));
}

/** Home and its versions in other languages, drafts too: each one heads its language's part of the site. */
function homeVersions(state: ProjectState): PageDoc[] {
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  if (!home) return [];
  const group = translationGroup(home);
  return group ? translationMembers(state, group) : [home];
}

/** The version of Home in `key` (a languageKey), if Home has one. */
const homeIn = (state: ProjectState, key: string) => homeVersions(state).find((p) => languageKey(pageLanguage(state.site, p)) === key);

/** The version of `page` in `key` (a languageKey), if it has one, the page itself aside. */
const versionIn = (state: ProjectState, page: PageDoc, key: string) =>
  translationPeers(state, page).find((p) => languageKey(pageLanguage(state.site, p)) === key);

/**
 * The version of Home in `key` whose address a new page in that language must be under: a published one (a draft heads
 * no part of the website yet, homeSections), below "/", with room under it inside the four levels an address may have.
 */
function enclosingHome(state: ProjectState, key: string): PageDoc | undefined {
  const home = homeIn(state, key);
  const levels = home ? home.route.split('/').filter(Boolean).length : 0;
  return home && home.draft !== true && levels > 0 && levels < 4 ? home : undefined;
}

/**
 * The address suggested for `page`'s version in `language`: in that language's part of the site, which starts at the
 * version of Home in that language when there is one, at "/" in Home's own language, and else at a folder named by the
 * language's code ("/es/"). A page inside another goes inside that page's version in the language, when it has one
 * ("/services/design/" is "/es/servicios/design/" once Services is "/es/servicios/"). Otherwise the page keeps its place
 * inside its own language's part: "/about/" and the French "/fr/about/" are "/es/about/" in Spanish. A version of Home
 * is the part's own start.
 */
export function translationAddress(state: ProjectState, page: PageDoc, language: string): string {
  const key = languageKey(language.trim());
  const homes = homeVersions(state);
  const inLanguage = homeIn(state, key);
  const base = inLanguage ? inLanguage.route : `/${key}/`;
  if (homes.some((p) => p.id === page.id)) return base;
  const byRoute = new Map(Object.values(state.pages).map((p) => [p.route.toLowerCase(), p]));
  const within = enclosingHome(state, key);
  for (let folder = routeFolder(page.route); folder; folder = routeFolder(folder)) {
    const parent = byRoute.get(folder.toLowerCase());
    // A version of Home starts the page's own language's part, worked out below: no page above it is the page's.
    if (parent && homes.some((h) => h.id === parent.id)) break;
    const twin = parent ? versionIn(state, parent, key) : undefined;
    // A parent's version outside the language's part (moved there before its Home was) is not where the page goes.
    if (twin && (!within || routeWithin(twin.route, within.route))) return `${twin.route}${page.route.slice(folder.length)}`;
  }
  // Where the page sits inside its own language's part: under the deepest version of Home its address is in, else
  // under a folder named by its language's code, else from the top.
  const section = homes.filter((p) => routeWithin(page.route, p.route)).sort((a, b) => b.route.length - a.route.length)[0];
  const segments = page.route.split('/').filter(Boolean);
  const own = languageKey(pageLanguage(state.site, page));
  const rest = section
    ? page.route.slice(section.route.length).split('/').filter(Boolean)
    : segments.length > 1 && languageKey(segments[0]) === own
      ? segments.slice(1)
      : segments;
  return `${base}${rest.map((s) => `${s}/`).join('')}`;
}

/** Why `language` can't be given to a new version of `page`, or null when it can. */
export function translationLanguageProblem(state: ProjectState, page: PageDoc, language: string): string | null {
  const code = language.trim();
  if (!code) return 'Choose the language the new version is in.';
  if (!isLanguageCode(code)) return 'Type a language, such as French, or a code, such as fr-CA.';
  if (code.length > TRANSLATION_LANGUAGE_MAX) return `A language code can be at most ${TRANSLATION_LANGUAGE_MAX} characters.`;
  const key = languageKey(code);
  const twin = pageSet(state, page).find((p) => languageKey(pageLanguage(state.site, p)) === key);
  if (!twin) return null;
  const name = languageName(code);
  return twin.id === page.id ? `“${page.title}” is in ${name} already.` : `“${twin.title}” is already the ${name} version.`;
}

/**
 * The old addresses the website sends visitors on from, in lower case. One that leads nowhere yet, or to a draft, is
 * left out of the website (engine/published-state.ts), so a new page there takes nothing over.
 */
export function liveOldAddresses(state: ProjectState): Set<string> {
  // Home is always published, whatever its document says (engine/published-state.ts).
  const draft = (p: PageDoc) => p.draft === true && p.id !== state.site.homePageId;
  try {
    return new Set(
      resolveRedirects(state, 'website')
        .live.filter((r) => (r.page ? !draft(r.page) : r.entry ? !isDraftEntry(r.entry.entry) : true))
        .map((r) => r.from.toLowerCase())
    );
  } catch {
    // Damaged data the website's old addresses can't be worked out from: every one the project keeps holds its address.
    return new Set(redirectRecords(state).map((r) => r.from.toLowerCase()));
  }
}

/**
 * Why a new page can't be at `route` (as typed), or null when it can. `kept` is liveOldAddresses(state), when the caller
 * has worked it out already: the dialog does once per project state, and checks an address on every key.
 */
export function newPageAddressProblem(state: ProjectState, route: string, kept?: ReadonlySet<string>): string | null {
  if (!route.trim()) return 'A page needs an address.';
  const r = normalizeRoute(route);
  if (r === '/') return 'Only the Home page can be at "/".';
  const invalid = validateRoute(r);
  if (invalid) return invalid;
  const key = r.toLowerCase();
  const owner = Object.values(state.pages).find((p) => p && p.route.toLowerCase() === key);
  if (owner) return `“${owner.title}” already uses ${r}. Choose another address.`;
  const held = collectionRouteOwner(state, r);
  if (held) return `${r} is the address of ${held.label}. Choose another address.`;
  // An old address kept working sends links and bookmarks on: a new page there would take them over unasked.
  if ((kept ?? liveOldAddresses(state)).has(key))
    return `${r} is an old address kept working for links and bookmarks. Choose another address.`;
  return null;
}

/** The first reason a new version of `page` in `language` at `route` can't be made, or null when it can. */
export function translationCopyProblem(
  state: ProjectState,
  page: PageDoc,
  language: string,
  route: string,
  kept?: ReadonlySet<string>
): TranslationCopyProblem | null {
  const lang = translationLanguageProblem(state, page, language);
  if (lang) return { field: 'language', message: lang };
  const addr = newPageAddressProblem(state, route, kept);
  if (addr) return { field: 'route', message: addr };
  // The language's part of the website starts at its version of Home: its pages go under it.
  const home = enclosingHome(state, languageKey(language.trim()));
  const r = normalizeRoute(route);
  if (home && !routeWithin(r, home.route))
    return {
      field: 'route',
      message: `Pages in ${languageName(language.trim())} go under “${home.title}” at ${home.route}. Choose an address that starts with ${home.route}.`
    };
  return null;
}
