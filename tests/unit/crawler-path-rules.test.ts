/**
 * Issue 4552: closed paths built in plain words. Each rule stands for one robots.txt pattern, reads back as the words
 * it was built from, and says which of the website's pages it keeps crawlers off.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import {
  crawlerPathMatchesRoutes,
  crawlerPathPatterns,
  crawlerPathRule,
  crawlerRouteChoices,
  describeCrawlerPath,
  type CrawlerRoute
} from '@shared/crawler-path-rules';
import { crawlerPathMatches } from '@shared/crawler-policy';
import { crawlerRoutes } from '../../src/renderer/src/lib/crawler-routes';
import { run, seoSite } from './fixtures/seo-site';

const pattern = (mode: Parameters<typeof crawlerPathPatterns>[0], text: string) => {
  const c = crawlerPathPatterns(mode, text);
  return c.ok ? c.value.join(' + ') : `refused: ${c.message}`;
};

const route = (r: string, noindex = false): CrawlerRoute => ({ route: r, title: r, noindex });
const ROUTES = [route('/'), route('/blog/'), route('/blog/first/'), route('/blogger/'), route('/about/', true), route('/files/menu.pdf/')];

describe('crawlerPathPatterns', () => {
  it('builds each plain-words rule as robots.txt writes it', () => {
    expect(pattern('folder', '/blog')).toBe('/blog/');
    expect(pattern('folder', 'blog/')).toBe('/blog/');
    expect(pattern('exact', '/about/')).toBe('/about/$');
    // A page typed without its slash still means the page, which ends in one; a file keeps its name.
    expect(pattern('exact', '/about')).toBe('/about/$');
    expect(pattern('exact', 'about')).toBe('/about/$');
    expect(pattern('exact', '/files/report.pdf')).toBe('/files/report.pdf$');
    expect(pattern('exact', '/')).toBe('/$');
    expect(pattern('exact', '/search/?q=red')).toBe('/search/?q=red$');
    expect(pattern('folder', '/search/?q=')).toMatch(/^refused/);
    expect(pattern('exact', '/search?q=/red')).toBe('/search?q=/red$');
    expect(crawlerPathMatches(pattern('exact', '/हिन्दी'), '/%E0%A4%B9%E0%A4%BF%E0%A4%A8%E0%A5%8D%E0%A4%A6%E0%A5%80/')).toBe(true);
    expect(pattern('exact', '/files/report%2Epdf')).toBe('/files/report.pdf$');
    expect(pattern('starts', 'drafts')).toBe('/drafts');
    expect(pattern('ends', '.pdf')).toBe('/*.pdf$');
    expect(pattern('contains', 'print')).toBe('/*print');
    expect(pattern('pattern', '/*.pdf$')).toBe('/*.pdf$');
  });

  it('matches Ends with and Contains starting with "/" as a whole part of an address, at the top level and below', () => {
    expect(pattern('contains', '/blog')).toBe('/blog + /*/blog');
    expect(pattern('ends', '/draft/')).toBe('/draft/$ + /*/draft/$');
    const match = (mode: 'ends' | 'contains', text: string, address: string) => {
      const c = crawlerPathPatterns(mode, text);
      return c.ok && c.value.some((p) => crawlerPathMatches(p, address));
    };
    expect(match('contains', '/blog', '/blog/')).toBe(true);
    expect(match('contains', '/blog', '/x/blog/')).toBe(true);
    expect(match('contains', '/private/', '/notprivate/')).toBe(false);
    expect(match('ends', '/draft/', '/drafts/old/draft/')).toBe(true);
    expect(match('ends', '/draft/', '/overdraft/')).toBe(false);
    // Ends with is anchored: the text must end the address.
    expect(match('ends', '.pdf', '/menu.pdf')).toBe(true);
    expect(match('ends', '.pdf', '/menu.pdf/more')).toBe(false);
    for (const slashes of ['/', '//', '///']) expect(pattern('contains', slashes)).toMatch(/^refused/);
    expect(pattern('ends', '//')).toMatch(/^refused/);
  });

  it('never turns a slip into the whole site: "//" is refused, not read as "/"', () => {
    expect(pattern('folder', '//')).toMatch(/^refused/);
    expect(pattern('starts', '//blog')).toMatch(/^refused/);
    expect(pattern('folder', '///')).toMatch(/^refused/);
    expect(pattern('exact', '//')).toMatch(/^refused/);
    // The root itself, on purpose, is the whole site.
    expect(pattern('folder', '/')).toBe('/');
  });

  it('takes "*", "$" and spaces in plain words as those characters, and letters of other alphabets as browsers send them', () => {
    expect(pattern('contains', 'a*b')).toBe('/*a%2Ab');
    expect(pattern('ends', 'x$')).toBe('/*x%24$');
    expect(pattern('starts', '/my file name')).toBe('/my%20file%20name');
    expect(pattern('folder', '/café')).toBe('/caf%C3%A9/');
    expect(pattern('pattern', 'private')).toMatch(/^refused/);
    expect(pattern('folder', '  ')).toMatch(/^refused/);
  });
});

describe('crawlerPathRule and describeCrawlerPath', () => {
  it('read a saved pattern back as the rule it was built from', () => {
    for (const [mode, text] of [
      ['folder', '/blog/'],
      ['exact', '/about/'],
      ['starts', '/drafts'],
      ['ends', '.pdf'],
      ['contains', 'a*b']
    ] as const)
      expect(crawlerPathRule(pattern(mode, text))).toEqual({ mode, value: text });
    // A second wildcard past the root's makes it robots.txt's own pattern.
    expect(crawlerPathRule('/*a*b')).toEqual({ mode: 'pattern', value: '/*a*b' });
    expect(crawlerPathRule('/a/*/b*')).toEqual({ mode: 'pattern', value: '/a/*/b*' });
  });

  it('say in words what a rule closes', () => {
    expect(describeCrawlerPath('/')).toBe('The whole site');
    expect(describeCrawlerPath('/*')).toBe('The whole site');
    expect(describeCrawlerPath('/$')).toBe('The home page alone');
    expect(describeCrawlerPath('/blog/')).toBe('The folder /blog/ and everything inside it');
    expect(describeCrawlerPath('/about/$')).toBe('The page at /about/ alone');
    expect(describeCrawlerPath('/*.pdf$')).toBe('Every address ending with .pdf');
    expect(describeCrawlerPath('/drafts')).toBe('Every address starting with /drafts');
    expect(describeCrawlerPath('/*print')).toBe('Every address with print in it');
    // The deeper half of a piece starting with "/" says it reaches only inside another folder, should its top-level half go.
    expect(describeCrawlerPath('/*/private/')).toBe('Every address with /private/ in it inside another folder');
    expect(describeCrawlerPath('/*/draft/$')).toBe('Every address ending with /draft/ inside another folder');
    expect(describeCrawlerPath('/a/*/b')).toBe('A robots.txt pattern');
  });
});

describe('crawlerPathMatchesRoutes', () => {
  it('counts the pages a rule closes as crawlers match them, and those hidden from search engines', () => {
    const folder = crawlerPathMatchesRoutes('/blog/', ROUTES);
    expect(folder.matched.map((r) => r.route)).toEqual(['/blog/', '/blog/first/']);
    expect(folder.noindex).toEqual([]);
    expect(crawlerPathMatchesRoutes('/blog', ROUTES).matched.map((r) => r.route)).toEqual(['/blog/', '/blog/first/', '/blogger/']);
    expect(crawlerPathMatchesRoutes('/about/$', ROUTES).noindex.map((r) => r.route)).toEqual(['/about/']);
    // A rule's patterns together, each page once, every hidden one named.
    const both = crawlerPathMatchesRoutes(['/about/', '/a', '/files/'], [...ROUTES, route('/archive/', true)]);
    expect(both.matched.map((r) => r.route)).toEqual(['/about/', '/files/menu.pdf/', '/archive/']);
    expect(both.noindex.map((r) => r.route)).toEqual(['/about/', '/archive/']);
    expect(crawlerPathMatchesRoutes('/nowhere/', ROUTES).matched).toEqual([]);
    // A query's addresses are no page's: such a rule is told as closing them, never as matching nothing.
    expect(crawlerPathMatchesRoutes('/nowhere/', ROUTES).others).toBeNull();
    expect(crawlerPathMatchesRoutes('/search/?q=', ROUTES)).toMatchObject({ matched: [], others: 'query' });
    expect(crawlerPathMatchesRoutes('/*.pdf$', ROUTES)).toMatchObject({ matched: [], others: 'files' });
    expect(crawlerPathMatchesRoutes('/files/report.pdf', ROUTES).others).toBe('files');
    expect(crawlerPathMatchesRoutes('/$', ROUTES).matched.map((r) => r.route)).toEqual(['/']);
  });

  it('matches a page in another alphabet by its address as browsers send it', () => {
    const routes = [route('/café/'), route('/cafe/')];
    expect(crawlerPathMatchesRoutes(pattern('folder', '/café/'), routes).matched).toHaveLength(1);
  });
});

describe('crawlerRouteChoices', () => {
  it('offers every page, and every folder a page sits in', () => {
    expect(crawlerRouteChoices([route('/'), route('/blog/2024/post/'), route('/about/'), route('/about/')])).toEqual({
      pages: ['/', '/about/', '/blog/2024/post/'],
      folders: ['/about/', '/blog/', '/blog/2024/', '/blog/2024/post/']
    });
  });
});

describe('crawlerRoutes', () => {
  const site = (): ProjectState => seoSite().state;

  it('lists the website’s pages and entries once each, drafts left out, with their noindex', () => {
    let s = run(
      site(),
      { type: 'page.create', pageId: 'pg_hidden', title: 'Hidden', route: '/hidden/' },
      { type: 'page.update', pageId: 'pg_hidden', noindex: true },
      { type: 'page.create', pageId: 'pg_draft', title: 'Draft', route: '/draft/', draft: true }
    );
    const routes = crawlerRoutes(s);
    const by = new Map(routes.map((r) => [r.route, r]));
    expect(by.get('/')?.noindex).toBe(false);
    expect(by.get('/services/')?.noindex).toBe(false);
    expect(by.get('/hidden/')?.noindex).toBe(true);
    expect(by.has('/draft/')).toBe(false);
    expect(routes.some((r) => r.route.includes('spring'))).toBe(true);
    expect(new Set(routes.map((r) => r.route)).size).toBe(routes.length);
    // A site hidden from search engines as a whole hides every page.
    s = run(s, { type: 'site.update', noindex: true });
    expect(crawlerRoutes(s).every((r) => r.noindex)).toBe(true);
  });

  it('counts a connected store’s pages, one stand-in for each kind of catalogue page, offered as folders only', () => {
    const s = site();
    s.site.shopify = {
      connectionId: 'shop-routes1',
      provider: 'shopify',
      mode: 'live',
      shopDomain: 'harbour-lane.myshopify.com',
      apiVersion: '2026-10',
      publicToken: '0123456789abcdef0123456789abcdef'
    } as ShopifyConnection;
    const routes = crawlerRoutes(s);
    const at = (route: string) => routes.find((r) => r.route === route);
    expect(at('/shop/')).toMatchObject({ noindex: false });
    expect(at('/cart/')).toMatchObject({ noindex: true });
    expect(at('/search/')).toMatchObject({ noindex: true });
    // The catalogue is reached by kind, never counted as a page: whole by its folder, in part by a rule for products.
    expect(crawlerPathMatchesRoutes('/products/', routes)).toMatchObject({ matched: [], catalogue: ['products'], someCatalogue: [] });
    expect(crawlerPathMatchesRoutes('/products/red-shirt/$', routes)).toMatchObject({ catalogue: [], someCatalogue: ['products'] });
    // A product's address has one handle, never two.
    expect(crawlerPathMatchesRoutes('/products/sale/red-shirt/$', routes).someCatalogue).toEqual([]);
    expect(crawlerPathMatchesRoutes('/', routes).catalogue).toEqual(['collections', 'products']);
    expect(crawlerPathMatchesRoutes('/shop/', routes).catalogue).toEqual([]);
    expect(crawlerPathMatchesRoutes('/*/red-shirt/', routes).someCatalogue).toEqual(['collections', 'products']);
    for (const p of ['/products/$', '/products$'])
      expect(crawlerPathMatchesRoutes(p, routes)).toMatchObject({ catalogue: [], someCatalogue: [] });
    // A product's page ends in "/" and has no query: a rule for files or queries never closes one.
    for (const p of ['/*.json$', '/*?q=']) expect(crawlerPathMatchesRoutes(p, routes)).toMatchObject({ catalogue: [], someCatalogue: [] });
    expect(crawlerPathMatchesRoutes('/*red', routes).someCatalogue).toEqual(['collections', 'products']);
    // The stand-in itself is no handle, and neither is a file's name.
    for (const p of ['/products/%E2%80%A6/$', '/products/.pdf/$'])
      expect(crawlerPathMatchesRoutes(p, routes)).toMatchObject({ catalogue: [], someCatalogue: [] });
    expect(crawlerPathMatchesRoutes('/products/*/$', routes).catalogue).toEqual(['products']);
    const choices = crawlerRouteChoices(routes);
    expect(choices.folders).toEqual(expect.arrayContaining(['/products/', '/collections/', '/shop/']));
    expect([...choices.pages, ...choices.folders].some((r) => r.includes('…'))).toBe(false);
    expect(crawlerRoutes(site()).some((r) => r.route === '/shop/')).toBe(false);
    // An authored page at a store's address stands, its own noindex with it.
    const own = run(site(), { type: 'page.create', pageId: 'pg_search', title: 'Find', route: '/search/' });
    own.site.shopify = s.site.shopify;
    expect(crawlerRoutes(own).find((r) => r.route === '/search/')).toMatchObject({ title: expect.stringMatching(/^Find/), noindex: false });
  });
});
