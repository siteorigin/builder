/**
 * Closed paths in plain words (#4552): the rules Site settings' Crawlers section builds a robots.txt pattern from ("the
 * folder /blog/ and everything inside", "addresses ending with .pdf"), the plain-words reading of a pattern already
 * saved, and which of the website's pages a pattern closes, so a rule never shuts a live page by accident unseen.
 *
 * The policy keeps only the patterns themselves (CrawlerPolicy.disallowPaths): the words are worked out from them.
 */
import { checkCrawlerPath, crawlerPathMatches, isWholeSitePattern } from './crawler-policy';
import type { Checked } from './site-identity';
import { routeUrl } from './routes';

/** The ways a closed path is built: from a page or folder of the site, a piece of its addresses, or robots.txt's own pattern. */
export const CRAWLER_PATH_MODES = ['folder', 'exact', 'starts', 'ends', 'contains', 'pattern'] as const;
export type CrawlerPathMode = (typeof CRAWLER_PATH_MODES)[number];

export const CRAWLER_PATH_MODE_LABELS: Record<CrawlerPathMode, string> = {
  folder: 'Folder and everything inside',
  exact: 'Exact page',
  starts: 'Starts with',
  ends: 'Ends with',
  contains: 'Contains',
  pattern: 'robots.txt pattern'
};

/** What each mode's field asks for, as its placeholder shows it. */
export const CRAWLER_PATH_MODE_PLACEHOLDERS: Record<CrawlerPathMode, string> = {
  folder: '/private/',
  exact: '/thank-you/',
  starts: '/drafts',
  ends: '.pdf',
  contains: 'print',
  pattern: '/*.pdf$'
};

/** Text as robots.txt matches it, character for character: its own "*" and "$" written as escapes, a space as %20. */
const literal = (text: string) => text.replace(/\*/g, '%2A').replace(/\$/g, '%24').replace(/ /g, '%20');
/** A path from the site's root: "/" before it when it has none. One that starts "//" stays so, and is refused. */
const rooted = (text: string) => (text.startsWith('/') ? text : `/${text}`);
/** A piece of an address after the root's "/", as Ends with and Contains match it ("/blog" is "blog"). */
const fragment = (text: string) => text.replace(/^\//, '');

/**
 * The robots.txt pattern a rule in plain words stands for, checked as every closed path is (checkCrawlerPath). Text in
 * the plain-words modes is taken as it is written: a "*" or "$" in it is that character, not robots.txt's wildcard. A
 * folder or a page is named from the site's root, and a page's own address ends with "/", as the site's pages do
 * ("/about/"); Ends with and Contains match text after the root's "/".
 */
export function crawlerPathPattern(mode: CrawlerPathMode, input: string): Checked<string> {
  const text = input.trim();
  if (!text)
    return { ok: false, message: mode === 'ends' || mode === 'contains' ? 'Give the text to match.' : 'Give the path, starting with “/”.' };
  if (mode === 'pattern') return checkCrawlerPath(text);
  const words = literal(text);
  switch (mode) {
    case 'folder': {
      const path = rooted(words);
      return checkCrawlerPath(path.endsWith('/') ? path : `${path}/`);
    }
    case 'exact':
      return checkCrawlerPath(`${rooted(words)}$`);
    case 'starts':
      return checkCrawlerPath(rooted(words));
    case 'ends':
    case 'contains': {
      const piece = fragment(words);
      if (!piece) return { ok: false, message: 'Give the text to match, besides “/”.' };
      return checkCrawlerPath(mode === 'ends' ? `/*${piece}$` : `/*${piece}`);
    }
  }
}

/** A piece of a pattern as the plain words show it: escapes of "*", "$" and spaces read back as those characters. */
const readable = (text: string) => text.replace(/%2A/g, '*').replace(/%24/g, '$').replace(/%20/g, ' ');

/**
 * How a saved pattern reads as a rule in plain words: the mode it was built with and the text it was built from, or
 * robots.txt's own pattern when no plain-words rule makes it.
 */
export function crawlerPathRule(pattern: string): { mode: CrawlerPathMode; value: string } {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const star = body.indexOf('*');
  if (star === -1) {
    if (anchored) return { mode: 'exact', value: readable(body) };
    return { mode: body.endsWith('/') ? 'folder' : 'starts', value: readable(body) };
  }
  // A single wildcard right after the root: the rest of the pattern ends the address, or is somewhere in it.
  if (body.startsWith('/*') && !body.slice(2).includes('*') && body.length > 2)
    return { mode: anchored ? 'ends' : 'contains', value: readable(body.slice(2)) };
  return { mode: 'pattern', value: pattern };
}

/** A closed path in a sentence, for the rule's row in the list. */
export function describeCrawlerPath(pattern: string): string {
  if (isWholeSitePattern(pattern)) return 'The whole site';
  if (pattern === '/$') return 'The home page alone';
  const { mode, value } = crawlerPathRule(pattern);
  switch (mode) {
    case 'folder':
      return `The folder ${value} and everything inside it`;
    case 'exact':
      return `The page at ${value} alone`;
    case 'starts':
      return `Every address starting with ${value}`;
    case 'ends':
      return `Every address ending with ${value}`;
    case 'contains':
      return `Every address with ${value} in it`;
    case 'pattern':
      return 'A robots.txt pattern';
  }
}

/** One page of the website, as a closed path is matched against it. */
export interface CrawlerRoute {
  /** Its address within the site ("/about/"), as routes spell it. */
  route: string;
  /** Its name, as the editor shows it. */
  title: string;
  /** Whether it asks search engines not to list it. */
  noindex: boolean;
}

/** The pages a closed path keeps every crawler off, and those of them hidden from search engines already. */
export function crawlerPathMatchesRoutes(
  pattern: string,
  routes: readonly CrawlerRoute[]
): { matched: CrawlerRoute[]; noindex: CrawlerRoute[] } {
  const matched = routes.filter((r) => crawlerPathMatches(pattern, routeUrl(r.route)));
  return { matched, noindex: matched.filter((r) => r.noindex) };
}

/**
 * The folders the site's pages sit in, and the pages themselves, as a closed path may be built from them: every address
 * and each folder above one ("/blog/" for "/blog/2024/post/"), once each, in order.
 */
export function crawlerRouteChoices(routes: readonly CrawlerRoute[]): { pages: string[]; folders: string[] } {
  const pages = [...new Set(routes.map((r) => r.route))].sort();
  const folders = new Set<string>();
  for (const route of pages) {
    const parts = route.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) folders.add(`/${parts.slice(0, i).join('/')}/`);
  }
  return { pages, folders: [...folders].sort() };
}
