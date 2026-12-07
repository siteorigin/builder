/**
 * The shared SEO contract: what a page or collection entry tells search engines and link previews, which of the
 * website's outputs include it, and the findings an SEO audit reports. The generator resolves documents
 * (generator/seo-metadata.ts) and builds their linked structured data (generator/seo-graph.ts); the engine audits a
 * project (pipeline/seo-audit.ts). Everything here is plain data, so the editor, the export and the AI tools read the
 * same answer.
 */
import type { ArchiveTerm } from './archives';
import type { AssetRecord, SiteDoc } from './types';
import type { Diagnostic, EditorDestination } from './api';

/**
 * Whether the whole site asks search engines not to list it (SiteDoc.noindex, Site visibility): every page, entry and
 * archive says noindex, and the sitemap and the files for AI agents are left out. Each document's own setting is kept.
 * It is the whole site's (Public's) setting: the holding website a held site delivers carries the holding modes' own
 * (generator/holding.ts holdingState, shared/site-visibility.ts visibilityNoindex). A Password protected site (#2618),
 * delivered whole, says the setting it shares with them: on unless the author turned it off (holdingPage.noindex).
 */
export const siteNoindex = (site: Partial<Pick<SiteDoc, 'noindex' | 'visibility' | 'holdingPage'>> | undefined): boolean =>
  site?.visibility === 'password' ? site.holdingPage?.noindex !== false : site?.noindex === true;

/** A document of the website that has metadata of its own: a page, or a collection entry. */
export type SeoSubject = { kind: 'page'; pageId: string } | { kind: 'entry'; collectionId: string; entryId: string };

/**
 * Which of the website's outputs a document belongs in: the rule each output follows, so features that add to an
 * output read one answer.
 */
export interface SeoVisibility {
  /** The website has a page for it: not a draft, and its address is its own. */
  website: boolean;
  /** Search engines may list it: on the website and not `noindex`. */
  indexable: boolean;
  /**
   * The sitemap lists it: indexable, with a public URL to list it at, and that URL its own canonical address (one whose
   * canonical URL names another address is a copy, and sitemaps list the original).
   */
  sitemap: boolean;
  /** The site's own search may find it: on the website and not hidden from site search. */
  siteSearch: boolean;
  /** It may carry the connected structured data graph: indexable, with a public URL to name it by. */
  jsonLd: boolean;
  /**
   * AI agents are told of it (llms.txt, llms-full.txt and its Markdown copy, see shared/llms.ts): indexable, and not a
   * copy of another address (its canonical URL is its own), whether or not the site has a public URL. The site's
   * settings decide which of those files there are.
   */
  llms: boolean;
}

/**
 * Where a document's sharing image comes from: a page's own choice, an entry's featured image, a record's picture field
 * in its place (its card picture, #4124), the site's, or nowhere.
 */
export type SeoImageSource = 'own' | 'featured' | 'field' | 'site' | 'none';

/**
 * Where a document's description comes from: words written for it (a page's or entry's own, a collection's or term's
 * own description), an entry's excerpt, the site's description in its language, or a sentence the website writes for
 * an archive that has none.
 */
export type SeoDescriptionSource = 'own' | 'excerpt' | 'site' | 'written';

/** What one document says about itself, with every fallback applied, and where it is published. */
export interface EffectiveSeo {
  subject: SeoSubject;
  /** Its address within the site ("/about/"). */
  route: string;
  /** The public URL it is reached at (the site's public URL and its route), when the site has one. */
  url: string | null;
  /**
   * The address search engines are told is its own, which its page's canonical link and og:url name: the author's
   * canonical override when it is a valid one, else its public URL.
   */
  canonical: string | null;
  /** The browser title. */
  title: string;
  /** The title a link preview shows (an entry's own title, unbranded, when it has no SEO title). */
  socialTitle: string;
  /** Its own description, else the one it falls back to; empty when there is none. */
  description: string;
  /** Where that description comes from. */
  descriptionSource: SeoDescriptionSource;
  /** The language it is written in, as a code. */
  language: string;
  /** The sharing image chosen for it, whether or not the library still has it. */
  imageId: string | null;
  /** That image, when the library has it as a picture. */
  image: AssetRecord | undefined;
  imageSource: SeoImageSource;
  /** The public URL of that image, when the site has a public URL and the image is in the library. */
  imageUrl: string | null;
  /** What that image shows, for people who cannot see it: the library's suggested description, else its own. */
  imageAlt: string;
  /** The publication date (YYYY-MM-DD) of an entry; null for anything else. */
  published: string | null;
  /** When it was last revised (YYYY-MM-DD), as the author states it; null when no valid date is given. */
  modified: string | null;
  /** Who wrote it, as written: an entry's author. Empty when nobody is named, and for pages. */
  author: string;
  /** The label of an entry's first category: the section of the site it belongs to. Empty for pages. */
  section: string;
  /** The labels of an entry's tags, in the order they were assigned. None for pages. */
  tags: string[];
  draft: boolean;
  noindex: boolean;
  searchHidden: boolean;
  visibility: SeoVisibility;
}

/**
 * One page of a collection's index or of a category's, tag's or author's archive (shared/archives.ts), at its address. It is no
 * document of its own: what it says comes from its collection, its category or tag, its author and the site, and nothing in the editor resolves or audits
 * it as a page or an entry. The generator writes its `<head>` and structured data from it (generator/seo-metadata.ts).
 */
export type ArchiveSubject = {
  kind: 'archive';
  collectionId: string;
  term?: ArchiveTerm;
  /** The author whose archive it is (#4333); absent on an index and a term's archive. */
  authorId?: string;
  page: number;
  pages: number;
  route: string;
};

/** What an archive page says about itself, as EffectiveSeo says it of a page or an entry. */
export type ArchiveSeo = Omit<EffectiveSeo, 'subject'> & { subject: ArchiveSubject };

/** The groups SEO findings are told apart by, in the order they are shown. */
export const SEO_PILLARS = ['technical', 'entity', 'agentic', 'content', 'social'] as const;
export type SeoPillar = (typeof SEO_PILLARS)[number];

/**
 * One thing an SEO audit found. It is a Diagnostic, so it is told apart from others (and from the same finding on a
 * later run) as diagnostics are, and it says where it is fixed as export notes do.
 */
export interface SeoFinding extends Diagnostic {
  pillar: SeoPillar;
  /** Why it matters, in a sentence or two the author (or the AI) can act on. `message` names the problem itself. */
  explanation: string;
  /** Whether the AI has an edit that can fix it from what the project holds. It grants nothing on its own. */
  aiFixable: boolean;
  /** Where the author fixes it, when one place does. */
  destination?: EditorDestination;
}

/** Text as search engines measure and compare it: whitespace collapsed and trimmed, composed. Anything else is no text. */
export function seoText(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
}

/** The most characters a canonical URL keeps. */
export const CANONICAL_URL_MAX = 2000;

/** A canonical URL as checked: the address to store ("" when none is set), or why it can't be used. */
export type CanonicalUrlCheck = { ok: true; url: string } | { ok: false; message: string };

/**
 * Check an address typed as a page's or an entry's canonical URL: an absolute http(s) URL with a host, which may be
 * on another site, with no user name, password or "#" part. Gives back the address as browsers write it
 * ("HTTPS://Example.com/a" -> "https://example.com/a").
 */
export function checkCanonicalUrl(input: string): CanonicalUrlCheck {
  const refuse = (message: string): CanonicalUrlCheck => ({ ok: false, message });
  const text = input.trim();
  if (!text) return { ok: true, url: '' };
  if (text.length > CANONICAL_URL_MAX) return refuse(`The canonical URL can be at most ${CANONICAL_URL_MAX} characters.`);
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return refuse('The canonical URL can’t contain spaces or control characters.');
  if (text.includes('\\')) return refuse('Use “/” rather than “\\” in the canonical URL.');
  if (!/^https?:\/\//i.test(text)) return refuse('The canonical URL must be a full address starting with https:// (or http://).');
  // Checked as typed, before the parser repairs it: "https:///articles/" would become the host "articles".
  if (!/^https?:\/\/[^/?#]/i.test(text)) return refuse('The canonical URL needs a host name after https://, such as https://example.com/.');
  if (text.includes('#')) return refuse('Leave the “#” part out of the canonical URL.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse(`“${text.slice(0, 80)}” is not an address browsers can open.`);
  }
  if (!url.hostname) return refuse('The canonical URL needs a host name after https://, such as https://example.com/.');
  if (url.username || url.password || /^https?:\/\/[^/?#]*@/i.test(text))
    return refuse('Leave the user name and password out of the canonical URL.');
  // Letters in another script are stored encoded, which makes the address longer than it was typed.
  if (url.href.length > CANONICAL_URL_MAX)
    return refuse(`The canonical URL can be at most ${CANONICAL_URL_MAX} characters once its letters are encoded for the web.`);
  return { ok: true, url: url.href };
}

/** A stored canonical URL when it is a valid one, as it is written; null for anything else (a hand-edited value). */
export function storedCanonical(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const check = checkCanonicalUrl(value);
  return check.ok && check.url ? check.url : null;
}

/**
 * A language code as Open Graph writes a locale, language and territory ("en-AU" -> "en_AU"). A code that names no
 * territory takes its most likely one ("fr" -> "fr_FR", "zh-Hant" -> "zh_TW"); null when none can be told.
 */
export function ogLocale(code: string): string | null {
  try {
    const given = new Intl.Locale(code);
    // A region that is no country ("es-419", Latin America) is no territory Open Graph names: the language's own is.
    const region =
      given.region && /^[A-Z]{2}$/.test(given.region)
        ? given.region
        : new Intl.Locale(given.script ? `${given.language}-${given.script}` : given.language).maximize().region;
    return given.language && region && /^[A-Z]{2}$/.test(region) ? `${given.language.toLowerCase()}_${region}` : null;
  } catch {
    return null;
  }
}

/** The site's X (Twitter) account as `twitter:site` names it ("@studio"), when it is one; null for anything else. */
export function twitterHandle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^@?([A-Za-z0-9_]{1,15})$/.exec(value.trim());
  return m ? `@${m[1]}` : null;
}
