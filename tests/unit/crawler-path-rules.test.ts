/**
 * Issue 4552: closed paths built in plain words. Each rule stands for one robots.txt pattern, reads back as the words
 * it was built from, and says which of the website's pages it keeps crawlers off.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import {
  crawlerPathMatchesRoutes,
  crawlerPathPattern,
  crawlerPathRule,
  crawlerRouteChoices,
  describeCrawlerPath,
  type CrawlerRoute
} from '@shared/crawler-path-rules';
import { crawlerPathMatches } from '@shared/crawler-policy';
import { crawlerRoutes } from '../../src/renderer/src/lib/crawler-routes';
import { run, seoSite } from './fixtures/seo-site';

const pattern = (mode: Parameters<typeof crawlerPathPattern>[0], text: string) => {
  const c = crawlerPathPattern(mode, text);
  return c.ok ? c.value : `refused: ${c.message}`;
};

const route = (r: string, noindex = false): CrawlerRoute => ({ route: r, title: r, noindex });
const ROUTES = [route('/'), route('/blog/'), route('/blog/first/'), route('/blogger/'), route('/about/', true), route('/files/menu.pdf/')];

describe('crawlerPathPattern', () => {
  it('builds each plain-words rule as robots.txt writes it', () => {
    expect(pattern('folder', '/blog')).toBe('/blog/');
    expect(pattern('folder', 'blog/')).toBe('/blog/');
    expect(pattern('exact', '/about/')).toBe('/about/$');
    expect(pattern('starts', 'drafts')).toBe('/drafts');
    expect(pattern('ends', '.pdf')).toBe('/*.pdf$');
    expect(pattern('contains', 'print')).toBe('/*print');
    expect(pattern('pattern', '/*.pdf$')).toBe('/*.pdf$');
  });

  it('matches Ends with and Contains after the root’s slash, so a piece starting with "/" still finds the top level', () => {
    const contains = pattern('contains', '/blog');
    expect(contains).toBe('/*blog');
    expect(crawlerPathMatches(contains, '/blog/')).toBe(true);
    expect(crawlerPathMatches(pattern('ends', '/first/'), '/blog/first/')).toBe(true);
    expect(pattern('contains', '/')).toMatch(/^refused/);
  });

  it('never turns a slip into the whole site: "//" is refused, not read as "/"', () => {
    expect(pattern('folder', '//')).toMatch(/^refused/);
    expect(pattern('starts', '//blog')).toMatch(/^refused/);
    expect(pattern('exact', '//')).toMatch(/^refused/);
    // The root itself, on purpose, is the whole site.
    expect(pattern('folder', '/')).toBe('/');
  });

  it('takes "*", "$" and spaces in plain words as those characters, and letters of other alphabets as browsers send them', () => {
    expect(pattern('contains', 'a*b')).toBe('/*a%2Ab');
    expect(pattern('ends', 'x$')).toBe('/*x%24$');
    expect(pattern('starts', '/my file')).toBe('/my%20file');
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
    expect(crawlerPathRule('/a/*/b*')).toEqual({ mode: 'pattern', value: '/a/*/b*' });
  });

  it('say in words what a rule closes', () => {
    expect(describeCrawlerPath('/')).toBe('The whole site');
    expect(describeCrawlerPath('/*')).toBe('The whole site');
    expect(describeCrawlerPath('/$')).toBe('The home page alone');
    expect(describeCrawlerPath('/blog/')).toBe('The folder /blog/ and everything inside it');
    expect(describeCrawlerPath('/about/$')).toBe('The page at /about/ alone');
    expect(describeCrawlerPath('/*.pdf$')).toBe('Every address ending with .pdf');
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
    expect(crawlerPathMatchesRoutes('/nowhere/', ROUTES).matched).toEqual([]);
    expect(crawlerPathMatchesRoutes('/$', ROUTES).matched.map((r) => r.route)).toEqual(['/']);
  });

  it('matches a page in another alphabet by its address as browsers send it', () => {
    const routes = [route('/café/')];
    expect(crawlerPathMatchesRoutes(pattern('folder', '/café/'), routes).matched).toHaveLength(1);
  });
});

describe('crawlerRouteChoices', () => {
  it('offers every page, and every folder a page sits in', () => {
    expect(crawlerRouteChoices([route('/'), route('/blog/2024/post/'), route('/about/')])).toEqual({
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
});
