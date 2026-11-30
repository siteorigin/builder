/**
 * Issue 2135: a site-wide Hide from search engines (SiteDoc.noindex), for staging sites and intranets. Every generated
 * page, entry and archive says noindex, the host is sent `X-Robots-Tag: noindex` for every file, and the sitemap and
 * the files for AI agents are left out. robots.txt stays open so crawlers can read the noindex, and turning it off
 * gives back the website as it was, each page's own setting untouched.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { generateProject } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { siteArchives } from '@generator/archive';
import { generateVercelConfig } from '@generator/host-redirects';
import { siteRobotsTxt } from '@shared/crawler-policy';
import { runSeoAudit } from '@engine/seo-audit';
import { run, seoSite } from './fixtures/seo-site';

const hide = (s: ProjectState, on = true) => run(s, { type: 'site.update', noindex: on });

function site() {
  const { state } = seoSite();
  // Every file for AI agents on, and one page hidden on its own, to see it kept through the site-wide switch.
  return run(state, { type: 'site.update', llmsFull: true, markdownMirrors: true }, { type: 'page.create', pageId: 'pg_private', title: 'Private', route: '/private/' }, { type: 'page.update', pageId: 'pg_private', noindex: true });
}

/** Every generated page that writes the SEO head: the site's pages, its entries and its archives. */
const headed = (files: Map<string, string>) => [...files].filter(([path, text]) => path.startsWith('src/routes/') && path.endsWith('+page.svelte') && text.includes('og:title'));
const NOINDEX = '<meta name="robots" content="noindex" />';

describe('site-wide noindex', () => {
  it('is stored only while on, and leaves every page’s own setting as it was', () => {
    const s = site();
    const on = hide(s);
    expect(on.site.noindex).toBe(true);
    expect(on.pages.pg_services.seo.noindex).toBeUndefined();
    expect(on.pages.pg_private.seo.noindex).toBe(true);
    const off = hide(on, false);
    expect(Object.hasOwn(off.site, 'noindex')).toBe(false);
    expect(off.pages.pg_services.seo.noindex).toBeUndefined();
    expect(off.pages.pg_private.seo.noindex).toBe(true);
  });

  it('puts noindex on every page, entry and archive, and leaves out the sitemap and the files for AI agents', () => {
    const before = generateProject(site());
    expect(before.has('static/sitemap.xml')).toBe(true);
    expect(before.has('static/llms.txt')).toBe(true);
    expect(before.has('static/llms-full.txt')).toBe(true);
    expect(before.has('static/services/index.html.md')).toBe(true);
    expect(headed(before).filter(([, text]) => !text.includes(NOINDEX)).length).toBeGreaterThan(0);

    const s = hide(site());
    const files = generateProject(s);
    const pages = headed(files);
    // Pages, the post and the blog's index at least.
    expect(pages.length).toBeGreaterThanOrEqual(4);
    for (const [path, text] of pages) expect(text, path).toContain(NOINDEX);
    expect(files.has('static/sitemap.xml')).toBe(false);
    expect(files.has('static/llms.txt')).toBe(false);
    expect(files.has('static/llms-full.txt')).toBe(false);
    expect([...files.keys()].filter((p) => p.endsWith('.html.md'))).toEqual([]);
    // No page points agents to a Markdown copy that is not there.
    for (const [path, text] of pages) expect(text, path).not.toContain('type="text/markdown"');
  });

  it('keeps robots.txt open to crawlers, without a sitemap to name', () => {
    const open = generateProject(site()).get('static/robots.txt')!;
    expect(open).toContain('Sitemap: https://example.com/studio/sitemap.xml');
    const robots = generateProject(hide(site())).get('static/robots.txt')!;
    expect(robots).not.toMatch(/Disallow: \/\S/);
    expect(robots).not.toContain('Sitemap:');
    expect(robots).toBe(open.replace(/\n+Sitemap: .*\n/, '\n'));
    expect(siteRobotsTxt(hide(site()).site)).toBe(robots);
  });

  it('sends X-Robots-Tag: noindex for every file, on Cloudflare Pages and Netlify and on Vercel', () => {
    const before = generateProject(site()).get('static/_headers')!;
    expect(before).not.toContain('X-Robots-Tag');
    const headers = generateProject(hide(site())).get('static/_headers')!;
    expect(headers).toMatch(/\/studio\/\*\n(?: {2}.*\n)*? {2}X-Robots-Tag: noindex\n/);
    // The caching and security rules stay as they were.
    expect(headers).toContain('Cache-Control: public, max-age=31536000, immutable');
    expect(headers).toContain('X-Content-Type-Options: nosniff');

    const vercel = (s: ProjectState) => JSON.parse(generateVercelConfig(run(s, { type: 'site.update', redirectHost: 'vercel' }))!) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    expect(JSON.stringify(vercel(site()))).not.toContain('X-Robots-Tag');
    const all = vercel(hide(site())).headers.find((h) => h.source === '/studio(/.*)?')!;
    expect(all.headers).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex' });
  });

  it('marks every document as not indexable for the editor and the audit, while each keeps its own setting', () => {
    const s = hide(site());
    const services = createSeoResolver(s).resolve({ kind: 'page', pageId: 'pg_services' })!;
    expect(services.noindex).toBe(false);
    expect(services.visibility).toMatchObject({ website: true, indexable: false, sitemap: false, jsonLd: false, llms: false, siteSearch: true });
    const archive = siteArchives(s)[0];
    expect(archiveMetadata(s, archive).noindex).toBe(false);
    expect(archiveMetadata(s, archive).visibility).toMatchObject({ indexable: false, sitemap: false, llms: false, jsonLd: false });
    // Hiding the site on purpose is not a problem with llms.txt.
    expect(runSeoAudit(s).map((f) => f.code)).not.toContain('SEO_LLMS_TXT_EMPTY');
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
    expect(hidden.has('static/sitemap.xml')).toBe(false);
    const back = same(hide(hide(open), false));
    expect([...back.entries()].sort()).toEqual([...first.entries()].sort());
  });
});
