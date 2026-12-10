/**
 * A site kit's covers as a picker lists them (#4990, catalogue/kit-covers.ts): Home first, each page with its desktop
 * and phone covers in the style chosen (#5133), from an installed release or from the catalogue before it is
 * downloaded, and nothing for a release that drew none in that style, which the picker draws instead.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import type { CatalogueCover, CatalogueOffers, CatalogueRender } from '@catalogue/catalogue-index';
import type { KitCover, SiteKit } from '@catalogue/content';
import {
  catalogueKitCovers,
  installedKitCovers,
  leadCover,
  stageDeviceFor,
  withFirstScreens,
  type KitCoverPage
} from '@catalogue/kit-covers';

const cover = (page: string, viewport: 'desktop' | 'phone', variation?: string): KitCover => ({
  page,
  viewport,
  ...(variation ? { variation } : {}),
  file: variation ? `covers/${viewport}-style.shop.${page}.${variation}.webp` : `covers/${viewport}.shop.${page}.webp`,
  width: viewport === 'desktop' ? 1280 : 390,
  height: viewport === 'desktop' ? 800 : 844,
  alt: `${page} on ${viewport}${variation ? ` in ${variation}` : ''}`
});

const kit = (covers?: KitCover[], variation?: string): Pick<SiteKit, 'pages' | 'covers' | 'variation'> => ({
  // Home isn't the kit's first page, nor keyed `home`: the picker still leads with it, by its address.
  pages: [
    { key: 'about', title: 'About', route: '/about/' },
    { key: 'welcome', title: 'Welcome', route: '/' },
    { key: 'contact', title: 'Contact', route: '/contact/' }
  ],
  ...(covers ? { covers } : {}),
  ...(variation ? { variation } : {})
});

/** Every page of the kit on both screens, in the kit's own style (`variation` none) or another. */
const drawn = (variation?: string) =>
  ['welcome', 'about', 'contact'].flatMap((p) => [cover(p, 'desktop', variation), cover(p, 'phone', variation)]);

describe('an installed kit’s covers', () => {
  it('lists Home first, then the other pages in the kit’s order, each with its covers from the release', () => {
    const pages = installedKitCovers('acme', kit(['welcome', 'about', 'contact'].flatMap((p) => [cover(p, 'desktop'), cover(p, 'phone')])));
    expect(pages.map((p) => p.key)).toEqual(['welcome', 'about', 'contact']);
    expect(pages[0]).toEqual({
      key: 'welcome',
      title: 'Welcome',
      desktop: {
        source: { from: 'release', packId: 'acme', file: 'covers/desktop.shop.welcome.webp' },
        width: 1280,
        height: 800,
        alt: 'welcome on desktop'
      },
      phone: {
        source: { from: 'release', packId: 'acme', file: 'covers/phone.shop.welcome.webp' },
        width: 390,
        height: 844,
        alt: 'welcome on phone'
      }
    });
    expect(leadCover(pages)?.shot.source).toEqual({ from: 'release', packId: 'acme', file: 'covers/desktop.shop.welcome.webp' });
  });

  it('has none for a release built without covers, so the picker draws the kit instead', () => {
    expect(installedKitCovers('acme', kit())).toEqual([]);
    expect(leadCover(installedKitCovers('acme', kit()))).toBeUndefined();
  });

  it('leads with Home on a desktop, and with another page’s desktop cover when Home has only a phone one', () => {
    const pages = installedKitCovers('acme', kit([cover('welcome', 'phone'), cover('contact', 'desktop')]));
    expect(pages.map((p) => [p.key, !!p.desktop, !!p.phone])).toEqual([
      ['welcome', false, true],
      ['contact', true, false]
    ]);
    expect(leadCover(pages)?.page.key).toBe('contact');
    expect(leadCover(installedKitCovers('acme', kit([cover('welcome', 'phone')])))).toBeUndefined();
  });

  it('lists the covers drawn in the style chosen, its own for none or its own variation, and none for a style it wasn’t drawn in (#5133)', () => {
    // A kit made in Night, its covers drawn in Night (listed without a variation) and again in Terracotta.
    const night = kit([...drawn(), ...drawn('terracotta')], 'night');
    const files = (shown?: string) => installedKitCovers('acme', night, shown).map((p) => [p.desktop?.source, p.phone?.source]);
    const own = drawn().filter((c) => c.page === 'welcome');
    expect(files()[0]).toEqual(own.map((c) => ({ from: 'release', packId: 'acme', file: c.file })));
    // Night chosen by name, or the picker's empty choice, is the kit's own style: the same pictures.
    expect(files('night')).toEqual(files());
    expect(files('')).toEqual(files());
    // Terracotta's are its own, Home first as ever, every page on both screens.
    expect(installedKitCovers('acme', night, 'terracotta').map((p) => p.key)).toEqual(['welcome', 'about', 'contact']);
    expect(files('terracotta')[0]).toEqual([
      { from: 'release', packId: 'acme', file: 'covers/desktop-style.shop.welcome.terracotta.webp' },
      { from: 'release', packId: 'acme', file: 'covers/phone-style.shop.welcome.terracotta.webp' }
    ]);
    expect(installedKitCovers('acme', night, 'terracotta')[0].desktop?.alt).toBe('welcome on desktop in terracotta');
    // A style the release drew nothing in has no pictures, never another style's under its name.
    expect(installedKitCovers('acme', night, 'harbour')).toEqual([]);
    expect(leadCover(installedKitCovers('acme', night, 'harbour'))).toBeUndefined();
    // A kit with no variation of its own: its covers without one are the theme's default style's.
    expect(installedKitCovers('acme', kit(drawn()), 'night')).toEqual([]);
    expect(installedKitCovers('acme', kit(drawn()))).toHaveLength(3);
  });

  it('gives every Foundation kit its Home page on a desktop and a phone, from the release the app ships', () => {
    const foundation = getTheme('foundation');
    expect(foundation.siteKits?.length).toBeGreaterThan(0);
    for (const k of foundation.siteKits ?? []) {
      const pages = installedKitCovers(foundation.id, k);
      expect(pages.map((p) => p.key)).toEqual(k.pages.map((p) => p.key));
      expect(pages[0].key).toBe(k.pages.find((p) => p.route === '/')!.key);
      for (const p of pages)
        for (const viewport of ['desktop', 'phone'] as const) {
          const own = k.covers!.find((c) => c.page === p.key && c.viewport === viewport && c.variation === undefined)!;
          expect(p[viewport]?.source).toEqual({ from: 'release', packId: foundation.id, file: own.file });
        }
      expect(leadCover(pages)?.page.key).toBe(pages[0].key);
    }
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
        { from: 'catalog', sha256: listed('shop', 'start', 'desktop').sha256 },
        { from: 'catalog', sha256: listed('shop', 'start', 'phone').sha256 }
      ],
      ['products', 'Products', { from: 'catalog', sha256: listed('shop', 'products', 'desktop').sha256 }, undefined],
      ['about', 'About', { from: 'catalog', sha256: listed('shop', 'about', 'desktop').sha256 }, undefined]
    ]);
    expect(leadCover(pages)?.page.key).toBe('start');
  });

  it('has none for a kit the release drew no covers of, or one it doesn’t offer', () => {
    expect(catalogueKitCovers(offers, 'bare')).toEqual([]);
    expect(catalogueKitCovers(offers, 'missing')).toEqual([]);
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
        source: { from: 'catalog', sha256: render('shop', 'start', 'desktop').sha256 },
        width: 2560,
        height: 4200,
        alt: 'All of start on desktop'
      },
      phone: {
        source: { from: 'catalog', sha256: render('shop', 'start', 'phone').sha256 },
        width: 780,
        height: 4200,
        alt: 'All of start on phone'
      }
    });
    expect(pages[0].desktop?.source).toEqual({ from: 'catalog', sha256: listed('shop', 'start', 'desktop').sha256 });
    expect(pages[1].full).toBeUndefined();
    expect(pages[3]).toEqual({
      key: 'faq',
      title: 'FAQ',
      full: {
        phone: {
          source: { from: 'catalog', sha256: render('shop', 'faq', 'phone').sha256 },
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
    expect(leadCover(pages)?.shot.source).toEqual({ from: 'catalog', sha256: listed('shop', 'start', 'desktop').sha256 });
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
        { from: 'catalog', sha256: styled('shop', 'start', 'desktop', 'dawn').sha256 },
        { from: 'catalog', sha256: styled('shop', 'start', 'phone', 'dawn').sha256 }
      ],
      ['about', { from: 'catalog', sha256: styled('shop', 'about', 'desktop', 'dawn').sha256 }, undefined]
    ]);
    expect(catalogueKitCovers(made, 'shop', 'dusk')).toEqual([]);
  });
});

describe('the device a design’s stage shows a page on (#5147)', () => {
  const shot = { source: { from: 'catalog' as const, sha256: 'a'.repeat(64) }, width: 1280, height: 800, alt: '' };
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
