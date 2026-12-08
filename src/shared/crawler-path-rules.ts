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
import { isShopifyHandle } from './shopify/connection';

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
/**
 * The robots.txt patterns a rule in plain words stands for, checked as every closed path is (checkCrawlerPath). Text in
 * the plain-words modes is taken as it is written: a "*" or "$" in it is that character, not robots.txt's wildcard. A
 * folder or a page is named from the site's root, and a page's own address ends with "/", as the site's pages do
 * ("/about/"). Ends with and Contains match the text anywhere after the root: one that starts with "/" matches a whole
 * part of an address ("/draft/" never "/overdraft/"), so it takes two patterns, one for the top level ("/draft/") and
 * one for any level below ("/draft/" with "/*" before it, as one pattern).
 */
export function crawlerPathPatterns(mode: CrawlerPathMode, input: string): Checked<string[]> {
  const text = input.trim();
  if (!text)
    return { ok: false, message: mode === 'ends' || mode === 'contains' ? 'Give the text to match.' : 'Give the path, starting with “/”.' };
  const one = (c: Checked<string>): Checked<string[]> => (c.ok ? { ok: true, value: [c.value] } : c);
  if (mode === 'pattern') return one(checkCrawlerPath(text));
  const words = literal(text);
  switch (mode) {
    case 'folder': {
      if (text.includes('#')) return { ok: false, message: 'Leave out the “#” part: it never reaches a crawler.' };
      if (text.includes('?')) return { ok: false, message: 'A folder has no “?” in it: use Starts with for a query.' };
      const path = rooted(words);
      return one(checkCrawlerPath(path.endsWith('/') ? path : `${path}/`));
    }
    case 'exact': {
      // The site's pages all end in "/": "/about" means the page /about/. Anything but a plain word last ("/report.pdf",
      // "/search/?q=red", an escape) is kept as it was typed.
      const path = rooted(words);
      const last = text.slice(text.lastIndexOf('/') + 1);
      const page = !/[?#]/.test(text) && /^[\p{L}\p{M}\p{N}_~-]+$/u.test(last);
      return one(checkCrawlerPath(`${page ? `${path}/` : path}$`));
    }
    case 'starts':
      return one(checkCrawlerPath(rooted(words)));
    case 'ends':
    case 'contains': {
      if (/^\/+$/.test(words)) return { ok: false, message: 'Give the text to match, besides “/”.' };
      const end = mode === 'ends' ? '$' : '';
      const below = checkCrawlerPath(`/*${words}${end}`);
      if (!below.ok || !words.startsWith('/')) return one(below);
      const top = checkCrawlerPath(`${words}${end}`);
      return top.ok ? { ok: true, value: [top.value, below.value] } : top;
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
    // A piece starting with "/" was added as two rules: this one covers only the levels below the top.
    case 'ends':
      return value.startsWith('/') ? `Every address ending with ${value} inside another folder` : `Every address ending with ${value}`;
    case 'contains':
      return value.startsWith('/') ? `Every address with ${value} in it inside another folder` : `Every address with ${value} in it`;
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

/**
 * The pages a closed path (or the patterns of one rule together) keeps every crawler off, and those of them hidden from
 * search engines already.
 */
export function crawlerPathMatchesRoutes(
  pattern: string | readonly string[],
  routes: readonly CrawlerRoute[]
): {
  matched: CrawlerRoute[];
  noindex: CrawlerRoute[];
  catalogue: string[];
  someCatalogue: string[];
  others: 'query' | 'files' | null;
} {
  const patterns = typeof pattern === 'string' ? [pattern] : pattern;
  const matched: CrawlerRoute[] = [];
  const catalogue: string[] = [];
  const someCatalogue: string[] = [];
  for (const r of routes) {
    const address = routeUrl(r.route);
    const at = r.route.indexOf(`/${CATALOGUE_STAND_IN}/`);
    if (at < 0) {
      if (patterns.some((p) => crawlerPathMatches(p, address))) matched.push(r);
      continue;
    }
    // A stand-in for a store's catalogue, whose pages only the store knows, is closed whole by a rule closing the pages of
    // handles it can't have picked out, and in part by one that would close a page inside the folder: tried on the
    // address the rule itself spells there, as a canonical page (one valid handle, ending in "/", with no query).
    const folder = r.route.slice(0, at + 1);
    const handle = (c: string) => {
      const part = c.slice(folder.length, -1);
      try {
        return isShopifyHandle(decodeURIComponent(part));
      } catch {
        return false;
      }
    };
    const inside = (p: string) =>
      [p, `${folder}${p.replace(/^\/\*\/?/, '')}`]
        .map((c) => c.replace(/\*/g, '').replace(/\$$/, ''))
        .filter((c) => !c.includes('?'))
        .map((c) => (c.endsWith('/') ? c : `${c}/`))
        .some((c) => c.startsWith(folder) && /^[^/]+\/$/.test(c.slice(folder.length)) && handle(c) && crawlerPathMatches(p, c));
    if (patterns.some((p) => SAMPLE_HANDLES.every((h) => crawlerPathMatches(p, `${folder}${h}/`)))) catalogue.push(r.title);
    else if (patterns.some(inside)) someCatalogue.push(r.title);
  }
  // A rule with a query, or for a kind of file, closes addresses that are no page: a search's results, downloads.
  const others = patterns.some((p) => p.includes('?')) ? 'query' : patterns.some((p) => /\.[\p{L}\p{N}]+\$?$/u.test(p)) ? 'files' : null;
  return { matched, noindex: matched.filter((r) => r.noindex), catalogue, someCatalogue, others };
}

/** Handles no rule picks out by chance: a rule closing both closes every page of the kind. */
const SAMPLE_HANDLES = ['a', 'zq-7_x'];

/** The part of a route standing for every product or collection of a store, whose handles only the store knows. */
export const CATALOGUE_STAND_IN = '…';

/**
 * The folders the site's pages sit in, and the pages themselves, as a closed path may be built from them: every address
 * and each folder above one ("/blog/" for "/blog/2024/post/"), once each, in order.
 */
export function crawlerRouteChoices(routes: readonly CrawlerRoute[]): { pages: string[]; folders: string[] } {
  const all = [...new Set(routes.map((r) => r.route))].sort();
  const folders = new Set<string>();
  for (const route of all) {
    const parts = route.split('/').filter(Boolean);
    // A part "…" stands for every handle of a store's catalogue: its folder is offered, never the stand-in itself.
    for (let i = 1; i <= parts.length && parts[i - 1] !== CATALOGUE_STAND_IN; i++) folders.add(`/${parts.slice(0, i).join('/')}/`);
  }
  return { pages: all.filter((r) => !r.split('/').includes(CATALOGUE_STAND_IN)), folders: [...folders].sort() };
}
