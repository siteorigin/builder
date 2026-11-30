/**
 * Issue 2135: a site-wide Hide from search engines (SiteDoc.noindex), for staging sites and intranets. Every generated
 * page, entry and archive says noindex, a static host is sent `X-Robots-Tag: noindex` for every file, and the sitemap
 * and the files for AI agents are left out. robots.txt keeps its rules so crawlers can read the noindex, the SEO audit
 * still judges every page as it would be listed, and turning it off gives back the website as it was.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { generateProject } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { siteArchives } from '@generator/archive';
import { runSeoAudit } from '@engine/seo-audit';
import { structuredPreview } from '../../src/renderer/src/lib/seo-preview';
import { run, seoSite } from './fixtures/seo-site';

const hide = (s: ProjectState, on = true) => run(s, { type: 'site.update', noindex: on });

function site() {
  const { state } = seoSite();
  // Every file for AI agents on, and one page hidden on its own, to see it kept through the site-wide switch.
  return run(state, { type: 'site.update', llmsFull: true, markdownMirrors: true }, { type: 'page.create', pageId: 'pg_private', title: 'Private', route: '/private/' }, { type: 'page.update', pageId: 'pg_private', noindex: true });
}

const NOINDEX = '<meta name="robots" content="noindex" />';
const MIRROR_LINK = 'type="text/markdown"';
const PAGES = {
  home: 'src/routes/+page.svelte',
  services: 'src/routes/services/+page.svelte',
  private: 'src/routes/private/+page.svelte',
  post: 'src/routes/blog/spring-pottery-classes/+page.svelte',
  archive: 'src/routes/blog/+page.svelte'
};

describe('site-wide noindex', () => {
  it('is stored only while on, kept through other site changes, and leaves every page’s own setting as it was', () => {
    const s = site();
    const on = hide(s);
    expect(on.site.noindex).toBe(true);
    expect(on.pages.pg_services.seo.noindex).toBeUndefined();
    expect(on.pages.pg_private.seo.noindex).toBe(true);
    expect(run(on, { type: 'site.update', description: 'Still hidden.' }).site.noindex).toBe(true);
    const off = hide(on, false);
    expect(Object.hasOwn(off.site, 'noindex')).toBe(false);
    expect(off.pages.pg_services.seo.noindex).toBeUndefined();
    expect(off.pages.pg_private.seo.noindex).toBe(true);
  });

  it('puts noindex on every page, entry and archive, and leaves out the sitemap and the files for AI agents', () => {
    const before = generateProject(site());
    // Open: only the page hidden on its own says noindex, and each listed page points to its Markdown copy.
    for (const [name, path] of Object.entries(PAGES)) expect(before.get(path)!.includes(NOINDEX), name).toBe(name === 'private');
    expect(before.get(PAGES.services)).toContain(MIRROR_LINK);
    for (const p of ['static/sitemap.xml', 'static/llms.txt', 'static/llms-full.txt', 'static/services/index.html.md']) expect(before.has(p), p).toBe(true);

    const files = generateProject(hide(site()));
    for (const [name, path] of Object.entries(PAGES)) {
      expect(files.get(path), name).toContain(NOINDEX);
      expect(files.get(path), name).not.toContain(MIRROR_LINK);
    }
    // Structured data stays, so the staging site shows what the live one will.
    expect(files.get(PAGES.services)).toContain('application/ld+json');
    for (const p of ['static/sitemap.xml', 'static/llms.txt', 'static/llms-full.txt']) expect(files.has(p), p).toBe(false);
    expect([...files.keys()].filter((p) => p.endsWith('.html.md'))).toEqual([]);
  });

  it('keeps robots.txt’s rules as they are, without a sitemap to name', () => {
    const open = generateProject(site()).get('static/robots.txt')!;
    expect(open).toContain('Sitemap: https://example.com/studio/sitemap.xml');
    const robots = generateProject(hide(site())).get('static/robots.txt')!;
    expect(robots).not.toMatch(/^Disallow: *\S/m);
    expect(robots).not.toContain('Sitemap:');
    expect(robots).toBe(open.replace(/\n+Sitemap: .*\n/, '\n'));
    // A path the author closed stays closed.
    const closed = (s: ProjectState) => run(s, { type: 'site.update', crawlerPolicy: { preset: 'custom', base: 'allow-all', disallowPaths: ['/private/'] } });
    expect(generateProject(hide(closed(site()))).get('static/robots.txt')).toContain('Disallow: /studio/private/');
  });

  it('sends X-Robots-Tag: noindex for every file on Cloudflare Pages, Netlify and Vercel, keeping their other rules', () => {
    const host = (s: ProjectState, redirectHost: 'cloudflare' | 'netlify' | 'vercel') => generateProject(run(s, { type: 'site.update', redirectHost }));
    for (const h of ['cloudflare', 'netlify'] as const) {
      expect(host(site(), h).get('static/_headers'), h).not.toContain('X-Robots-Tag');
      const headers = host(hide(site()), h).get('static/_headers')!;
      expect(headers, h).toMatch(/\n\/studio\/\*\n(?: {2}.*\n)*? {2}X-Robots-Tag: noindex\n/);
      expect(headers, h).toContain('Cache-Control: public, max-age=31536000, immutable');
      expect(headers, h).toContain('X-Content-Type-Options: nosniff');
    }
    type VercelConfig = { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    const vercel = (s: ProjectState) => JSON.parse(host(s, 'vercel').get('vercel.json')!) as VercelConfig;
    expect(JSON.stringify(vercel(site()))).not.toContain('X-Robots-Tag');
    const all = vercel(hide(site())).headers.find((h) => h.source === '/studio(/.*)?')!;
    expect(all.headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex' });
    expect(all.headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' });
  });

  it('leaves each document judged on its own, so the audit still checks the site as it will be listed, and says the site is hidden', () => {
    const open = site();
    const s = hide(open);
    for (const subject of [{ kind: 'page', pageId: 'pg_services' }, { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' }] as const) {
      expect(createSeoResolver(s).resolve(subject)).toEqual(createSeoResolver(open).resolve(subject));
    }
    const archive = siteArchives(s)[0];
    expect(archiveMetadata(s, archive)).toEqual(archiveMetadata(open, archive));
    // The audit gains one warning and loses nothing: a launch check still shows while the site is staged.
    const codes = (x: ProjectState) => runSeoAudit(x).map((f) => f.code).sort();
    // The fixture's blog index has no link to it, and the page hidden on its own is not one search engines would list.
    expect(codes(open)).toContain('SEO_ARCHIVE_UNLINKED');
    expect(codes(s)).toEqual([...codes(open), 'SEO_SITE_NOINDEX'].sort());
    expect(codes(open)).not.toContain('SEO_SITE_NOINDEX');
    // Hiding the site on purpose is not a problem with llms.txt.
    expect(codes(s)).not.toContain('SEO_LLMS_TXT_EMPTY');
  });

  it('tells the editor’s preview why a page is out of search, the sitemap and llms.txt', () => {
    const line = (s: ProjectState, id: string) => structuredPreview(s, { kind: 'page', pageId: 'pg_services' })!.status.find((l) => l.id === id)!;
    for (const id of ['search', 'sitemap', 'llms']) expect(line(site(), id).on, id).toBe(true);
    for (const id of ['search', 'sitemap', 'llms']) {
      expect(line(hide(site()), id).on, id).toBe(false);
      expect(line(hide(site()), id).value, id).toContain('Site visibility');
    }
    expect(line(hide(site()), 'siteSearch').on).toBe(true);
  });

  it('gives a cached run the same files as a fresh one as the switch goes on and off', () => {
    const cache = new GenerationCache();
    const same = (state: ProjectState) => {
      const cached = generateProject(state, {}, cache);
      expect([...cached.entries()].sort()).toEqual([...generateProject(state).entries()].sort());
      return cached;
    };
    const open = site();
    const first = same(open);
    const hidden = same(hide(open));
    expect(hidden.get(PAGES.services)).toContain(NOINDEX);
    expect(hidden.get('static/_headers')).toContain('X-Robots-Tag: noindex');
    expect(hidden.has('static/sitemap.xml')).toBe(false);
    const back = same(hide(hide(open), false));
    expect(back.get(PAGES.services)).not.toContain(NOINDEX);
    expect([...back.entries()].sort()).toEqual([...first.entries()].sort());
  });
});
