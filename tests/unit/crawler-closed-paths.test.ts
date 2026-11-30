/**
 * Issue 2322: a path Crawlers closes to every crawler is left out of what sends crawlers to it. robots.txt keeps every
 * crawler off it, so the sitemap, llms.txt, llms-full.txt and the Markdown copies must not list it either.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { generateProject, generateSitemap } from '@generator/index';
import { createSeoResolver } from '@generator/seo-metadata';
import { crawlerPathMatches } from '@shared/crawler-policy';
import { structuredPreview } from '../../src/renderer/src/lib/seo-preview';
import { run, seoSite } from './fixtures/seo-site';

const closing = (s: ProjectState, ...paths: string[]) => run(s, { type: 'site.update', crawlerPolicy: { preset: 'custom', base: 'allow-all', disallowPaths: paths } });
const withDiscovery = (s: ProjectState) => run(s, { type: 'site.update', llmsFull: true, markdownMirrors: true });

function site() {
  const { state } = seoSite();
  return run(
    withDiscovery(state),
    { type: 'page.create', pageId: 'pg_board', title: 'Board preview', route: '/board-preview/' },
    { type: 'page.create', pageId: 'pg_open', title: 'Board room', route: '/board-room/' }
  );
}

describe('crawlerPathMatches', () => {
  it('matches as RFC 9309 does: a prefix, "*" for any characters and "$" for the end', () => {
    expect(crawlerPathMatches('/board-preview/', '/board-preview/')).toBe(true);
    expect(crawlerPathMatches('/board-preview/', '/board-preview/team/')).toBe(true);
    expect(crawlerPathMatches('/board-preview', '/board-preview/')).toBe(true);
    expect(crawlerPathMatches('/board-preview/', '/board-preview')).toBe(false);
    expect(crawlerPathMatches('/board', '/board-room/')).toBe(true);
    expect(crawlerPathMatches('/board-room/$', '/board-room/')).toBe(true);
    expect(crawlerPathMatches('/board-room/$', '/board-room/team/')).toBe(false);
    expect(crawlerPathMatches('/*/team/', '/board-room/team/')).toBe(true);
    expect(crawlerPathMatches('/*/team/', '/board-room/')).toBe(false);
    expect(crawlerPathMatches('/$', '/')).toBe(true);
    expect(crawlerPathMatches('/$', '/about/')).toBe(false);
    expect(crawlerPathMatches('/', '/about/')).toBe(true);
    // Characters that mean something in a regular expression mean nothing in a path.
    expect(crawlerPathMatches('/a.b/', '/axb/')).toBe(false);
    expect(crawlerPathMatches('/a+b/', '/a+b/')).toBe(true);
    // Letters of other alphabets, percent-encoded as checkCrawlerPath and browsers both write them.
    expect(crawlerPathMatches('/%E3%81%8A/', encodeURI('/お/'))).toBe(true);
  });
});

describe('closed paths', () => {
  it('leave the pages under them out of the sitemap, llms.txt, llms-full.txt and the Markdown copies', () => {
    const open = site();
    const before = generateProject(open);
    expect(generateSitemap(open)).toContain('/board-preview/</loc>');
    expect(before.get('static/llms.txt')).toContain('/board-preview/');
    expect(before.has('static/board-preview/index.html.md')).toBe(true);

    const s = closing(open, '/board-preview/');
    const files = generateProject(s);
    expect(files.get('static/robots.txt')).toContain('Disallow: /studio/board-preview/');
    const sitemap = generateSitemap(s)!;
    expect(sitemap).not.toContain('/board-preview/');
    expect(sitemap).toContain('/board-room/</loc>');
    expect(files.get('static/llms.txt')).not.toContain('/board-preview/');
    expect(files.get('static/llms.txt')).toContain('/board-room/');
    expect(files.get('static/llms-full.txt')).not.toContain('Board preview');
    expect(files.has('static/board-preview/index.html.md')).toBe(false);
    expect(files.has('static/board-room/index.html.md')).toBe(true);
    // The page itself is still on the website, still searchable on it, and robots.txt alone keeps crawlers off it.
    expect(files.has('src/routes/board-preview/+page.svelte')).toBe(true);
    const meta = createSeoResolver(s).resolve({ kind: 'page', pageId: 'pg_board' })!;
    expect(meta.visibility).toMatchObject({ website: true, sitemap: false, llms: false, siteSearch: true });
  });

  it('match by robots.txt’s rules: a prefix closes the addresses that start with it, "$" only the one', () => {
    const prefix = closing(site(), '/board');
    expect(generateSitemap(prefix)).not.toContain('/board-preview/');
    expect(generateSitemap(prefix)).not.toContain('/board-room/');
    const exact = closing(site(), '/board-preview/$', '/*/nothing/');
    expect(generateSitemap(exact)).not.toContain('/board-preview/');
    expect(generateSitemap(exact)).toContain('/board-room/</loc>');
  });

  it('closing the home page alone leaves every other page listed', () => {
    const s = closing(site(), '/$');
    const sitemap = generateSitemap(s)!;
    expect(sitemap).not.toContain('<loc>https://example.com/studio/</loc>');
    expect(sitemap).toContain('/board-room/</loc>');
  });

  it('leave a collection’s archives under them out of the sitemap', () => {
    const open = site();
    const listed = [...generateSitemap(open)!.matchAll(/<loc>https:\/\/example\.com\/studio(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
    const archives = createSeoResolver(open).published().map((m) => m.route);
    // The fixture's posts collection has an index archive the sitemap lists beside its pages and entries.
    expect(listed.some((a) => !archives.includes(a))).toBe(true);
    // Every address the sitemap lists goes when its own path is closed, archives included.
    for (const a of listed) expect(generateSitemap(closing(open, `${a}$`))).not.toContain(`<loc>https://example.com/studio${a}</loc>`);
  });

  it('leave a closed translation out of its open versions’ alternate links, in the sitemap and the page head alike', () => {
    const { state, services } = seoSite();
    const open = run(
      state,
      { type: 'page.create', pageId: 'pg_french', title: 'Services FR', route: '/fr/services/' },
      { type: 'page.update', pageId: 'pg_french', language: 'fr', linkTranslationTo: services },
      { type: 'page.create', pageId: 'pg_german', title: 'Leistungen', route: '/de/leistungen/' },
      { type: 'page.update', pageId: 'pg_german', language: 'de', linkTranslationTo: services }
    );
    expect(generateSitemap(open)).toContain('hreflang="fr" href="https://example.com/studio/fr/services/"');
    expect(generateProject(open).get('src/routes/services/+page.svelte')).toContain('/fr/services/');
    const s = closing(open, '/fr/');
    const sitemap = generateSitemap(s)!;
    expect(sitemap).not.toContain('/fr/services/');
    expect(sitemap).toContain('hreflang="de" href="https://example.com/studio/de/leistungen/"');
    expect(generateProject(s).get('src/routes/services/+page.svelte') ?? '').not.toContain('/fr/services/');
  });

  it('match a pattern of many stars without backtracking for long', () => {
    const pattern = '/' + '*a'.repeat(40) + '$';
    const address = '/' + 'a'.repeat(39) + 'b'.repeat(200);
    const start = performance.now();
    expect(crawlerPathMatches(pattern, address)).toBe(false);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('the page’s SEO preview says why it is not in the sitemap or llms.txt', () => {
    const s = closing(site(), '/board-preview/');
    const preview = structuredPreview(s, { kind: 'page', pageId: 'pg_board' })!;
    const line = (id: string) => preview.status.find((l) => l.id === id)!;
    expect(line('sitemap')).toMatchObject({ on: false, value: expect.stringMatching(/closed path/i) });
    expect(line('llms')).toMatchObject({ on: false, value: expect.stringMatching(/closed path/i) });
    expect(line('search').on).toBe(true);
  });
});
