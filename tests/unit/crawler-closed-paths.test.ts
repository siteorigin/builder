/**
 * Issue 2322: a path Crawlers closes to every crawler is left out of what sends crawlers to it. robots.txt keeps every
 * crawler off it, so the sitemap, llms.txt, llms-full.txt and the Markdown copies must not list it either.
 */
import { describe, expect, it } from 'vitest';
import { calibratedMs } from './helpers/calibrated-ms';
import type { ProjectState } from '@shared/types';
import { generateProject, generateSitemap } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { siteArchives } from '@generator/archive';
import { crawlerPathMatches } from '@shared/crawler-policy';
import { structuredPreview } from '../../src/renderer/src/lib/seo-preview';
import { run, seoSite } from './fixtures/seo-site';

const closing = (s: ProjectState, ...paths: string[]) =>
  run(s, { type: 'site.update', crawlerPolicy: { preset: 'custom', base: 'allow-all', disallowPaths: paths } });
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
    // "*" may stand for nothing at all.
    expect(crawlerPathMatches('/board*-room/', '/board-room/')).toBe(true);
    expect(crawlerPathMatches('/*board-room/$', '/board-room/')).toBe(true);
    // A first guess at what "*" stands for that fails is taken back, and a longer one tried.
    expect(crawlerPathMatches('/*ab$', '/aab')).toBe(true);
    expect(crawlerPathMatches('/*a/*b/$', '/xa/ya/zb/')).toBe(true);
    expect(crawlerPathMatches('/*a/*b/$', '/xa/ya/zb/c')).toBe(false);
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
    expect(files.get('src/routes/board-preview/+page.svelte')).toBeDefined();
    // Nor does the page point agents to a Markdown copy that is no longer there; the open page still does.
    expect(files.get('src/routes/board-preview/+page.svelte')).not.toContain('type="text/markdown"');
    expect(files.get('src/routes/board-room/+page.svelte')).toContain('type="text/markdown"');
    const meta = createSeoResolver(s).resolve({ kind: 'page', pageId: 'pg_board' })!;
    expect(meta.visibility).toMatchObject({ website: true, sitemap: false, llms: false, siteSearch: true });
  });

  it('give a cached run the same files as a fresh one as a path is closed and opened again', () => {
    const cache = new GenerationCache();
    const same = (state: ProjectState) => {
      const cached = generateProject(state, {}, cache);
      expect([...cached.entries()].sort()).toEqual([...generateProject(state).entries()].sort());
      return cached;
    };
    const open = site();
    expect(same(open).has('static/board-preview/index.html.md')).toBe(true);
    const closed = same(closing(open, '/board-preview/'));
    expect(closed.has('static/board-preview/index.html.md')).toBe(false);
    expect(closed.get('static/llms.txt')).not.toContain('/board-preview/');
    expect(same(run(closing(open, '/board-preview/'), { type: 'site.update', crawlerPolicy: null })).get('static/llms.txt')).toContain(
      '/board-preview/'
    );
  });

  it('match by robots.txt’s rules: a prefix closes the addresses that start with it, "$" only the one', () => {
    const prefix = closing(site(), '/board');
    expect(generateSitemap(prefix)).not.toContain('/board-preview/');
    expect(generateSitemap(prefix)).not.toContain('/board-room/');
    const exact = closing(site(), '/board-preview/$');
    expect(generateSitemap(exact)).not.toContain('/board-preview/');
    expect(generateSitemap(exact)).toContain('/board-room/</loc>');
    // Any one of several paths closes an address, whichever order robots.txt lists them in.
    for (const paths of [
      ['/board-preview/$', '/zzz/'],
      ['/aaa/', '/board-preview/$']
    ]) {
      expect(generateSitemap(closing(site(), ...paths)), paths.join(' ')).not.toContain('/board-preview/');
    }
  });

  it('closing the home page alone leaves every other page listed', () => {
    const s = closing(site(), '/$');
    const sitemap = generateSitemap(s)!;
    expect(sitemap).not.toContain('<loc>https://example.com/studio/</loc>');
    expect(sitemap).toContain('/board-room/</loc>');
    expect(sitemap).toContain('/blog/</loc>');
  });

  it('leave a collection’s archives under them out of the sitemap', () => {
    const open = site();
    const listed = [...generateSitemap(open)!.matchAll(/<loc>https:\/\/example\.com\/studio(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
    const archives = createSeoResolver(open)
      .published()
      .map((m) => m.route);
    // The fixture's posts collection has an index archive the sitemap lists beside its pages and entries.
    expect(listed.some((a) => !archives.includes(a))).toBe(true);
    // Every address the sitemap lists goes when its own path is closed, archives included.
    for (const a of listed) expect(generateSitemap(closing(open, `${a}$`))).not.toContain(`<loc>https://example.com/studio${a}</loc>`);
    // The archive's own metadata says so too, as the SEO panel and the audit read it.
    const archive = siteArchives(open).find((a) => !archives.includes(a.route))!;
    expect(archiveMetadata(open, archive).visibility.sitemap).toBe(true);
    expect(archiveMetadata(closing(open, archive.route), archive).visibility.sitemap).toBe(false);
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
    const pages = generateProject(s);
    expect(pages.get('src/routes/services/+page.svelte')).not.toContain('/fr/services/');
    expect(pages.get('src/routes/services/+page.svelte')).toContain('/de/leistungen/');
    // The closed version names no others either: none of them would name it back.
    expect(pages.get('src/routes/fr/services/+page.svelte')).not.toContain('hreflang');
  });

  it('match a pattern of many stars without backtracking for long', () => {
    const pattern = '/' + '*a'.repeat(40) + '$';
    const address = '/' + 'a'.repeat(39) + 'b'.repeat(200);
    const start = performance.now();
    expect(crawlerPathMatches(pattern, address)).toBe(false);
    expect(crawlerPathMatches(pattern, '/' + 'ba'.repeat(40))).toBe(true);
    expect(performance.now() - start).toBeLessThan(calibratedMs(200));
  });

  it('the page’s SEO preview says why it is not in the sitemap or llms.txt', () => {
    const s = closing(site(), '/board-preview/');
    const preview = structuredPreview(s, { kind: 'page', pageId: 'pg_board' })!;
    const line = (id: string) => preview.status.find((l) => l.id === id)!;
    expect(line('sitemap')).toMatchObject({ on: false, value: expect.stringMatching(/closed path/i) });
    expect(line('llms')).toMatchObject({ on: false, value: expect.stringMatching(/closed path/i) });
    expect(line('search').on).toBe(true);
    // A copy of another address that is also closed is left out for both reasons, and says so.
    const copied = run(s, { type: 'page.update', pageId: 'pg_board', canonical: 'https://news.example.org/board/' });
    const both = structuredPreview(copied, { kind: 'page', pageId: 'pg_board' })!.status.find((l) => l.id === 'sitemap')!;
    expect(both.value).toMatch(/closed path.*canonical URL names another address/);
    // An open page that is a copy keeps the copy's reason alone.
    const reopened = structuredPreview(closing(copied, '/zzz/'), { kind: 'page', pageId: 'pg_board' })!.status.find(
      (l) => l.id === 'sitemap'
    )!;
    expect(reopened.value).toBe('No: its canonical URL names another address, so this copy is left out');
  });
});
