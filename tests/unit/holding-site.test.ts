/**
 * Issue 2616: Coming soon and Maintenance (Site visibility). While the site is held, the website it delivers holds only
 * the holding page, at Home and at every missing address: no other page, entry, archive, feed, sitemap entry, search
 * index, Markdown copy or old address. The project and the editor keep the whole site, and returning to Public gives it
 * back as it was, each page's own Hide from search engines setting included.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { generateProject, NOT_FOUND_COMPONENT } from '@generator/index';
import { siteEntries } from '@shared/collections';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { generateHoldingPage, holdingLogo, holdingState, isHoldingWebsite, HOLDING_PAGE_CLASS } from '@generator/holding';
import { HOLDING_DEFAULTS, holdingStatus, holdingText, siteVisibility } from '@shared/site-visibility';
import { siteNoindex } from '@shared/seo';
import { visibilityNoindex } from '@shared/site-visibility';
import { archivePages } from '@shared/archives';
import { image, run, seoSite } from './fixtures/seo-site';

const NOINDEX = '<meta name="robots" content="noindex" />';
const HOME = 'src/routes/+page.svelte';
const NOT_FOUND = NOT_FOUND_COMPONENT;

function site(): ProjectState {
  const { state: seo } = seoSite();
  const state = { ...seo, site: { ...seo.site, redirects: [{ from: '/what-we-do/', pageId: 'pg_services' }] } };
  // Every file for AI agents on, a page hidden on its own, and an old address kept working.
  return run(
    state,
    { type: 'site.update', llmsFull: true, markdownMirrors: true },
    { type: 'page.create', pageId: 'pg_private', title: 'Private', route: '/private/' },
    { type: 'page.update', pageId: 'pg_private', noindex: true }
  );
}

const hold = (s: ProjectState, visibility: 'public' | 'coming-soon' | 'maintenance' = 'coming-soon') =>
  run(s, { type: 'site.update', visibility });
/** The website a held site delivers, as an export makes it. */
const delivered = (s: ProjectState) => generateProject(holdingState(publishedState(s)));

describe('Site visibility’s holding modes', () => {
  it('stores a mode only while the site is held, with the holding page’s text only while it is the author’s', () => {
    const s = site();
    expect(siteVisibility(s.site)).toBe('public');
    const held = hold(s);
    expect(held.site.visibility).toBe('coming-soon');
    expect(Object.hasOwn(held.site, 'holdingPage')).toBe(false);
    expect(holdingText(held.site)).toEqual(HOLDING_DEFAULTS['coming-soon']);
    expect(holdingText(hold(s, 'maintenance').site)).toEqual(HOLDING_DEFAULTS.maintenance);
    const worded = run(held, {
      type: 'site.update',
      holdingTitle: '  Opening   in May ',
      holdingMessage: 'First line\r\nsecond line\n\nNew paragraph. '
    });
    expect(worded.site.holdingPage).toEqual({ title: 'Opening in May', message: 'First line\nsecond line\n\nNew paragraph.' });
    // Kept while the site is Public, for the next time it is held; "" gives back the default.
    const back = hold(worded, 'public');
    expect(Object.hasOwn(back.site, 'visibility')).toBe(false);
    expect(back.site.holdingPage?.title).toBe('Opening in May');
    expect(Object.hasOwn(run(worded, { type: 'site.update', holdingTitle: '', holdingMessage: '' }).site, 'holdingPage')).toBe(false);
    expect(holdingStatus(held.site)).toBe('Coming soon is on: visitors see one page.');
    expect(holdingStatus(back.site)).toBeNull();
  });

  it('hides the site from search engines by default while held, keeping Public’s setting and every page’s own for the return', () => {
    const s = site();
    expect(visibilityNoindex(s.site)).toBe(false);
    const held = hold(s);
    expect(visibilityNoindex(held.site)).toBe(true);
    // Turned off while held: the holding modes’ own setting; Public's stays off.
    const listed = run(held, { type: 'site.update', noindex: false });
    expect(visibilityNoindex(listed.site)).toBe(false);
    expect(listed.site.holdingPage).toEqual({ noindex: false });
    expect(visibilityNoindex(hold(listed, 'maintenance').site)).toBe(false);
    const back = hold(listed, 'public');
    expect(visibilityNoindex(back.site)).toBe(false);
    expect(Object.hasOwn(back.site, 'noindex')).toBe(false);
    // A site hidden while Public is hidden again when it returns, whatever the holding modes said.
    const hidden = run(s, { type: 'site.update', noindex: true });
    const heldListed = run(hidden, { type: 'site.update', visibility: 'maintenance', noindex: false });
    expect(visibilityNoindex(heldListed.site)).toBe(false);
    expect(heldListed.site.noindex).toBe(true);
    expect(visibilityNoindex(hold(heldListed, 'public').site)).toBe(true);
    // The whole site keeps Public's setting (its source and the editor's SEO views); only the holding website reads the
    // holding modes' own.
    expect(siteNoindex(held.site)).toBe(false);
    expect(siteNoindex(holdingState(publishedState(held)).site)).toBe(true);
    expect(siteNoindex(heldListed.site)).toBe(true);
    expect(siteNoindex(holdingState(publishedState(heldListed)).site)).toBe(false);
    expect(generateProject(heldListed).get('src/routes/services/+page.svelte')).toContain(NOINDEX);
    expect(generateProject(held).get('src/routes/services/+page.svelte')).not.toContain(NOINDEX);
    // Each page's own setting never moves.
    for (const x of [held, listed, back]) {
      expect(x.pages.pg_private.seo.noindex).toBe(true);
      expect(x.pages.pg_services.seo.noindex).toBeUndefined();
    }
  });

  it('delivers the whole site while Password protected, hidden from search engines by default, its password kept as a hash alone (#2618)', () => {
    const s = site();
    const record = { iterations: 100000, salt: 'AAAAAAAAAAAAAAAAAAAAAA', hash: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA' };
    const locked = run(s, { type: 'site.update', visibility: 'password', password: record });
    expect(locked.site.visibility).toBe('password');
    expect(locked.site.password).toEqual(record);
    // Not held: the published site is the whole site, every page asking not to be listed while the switch is on.
    expect(isHoldingWebsite(holdingState(publishedState(locked)))).toBe(false);
    expect(siteNoindex(locked.site)).toBe(true);
    expect(generateProject(locked).get('src/routes/services/+page.svelte')).toContain(NOINDEX);
    // Turned off while protected, it is the setting the holding modes share; Public's stays as it was.
    const listed = run(locked, { type: 'site.update', noindex: false });
    expect(listed.site.holdingPage).toEqual({ noindex: false });
    expect(Object.hasOwn(listed.site, 'noindex')).toBe(false);
    expect(generateProject(listed).get('src/routes/services/+page.svelte')).not.toContain(NOINDEX);
    // The lock page's text is the holding page's fields, with its own defaults.
    expect(holdingText(locked.site)).toEqual(HOLDING_DEFAULTS.password);
    // Back to Public, the password is kept for the next time; null forgets it; a record no server can check is refused.
    const back = run(locked, { type: 'site.update', visibility: 'public' });
    expect(back.site.password).toEqual(record);
    expect(siteNoindex(back.site)).toBe(false);
    expect(Object.hasOwn(run(back, { type: 'site.update', password: null }).site, 'password')).toBe(false);
    expect(() => run(s, { type: 'site.update', password: { ...record, iterations: 5 } })).toThrow(/password record/);
  });

  it('projects the published site to one page at Home, with nothing else to answer', () => {
    const s = hold(site());
    const live = publishedState(s);
    expect(liveRedirects(live).length).toBeGreaterThan(0);
    const projected = holdingState(live);
    expect(isHoldingWebsite(projected)).toBe(true);
    expect(isHoldingWebsite(live)).toBe(false);
    expect(holdingState(live)).toBe(projected);
    expect(holdingState(projected)).toBe(projected);
    expect(projected.site.pageOrder).toEqual([s.site.homePageId]);
    expect(projected.pages[s.site.homePageId]).toMatchObject({
      route: '/',
      title: HOLDING_DEFAULTS['coming-soon'].title,
      showHeader: false,
      showFooter: false,
      rootIds: []
    });
    expect(siteEntries(projected)).toEqual([]);
    expect(archivePages(projected)).toEqual([]);
    expect(liveRedirects(projected)).toEqual([]);
    // Public is delivered as it is.
    const open = publishedState(site());
    expect(holdingState(open)).toBe(open);
  });

  it('delivers the holding page at Home and every missing address, and nothing else the site has', () => {
    const full = generateProject(site());
    const s = hold(site());
    const files = delivered(s);
    const routes = [...files.keys()].filter((p) => p.startsWith('src/routes/') && p.endsWith('+page.svelte'));
    expect(routes.sort()).toEqual([HOME, 'src/routes/404.html/+page.svelte'].sort());
    const home = files.get(HOME)!;
    expect(home).toContain(`class="${HOLDING_PAGE_CLASS}"`);
    expect(home).toContain(JSON.stringify(HOLDING_DEFAULTS['coming-soon'].title));
    expect(home).toContain(NOINDEX);
    const missing = files.get(NOT_FOUND)!;
    expect(missing).toContain(`class="${HOLDING_PAGE_CLASS}"`);
    expect(missing).toContain(NOINDEX);
    // No feed, sitemap, files for AI agents, Markdown copies, search index or old addresses.
    for (const p of ['static/sitemap.xml', 'static/llms.txt', 'static/llms-full.txt', 'static/rss.xml']) {
      expect(full.has(p) || p === 'static/sitemap.xml' || p === 'static/llms.txt', p).toBe(true);
      expect(files.has(p), p).toBe(false);
    }
    expect([...files.keys()].filter((p) => p.endsWith('.md') || /search-index|browse/.test(p))).toEqual([]);
    expect(files.get('static/_redirects') ?? '').not.toMatch(/\b301\b/);
    // The site's own styles and robots.txt stay, so the holding page is drawn as the site is and crawlers read its noindex.
    for (const p of ['src/lib/siteorigin/styles/tokens.css', 'src/lib/siteorigin/styles/theme.css'])
      expect(files.get(p), p).toBe(full.get(p));
    // Hidden from search engines, it names no sitemap.
    expect(files.get('static/robots.txt')).toBe(full.get('static/robots.txt')!.replace(/\n+Sitemap: .*\n/, '\n'));
    expect(files.get('static/_headers')).toContain('X-Robots-Tag: noindex');
    // The shared header and footer are not drawn around it.
    const shell = /import C_\w+ from "[^"]*\/generated\//;
    expect(full.get('src/routes/+layout.svelte')).toMatch(shell);
    expect(files.get('src/routes/+layout.svelte')).not.toMatch(shell);
    // The project and the editor keep every page.
    expect(generateProject(s).get(HOME)).not.toContain(HOLDING_PAGE_CLASS);
    expect([...generateProject(s).keys()].filter((p) => p.endsWith('+page.svelte')).length).toBe(
      [...full.keys()].filter((p) => p.endsWith('+page.svelte')).length
    );
  });

  it('lets search engines list the holding page once the author turns the switch off', () => {
    const files = delivered(run(hold(site()), { type: 'site.update', noindex: false }));
    expect(files.get(HOME)).not.toContain(NOINDEX);
    expect(files.get(NOT_FOUND)).toContain(NOINDEX);
    expect(files.get('static/_headers')).not.toContain('X-Robots-Tag');
  });

  it('draws the author’s title and message, the site’s name and its logo', () => {
    const s = run(hold(site(), 'maintenance'), {
      type: 'site.update',
      holdingTitle: 'Back at {noon} <soon>',
      holdingMessage: 'One\ntwo\n\nThree'
    });
    const page = generateHoldingPage(holdingState(publishedState(s)), 'home');
    // Every piece of text is a string expression: nothing the author writes is read as markup.
    expect(page).toContain('{"Back at {noon} \\u003csoon>');
    expect(page).toContain('<p class="so-holding__message">{"One"}<br />{"two"}</p>');
    expect(page).toContain('<p class="so-holding__message">{"Three"}</p>');
    expect(page).not.toContain('<soon>');
    // The fixture's publisher has no logo: the page shows none until one is chosen.
    expect(holdingLogo(s)).toBeNull();
    const withLogo: ProjectState = {
      ...s,
      assets: { ...s.assets, assets: { ...s.assets.assets, img_logo: image('img_logo', { width: 400, height: 100 }) } },
      site: { ...s.site, identity: { ...s.site.identity, logo: 'img_logo' } }
    };
    expect(holdingLogo(withLogo)).toMatchObject({ file: 'static/assets/img_logo-1a2b3c4d.png', width: 400, height: 100 });
    const drawn = generateHoldingPage(holdingState(publishedState(withLogo)), 'home');
    expect(drawn).toContain('src={so_asset("assets/img_logo-1a2b3c4d.png")}');
    expect(drawn).toContain("import { asset as so_asset } from '$app/paths';");
    // Without the publisher's, the shared header's logo, found before the projection empties the header.
    const header = withLogo.site.shell.header;
    const placed = Object.values(header.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && withLogo.components[n.definitionId]?.properties.logo?.type === 'image'
    );
    expect(placed).toBeDefined();
    const logoed: InstanceNode = { ...placed!, props: { ...placed!.props, logo: { assetId: 'img_logo', alt: 'Harbour mark' } } };
    const headerOnly: ProjectState = {
      ...withLogo,
      site: {
        ...withLogo.site,
        identity: { ...withLogo.site.identity, logo: undefined },
        shell: { ...withLogo.site.shell, header: { ...header, nodes: { ...header.nodes, [logoed.id]: logoed } } }
      }
    };
    const projected = holdingState(publishedState(headerOnly));
    expect(projected.site.shell.header.rootIds).toEqual([]);
    expect(holdingLogo(projected)).toMatchObject({ file: 'static/assets/img_logo-1a2b3c4d.png', alt: 'Harbour mark' });
    expect(generateHoldingPage(projected, 'missing')).toContain('alt={"Harbour mark"}');
  });
});
