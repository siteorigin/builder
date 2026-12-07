/**
 * Mapping a public website's pages for the assistant (#3282): what its home page links to, what its robots.txt and
 * sitemaps (sitemap indexes included) list, and, for a site without a sitemap, the other links on its home page. Every
 * address is read through fetchPage, with its checks and limits, and the whole map has one deadline.
 *
 * The home page may redirect within its site, as a page read does (www or not, never from https to http). Where it
 * lands is the site's origin from then on: every sitemap, redirect and page outside it is left out, unread.
 */
import type { MappedSite, SiteMapPage } from '@agent/site-map-tool';
import type { WebPageContent } from './extract';
import { fetchPage, WebPageError, type FetchedPage, type FetchPageOptions } from './fetch';
import type { WebPageParser } from './parse';
import { sitemapsInRobots, MAX_SITEMAP_LOCS, type SitemapContent } from './sitemap-parse';

/** The most sitemaps one map reads (an index and those it lists), and how deep indexes may nest. */
export const MAX_SITEMAPS = 12;
const MAX_DEPTH = 3;
/** The most pages one map keeps: past that, the site is counted as at least this large. */
export const MAX_MAPPED = MAX_SITEMAP_LOCS;
/** The longest one map may take, all its reads together. */
const MAP_MS = 30_000;
/** Where a site keeps its sitemap when its robots.txt does not say. */
const USUAL = ['/sitemap.xml', '/sitemap_index.xml'];
/** Files a page links to that are no page of the site. */
const FILE =
  /\.(?:jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|gz|rar|7z|mp[34]|mov|webm|wav|ogg|docx?|xlsx?|pptx?|csv|xml|txt|json|css|js|woff2?|ttf|eot|exe|dmg)$/i;

/** A mapped site: its origin, where its home page landed, and each page once, navigation first. */
export type SiteMap = MappedSite;

export interface MapSiteOptions extends Omit<FetchPageOptions, 'signal' | 'redirect' | 'kind'> {
  signal: AbortSignal;
  /** What reads the home page and the sitemaps fetched: the app's task threads (parse.ts threadParser). */
  parser: WebPageParser;
  /** Whether one more address may be read: false once the run has read as many as it may. */
  take?: () => boolean;
  /** Stand-in for tests. */
  fetch?: typeof fetchPage;
  mapMs?: number;
}

/** Whether `to` is on the same site as `from`: www or not, and never from https to http. */
const site = (u: URL): string => u.hostname.replace(/\.$/, '').replace(/^www\./, '');
export const sameSite = (from: URL, to: URL): boolean =>
  site(from) === site(to) && !(from.protocol === 'https:' && to.protocol === 'http:');

/** Map the site whose home page is `root`. Throws a WebPageError when the site cannot be read at all. */
export async function mapSite(root: URL, opts: MapSiteOptions): Promise<SiteMap> {
  const fetch = opts.fetch ?? fetchPage;
  const deadline = AbortSignal.timeout(opts.mapMs ?? MAP_MS);
  const signal = AbortSignal.any([opts.signal, deadline]);
  const take = opts.take ?? (() => true);
  const failed: SiteMap['failed'] = [];
  const reasons = new Set<string>();
  let offSite = 0;
  const read = async (u: URL, kind: 'page' | 'sitemap', redirect: (from: URL, to: URL) => string | null): Promise<FetchedPage | null> => {
    if (deadline.aborted) return (reasons.add('The map ran out of time before it read every sitemap.'), null);
    if (!take()) return (reasons.add('This request has read as many sitemaps as it may.'), null);
    try {
      return await fetch(u.href, { ...opts, kind, signal, redirect });
    } catch (e) {
      if (opts.signal.aborted) throw new WebPageError('cancelled', 'Canceled');
      if (deadline.aborted) return (reasons.add('The map ran out of time before it read every sitemap.'), null);
      if (e instanceof WebPageError && e.kind === 'cancelled') throw e;
      failed.push({ url: u.href, reason: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };

  // The home page, where the site's origin is settled: its errors are the map's, as nothing else can be read without it.
  if (!take()) throw new WebPageError('failed', 'This request has read as much of the web as it may. Finish with what you have.');
  let home: FetchedPage;
  try {
    home = await fetch(root.href, {
      ...opts,
      kind: 'page',
      signal,
      redirect: (from, to) =>
        sameSite(from, to)
          ? null
          : `The site’s home page redirects to another site or an unencrypted address, which was not read: ${to.origin.slice(0, 200)}. Ask the author for the address if that is the site they mean.`
    });
  } catch (e) {
    if (opts.signal.aborted) throw new WebPageError('cancelled', 'Canceled');
    // The map's own deadline is not the run being stopped.
    if (deadline.aborted) throw new WebPageError('failed', 'The site took too long to answer. Try again later.');
    if (e instanceof WebPageError) throw e;
    throw new WebPageError('failed', 'The site could not be read.');
  }
  // No name on the web is longer: a longer one would crowd every result.
  if (new URL(home.url).hostname.replace(/\.$/, '').length > 253)
    throw new WebPageError('failed', 'The site’s name is too long to be a real one.');
  const origin = new URL(home.url).origin;
  const sameOrigin = (u: URL) => u.origin === origin;
  const stay = (_from: URL, to: URL) =>
    sameOrigin(to) ? null : `It redirects off the site, to ${to.origin.slice(0, 200)}, which was not read.`;

  const pages = new Map<string, SiteMapPage>();
  let full = false;
  /** Add a page; whether it is one of the site's, new or not. */
  const add = (href: string, source: SiteMapPage['source'], title?: string): boolean => {
    if (!URL.canParse(href)) return false;
    const u = new URL(href);
    // An address that signs in is never read, so it is no page a map can offer.
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
    if (!sameOrigin(u)) return (offSite++, false);
    u.hash = '';
    if (pages.has(u.href)) return true;
    if (pages.size >= MAX_MAPPED) {
      full = true;
      return true;
    }
    const t = title?.trim().slice(0, 200);
    pages.set(u.href, { url: u.href, path: u.pathname + u.search, source, ...(t ? { title: t } : {}) });
    return true;
  };

  let page: WebPageContent | null = null;
  if (home.type === 'html' && home.status < 400)
    try {
      page = await opts.parser.page({ body: home.body, address: home.url, type: 'html' }, signal);
      // Read just as the map was stopped: it is not used.
      signal.throwIfAborted();
    } catch (e) {
      if (opts.signal.aborted) throw new WebPageError('cancelled', 'Canceled');
      if (deadline.aborted) throw new WebPageError('failed', 'The site took too long to answer. Try again later.');
      if (e instanceof WebPageError) throw e;
      throw new WebPageError('failed', 'The site could not be read.');
    }
  add(home.url, 'nav', page?.title || undefined);
  for (const l of page?.navigation ?? []) if (!FILE.test(new URL(l.href, origin).pathname)) add(l.href, 'nav', l.text);

  // Its robots.txt names its sitemaps; one on another site or scheme is never read.
  const robots = await read(new URL('/robots.txt', origin), 'sitemap', stay);
  const named = robots && robots.status < 400 ? sitemapsInRobots(robots.body) : [];
  const listed: URL[] = [];
  for (const s of named) {
    const u = URL.canParse(s) ? new URL(s) : null;
    if (u && sameOrigin(u) && !u.username && !u.password) listed.push(u);
    else if (u && sameOrigin(u)) reasons.add('A sitemap the site lists could not be read.');
    else offSite++;
  }

  /** What the sitemap read at `u` lists; null when it could not be read as one (noted as failed), or the map ran out of time. */
  const parse = async (u: URL, got: FetchedPage): Promise<SitemapContent | null> => {
    try {
      const map = await opts.parser.sitemap(got.body, signal);
      // Read just as the map was stopped: what it lists is not used.
      signal.throwIfAborted();
      return map;
    } catch (e) {
      if (opts.signal.aborted) throw new WebPageError('cancelled', 'Canceled');
      // Out of time while it was being read: it did not fail, the map stopped.
      if (deadline.aborted) return (reasons.add('The map ran out of time before it read every sitemap.'), null);
      failed.push({ url: u.href, reason: e instanceof WebPageError ? e.message : 'It could not be read.' });
      return null;
    }
  };

  const sitemaps: string[] = [];
  const seen = new Set<string>();
  let reads = 0;
  let sitemapPages = 0;
  /** `listed`: sitemaps the site names, whose failure leaves the map short; the usual addresses are only tried. */
  const walk = async (start: URL[], listed: boolean) => {
    const queue = start.map((u) => ({ u, depth: 0 }));
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { u, depth } = next;
      // Out of time: what is left is not counted as read, or as more than a map reads.
      if (deadline.aborted) {
        reasons.add('The map ran out of time before it read every sitemap.');
        break;
      }
      u.hash = '';
      if (seen.has(u.href)) continue;
      seen.add(u.href);
      if (reads >= MAX_SITEMAPS) {
        reasons.add(`The site lists more sitemaps than the ${MAX_SITEMAPS} a map reads.`);
        break;
      }
      reads++;
      const failures = failed.length;
      const got = await read(u, 'sitemap', stay);
      if (got) seen.add(new URL(got.url).href);
      if (got && got.status >= 400) failed.push({ url: u.href, reason: `It answered ${got.status}.` });
      const map = got && got.status < 400 ? await parse(u, got) : null;
      if (map?.kind === 'none') failed.push({ url: u.href, reason: 'It is not a sitemap.' });
      if (!got || !map || map.kind === 'none') {
        if ((listed || depth) && failed.length > failures) reasons.add('A sitemap the site lists could not be read.');
        continue;
      }
      sitemaps.push(got.url);
      if (map.cutShort) reasons.add(`A sitemap lists more than the ${MAX_SITEMAP_LOCS} addresses one may.`);
      if (map.kind === 'pages') {
        // The site's pages a sitemap lists, those already found included.
        for (const loc of map.locs) if (add(loc, 'sitemap')) sitemapPages++;
        continue;
      }
      for (const loc of map.locs) {
        const child = URL.canParse(loc) ? new URL(loc) : null;
        if (!child || !sameOrigin(child) || child.username || child.password) offSite++;
        else if (depth + 1 > MAX_DEPTH) reasons.add('A sitemap index nests deeper than a map reads.');
        else if (queue.length < MAX_SITEMAPS * 4) queue.push({ u: child, depth: depth + 1 });
        else reasons.add(`The site lists more sitemaps than the ${MAX_SITEMAPS} a map reads.`);
      }
    }
  };
  await walk(listed, true);
  // Without a sitemap its robots.txt names, or one that could be read, where sites usually keep one.
  for (const p of USUAL) if (!sitemaps.length) await walk([new URL(p, origin)], false);
  // Without any pages from a sitemap, the home page's other links stand in.
  if (!sitemapPages)
    for (const l of page?.links ?? []) if (/^https?:/.test(l.href) && !FILE.test(new URL(l.href).pathname)) add(l.href, 'link', l.text);
  // A home page that answered with an error, and no sitemap to stand in: nothing to map yet, and worth asking again.
  if (home.status >= 400 && !sitemapPages)
    throw new WebPageError('failed', `The site’s home page answered ${home.status}, and no sitemap could be read. Try again later.`);
  if (full) reasons.add(`The site has more than the ${MAX_MAPPED} pages a map keeps.`);
  // Stopped with the run while the last of it was being read: nothing of it is kept.
  if (opts.signal.aborted) throw new WebPageError('cancelled', 'Canceled');
  return {
    origin,
    title: page?.title ?? '',
    pages: [...pages.values()],
    sitemaps,
    failed: failed.slice(0, 20),
    offSite,
    partial: reasons.size ? [...reasons].join(' ') : null
  };
}
