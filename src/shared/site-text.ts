/**
 * The site's name and default search description in each of its other languages (#3127). A bilingual site names
 * itself in each language, so a page in Arabic ends its title with the Arabic name and falls back to the Arabic
 * description. The site's own language always uses `SiteDoc.name` and `SiteDoc.description`; another language uses
 * the author's wording for that exact language, then for its primary language ("ar" for "ar-EG"), then the site's own.
 */
import type { ProjectState, SiteDoc, SiteTextFields } from './types';
import { collectionLanguage, isLanguageCode, pageLanguage, siteLanguage } from './languages';
import { hasArchivePages, hasDetailPages } from './collections';
import { TEXT_LIMITS } from './text-limits';

/** The pieces kept per language. */
export const SITE_TEXT_KEYS = ['name', 'description'] as const;
export type SiteTextKey = (typeof SITE_TEXT_KEYS)[number];

/** The longest each piece may be, as the site's own name and description are. */
export const SITE_TEXT_LIMITS: Record<SiteTextKey, number> = { name: TEXT_LIMITS.siteName, description: TEXT_LIMITS.siteDescription };

/** The key a language's wording is kept under: its code in lower case. */
export const siteTextLanguage = (code: string): string => code.toLowerCase();

/** A piece as it is used: trimmed, or empty when it says nothing. */
export function ownSiteText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The author's wording for exactly `language` (keys written by hand in another case count too), pieces that say nothing left out. */
export function ownSiteTextFor(site: Pick<SiteDoc, 'siteText'>, language: string): SiteTextFields {
  const all = site.siteText;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
  const code = siteTextLanguage(language);
  const keys = Object.keys(all)
    .filter((k) => siteTextLanguage(k) === code)
    .sort((a, b) => (a === code ? -1 : b === code ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const out: SiteTextFields = {};
  for (const key of keys) {
    const entry: unknown = all[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    for (const piece of SITE_TEXT_KEYS) {
      const text = ownSiteText((entry as Record<string, unknown>)[piece]);
      if (text && !out[piece]) out[piece] = text;
    }
  }
  return out;
}

/** Whether `language` is the site's own, whose name and description are the site's. */
export const isSiteLanguage = (site: Pick<SiteDoc, 'language'>, language: string) =>
  siteTextLanguage(language) === siteTextLanguage(siteLanguage(site));

/** The author's wording a page in `language` uses for one piece: that language's, then its primary language's; empty when neither has any. */
function localized(site: Pick<SiteDoc, 'language' | 'siteText'>, language: string, piece: SiteTextKey): string {
  if (typeof language !== 'string' || !language || isSiteLanguage(site, language)) return '';
  const code = siteTextLanguage(language);
  const primary = code.split('-')[0];
  return (
    ownSiteTextFor(site, code)[piece] ||
    (primary !== code && !isSiteLanguage(site, primary) ? ownSiteTextFor(site, primary)[piece] : '') ||
    ''
  );
}

/**
 * What a page in `language` uses for one piece while that exact language has none of its own: its primary language's
 * ("ar" for "ar-EG"), else the site's own. Site settings shows it in the empty field.
 */
export function inheritedSiteText(
  site: Pick<SiteDoc, 'name' | 'description' | 'language' | 'siteText'>,
  language: string,
  piece: SiteTextKey
): string {
  const code = siteTextLanguage(language);
  const primary = code.split('-')[0];
  const general = primary !== code && !isSiteLanguage(site, primary) ? ownSiteTextFor(site, primary)[piece] : '';
  const own = piece === 'name' ? site.name : site.description;
  return general || (typeof own === 'string' ? own : '');
}

/** The site's name as a page in `language` shows it: the author's name for that language, else the site's own. */
export function siteNameIn(site: Pick<SiteDoc, 'name' | 'language' | 'siteText'>, language: string): string {
  return localized(site, language, 'name') || (typeof site.name === 'string' ? site.name : '');
}

/** The site's default search description for a page in `language`: the author's for that language, else the site's own. */
export function siteDescriptionIn(site: Pick<SiteDoc, 'description' | 'language' | 'siteText'>, language: string): string {
  return localized(site, language, 'description') || (typeof site.description === 'string' ? site.description : '');
}

/**
 * The site's name in each of `languages` where it is not the site's own, by the code as given: what the generated site
 * looks up by the language of the page it is on. Empty while every one of them uses the site's own name.
 */
export function localizedSiteNames(
  site: Pick<SiteDoc, 'name' | 'language' | 'siteText'>,
  languages: Iterable<string>
): Record<string, string> {
  const own = typeof site.name === 'string' ? site.name : '';
  const out: Record<string, string> = {};
  for (const language of languages) {
    if (Object.hasOwn(out, language)) continue;
    const name = siteNameIn(site, language);
    if (name !== own) out[language] = name;
  }
  return out;
}

/**
 * The languages the site's name and description can be given in besides its own (#3127): the languages its pages and
 * collections with pages are in, then, while there is one, any it already has a name or description for (one no page is
 * in any more, or the primary language a regional one reads from), each once whatever its case. None for a site in one
 * language.
 */
export function otherSiteLanguages(state: Pick<ProjectState, 'site' | 'pages' | 'collections'>): string[] {
  const out: string[] = [];
  const add = (language: string) => {
    if (!isSiteLanguage(state.site, language) && !out.some((l) => siteTextLanguage(l) === siteTextLanguage(language))) out.push(language);
  };
  for (const id of state.site.pageOrder) if (Object.hasOwn(state.pages, id)) add(pageLanguage(state.site, state.pages[id]));
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const settings = state.collections[id]?.settings;
    if (settings && (hasDetailPages(settings) || hasArchivePages(settings))) add(collectionLanguage(state, settings));
  }
  if (!out.length) return out;
  const stored = state.site.siteText;
  if (stored && typeof stored === 'object' && !Array.isArray(stored))
    for (const code of Object.keys(stored).sort())
      if (
        isLanguageCode(code) &&
        !isSiteLanguage(state.site, code) &&
        Object.keys(ownSiteTextFor(state.site, code)).length &&
        !out.some((l) => siteTextLanguage(l) === siteTextLanguage(code))
      )
        out.push(code);
  return out;
}
