/**
 * Redirects from a file's old address (#2163), as another website had it (/about.html, /s/brochure.pdf): kept as
 * typed, one exact rule for each host, no page of its own, and answered by the site's server hook.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetRecord, ProjectState, SiteRedirect } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, generateSiteHandle, redirectFile, redirectModuleFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import {
  CLOUDFLARE_RULES_MAX,
  excessRulesMessage,
  excessHostRules,
  generateHostRedirects,
  generateHtaccess,
  generateVercelConfig,
  HOST_REDIRECTS_FILE,
  hostRuleMessages,
  HTACCESS_FILE,
  overlongHostRules,
  VERCEL_CONFIG_FILE
} from '@generator/host-redirects';
import { publicationPlan } from '@generator/checks';
import { resolveRedirects } from '@shared/redirects';
import { runSeoAudit } from '@pipeline/seo-audit';
import { redirectsRead } from '@agent/context';
import { fileAtAddress, withheldRoutes, withheldStaticFiles } from '../../src/main/export';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const refusal = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The change was not refused.');
};
const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!;
const site = () => createStarterState('business', 'Riverside Studio', false);
const withRedirects = (s: ProjectState, redirects: SiteRedirect[]): ProjectState => ({ ...s, site: { ...s.site, redirects } });
/** The Home page's first link, sent to `target`. */
function linkHome(s: ProjectState, target: string): ProjectState {
  const home = s.pages[s.site.homePageId];
  for (const node of Object.values(home.nodes)) {
    if (node.kind !== 'instance') continue;
    const prop = Object.keys(node.props).find((k) => {
      const v = node.props[k];
      return !!v && typeof v === 'object' && 'type' in v;
    });
    if (prop)
      return run(s, {
        type: 'instance.setProp',
        owner: { kind: 'page', id: home.id },
        nodeId: node.id,
        prop,
        value: { type: 'url', target }
      });
  }
  throw new Error('Home has no link.');
}
const published = (s: ProjectState, patch: Partial<ProjectState['site']>): ProjectState => ({ ...s, site: { ...s.site, ...patch } });
const library = (s: ProjectState, asset: Partial<AssetRecord> & { file: string }): ProjectState => ({
  ...s,
  assets: {
    ...s.assets,
    assets: {
      ...s.assets.assets,
      as_brochure: {
        id: 'as_brochure',
        name: 'Brochure',
        mime: 'application/pdf',
        bytes: 1,
        hash: 'h',
        kind: 'document',
        ...asset
      } as AssetRecord
    }
  }
});

/** The site's server hook, run: what it answers a request for `url` with, or 'page' when it leaves it to SvelteKit. */
function hook(s: ProjectState, env: { building?: boolean; dev?: boolean } = {}) {
  const code = generateSiteHandle(s)
    .replace(/^import .*$/gm, '')
    .replace('export function siteoriginHandle', 'function siteoriginHandle');
  // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
  const handle = new Function('building', 'dev', 'publishNotFound', `${code}\nreturn siteoriginHandle;`)(
    !!env.building,
    !!env.dev,
    () => ''
  ) as (input: unknown) => Response | 'page';
  return (url: string, method = 'GET') => {
    const out = handle({
      event: { url: new URL(url, 'https://example.com'), request: { method }, route: { id: null } },
      resolve: () => 'page'
    });
    return out === 'page' ? out : [out.status, out.headers.get('location')];
  };
}

describe('a file as an old address', () => {
  it('is kept as typed, with no slash added, and changed and removed by that name', () => {
    const s = site();
    const pageId = pageAt(s, '/about/').id;
    for (const from of [
      '/about.html',
      '/about.htm',
      '/contact.php',
      '/default.asp',
      '/services.aspx',
      '/s/wedding-pricing-2025.pdf',
      '/old/feed.xml',
      '/Files/Wedding_Pricing 2025.PDF',
      '/お知らせ.html',
      '/assets/old-name.pdf'
    ]) {
      expect(run(s, { type: 'redirect.add', from, pageId }).site.redirects).toEqual([{ from, custom: true, pageId }]);
    }
    // As a browser copies it. With a slash after it, it is another address, which no file has (#5965).
    expect(run(s, { type: 'redirect.add', from: '/s/Wedding%20Pricing.pdf', pageId }).site.redirects![0].from).toBe(
      '/s/Wedding Pricing.pdf'
    );
    expect(refusal(s, { type: 'redirect.add', from: '/s/Wedding%20Pricing.pdf/', pageId })).toMatch(/leave out the “\/” after it/);
    // An accent typed apart stays apart: the old link asks for those very bytes.
    expect(run(s, { type: 'redirect.add', from: '/caf%65%CC%81.pdf', pageId }).site.redirects![0].from).toBe('/café.pdf');
    const kept = run(s, { type: 'redirect.add', from: '/About.html', pageId });
    expect(refusal(kept, { type: 'redirect.add', from: '/about.html', pageId })).toMatch(/already sends visitors on/);
    expect(run(kept, { type: 'redirect.update', from: '/About.html', to: '/contact/' }).site.redirects).toEqual([
      { from: '/About.html', custom: true, to: '/contact/' }
    ]);
    expect(run(kept, { type: 'redirect.remove', from: '/About.html' }).site.redirects).toBeUndefined();
    for (const type of ['redirect.update', 'redirect.remove'] as const)
      expect(
        refusal(kept, { type, from: '/About.html/', ...(type === 'redirect.update' ? { to: '/contact/' } : {}) } as EditOperation)
      ).toMatch(/is not an old address/);
    // Named another way than it is kept: encoded.
    expect(run(kept, { type: 'redirect.update', from: '/%41bout.html', to: '/contact/' }).site.redirects![0]).toMatchObject({
      from: '/About.html',
      to: '/contact/'
    });
    expect(run(kept, { type: 'redirect.remove', from: '/%41bout.html' }).site.redirects).toBeUndefined();
    // A page's is kept as typed too, with the slash a page's address ends in.
    expect(run(s, { type: 'redirect.add', from: '/Old Services', pageId }).site.redirects![0].from).toBe('/Old Services/');
  });

  it('is refused where the website keeps files of its own, and where a host would read a rule', () => {
    const s = site();
    const pageId = pageAt(s, '/about/').id;
    const add = (from: string) => refusal(s, { type: 'redirect.add', from, pageId });
    for (const from of [
      '/_app/immutable/start.js',
      '/api/send.php',
      '/sitemap.xml',
      '/Robots.txt',
      '/rss.xml',
      '/404.html',
      '/index.html',
      '/services/index.html',
      '/about/index.html.md',
      '/vercel.json',
      '/favicon.ico',
      '/s/__route.js',
      '/s/__data.json',
      '/s/report.html__data.json',
      '/s/report.html__route.js'
    ])
      expect(add(from), from).toMatch(/kept for the website’s own files/);
    for (const from of ['/a*.pdf', '/:splat.html', '/menu(1).pdf', '/a$.pdf', '/[slug].html'])
      expect(add(from), from).toMatch(/use only letters, numbers/);
    expect(add('/.well-known/a.txt')).toMatch(/starts with a dot/);
    expect(add('/a/../b.pdf')).toMatch(/starts with a dot/);
    expect(add(`/${'é'.repeat(80)}.pdf`)).toMatch(/too long/);
    expect(add('/a/b/c/d/e/f/g/h.pdf')).toMatch(/at most 7 levels/);
    // Only the endings SvelteKit reads itself: a name that merely ends alike is an old file like any other.
    expect(run(s, { type: 'redirect.add', from: '/s/report__route.js', pageId }).site.redirects).toHaveLength(1);
    // Anything else with a dot is a page's, refused as before.
    expect(add('/version-2.0')).toMatch(/can’t be part of an old address/);
    // Only the old address is a file's: nothing is sent to one.
    expect(refusal(s, { type: 'redirect.add', from: '/old/', to: '/about.html' })).toMatch(/can’t be part of an address/);
  });

  it('never takes the place of a file the website serves from Assets', () => {
    const s = library(site(), {
      kind: 'image',
      file: 'static/assets/brochure-1a2b.pdf',
      variants: [{ width: 320, file: 'static/assets/photo-320.webp' }]
    });
    const pageId = pageAt(s, '/about/').id;
    for (const from of ['/assets/brochure-1a2b.pdf', '/Assets/Brochure-1a2b.pdf', '/assets/photo-320.webp'])
      expect(refusal(s, { type: 'redirect.add', from, pageId }), from).toMatch(/is the address of “Brochure” in Assets/);
    // One saved before the file arrived is left out, and Project health says so.
    const later = withRedirects(s, [{ from: '/assets/brochure-1a2b.pdf', pageId }]);
    expect(resolveRedirects(later, 'website').live).toEqual([]);
    expect(generateHostRedirects(later)).toBeNull();
    expect(redirectsRead(later).redirects[0]).toMatchObject({ inactive: 'a file in Assets has this address, so visitors get the file' });
    expect(
      validateState(later)
        .filter((d) => d.code.startsWith('REDIRECT_'))
        .map((d) => [d.code, d.severity, d.site])
    ).toEqual([['REDIRECT_SHADOWED', 'warning', 'redirect:/assets/brochure-1a2b.pdf']]);
  });

  it('gets one exact rule in each host’s file, all written for every static site (#3101)', () => {
    const s = published(site(), { baseUrl: 'https://example.com/studio/' });
    const state = withRedirects(s, [
      { from: '/s/Wedding Pricing.pdf', to: '/about/' },
      { from: '/about.html', to: 'https://shop.example.com/' },
      { from: '/team/', to: '/about/' }
    ]);
    // One _redirects for Cloudflare Pages and Netlify, as #3101 tried on both: every forced rule first (Netlify's, ahead
    // of the page an old address keeps), then the plain ones Cloudflare Pages reads, a page's with and without its
    // trailing slash, a file's as it is.
    const rules = (st: ProjectState) =>
      generateHostRedirects(st)!
        .split('\n')
        .filter((l) => l && !l.startsWith('#'));
    expect(rules(state)).toEqual([
      '/studio/s/Wedding%20Pricing.pdf /studio/about/ 301!',
      '/studio/about.html https://shop.example.com/ 301!',
      '/studio/team/ /studio/about/ 301!',
      '/studio/s/Wedding%20Pricing.pdf /studio/about/ 301',
      '/studio/about.html https://shop.example.com/ 301',
      '/studio/team/ /studio/about/ 301',
      '/studio/team /studio/about/ 301'
    ]);
    const vercel = JSON.parse(generateVercelConfig(state)!) as { redirects: unknown[] };
    expect(vercel.redirects).toEqual(
      [
        ['/studio/s/Wedding%20Pricing.pdf', '/studio/about/'],
        ['/studio/about.html', 'https://shop.example.com/'],
        ['/studio/team/', '/studio/about/'],
        ['/studio/team', '/studio/about/']
      ].map(([source, destination]) => ({ source, destination, statusCode: 301 }))
    );
    expect(
      generateHtaccess(state)!
        .split('\n')
        .filter((l) => l.includes('RedirectMatch'))
    ).toEqual([
      '  RedirectMatch 301 "^/studio/s/Wedding Pricing[.]pdf$" "/studio/about/"',
      '  RedirectMatch 301 "^/studio/about[.]html$" "https://shop.example.com/?#"',
      '  RedirectMatch 301 "^/studio/team/?$" "/studio/about/"'
    ]);
    expect(generateHtaccess(state)).toContain('ErrorDocument 404 /studio/404.html\n');
    const files = generateProject(state);
    expect(files.get(HOST_REDIRECTS_FILE)).toBe(generateHostRedirects(state));
    expect(files.get(VERCEL_CONFIG_FILE)).toBe(generateVercelConfig(state));
    expect(files.get(HTACCESS_FILE)).toBe(generateHtaccess(state));
  });

  it('warns in Project health and the export once _redirects holds more rules than Cloudflare Pages reads', () => {
    const at = (pages: number, files: number, extra: SiteRedirect[] = []) => {
      const state = withRedirects(site(), [
        ...Array.from({ length: pages }, (_, n) => ({ from: `/old-${n}/`, to: '/about/' })),
        ...Array.from({ length: files }, (_, n) => ({ from: `/s/brochure-${n}.pdf`, to: '/about/' })),
        ...extra
      ]);
      return {
        state,
        lines: generateHostRedirects(state)!
          .split('\n')
          .filter((l) => l && !l.startsWith('#')).length
      };
    };
    // A page's old address takes three rules (forced, with and without its slash), a file's two: 666 and 1 fill 2,000.
    const full = at(666, 1);
    expect(full.lines).toBe(CLOUDFLARE_RULES_MAX);
    expect(excessHostRules(full.state)).toBeNull();
    expect(validateState(full.state).filter((d) => d.code === 'REDIRECT_TOO_MANY_RULES')).toEqual([]);
    // One more is one past what Pages reads.
    const over = at(665, 3);
    expect(over.lines).toBe(2001);
    expect(excessHostRules(over.state)).toBe(2001);
    expect(
      validateState(over.state)
        .filter((d) => d.code === 'REDIRECT_TOO_MANY_RULES')
        .map((d) => [d.severity, d.message, d.site])
    ).toEqual([['warning', excessRulesMessage(), 'redirect:']]);
    expect(excessRulesMessage()).toContain('more than the 2,000 rules');
    expect(hostRuleMessages(over.state)).toContain(excessRulesMessage());
    // The whole file is still written, for Netlify, which reads every rule.
    expect(generateHostRedirects(over.state)).toContain('/s/brochure-2.pdf /about/ 301\n');
    // A line too long for Pages to read is never counted: Project health names it on its own (overlongHostRules). A
    // chain through an address with a long section makes three: 665 pages, a file and the address it leads through
    // fill 2,000 with them.
    const tail = 'x'.repeat(440);
    const chained = `/${'a'.repeat(60)}/${'b'.repeat(60)}/`;
    const long = at(665, 1, [
      { from: '/next/', to: `/about/#${tail}` },
      { from: chained, to: `/next/?q=${tail}` }
    ]);
    expect(overlongHostRules(long.state)).toEqual([chained]);
    expect(long.lines).toBe(2003);
    expect(excessHostRules(long.state)).toBeNull();
    // A Node.js server answers its old addresses itself.
    expect(excessHostRules(published(over.state, { deployTarget: 'node' }))).toBeNull();
  });

  it('has no page or route module, on a static site or a Node.js server', () => {
    const state = withRedirects(site(), [
      { from: '/s/brochure.pdf', to: '/about/' },
      { from: '/team/', to: '/about/' }
    ]);
    for (const st of [state, published(state, { deployTarget: 'node' })]) {
      const files = [...generateProject(st).keys()];
      expect(files).not.toContain(redirectFile('/s/brochure.pdf'));
      expect(files).not.toContain(redirectModuleFile('/s/brochure.pdf'));
      expect(files).toContain(redirectFile('/team/'));
      expect(files.includes(redirectModuleFile('/team/'))).toBe(st.site.deployTarget === 'node');
      expect(generateProject(st).get('src/routes/+layout.svelte')).not.toContain('brochure.pdf');
    }
  });

  it('is answered by the site’s server hook with a permanent redirect, matched exactly', () => {
    const state = published(
      withRedirects(site(), [
        { from: '/s/Wedding Pricing.pdf', to: '/about/' },
        { from: '/shop.php', to: 'https://shop.example.com/' }
      ]),
      { baseUrl: 'https://example.com/studio/', deployTarget: 'node' }
    );
    const ask = hook(state);
    expect(ask('/studio/s/Wedding%20Pricing.pdf')).toEqual([301, '/studio/about/']);
    expect(ask('/studio/s/Wedding%20Pricing.pdf?src=qr', 'HEAD')).toEqual([301, '/studio/about/?src=qr']);
    expect(ask('/studio/shop.php?id=3')).toEqual([301, 'https://shop.example.com/#']);
    expect(ask('/studio/s/wedding%20pricing.pdf')).toBe('page');
    expect(ask('/studio/shop.php', 'POST')).toBe('page');
    expect(ask('/studio/shop.php/')).toBe('page');
    expect(ask('/shop.php')).toBe('page');
    // The hook the website gets names what it uses, and a static build runs it too, where it keeps such links building.
    const generated = generateProject(state).get('src/lib/siteorigin/runtime/handle.server.js') as string;
    expect(generated).toContain("import { building, dev } from '$app/env';");
    expect(generated).toContain('const MOVED');
    expect(generated).toContain('/studio/shop.php');
    expect(generateProject(state).get('src/hooks.server.js')).toContain(
      "export { siteoriginHandle as handle } from './lib/siteorigin/runtime/handle.server.js';"
    );
    const hosted = published(state, { deployTarget: undefined });
    expect(hook(hosted, { building: true })('/studio/shop.php')).toEqual([204, null]);
    // A route's old address has its own page and module, never an answer from the hook.
    expect(generateSiteHandle(withRedirects(site(), [{ from: '/team/', to: '/about/' }]))).not.toContain('MOVED');
    expect(ask('/studio/%E0%A4%A')).toBe('page');
    // While the site is built, a link to one writes no file; the development server has no page there.
    expect(hook(state, { building: true })('/studio/shop.php')).toEqual([204, null]);
    expect(hook(state, { dev: true })('/studio/shop.php')).toBe('page');
    // A site in more than one language runs the same lookup, and a site without such an address has none.
    const other = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const multilingual = { ...state, pages: { ...state.pages, [other.id]: { ...other, language: 'fr' } } };
    expect(generateSiteHandle(multilingual)).toContain('const LANGUAGES');
    expect(hook(multilingual)('/studio/shop.php')).toEqual([301, 'https://shop.example.com/#']);
    expect(generateSiteHandle(site())).not.toContain('MOVED');
  });

  it('is left out while it leads to a draft, and a typed link to it is a link to that draft', () => {
    let s = run(
      site(),
      { type: 'page.create', pageId: 'pg_preview01', title: 'Preview', route: '/preview/' },
      { type: 'page.update', pageId: 'pg_preview01', draft: true }
    );
    s = published(withRedirects(s, [{ from: '/old-preview.html', pageId: 'pg_preview01' }]), { baseUrl: 'https://example.com/' });
    const live = publishedState(s);
    expect(generateHostRedirects(live)).toBeNull();
    expect(withheldRoutes(s, live).map((r) => r.route)).toEqual(['/preview/', '/old-preview.html']);
    expect(publicationPlan(linkHome(s, 'https://example.com/old-preview.html')).draftLinks).toHaveLength(1);
  });

  it('is an address the site answers, for the check of its links to itself', () => {
    const s = published(site(), { baseUrl: 'https://example.com/' });
    const linked = linkHome(s, 'https://example.com/about-us.html');
    const missing = (st: ProjectState) => runSeoAudit(st).filter((f) => f.code === 'SEO_LINK_OWN_MISSING').length;
    expect(missing(linked)).toBe(1);
    expect(missing(withRedirects(linked, [{ from: '/about-us.html', to: '/about/' }]))).toBe(0);
  });

  it('keeps a draft’s address back from a file of the author’s own there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-file-redirect-'));
    try {
      let s = run(
        site(),
        { type: 'page.create', pageId: 'pg_preview01', title: 'Preview', route: '/preview/' },
        { type: 'page.update', pageId: 'pg_preview01', draft: true }
      );
      s = withRedirects(s, [{ from: '/s/Old Preview.html', pageId: 'pg_preview01' }]);
      expect(withheldStaticFiles(dir, s)).toEqual([]);
      mkdirSync(join(dir, 'static/s'), { recursive: true });
      writeFileSync(join(dir, 'static/s/Old Preview.html'), 'copy');
      expect(withheldStaticFiles(dir, s)).toEqual([{ file: 'static/s/Old Preview.html', route: '/s/Old Preview.html', draft: 'Preview' }]);
      // A folder of that name with a page in it answers there too; a file only spelled alike does not.
      rmSync(join(dir, 'static/s/Old Preview.html'));
      writeFileSync(join(dir, 'static/s/Old Preview.htmlindex.html'), 'unrelated');
      expect(withheldStaticFiles(dir, s)).toEqual([]);
      mkdirSync(join(dir, 'static/s/Old Preview.html'));
      writeFileSync(join(dir, 'static/s/Old Preview.html/index.html'), 'copy');
      expect(withheldStaticFiles(dir, s)).toEqual([
        { file: 'static/s/Old Preview.html/index.html', route: '/s/Old Preview.html', draft: 'Preview' }
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds a file the website has at the address, spelled as the address is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-file-redirect-'));
    try {
      mkdirSync(join(dir, 's/folder.pdf'), { recursive: true });
      writeFileSync(join(dir, 's/Brochure.pdf'), 'pdf');
      writeFileSync(join(dir, 's/folder.pdf/index.html'), 'page');
      expect(fileAtAddress([dir], '/s/Brochure.pdf')).toBe(join(dir, 's/Brochure.pdf'));
      expect(fileAtAddress([join(dir, 'none'), dir], '/s/folder.pdf')).toBe(join(dir, 's/folder.pdf/index.html'));
      expect(fileAtAddress([dir], '/s/brochure.pdf')).toBeNull();
      expect(fileAtAddress([dir], '/s/other.pdf')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
