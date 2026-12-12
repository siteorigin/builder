// renderPages is what thumbnails and review captures both render generated pages through (#999), and kitPagesHtml what
// a site kit's covers are drawn from (#5058).
import { afterEach, describe, expect, it } from 'vitest';
import { getTheme, registerPacks } from '@catalogue/index';
import { PACK_FILE_RE, type ThemePack } from '@catalogue/pack';
import { coverFile } from '@catalogue/content';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { safeEntryPath } from '../../src/main/unzip';
import { createStarterState } from '../../src/pipeline/site-kits';
import { rmSync } from 'node:fs';
import { bundlePages, coverSiteName, coverStyles, kitPagesHtml, previewProject, renderPages } from '../../scripts/packs/previews';
import { restorePacks } from './fixtures/packs';

describe('renderPages', () => {
  it('renders generated pages to html carrying the pack css, in order', async () => {
    // Foundation as the app loads it, from its committed release.
    const pack = getTheme('foundation');
    const { state, cases } = previewProject(pack);
    const generated = generateProject(state);
    const pages = cases.slice(0, 2).map((c) => pageFile(state.pages[c.pageId]));
    const html = await renderPages(generated, pages);
    expect(html).toHaveLength(2);
    for (const doc of html) {
      expect(doc.startsWith('<!doctype html>')).toBe(true);
      for (const sheet of ['tokens.css', 'theme.css', 'components.css', 'site.css'])
        expect(doc).toContain((generated.get(`${STYLES_DIR}/${sheet}`) ?? '').slice(0, 120));
      expect(doc).toContain('<main id="main">');
    }
    expect(html[0]).not.toBe(html[1]);
    expect(await renderPages(generated, pages.slice().reverse())).toEqual(html.slice().reverse());
    const block = await renderPages(generated, pages.slice(0, 1), {
      blocks: new Set(pages)
    });
    expect(block[0]).toContain('max-width:');
  });

  it('renders nothing for no pages', async () => {
    expect(await renderPages(new Map(), [])).toEqual([]);
  });
});

describe('the pages a site kit’s covers are drawn from (#5058)', () => {
  afterEach(restorePacks);

  it('are every page of each kit whole, in the site’s layout: its header and footer as that page chooses them, its menu and its pictures', async () => {
    const foundation = getTheme('foundation');
    const business = foundation.siteKits!.find((k) => k.id === 'business')!;
    // Its Contact page goes without the shared header, as a kit's page may, and is titled with a placeholder's words.
    const kit = {
      ...business,
      pages: business.pages.map((p) => (p.key === 'contact' ? { ...p, showHeader: false, title: 'Contact %sveltekit.body%' } : p))
    };
    // With one style variation besides its own, so it is drawn in each (#5133).
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    const pack = { ...foundation, styleVariations: [night], siteKits: [kit] };
    registerPacks([pack]);
    const drawn = await kitPagesHtml(pack);
    // Every page in the kit's own style, then every page again in Night, in the kit's order.
    expect(drawn.map((p) => [p.variation, p.page.key])).toEqual([
      ...kit.pages.map((p) => [undefined, p.key]),
      ...kit.pages.map((p) => ['night', p.key])
    ]);
    // Night's colours are the page's in Night, and only there.
    const background = (night.tokens as unknown as Record<string, string>)['color.background'];
    for (const { variation, page, html } of drawn)
      expect(html.includes(background), `${variation} ${page.key}`).toBe(variation === 'night');
    const pages = drawn.filter((p) => !p.variation);
    for (const { page, html } of pages) {
      expect(html.startsWith('<!doctype html>'), page.key).toBe(true);
      // As app.html lays the document out, laid out at the width of the screen it is shown on.
      expect(html, page.key).toContain('<meta name="viewport" content="width=device-width, initial-scale=1" />');
      expect(html.replaceAll('%sveltekit.body%', ''), page.key).not.toContain('%sveltekit.');
      expect(html, page.key).toContain('class="so-skip-link"');
      // The page once, in the body: a page's own text that reads like a placeholder is left as it is.
      expect(html.split('<main id="main">').length - 1, page.key).toBe(1);
      expect(html.indexOf('<main id="main">'), page.key).toBeGreaterThan(html.indexOf('<body'));
      expect(html.includes('<header class="so-header'), page.key).toBe(page.key !== 'contact');
      expect(html, page.key).toContain('<footer class="footer');
      // The menu marks the page shown, so the layout knew which page it was rendering.
      if (page.key !== 'contact') expect(html, page.key).toContain(`href="${page.route}" aria-current="page"`);
    }
    // The kit's sample pictures, where the site made with them holds them.
    expect(pages[0].html).toMatch(/<img src="\/assets\/a_[a-z0-9]+\.webp"/);
    expect(pages.find((p) => p.page.key === 'contact')!.html).toMatch(/<title>[^<]*Contact %sveltekit\.body%[^<]*<\/title>/);
    // The same kit renders the same html again, in each style, so its covers are found in the cache.
    expect((await kitPagesHtml(pack)).map((p) => p.html)).toEqual(drawn.map((p) => p.html));
  });

  it('show the kit’s sample business where it uses {siteName}, and "Studio" where it names none (#5570)', async () => {
    const foundation = getTheme('foundation');
    const business = foundation.siteKits!.find((k) => k.id === 'business')!;
    expect(coverSiteName({})).toBe('Studio');
    expect(coverSiteName({ sampleSiteName: '  Juniper Table ' })).toBe('Juniper Table');
    const named = { ...business, sampleSiteName: 'Juniper Table' };
    const pack = { ...foundation, styleVariations: [], siteKits: [named] };
    registerPacks([pack]);
    const drawn = await kitPagesHtml(pack);
    expect(drawn.every((p) => p.html.includes('Juniper Table'))).toBe(true);
    const plain = await kitPagesHtml({ ...pack, siteKits: [business] });
    expect(plain.some((p) => p.html.includes('Juniper Table'))).toBe(false);
    expect(plain.some((p) => p.html.includes('Studio'))).toBe(true);
    // A site made from the kit takes the name its author types.
    const state = createStarterState('business', 'My Shop', true, pack.id);
    expect(JSON.stringify(state)).not.toContain('Juniper Table');
  });

  it('are drawn in the kit’s own style, then in each other style variation of the theme in its order (#5133)', () => {
    const pack = { styleVariations: [{ id: 'night' }, { id: 'terracotta' }, { id: 'mono' }] } as Pick<ThemePack, 'styleVariations'>;
    expect(coverStyles(pack, {})).toEqual([undefined, 'night', 'terracotta', 'mono']);
    // A kit made in Terracotta: its own covers are Terracotta's, never drawn twice.
    expect(coverStyles(pack, { variation: 'terracotta' })).toEqual([undefined, 'night', 'mono']);
    expect(coverStyles({}, {})).toEqual([undefined]);
  });

  it('name each cover a release file no two covers share, and that every computer can hold', () => {
    expect(coverFile('business', 'about', 'phone')).toBe('covers/phone.business.about.webp');
    expect(coverFile('business', 'about', 'desktop')).toBe('covers/desktop.business.about.webp');
    // A kit named as a computer reserves a name (CON on Windows) still makes a file a theme can be installed with.
    expect(() => safeEntryPath(coverFile('con', 'nul', 'phone'), false, true)).not.toThrow();
    // IDs as long as they may be are shortened, and kept apart even when they differ only past what is kept of them.
    const long = 'k'.repeat(80);
    const files = ['a', 'b'].map((p) => coverFile(long, `${'p'.repeat(60)}${p}`, 'desktop'));
    for (const f of files) expect(f).toMatch(PACK_FILE_RE);
    expect(files[0]).not.toBe(files[1]);
    expect(files[0].slice(0, -30)).toBe(files[1].slice(0, -30));
  });

  it('name a cover in another style apart from the kit’s own, and apart from each other style’s (#5133)', () => {
    expect(coverFile('business', 'about', 'phone', 'night')).toBe('covers/phone-style.business.about.night.webp');
    expect(coverFile('business', 'about', 'desktop', 'night')).toBe('covers/desktop-style.business.about.night.webp');
    // The kit's own cover of a page and a style's are told apart by how their names start.
    expect(coverFile('business', 'about', 'desktop')).not.toBe(coverFile('business', 'about', 'desktop', 'night'));
    expect(() => safeEntryPath(coverFile('con', 'nul', 'phone', 'aux'), false, true)).not.toThrow();
    // IDs as long as they may be are shortened, and kept apart when they differ only past what is kept of them.
    const long = 'k'.repeat(80);
    const files = ['a', 'b'].map((v) => coverFile(long, 'p'.repeat(80), 'desktop', `${'v'.repeat(79)}${v}`));
    for (const f of files) expect(f).toMatch(PACK_FILE_RE);
    expect(files[0]).not.toBe(files[1]);
    expect(coverFile(long, 'p'.repeat(80), 'desktop')).toMatch(PACK_FILE_RE);
    expect(coverFile(long, 'p'.repeat(80), 'desktop')).not.toBe(files[0]);
  });
});

describe('the SvelteKit modules a rendered page imports (#5058)', () => {
  it('include $app/env, as SvelteKit 3 spells it, and $app/state giving the page rendered', async () => {
    const files = new Map([
      [
        'src/routes/+page.svelte',
        "<script>import { browser, building } from '$app/env'; import { page } from '$app/state';</script><p>{browser} {building} {page.route.id}</p>"
      ]
    ]);
    const { module, dir } = await bundlePages(files, ['src/routes/+page.svelte']);
    try {
      expect(module.render(module.pages[0], { props: {} }).body).toContain('<p>false true /</p>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolve #lib to the site’s src/lib, as its package.json maps it, with or without an extension', async () => {
    const files = new Map([
      [
        'src/routes/+page.svelte',
        "<script>import Badge from '#lib/siteorigin/components/Badge.svelte'; import { label } from '#lib/siteorigin/runtime/util';</script><Badge text={label} />"
      ],
      ['src/lib/siteorigin/components/Badge.svelte', '<script>let { text } = $props();</script><b>{text}</b>'],
      ['src/lib/siteorigin/runtime/util.ts', "export const label: string = 'from lib';"]
    ]);
    const { module, dir } = await bundlePages(files, ['src/routes/+page.svelte']);
    try {
      expect(module.render(module.pages[0], { props: {} }).body).toContain('<b>from lib</b>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
