/**
 * Password protected pages and collections of a Public site (#5515, shared/route-protection.ts): which addresses the
 * website protects, that they are left out of everything that lists the site (the sitemap, the feeds, the files for AI
 * agents, site search) and say noindex, that public pages' lists leave a protected collection's entries out, and what
 * the pre-publish checks say where nothing checks the password.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { protectedPageDiagnostics } from '@pipeline/validate';
import { publishedState } from '@engine/published-state';
import {
  anyProtected,
  collectionProtected,
  entryProtected,
  pageProtected,
  protectedRoutes,
  protectsAnyRoute
} from '@shared/route-protection';
import { hashSitePassword } from '@shared/site-visibility';
import { entryRoute } from '@shared/collections';
import { createSeoResolver } from '@generator/seo-metadata';
import { generateProject, generateSitemap, pageFile } from '@generator/index';
import { generateAppHtml } from '@generator/routes';
import { sitemapCoverage } from '@generator/sitemap';
import { buildSearchIndex, pageText } from '@generator/search';
import { generateLlmsTxt } from '@generator/llms';
import { feedCollectionIds, generateRssFeed } from '@generator/rss';
import { keptBack } from '@generator/collection-loops';
import { placedRows } from '@generator/resolve';
import { run, seoSite } from './fixtures/seo-site';

/** The SEO fixture with Services and the posts collection protected, and llms.txt on. */
function protectedSite(): { s: ProjectState; home: string; route: string } {
  const { state, home, services } = seoSite();
  const s = run(
    state,
    { type: 'site.update', llmsTxt: true } as never,
    { type: 'page.update', pageId: services, passwordProtected: true },
    { type: 'collection.update', collectionId: 'posts', passwordProtected: true }
  );
  const posts = s.collections.posts;
  return { s, home, route: entryRoute(posts, posts.entries.en_spring)! };
}

const sitemapUrls = (s: ProjectState) => [...(generateSitemap(s) ?? '').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);

describe('which addresses the website protects', () => {
  it('protects the page, and the collection’s entries, index and archives, only while the site is Public', () => {
    const { s, route } = protectedSite();
    expect(pageProtected(s, s.pages.pg_services)).toBe(true);
    expect(collectionProtected(s.collections.posts.settings)).toBe(true);
    expect(entryProtected(s, 'posts')).toBe(true);
    const routes = protectedRoutes(publishedState(s));
    expect(routes).toContain('/services/');
    expect(routes).toContain(route);
    expect(routes).toContain(s.collections.posts.settings.route);
    expect(routes).not.toContain('/');
    expect(protectsAnyRoute(s)).toBe(true);
    // Held, or the whole site behind its password: no page has a check of its own.
    for (const visibility of ['coming-soon', 'maintenance', 'password'] as const) {
      const held = run(s, { type: 'site.update', visibility });
      expect(protectedRoutes(publishedState(held))).toEqual([]);
      expect(protectsAnyRoute(held)).toBe(false);
    }
    // A draft is no address of the website, though the switch counts for Site visibility's password.
    const drafted = run(
      s,
      { type: 'page.update', pageId: 'pg_services', draft: true },
      { type: 'collection.update', collectionId: 'posts', passwordProtected: false }
    );
    expect(protectedRoutes(publishedState(drafted))).toEqual([]);
    expect(protectsAnyRoute(drafted)).toBe(false);
    expect(anyProtected(drafted)).toBe(true);
  });

  it('never protects Home, and stores the switch only while it is on', () => {
    const { s, home } = protectedSite();
    expect(() => applyOperations(s, [{ type: 'page.update', pageId: home, passwordProtected: true }])).toThrow(/Home page/);
    // Nor does a protected page become Home, where it would go out open.
    expect(() => applyOperations(s, [{ type: 'page.setHome', pageId: 'pg_services' }])).toThrow(/Turn off Require a password/);
    expect(
      run(s, { type: 'page.update', pageId: 'pg_services', passwordProtected: false }, { type: 'page.setHome', pageId: 'pg_services' }).site
        .homePageId
    ).toBe('pg_services');
    // A Home page protected by hand is still open: it is where the lock page leads back to.
    const byHand = structuredClone(s);
    byHand.pages[home].passwordProtected = true;
    expect(pageProtected(byHand, byHand.pages[home])).toBe(false);
    const off = run(
      s,
      { type: 'page.update', pageId: 'pg_services', passwordProtected: false },
      { type: 'collection.update', collectionId: 'posts', passwordProtected: false }
    );
    expect('passwordProtected' in off.pages.pg_services).toBe(false);
    expect('passwordProtected' in off.collections.posts.settings).toBe(false);
    expect(protectedRoutes(publishedState(off))).toEqual([]);
  });
});

describe('what lists the site', () => {
  it('leaves protected pages and entries out of the sitemap, feeds, llms.txt and site search, and says noindex', () => {
    const { s, route } = protectedSite();
    const resolver = createSeoResolver(s);
    const services = resolver.resolve({ kind: 'page', pageId: 'pg_services' })!;
    const spring = resolver.resolve({ kind: 'entry', collectionId: 'posts', entryId: 'en_spring' })!;
    for (const meta of [services, spring]) {
      expect(meta).toMatchObject({ noindex: true, searchHidden: true });
      expect(meta.visibility).toMatchObject({
        website: true,
        indexable: false,
        sitemap: false,
        siteSearch: false,
        llms: false,
        jsonLd: false
      });
    }
    // The page's own setting is left as the author set it.
    expect(s.pages.pg_services.seo.noindex).toBeUndefined();
    const urls = sitemapUrls(s);
    expect(urls.some((u) => u.endsWith('/services/'))).toBe(false);
    expect(urls.some((u) => u.endsWith(route))).toBe(false);
    expect(urls.some((u) => u.endsWith(s.collections.posts.settings.route!))).toBe(false);
    expect(urls).toContain('https://example.com/studio/');
    // The Sitemap tab says why.
    const rows = sitemapCoverage(s).rows;
    expect(rows.find((r) => r.subject.kind === 'page' && r.subject.pageId === 'pg_services')?.excluded).toBe('protected');
    expect(rows.find((r) => r.kind === 'entry')?.excluded).toBe('protected');
    expect(rows.filter((r) => r.kind === 'archive').every((r) => r.excluded === 'protected')).toBe(true);
    // No feed lists them, so the site has none.
    expect(generateRssFeed(s)).toBeNull();
    expect(feedCollectionIds(s)).toEqual([]);
    const llms = generateLlmsTxt(s);
    expect(llms).not.toContain('Spring pottery classes');
    expect(llms).not.toContain('/services/');
    const found = buildSearchIndex(s).map((e) => e.route);
    expect(found).not.toContain('/services/');
    expect(found).not.toContain(route);
    expect(found).not.toContain(s.collections.posts.settings.route);
    // Each protected page's head asks search engines not to list it.
    const files = generateProject(s);
    expect(files.get(pageFile(s.pages.pg_services))).toContain('<meta name="robots" content="noindex" />');
    // Before protection, each was listed.
    const open = run(
      s,
      { type: 'page.update', pageId: 'pg_services', passwordProtected: false },
      { type: 'collection.update', collectionId: 'posts', passwordProtected: false }
    );
    expect(sitemapUrls(open).some((u) => u.endsWith('/services/'))).toBe(true);
    expect(generateRssFeed(open)).toContain('Spring pottery classes');
    expect(buildSearchIndex(open).map((e) => e.route)).toContain('/services/');
  });

  it('opens every link as a whole new page while a page is protected, so each reaches the server’s check', () => {
    const { s } = protectedSite();
    expect(generateAppHtml(s)).toContain('<body data-sveltekit-preload-data="hover" data-sveltekit-reload>');
    const open = run(
      s,
      { type: 'page.update', pageId: 'pg_services', passwordProtected: false },
      { type: 'collection.update', collectionId: 'posts', passwordProtected: false }
    );
    expect(generateAppHtml(open)).not.toContain('data-sveltekit-reload');
  });
});

describe('lists of a protected collection', () => {
  it('show its entries only where visitors need the password too', () => {
    const { s } = protectedSite();
    const posts = s.collections.posts;
    // A public page, the header and footer: left out. A protected page, or the collection's own pages: shown.
    expect(keptBack(s, posts, {})).toBe(true);
    expect(keptBack(s, posts, { private: true })).toBe(false);
    expect(keptBack(s, posts, { entry: { collectionId: 'posts', entryId: 'en_spring' } })).toBe(false);
    expect(keptBack(s, posts, { archive: { collectionId: 'posts', entryIds: [] } })).toBe(false);
    // An entry feed (a "Latest posts" section) on a public page lists none of them; on a protected page, all.
    expect(placedRows({ state: s }, { feed: 'entries' })).toEqual([]);
    expect(placedRows({ state: s, private: true }, { feed: 'entries' }).map((r) => r.title)).toEqual(['Spring pottery classes']);
    const open = run(s, { type: 'collection.update', collectionId: 'posts', passwordProtected: false });
    expect(keptBack(open, open.collections.posts, {})).toBe(false);
    // With the whole site behind its password, every page lists them, and no page has a check of its own.
    const whole = run(s, { type: 'site.update', visibility: 'password' });
    expect(keptBack(whole, whole.collections.posts, {})).toBe(false);
    expect(placedRows({ state: whole }, { feed: 'entries' }).map((r) => r.title)).toEqual(['Spring pottery classes']);
    expect(pageProtected(whole, whole.pages.pg_services)).toBe(false);
    expect(entryProtected(whole, 'posts')).toBe(false);
    expect(placedRows({ state: open }, { feed: 'entries' }).map((r) => r.title)).toEqual(['Spring pottery classes']);
  });
});

describe('a public page’s words in site search', () => {
  it('leave out the entries of a protected collection its list of posts would show', () => {
    const { s, home } = protectedSite();
    const placed = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'blog.posts', props: {} }
    ]).state;
    expect(pageText(placed, placed.pages[home])).not.toContain('Spring pottery classes');
    const open = run(placed, { type: 'collection.update', collectionId: 'posts', passwordProtected: false });
    expect(pageText(open, open.pages[home])).toContain('Spring pottery classes');
  });
});

describe('the pre-publish checks', () => {
  it('warn where nothing checks the password, and where none is set', async () => {
    const { s } = protectedSite();
    // A static website: each protected page and collection goes out open.
    const statics = protectedPageDiagnostics(s);
    expect(statics.map((d) => d.owner)).toEqual([
      { kind: 'page', id: 'pg_services' },
      { kind: 'collection', id: 'posts' }
    ]);
    expect(statics.every((d) => d.severity === 'warning' && d.code === 'PAGE_PASSWORD_UNCHECKED')).toBe(true);
    expect(statics[0].message).toMatch(/static website .* can’t check one, so anyone with its address can open it/);
    // A Node.js server checks it, once a password is set; published to a host's own server code, nothing does yet.
    const node = run(s, { type: 'site.update', deployTarget: 'node' } as never);
    expect(protectedPageDiagnostics(node).map((d) => d.message)).toEqual([
      expect.stringMatching(/Some pages ask for a password, but none is set/)
    ]);
    const set = run(node, { type: 'site.update', password: await hashSitePassword('open sesame 1') } as never);
    expect(protectedPageDiagnostics(set)).toEqual([]);
    expect(protectedPageDiagnostics(set, 'vercel')[0].message).toMatch(/can’t check one on Vercel yet/);
    // A protected page's version in another language that is public: each such version is named.
    const linked = structuredClone(set);
    const fr = structuredClone(linked.pages.pg_services);
    Object.assign(fr, { id: 'pg_services_fr', route: '/fr/services/', title: 'Cours', language: 'fr', translationGroup: 'tg' });
    delete fr.passwordProtected;
    linked.pages[fr.id] = fr;
    linked.site.pageOrder.push(fr.id);
    linked.pages.pg_services.translationGroup = 'tg';
    const translated = protectedPageDiagnostics(linked);
    expect(translated.map((d) => d.owner)).toEqual([{ kind: 'page', id: 'pg_services_fr' }]);
    expect(translated[0].message).toMatch(/“Cours”, doesn’t, so anyone can read that one/);
    linked.pages.pg_services_fr.passwordProtected = true;
    expect(protectedPageDiagnostics(linked)).toEqual([]);
    // Nothing to say while the whole site is behind its password, or held.
    expect(protectedPageDiagnostics(run(s, { type: 'site.update', visibility: 'password' }))).toEqual([]);
  });

  it('take Cloudflare Pages as checking the password of a static website’s protected pages (#5516)', async () => {
    const { s } = protectedSite();
    // Not yet sent anywhere, a static website is told where its password is checked.
    expect(protectedPageDiagnostics(s)[0].message).toMatch(/publish the site to Cloudflare Pages or export it for Cloudflare Pages/);
    // Going to Cloudflare Pages, its _worker.js checks it: only a missing password is said, as the delivery stops.
    expect(protectedPageDiagnostics(s, 'cloudflare').map((d) => d.message)).toEqual([
      expect.stringMatching(/Some pages ask for a password, but none is set, so the website can’t be published/)
    ]);
    const set = run(s, { type: 'site.update', password: await hashSitePassword('open sesame 1') } as never);
    expect(protectedPageDiagnostics(set, 'cloudflare')).toEqual([]);
    // Any other host still serves them open.
    for (const host of ['vercel', 'netlify', 'web-server'] as const)
      expect([host, protectedPageDiagnostics(set, host).map((d) => d.owner)]).toEqual([
        host,
        [
          { kind: 'page', id: 'pg_services' },
          { kind: 'collection', id: 'posts' }
        ]
      ]);
    // A full site on a Cloudflare Worker runs the host's own server code, where nothing checks it yet.
    const node = run(set, { type: 'site.update', deployTarget: 'node' } as never);
    expect(protectedPageDiagnostics(node, 'cloudflare')[0].message).toMatch(/can’t check one on Cloudflare yet/);
  });
});
