import type { PageDoc, SiteDoc } from '@shared/types';
import { checkSiteUrl } from '@shared/public-url';
import {
  isLanguageCode,
  languageDirection,
  pageDirection,
  pageLanguage,
  sameLanguage,
  siteLanguage,
  type TextDirection
} from '@shared/languages';
import { showsNothing } from '@shared/not-found';
import { NOT_FOUND_TEXT_KEYS, ownVisitorTextFor, visitorTextLanguage } from '@shared/visitor-text';
import { ENTITY_KIND_LABELS, isEntityKind } from '@shared/site-identity';
import { languageName } from './VisitorText';

/**
 * Site details' closed heading: where the site lives (its public address's host, without "www.", and the folder it is
 * served from, or that folder alone when only it is set), else who publishes
 * it when the owner has said, else the pictures chosen for it, else its language when that is not the starters' English,
 * else nothing: a new site's starter name and description are not settings of its own.
 */
export function siteDetailsScope(site: Pick<SiteDoc, 'baseUrl' | 'identity' | 'favicon' | 'socialImage' | 'language'>): string | undefined {
  const c = typeof site.baseUrl === 'string' ? checkSiteUrl(site.baseUrl) : null;
  // A folder set alone, or the address with the folder it is served from (#2916): "example.com/handbook".
  if (c?.ok && c.url.startsWith('/')) return c.url;
  if (c?.ok && c.url) {
    try {
      const url = new URL(c.url);
      return url.host.replace(/^www\./i, '') + url.pathname.replace(/\/+$/, '');
    } catch {
      // Checked already; an address URL can't parse says nothing.
    }
  }
  const kind = site.identity && typeof site.identity === 'object' ? (site.identity as { kind?: unknown }).kind : undefined;
  if (isEntityKind(kind)) return ENTITY_KIND_LABELS[kind];
  const favicon = typeof site.favicon === 'string' && site.favicon !== '';
  const social = typeof site.socialImage === 'string' && site.socialImage !== '';
  if (favicon || social) return favicon && social ? '2 images' : favicon ? 'Favicon' : 'Sharing image';
  const language = siteLanguage(site);
  return language.toLowerCase() === 'en' ? undefined : (namedLanguage(language) ?? language);
}

/** Wording of the author's own: text the page shows (not only spaces or invisible characters, which it replaces). */
export const ownWording = (v: unknown): string => (typeof v === 'string' && !showsNothing(v) ? v : '');

/** The not-found page's closed heading: how many of its wordings, in every language, are the author's own, or nothing while none is. */
export function notFoundScope(site: Pick<SiteDoc, 'visitorText'>): string | undefined {
  const all = site.visitorText;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return undefined;
  const codes = new Set(Object.keys(all).filter(isLanguageCode).map(visitorTextLanguage));
  const n = [...codes].reduce((sum, code) => sum + NOT_FOUND_TEXT_KEYS.filter((k) => ownVisitorTextFor(site, code)[k]).length, 0);
  return n ? `${n} changed` : undefined;
}

/**
 * Languages an owner is likely to type by name, checked in this order: a name matches the first whose English name it
 * is, so "French" is fr and "French (Canada)" is fr-CA. Codes outside the list are still typed as codes.
 */
const NAMED_LANGUAGES = [
  'en',
  'en-GB',
  'en-US',
  'en-AU',
  'en-CA',
  'en-NZ',
  'en-IE',
  'en-ZA',
  'en-IN',
  'fr',
  'fr-CA',
  'fr-BE',
  'fr-CH',
  'de',
  'de-AT',
  'de-CH',
  'es',
  'es-MX',
  'es-419',
  'it',
  'pt',
  'pt-BR',
  'pt-PT',
  'nl',
  'nl-BE',
  'sv',
  'da',
  'nb',
  'nn',
  'no',
  'fi',
  'is',
  'pl',
  'cs',
  'sk',
  'sl',
  'hr',
  'sr',
  'bs',
  'hu',
  'ro',
  'bg',
  'el',
  'ru',
  'uk',
  'be',
  'lt',
  'lv',
  'et',
  'ga',
  'cy',
  'mt',
  'sq',
  'mk',
  'tr',
  'ka',
  'hy',
  'az',
  'kk',
  'he',
  'ar',
  'fa',
  'ur',
  'ps',
  'ku',
  'hi',
  'bn',
  'pa',
  'gu',
  'mr',
  'ta',
  'te',
  'kn',
  'ml',
  'si',
  'ne',
  'ja',
  'ko',
  'zh',
  'zh-Hans',
  'zh-Hant',
  'th',
  'vi',
  'id',
  'ms',
  'tl',
  'fil',
  'km',
  'lo',
  'my',
  'mn',
  'af',
  'zu',
  'xh',
  'st',
  'tn',
  'sw',
  'am',
  'yo',
  'ig',
  'ha',
  'so',
  'mi',
  'sm',
  'to',
  'haw',
  'eu',
  'ca',
  'gl',
  'eo',
  'la'
];
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The code for a language typed by its name ("French" → "fr", "french (canada)" → "fr-CA"), or null when the text is a
 * code already or names no language on the list.
 */
export function languageCodeFor(text: string): string | null {
  const typed = fold(text);
  if (!typed || isLanguageCode(text.trim())) return null;
  return NAMED_LANGUAGES.find((code) => fold(languageName(code)) === typed) ?? null;
}

/** A language code with its name, as the site's language is shown: "French (Canada)", or null for a code with no name. */
export function namedLanguage(code: string): string | null {
  if (!isLanguageCode(code)) return null;
  const name = languageName(code);
  return name !== code ? name : null;
}

const runs = (dir: TextDirection) => (dir === 'rtl' ? 'right to left' : 'left to right');

/**
 * What Text direction says under its choice: the way the site's language reads while the choice is Automatic, or that
 * pages in another language keep their own. When the page in the canvas is in another language, it also says which and
 * which way that page reads, so a canvas running the other way from the site's setting is never left unexplained.
 */
export function directionHint(site: Pick<SiteDoc, 'language' | 'direction'>, shown?: Pick<PageDoc, 'title' | 'language'> | null): string {
  const language = siteLanguage(site);
  const explicit = site.direction === 'ltr' || site.direction === 'rtl';
  // One line, and only the direction worth knowing: left to right goes without saying for a left-to-right site. The
  // page open in another language comes first, since it is the one the author is looking at.
  const own = explicit
    ? 'Other-language pages keep their direction'
    : languageDirection(language) === 'rtl'
      ? `${namedLanguage(language) ?? language} · right to left`
      : '';
  if (!shown) return own;
  const page = pageLanguage(site, shown);
  if (sameLanguage(page, language)) return own;
  return `“${shown.title}” (${namedLanguage(page) ?? page}) reads ${runs(pageDirection(site, shown))}`;
}
