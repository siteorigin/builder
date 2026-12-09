/**
 * A site kit's covers as a picker lists them (#4990, catalogue/kit-covers.ts): Home first, each page with its desktop
 * and phone covers, from an installed release or from the catalogue before it is downloaded, and nothing for a release
 * that drew none, which the picker draws instead.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import type { CatalogueCover, CatalogueOffers } from '@catalogue/catalogue-index';
import type { KitCover, SiteKit } from '@catalogue/content';
import { catalogueKitCovers, installedKitCovers, leadCover } from '@catalogue/kit-covers';

const cover = (page: string, viewport: 'desktop' | 'phone'): KitCover => ({
  page,
  viewport,
  file: `covers/${viewport}.shop.${page}.webp`,
  width: viewport === 'desktop' ? 1280 : 390,
  height: viewport === 'desktop' ? 800 : 844,
  alt: `${page} on ${viewport}`
});

const kit = (covers?: KitCover[]): Pick<SiteKit, 'pages' | 'covers'> => ({
  // Home isn't the kit's first page: the picker still leads with it.
  pages: [
    { key: 'about', title: 'About', route: '/about/' },
    { key: 'home', title: 'Home', route: '/' },
    { key: 'contact', title: 'Contact', route: '/contact/' }
  ],
  ...(covers ? { covers } : {})
});

describe('an installed kit’s covers', () => {
  it('lists Home first, then the other pages in the kit’s order, each with its covers from the release', () => {
    const pages = installedKitCovers('acme', kit(['home', 'about', 'contact'].flatMap((p) => [cover(p, 'desktop'), cover(p, 'phone')])));
    expect(pages.map((p) => p.key)).toEqual(['home', 'about', 'contact']);
    expect(pages[0]).toEqual({
      key: 'home',
      title: 'Home',
      desktop: {
        source: { from: 'release', packId: 'acme', file: 'covers/desktop.shop.home.webp' },
        width: 1280,
        height: 800,
        alt: 'home on desktop'
      },
      phone: {
        source: { from: 'release', packId: 'acme', file: 'covers/phone.shop.home.webp' },
        width: 390,
        height: 844,
        alt: 'home on phone'
      }
    });
    expect(leadCover(pages)?.shot.source).toEqual({ from: 'release', packId: 'acme', file: 'covers/desktop.shop.home.webp' });
  });

  it('has none for a release built without covers, so the picker draws the kit instead', () => {
    expect(installedKitCovers('acme', kit())).toEqual([]);
    expect(leadCover(installedKitCovers('acme', kit()))).toBeUndefined();
  });

  it('leads with Home on a desktop, and with another page’s desktop cover when Home has only a phone one', () => {
    const pages = installedKitCovers('acme', kit([cover('home', 'phone'), cover('contact', 'desktop')]));
    expect(pages.map((p) => [p.key, !!p.desktop, !!p.phone])).toEqual([
      ['home', false, true],
      ['contact', true, false]
    ]);
    expect(leadCover(pages)?.page.key).toBe('contact');
    expect(leadCover(installedKitCovers('acme', kit([cover('home', 'phone')])))).toBeUndefined();
  });

  it('gives every Foundation kit its Home page on a desktop and a phone, from the release the app ships', () => {
    const foundation = getTheme('foundation');
    expect(foundation.siteKits?.length).toBeGreaterThan(0);
    for (const k of foundation.siteKits ?? []) {
      const pages = installedKitCovers(foundation.id, k);
      expect(pages.map((p) => p.key)).toEqual(k.pages.map((p) => p.key));
      expect(pages[0].key).toBe(k.pages.find((p) => p.route === '/')!.key);
      expect(pages.every((p) => p.desktop && p.phone)).toBe(true);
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
        pages: [
          { key: 'home', title: 'Home' },
          { key: 'products', title: 'Products' },
          { key: 'about', title: 'About' }
        ],
        samplePictures: false
      },
      {
        id: 'bare',
        name: 'Bare',
        description: '',
        siteTypes: ['other'],
        tags: [],
        pages: [{ key: 'home', title: 'Home' }],
        samplePictures: false
      }
    ],
    // Another kit's cover of a page with the same key is never this kit's.
    covers: [
      listed('shop', 'about', 'desktop'),
      listed('shop', 'home', 'phone'),
      listed('shop', 'home', 'desktop'),
      listed('bare', 'products', 'desktop')
    ]
  };

  it('lists the kit’s pages in its order, only those with a cover, each by its SHA-256', () => {
    const pages = catalogueKitCovers(offers, 'shop');
    expect(pages.map((p) => [p.key, p.title, p.desktop?.source, p.phone?.source])).toEqual([
      [
        'home',
        'Home',
        { from: 'catalogue', sha256: listed('shop', 'home', 'desktop').sha256 },
        { from: 'catalogue', sha256: listed('shop', 'home', 'phone').sha256 }
      ],
      ['about', 'About', { from: 'catalogue', sha256: listed('shop', 'about', 'desktop').sha256 }, undefined]
    ]);
    expect(leadCover(pages)?.page.key).toBe('home');
  });

  it('has none for a kit the release drew no covers of, or one it doesn’t offer', () => {
    expect(catalogueKitCovers(offers, 'bare')).toEqual([]);
    expect(catalogueKitCovers(offers, 'missing')).toEqual([]);
  });
});
