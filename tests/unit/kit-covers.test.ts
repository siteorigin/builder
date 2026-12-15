/**
 * A site kit's covers as a picker lists them (#4990, catalogue/kit-covers.ts): Home first, each page with its desktop
 * and phone covers in the style chosen (#5133), from the catalogue, whether the theme is installed or not, and for an
 * installed kit first from the covers its release carries (#5301), and nothing for a release pictured in none of that
 * style, which the picker draws instead.
 */
import { describe, expect, it } from 'vitest';
import type { CatalogueCover, CatalogueOffers, CatalogueRender } from '@catalogue/catalogue-index';
import {
  catalogueKitCovers,
  installedKitCovers,
  leadCover,
  pickWidth,
  pictureWidths,
  stageDeviceFor,
  withFirstScreens,
  type KitCoverPage
} from '@catalogue/kit-covers';
import { listedOffers, previewFiles } from '@catalogue/preview-files';
import { installedReleaseOffers, type ThemeCatalogueEntry, type ThemeCatalogueRelease } from '@catalogue/theme-catalogue';

const cover = (page: string, viewport: 'desktop' | 'phone', variation?: string) => ({
  page,
  viewport,
  ...(variation ? { variation } : {}),
  width: viewport === 'desktop' ? 1280 : 390,
  height: viewport === 'desktop' ? 800 : 844,
  alt: `${page} on ${viewport}${variation ? ` in ${variation}` : ''}`
});

describe('an installed theme’s pictures', () => {
  const release = (version: string, digest: string): ThemeCatalogueRelease => ({
    version,
    digest,
    publishedAt: '2026-12-01T00:00:00Z',
    size: 1,
    offers: { siteKits: [], styleVariations: [], fonts: [], covers: [], defaultKit: version }
  });
  const entry = (id: string, releases: ThemeCatalogueRelease[]): ThemeCatalogueEntry => ({
    id,
    name: id,
    description: '',
    author: '',
    license: 'MIT',
    tags: [],
    releases,
    installed: { state: 'not-installed' }
  });
  // Another theme first, listing a release with the same digest: a theme's pictures are only ever its own.
  const view = {
    themes: [
      entry('other', [release('9.0.0', 'a'.repeat(64))]),
      entry('acme', [release('1.2.0', 'b'.repeat(64)), release('1.1.0', 'a'.repeat(64))])
    ]
  };

  it('are those the catalogue lists for that very release, by its digest', () => {
    expect(installedReleaseOffers(view, { id: 'acme', digest: 'a'.repeat(64) })?.defaultKit).toBe('1.1.0');
    expect(installedReleaseOffers(view, { id: 'acme', digest: 'b'.repeat(64) })?.defaultKit).toBe('1.2.0');
  });

  it('are the newest release’s when the catalogue no longer lists the one installed, or it has no digest', () => {
    expect(installedReleaseOffers(view, { id: 'acme', digest: 'c'.repeat(64) })?.defaultKit).toBe('1.2.0');
    expect(installedReleaseOffers(view, { id: 'acme' })?.defaultKit).toBe('1.2.0');
  });

  it('are none when the catalogue offers none of the theme, or hasn’t been read', () => {
    expect(installedReleaseOffers(view, { id: 'missing', digest: 'a'.repeat(64) })).toBeNull();
    expect(installedReleaseOffers({ themes: [entry('acme', [])] }, { id: 'acme' })).toBeNull();
    expect(installedReleaseOffers(null, { id: 'acme' })).toBeNull();
  });
});

describe('a catalogue kit’s covers', () => {
  const listed = (kitId: string, page: string, viewport: 'desktop' | 'phone'): CatalogueCover => ({
    ...cover(page, viewport),
    kit: kitId,
    url: `https://themes.example/${kitId}.${page}.${viewport}.webp`,
    size: 1000,
    sha256: `${kitId}-${page}-${viewport}`.padEnd(64, '0')
  });
  const offers: Pick<CatalogueOffers, 'siteKits' | 'covers'> = {
    siteKits: [
      {
        id: 'shop',
        name: 'Shop',
        description: '',
        siteTypes: ['shop'],
        tags: [],
        // Home is the page the catalogue names, wherever the kit lists it.
        pages: [
          { key: 'products', title: 'Products' },
          { key: 'start', title: 'Start' },
          { key: 'about', title: 'About' }
        ],
        home: 'start',
        samplePictures: false
      },
      {
        id: 'bare',
        name: 'Bare',
        description: '',
        siteTypes: ['other'],
        tags: [],
        pages: [{ key: 'home', title: 'Home' }],
        home: 'home',
        samplePictures: false
      }
    ],
    // Another kit's cover of a page with the same key is never this kit's, even listed before it.
    covers: [
      listed('other', 'start', 'desktop'),
      // Products comes before Home in the kit and has a cover: Home still leads.
      listed('shop', 'products', 'desktop'),
      listed('shop', 'about', 'desktop'),
      listed('shop', 'start', 'phone'),
      listed('shop', 'start', 'desktop'),
      listed('bare', 'products', 'desktop')
    ]
  };

  it('lists Home first, then the kit’s other pages in its order, only those with a cover, each by its SHA-256', () => {
    const pages = catalogueKitCovers(offers, 'shop');
    expect(pages.map((p) => [p.key, p.title, p.desktop?.source, p.phone?.source])).toEqual([
      [
        'start',
        'Start',
        { sha256: listed('shop', 'start', 'desktop').sha256, sizes: [] },
        { sha256: listed('shop', 'start', 'phone').sha256, sizes: [] }
      ],
      ['products', 'Products', { sha256: listed('shop', 'products', 'desktop').sha256, sizes: [] }, undefined],
      ['about', 'About', { sha256: listed('shop', 'about', 'desktop').sha256, sizes: [] }, undefined]
    ]);
    expect(leadCover(pages)?.page.key).toBe('start');
  });

  it('has none for a kit the release drew no covers of, or one it doesn’t offer', () => {
    expect(catalogueKitCovers(offers, 'bare')).toEqual([]);
    expect(catalogueKitCovers(offers, 'missing')).toEqual([]);
  });

  it('leads with Home on a desktop, or with another page’s desktop cover when Home has only a phone one', () => {
    const phoneHome = { ...offers, covers: [listed('shop', 'start', 'phone'), listed('shop', 'about', 'desktop')] };
    expect(leadCover(catalogueKitCovers(phoneHome, 'shop'))?.page.key).toBe('about');
    expect(leadCover(catalogueKitCovers({ ...offers, covers: [listed('shop', 'start', 'phone')] }, 'shop'))).toBeUndefined();
  });

  it('holds an installed kit’s pictures to the kit installed: its pages, and only when the catalogue lists it in its style', () => {
    const installed = { id: 'shop', pages: [{ key: 'start' }, { key: 'about' }] };
    // The catalogue's newer release adds Products, which the installed kit doesn't have: it isn't pictured.
    expect(installedKitCovers(offers, installed).map((p) => p.key)).toEqual(['start', 'about']);
    expect(installedKitCovers(offers, { ...installed, pages: [...installed.pages, { key: 'products' }] }).map((p) => p.key)).toEqual([
      'start',
      'products',
      'about'
    ]);
    // Made in another style than the catalogue's kit: its own style's pictures would be another style's under its name.
    expect(installedKitCovers(offers, { ...installed, variation: 'night' })).toEqual([]);
    expect(installedKitCovers(null, installed)).toEqual([]);
    expect(installedKitCovers(offers, { ...installed, id: 'gone' })).toEqual([]);
  });

  it('gives each page its full-length renders beside its covers, and lists a page rendered whole that has no cover (#5147)', () => {
    const render = (kitId: string, page: string, viewport: 'desktop' | 'phone'): CatalogueRender => ({
      ...listed(kitId, page, viewport),
      // A render's own pixels, twice its screen's CSS width (#5211): passed through as they are, never its cover's.
      width: viewport === 'phone' ? 780 : 2560,
      height: 4200,
      alt: `All of ${page} on ${viewport}`,
      sha256: `${kitId}-${page}-${viewport}-full`.padEnd(64, '0')
    });
    const rendered: Pick<CatalogueOffers, 'siteKits' | 'covers' | 'renders'> = {
      siteKits: [{ ...offers.siteKits[0], pages: [...offers.siteKits[0].pages, { key: 'faq', title: 'FAQ' }], variation: 'night' }],
      covers: offers.covers,
      renders: [
        // Another kit's render of a page with the same key is never this kit's.
        render('other', 'start', 'desktop'),
        render('shop', 'start', 'desktop'),
        render('shop', 'start', 'phone'),
        // Rendered whole with no cover: still a page of the stage, after the covered ones in the kit's order.
        render('shop', 'faq', 'phone')
      ]
    };
    const pages = catalogueKitCovers(rendered, 'shop');
    expect(pages.map((p) => p.key)).toEqual(['start', 'products', 'about', 'faq']);
    expect(pages[0].full).toEqual({
      desktop: {
        source: { sha256: render('shop', 'start', 'desktop').sha256, sizes: [] },
        width: 2560,
        height: 4200,
        alt: 'All of start on desktop'
      },
      phone: {
        source: { sha256: render('shop', 'start', 'phone').sha256, sizes: [] },
        width: 780,
        height: 4200,
        alt: 'All of start on phone'
      }
    });
    expect(pages[0].desktop?.source).toEqual({ sha256: listed('shop', 'start', 'desktop').sha256, sizes: [] });
    expect(pages[1].full).toBeUndefined();
    expect(pages[3]).toEqual({
      key: 'faq',
      title: 'FAQ',
      full: {
        phone: {
          source: { sha256: render('shop', 'faq', 'phone').sha256, sizes: [] },
          width: 780,
          height: 4200,
          alt: 'All of faq on phone'
        }
      }
    });
    // Renders are of the kit's own style: another style shows its covers, never the kit's own renders under its name.
    expect(catalogueKitCovers(rendered, 'shop', 'night')).toEqual(pages);
    expect(catalogueKitCovers(rendered, 'shop', 'dawn')).toEqual([]);
    // A card still leads with a desktop cover, never a render.
    expect(leadCover(pages)?.shot.source).toEqual({ sha256: listed('shop', 'start', 'desktop').sha256, sizes: [] });
    expect(leadCover(catalogueKitCovers({ ...rendered, covers: [] }, 'shop'))).toBeUndefined();
  });

  it('lists the covers drawn in the style chosen, the kit’s own for none or its own variation (#5133)', () => {
    const styled = (kitId: string, page: string, viewport: 'desktop' | 'phone', variation: string): CatalogueCover => ({
      ...listed(kitId, page, viewport),
      variation,
      sha256: `${kitId}-${page}-${viewport}-${variation}`.padEnd(64, '0')
    });
    const made: Pick<CatalogueOffers, 'siteKits' | 'covers'> = {
      siteKits: [{ ...offers.siteKits[0], variation: 'night' }],
      covers: [
        ...offers.covers,
        styled('shop', 'start', 'desktop', 'dawn'),
        styled('shop', 'start', 'phone', 'dawn'),
        styled('shop', 'about', 'desktop', 'dawn')
      ]
    };
    const sources = (shown?: string) => catalogueKitCovers(made, 'shop', shown).map((p) => [p.key, p.desktop?.source, p.phone?.source]);
    expect(sources('night')).toEqual(sources());
    expect(sources()).toEqual(catalogueKitCovers(offers, 'shop').map((p) => [p.key, p.desktop?.source, p.phone?.source]));
    expect(sources('dawn')).toEqual([
      [
        'start',
        { sha256: styled('shop', 'start', 'desktop', 'dawn').sha256, sizes: [] },
        { sha256: styled('shop', 'start', 'phone', 'dawn').sha256, sizes: [] }
      ],
      ['about', { sha256: styled('shop', 'about', 'desktop', 'dawn').sha256, sizes: [] }, undefined]
    ]);
    expect(catalogueKitCovers(made, 'shop', 'dusk')).toEqual([]);
  });
});

describe('the widths a picture is published in (#5652)', () => {
  const sha = (c: string) => c.repeat(64);
  const widths = [
    { sha256: sha('a'), width: 640 },
    { sha256: sha('b'), width: 1280 },
    { sha256: sha('c'), width: 2560 }
  ];
  const pick = (need: number, ...held: string[]) => pickWidth(widths, need, (s) => held.map(sha).includes(s)).width;

  it('are listed narrowest first with the full size last, and a release’s own cover has none to choose from', () => {
    const offers = {
      siteKits: [
        {
          id: 'shop',
          name: 'Shop',
          description: '',
          siteTypes: [],
          tags: [],
          pages: [{ key: 'start', title: 'Start' }],
          home: 'start',
          samplePictures: false
        }
      ],
      covers: [
        {
          ...cover('start', 'desktop'),
          width: 2560,
          height: 1600,
          kit: 'shop',
          url: 'https://themes.example/full.webp',
          size: 9,
          sha256: sha('c'),
          sizes: [
            { url: 'https://themes.example/640.webp', size: 1, sha256: sha('a'), width: 640, height: 400 },
            { url: 'https://themes.example/1280.webp', size: 4, sha256: sha('b'), width: 1280, height: 800 }
          ]
        }
      ]
    };
    const shot = catalogueKitCovers(offers, 'shop')[0].desktop!;
    expect(shot.source).toEqual({ sha256: sha('c'), sizes: widths.slice(0, 2) });
    expect(pictureWidths(shot)).toEqual(widths);
    // Published at its full size alone, that is the one width, whatever is needed.
    const { sizes: _sizes, ...alone } = offers.covers[0];
    const one = catalogueKitCovers({ ...offers, covers: [alone] }, 'shop')[0].desktop!;
    expect(one.source).toEqual({ sha256: sha('c'), sizes: [] });
    expect(pictureWidths(one)).toEqual([widths[2]]);
    for (const need of [1, 640, 5000]) expect(pickWidth(pictureWidths(one)!, need)).toEqual(widths[2]);
    expect(pictureWidths({ source: { pack: 'shop-theme', file: 'covers/desktop.shop.start.webp' }, width: 2560 })).toBeNull();
  });

  it('are picked by what a place fills: the narrowest that is never enlarged, else the widest there is', () => {
    expect([1, 300, 640].map((n) => pick(n))).toEqual([640, 640, 640]);
    expect([641, 1280].map((n) => pick(n))).toEqual([1280, 1280]);
    expect([1281, 2560, 5000].map((n) => pick(n))).toEqual([2560, 2560, 2560]);
  });

  it('give way to one already held that is wide enough, the narrowest of those, and never to one too narrow', () => {
    expect(pick(300, 'c')).toBe(2560);
    expect(pick(300, 'b', 'c')).toBe(1280);
    expect(pick(300, 'a', 'c')).toBe(640);
    expect(pick(900, 'a')).toBe(1280);
    expect(pick(5000, 'a', 'b')).toBe(2560);
  });
});

describe('an installed kit’s own covers (#5301)', () => {
  const file = (page: string, viewport: 'desktop' | 'phone', variation?: string) =>
    `covers/${viewport}${variation ? '-style' : ''}.shop.${page}${variation ? `.${variation}` : ''}.webp`;
  const own = (page: string, viewport: 'desktop' | 'phone', variation?: string) => ({
    ...cover(page, viewport, variation),
    file: file(page, viewport, variation)
  });
  // Its release carries covers of every page in its own style and in Night, and none in Mono.
  const kit = {
    id: 'shop',
    pages: [
      { key: 'about', title: 'About', route: '/about/' },
      { key: 'start', title: 'Start', route: '/' }
    ],
    covers: (['about', 'start'] as const).flatMap((page) =>
      (['desktop', 'phone'] as const).flatMap((viewport) => [own(page, viewport), own(page, viewport, 'night')])
    )
  };
  const sha = (page: string, viewport: string, variation = 'own') => `${page}-${viewport}-${variation}`.padEnd(64, '0');
  const catalogue: Pick<CatalogueOffers, 'siteKits' | 'covers' | 'renders'> = {
    siteKits: [
      {
        id: 'shop',
        name: 'Shop',
        description: '',
        siteTypes: [],
        tags: [],
        pages: [
          { key: 'start', title: 'Start' },
          { key: 'about', title: 'About' }
        ],
        home: 'start',
        samplePictures: false
      }
    ],
    covers: (['start', 'about'] as const).flatMap((page) =>
      (['desktop', 'phone'] as const).flatMap((viewport) =>
        [undefined, 'mono'].map((variation) => ({
          ...cover(page, viewport, variation),
          kit: 'shop',
          url: `https://themes.example/${page}.webp`,
          size: 1,
          sha256: sha(page, viewport, variation)
        }))
      )
    ),
    renders: (['desktop', 'phone'] as const).flatMap((viewport) =>
      (['start', 'about'] as const).map((page) => ({
        ...cover(page, viewport),
        height: 4000,
        kit: 'shop',
        url: 'https://themes.example/full.webp',
        size: 1,
        sha256: sha(page, `full-${viewport}`)
      }))
    )
  };

  it('downloads every width of the extra pages and styles of this release, once per file, skipping the pack’s own covers', () => {
    const theme = { id: 'shop-theme', digest: 'a'.repeat(64), siteKits: [kit], styleVariations: [{ id: 'mono' }] };
    const smaller = { width: 320, height: 1000, sha256: 'd'.repeat(64), size: 2, url: 'https://themes.example/small.webp' };
    const release: ThemeCatalogueRelease = {
      digest: theme.digest,
      version: '1.0.0',
      size: 10,
      publishedAt: '2026-12-01T00:00:00Z',
      offers: { ...catalogue, styleVariations: [], fonts: [], renders: catalogue.renders!.map((p) => ({ ...p, sizes: [smaller] })) }
    };
    const entry: ThemeCatalogueEntry = {
      id: theme.id,
      name: 'Shop theme',
      author: 'SiteOrigin',
      description: '',
      tags: [],
      license: 'MIT',
      releases: [release],
      installed: { state: 'installed', version: release.version, source: 'user' }
    };
    const planned = (digest: string) => {
      const offers = listedOffers({ ...theme, digest }, { themes: [entry] });
      return offers && previewFiles(theme, offers);
    };
    const extras = planned(theme.digest)!;
    expect(extras.map((f) => f.sha256).sort()).toEqual(
      [
        ...catalogue.covers.filter((c) => c.variation === 'mono').map((f) => f.sha256),
        ...catalogue.renders!.map((f) => f.sha256),
        smaller.sha256
      ].sort()
    );
    expect(extras.reduce((sum, f) => sum + f.size, 0)).toBe(10);
    expect(planned('b'.repeat(64))).toBeUndefined();
    expect(listedOffers({ ...theme, digest: theme.digest }, null)).toBeUndefined();
    // The file that lists them (#5877) is saved with them, and alone is nothing to save.
    const previews = { url: 'https://themes.example/previews.json', size: 100, sha256: 'e'.repeat(64) };
    expect(previewFiles(theme, { ...release.offers, previews })).toEqual([previews, ...extras]);
    const carried = { ...release.offers, covers: catalogue.covers.filter((c) => !c.variation), renders: undefined };
    expect(previewFiles({ ...theme, styleVariations: [] }, { ...carried, previews })).toEqual([]);
  });

  it('pictures an installed kit by the covers its release carries, Home first, with no catalogue to ask', () => {
    const pages = installedKitCovers(null, kit, undefined, { pack: 'shop-theme' });
    expect(pages.map((p) => [p.key, p.title, p.desktop?.source, p.phone?.source])).toEqual([
      ['start', 'Start', { pack: 'shop-theme', file: file('start', 'desktop') }, { pack: 'shop-theme', file: file('start', 'phone') }],
      ['about', 'About', { pack: 'shop-theme', file: file('about', 'desktop') }, { pack: 'shop-theme', file: file('about', 'phone') }]
    ]);
    expect(pages[0].desktop).toMatchObject({ width: 1280, height: 800, alt: 'start on desktop' });
    // In a style the release drew them in, those; in one it drew none in, none.
    expect(installedKitCovers(null, kit, 'night', { pack: 'shop-theme' })[1].desktop?.source).toEqual({
      pack: 'shop-theme',
      file: file('about', 'desktop', 'night')
    });
    expect(installedKitCovers(null, kit, 'mono', { pack: 'shop-theme' })).toEqual([]);
    // A release that carries no covers, or no release named, has none of its own.
    expect(installedKitCovers(null, { ...kit, covers: undefined }, undefined, { pack: 'shop-theme' })).toEqual([]);
    expect(installedKitCovers(null, kit)).toEqual([]);
  });

  it('prefers the release’s own first screens to the catalogue’s, keeps the catalogue’s full-length renders of that very release, and takes the catalogue’s in a style the release drew none in', () => {
    const pages = installedKitCovers(catalogue, kit, undefined, { pack: 'shop-theme', exact: true });
    expect(pages.map((p) => [p.desktop?.source, p.phone?.source])).toEqual([
      [
        { pack: 'shop-theme', file: file('start', 'desktop') },
        { pack: 'shop-theme', file: file('start', 'phone') }
      ],
      [
        { pack: 'shop-theme', file: file('about', 'desktop') },
        { pack: 'shop-theme', file: file('about', 'phone') }
      ]
    ]);
    expect(pages.map((p) => [p.full?.desktop?.source, p.full?.phone?.source])).toEqual([
      [
        { sha256: sha('start', 'full-desktop'), sizes: [] },
        { sha256: sha('start', 'full-phone'), sizes: [] }
      ],
      [
        { sha256: sha('about', 'full-desktop'), sizes: [] },
        { sha256: sha('about', 'full-phone'), sizes: [] }
      ]
    ]);
    // A newer release's renders, when the catalogue no longer lists the one installed, would show another release's
    // page under the installed one's first screen: the release's own covers stand alone.
    const newer = installedKitCovers(catalogue, kit, undefined, { pack: 'shop-theme' });
    expect(newer.map((p) => p.desktop?.source)).toEqual(pages.map((p) => p.desktop?.source));
    expect(newer.some((p) => p.full)).toBe(false);
    expect(installedKitCovers(catalogue, kit, 'mono', { pack: 'shop-theme', exact: true }).map((p) => p.desktop?.source)).toEqual([
      { sha256: sha('start', 'desktop', 'mono'), sizes: [] },
      { sha256: sha('about', 'desktop', 'mono'), sizes: [] }
    ]);
    // The catalogue listing the kit in another style than the installed one still leaves the release's own covers.
    const restyled = { ...catalogue, siteKits: [{ ...catalogue.siteKits[0], variation: 'mono' }] };
    expect(installedKitCovers(restyled, kit, undefined, { pack: 'shop-theme' })[0].desktop?.source).toEqual({
      pack: 'shop-theme',
      file: file('start', 'desktop')
    });
  });

  it('takes a kit made in a named style variation to be in its own style when that one is shown', () => {
    const night = { ...kit, variation: 'night', covers: kit.covers.filter((c) => !c.variation) };
    const pages = installedKitCovers(null, night, 'night', { pack: 'shop-theme' });
    expect(pages[0].desktop?.source).toEqual({ pack: 'shop-theme', file: file('start', 'desktop') });
    expect(installedKitCovers(null, night, undefined, { pack: 'shop-theme' })).toEqual(pages);
  });
});

describe('the device a design’s stage shows a page on (#5147)', () => {
  const shot = { source: { sha256: 'a'.repeat(64), sizes: [] }, width: 1280, height: 800, alt: '' };
  const page = (key: string, on: { desktop?: boolean; phone?: boolean; full?: 'desktop' | 'phone' }): KitCoverPage => ({
    key,
    title: key,
    ...(on.desktop ? { desktop: shot } : {}),
    ...(on.phone ? { phone: shot } : {}),
    ...(on.full ? { full: { [on.full]: shot } } : {})
  });
  const home = page('home', { desktop: true, phone: true });
  const deskOnly = page('home', { desktop: true });
  const phoneRender = page('home', { full: 'phone' });
  const about = page('about', { desktop: true });

  it('opens a page on a desktop, or on a phone when that is all the page was pictured on, before one is chosen', () => {
    expect(stageDeviceFor([home], home)).toBe('desktop');
    // Home rendered whole only on a phone opens on one, though another page has a desktop cover.
    expect(stageDeviceFor([phoneRender, about], phoneRender)).toBe('phone');
    expect(stageDeviceFor([about, phoneRender], about)).toBe('desktop');
    // A page pictured on neither opens on the kit's own: a desktop, or a phone for a kit pictured only on phones.
    const bare = page('menu', {});
    expect(stageDeviceFor([bare, about], bare)).toBe('desktop');
    expect(stageDeviceFor([bare, phoneRender], bare)).toBe('phone');
  });

  it('keeps the device chosen while the kit has a picture on it, and drops one carried to a kit pictured on no such screen', () => {
    expect(stageDeviceFor([home], home, 'phone')).toBe('phone');
    expect(stageDeviceFor([home], home, 'both')).toBe('both');
    // A phone carried from another kit to one drawn only on a desktop: the desktop.
    expect(stageDeviceFor([deskOnly, about], deskOnly, 'phone')).toBe('desktop');
    // A kit with a phone picture somewhere keeps the phone, and says so on a page without one.
    expect(stageDeviceFor([about, phoneRender], about, 'phone')).toBe('phone');
  });

  it('keeps only the pages with a first screen for the cover inspector', () => {
    expect(withFirstScreens([home, phoneRender, about]).map((p) => p.key)).toEqual(['home', 'about']);
  });
});
