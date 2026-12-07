import type { NotFoundLink, SiteDoc } from './types';
import { languageDirection, siteDirection, siteLanguage, type TextDirection } from './languages';
import {
  builtInVisitorText,
  clipText,
  ownVisitorTextFor,
  resolveVisitorText,
  visitorTextLanguage,
  type NotFoundTextKey
} from './visitor-text';

/**
 * The page visitors see at an address the site does not have. It is built as `404.html` at the root of the
 * website, the file static hosts serve for a missing address, and is never a page of its own in the page list. Its
 * wording is visitor text (notFoundHeading, notFoundMessage, notFoundLinkLabel) in each language the site has: at an
 * address under a translated Home it reads in that Home's language and leads there (generator: notFoundLanguageSections).
 */

/** Its SvelteKit route: page routes cannot contain a dot, so no page or old address can take it. */
export const NOT_FOUND_ROUTE = '/404.html';
/** The file the build writes it to, relative to the website folder. */
export const NOT_FOUND_FILE = '404.html';

/** The page's three pieces of wording, as visitor text keeps them (shared/visitor-text.ts). */
export interface NotFoundCopy {
  heading: string;
  message: string;
  linkLabel: string;
}

/** Which visitor-text piece each part of the page reads. */
export const NOT_FOUND_PIECES: Record<keyof NotFoundCopy, NotFoundTextKey> = {
  heading: 'notFoundHeading',
  message: 'notFoundMessage',
  linkLabel: 'notFoundLinkLabel'
};

/** The page's built-in wording in a language: its own when there is some, English otherwise. */
export function notFoundDefaults(language: string): NotFoundCopy {
  const words = builtInVisitorText(language);
  return { heading: words.notFoundHeading, message: words.notFoundMessage, linkLabel: words.notFoundLinkLabel };
}

/** The built-in English wording. */
export const NOT_FOUND_DEFAULTS: NotFoundCopy = notFoundDefaults('en');

/** Characters that show nothing: spaces, and the zero-width and other invisible formatting characters. */
const INVISIBLE = /^[\s\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]*$/u;

/** Whether text shows nothing at all, so the page uses its built-in wording in its place. */
export const showsNothing = (text: string): boolean => INVISIBLE.test(text);

type Wording = Pick<SiteDoc, 'visitorText'> & Partial<Pick<SiteDoc, 'language' | 'direction'>>;

/**
 * What the page says in `language` (the site's when not given): the author's wording for that language, then for its
 * primary language, then the built-in wording, as for the rest of what the site says (resolveVisitorText). Read
 * defensively, since site.json may have been edited by hand: the link home always has a name visitors can read.
 */
export function notFoundCopy(site: Wording, language = siteLanguage({ language: site.language ?? '' })): NotFoundCopy {
  const { words } = resolveVisitorText(site, language);
  return { heading: words.notFoundHeading, message: words.notFoundMessage, linkLabel: words.notFoundLinkLabel };
}

/** The attributes of a phrase in built-in English, on a page that does not already read as left-to-right English. */
export const NOT_FOUND_ENGLISH = { lang: 'en', dir: 'ltr' } as const;

/**
 * Which of the page's phrases need NOT_FOUND_ENGLISH when it reads in `language`, running `direction` (the site's
 * language and direction when not given): built-in English left unmarked would be taken for the page's language, and
 * on a right-to-left page its punctuation would move. The author's own wording is never marked.
 */
export function notFoundEnglish(site: Wording, language?: string, direction?: TextDirection): Record<keyof NotFoundCopy, boolean> {
  const code = language ?? siteLanguage({ language: site.language ?? '' });
  const runs =
    direction ?? (language === undefined ? siteDirection({ language: code, direction: site.direction }) : languageDirection(code));
  const { english } = resolveVisitorText(site, code);
  const primary = visitorTextLanguage(code).split('-')[0];
  const own = { ...ownVisitorTextFor(site, primary), ...ownVisitorTextFor(site, code) };
  // A language without built-in wording falls back to English (resolveVisitorText lists those pieces); English itself
  // needs marking only where it runs right to left.
  const marked = (key: NotFoundTextKey) => english.includes(key) || (primary === 'en' && runs === 'rtl' && !own[key]);
  return {
    heading: marked(NOT_FOUND_PIECES.heading),
    message: marked(NOT_FOUND_PIECES.message),
    linkLabel: marked(NOT_FOUND_PIECES.linkLabel)
  };
}

/** Where a host's error-document setting must point for a site published under `base` ("" or "/my-site"). */
export const notFoundPath = (base: string) => `${base}/${NOT_FOUND_FILE}`;

/** The most recovery links the page shows after its Home link, and the longest label each can have. */
export const NOT_FOUND_LINKS_MAX = 4;
export const NOT_FOUND_LINK_LABEL_MAX = 60;

/** A recovery link's label as the page shows it: one line, trimmed, within its limit; empty when it shows nothing. */
export function notFoundLinkLabel(label: unknown): string {
  const text = typeof label === 'string' ? clipText(label.replace(/\s+/g, ' ').trim(), NOT_FOUND_LINK_LABEL_MAX).trim() : '';
  return showsNothing(text) ? '' : text;
}

/**
 * The recovery links as stored, read defensively since site.json may have been edited by hand: each with a label that
 * shows something and a page or collection to go to, at most NOT_FOUND_LINKS_MAX of them, in order. Whether each
 * target is still on the website is the generator's to tell.
 */
export function notFoundLinks(site: Pick<SiteDoc, 'notFoundLinks'>): NotFoundLink[] {
  const stored: unknown = site.notFoundLinks;
  if (!Array.isArray(stored)) return [];
  const out: NotFoundLink[] = [];
  for (const row of stored) {
    if (!row || typeof row !== 'object') continue;
    const { label, link } = row as { label?: unknown; link?: { type?: unknown; target?: unknown } };
    const text = notFoundLinkLabel(label);
    if (
      !text ||
      !link ||
      typeof link !== 'object' ||
      (link.type !== 'page' && link.type !== 'collection') ||
      typeof link.target !== 'string' ||
      !link.target
    )
      continue;
    out.push({ label: text, link: { type: link.type, target: link.target } });
    if (out.length === NOT_FOUND_LINKS_MAX) break;
  }
  return out;
}

/** Whether the author asked for the page's search box, read as the setting's switch reads it. */
export const notFoundSearch = (site: Pick<SiteDoc, 'notFoundSearch'>): boolean => site.notFoundSearch === true;
