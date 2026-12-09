/**
 * New project's gallery of designs (#4988, renderer/src/lib/design-gallery.ts): every kit of every installed theme and
 * of every theme the catalogue offers, as one list, filtered by the kinds of site kits are for and searched by name and
 * tags; the development showcase is never one of them; a blank site is made from an installed theme first.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { startersFor } from '@catalogue/starter-options';
import type { ThemeCatalogueEntry } from '@catalogue/theme-catalogue';
import type { ProjectThemeChoice } from '../../src/renderer/src/lib/catalogue-project';
import {
  blankTheme,
  chosenDesignTheme,
  designThemes,
  filterGallery,
  galleryDesigns,
  gallerySiteTypes
} from '../../src/renderer/src/lib/design-gallery';

const foundation = getTheme('foundation');
const installed: ProjectThemeChoice = { kind: 'installed', theme: foundation };

const HASH = 'a'.repeat(64);
const harbor: ThemeCatalogueEntry = {
  id: 'harbor',
  name: 'Harbor',
  description: 'Calm coastal pages.',
  author: 'SiteOrigin',
  license: 'GPL-3.0-or-later',
  tags: ['coastal'],
  installed: { state: 'not-installed' },
  releases: [
    {
      version: '1.0.0',
      digest: 'd'.repeat(64),
      size: 1,
      publishedAt: '2026-11-01T00:00:00.000Z',
      offers: {
        defaultKit: 'cafe',
        fonts: [],
        styleVariations: [{ id: 'night', name: 'Night', swatches: ['#000', '#fff'] }],
        siteKits: [
          {
            id: 'gallery',
            name: 'Gallery',
            description: 'Show your work.',
            siteTypes: ['portfolio'],
            tags: ['art'],
            pages: [
              { key: 'work', title: 'Work' },
              { key: 'home', title: 'Home' }
            ],
            home: 'home',
            samplePictures: false
          },
          {
            id: 'cafe',
            name: 'Café',
            description: 'Menus and opening hours.',
            siteTypes: ['hospitality', 'business'],
            tags: ['coffee'],
            pages: [{ key: 'home', title: 'Home' }],
            home: 'home',
            variation: 'night',
            samplePictures: true
          }
        ],
        covers: [
          {
            kit: 'cafe',
            page: 'home',
            viewport: 'desktop',
            width: 1440,
            height: 900,
            alt: 'Café home',
            url: 'https://example.test/c.webp',
            sha256: HASH,
            size: 1
          }
        ]
      }
    }
  ]
};
const available: ProjectThemeChoice = { kind: 'available', theme: harbor, release: harbor.releases[0] };

describe('New project gallery', () => {
  it('lists every kit of the installed themes, then the catalogue’s, each theme’s default kit first, and never the showcase', () => {
    const designs = galleryDesigns(designThemes([installed, available]));
    const kits = foundation.siteKits!.map((k) => k.id);
    const first = foundation.defaults?.siteKit ?? kits[0];
    expect(designs.map((d) => `${d.theme.id}/${d.kit.id}`)).toEqual([
      `foundation/${first}`,
      ...kits.filter((k) => k !== first).map((k) => `foundation/${k}`),
      'harbor/cafe',
      'harbor/gallery'
    ]);
    expect(designs.some((d) => d.kit.id === 'showcase' || d.kit.id === 'blank')).toBe(false);
    expect(new Set(designs.map((d) => d.key)).size).toBe(designs.length);
  });

  it('says which themes are downloaded first, and draws a catalogue kit from what the catalogue lists', () => {
    const [own, offered] = designThemes([installed, available]);
    expect([own.download, offered.download]).toEqual([false, true]);
    const gallery = offered.kits.find((k) => k.id === 'gallery')!;
    expect(gallery.pages).toEqual(['Home', 'Work']);
    expect(gallery.samples).toBe(false);
    const cafe = offered.kits.find((k) => k.id === 'cafe')!;
    expect(cafe.samples).toBe(true);
    expect(cafe.variation).toBe('night');
    expect(cafe.coversIn()[0].desktop?.source).toEqual({ from: 'catalog', sha256: HASH });
    // Its own variation chosen by name is its own style: the same covers (#5133).
    expect(cafe.coversIn('night')).toEqual(cafe.coversIn());
    expect(offered.variations).toEqual([{ id: 'night', name: 'Night', swatches: ['#000', '#fff'] }]);
  });

  it('draws an installed kit from its release, Home first, with its own sample pictures', () => {
    const [own] = designThemes([installed]);
    const kit = foundation.siteKits![0];
    const shown = own.kits.find((k) => k.id === kit.id)!;
    expect(shown.pages[0]).toBe(kit.pages.find((p) => p.route === '/')!.title);
    expect(shown.siteTypes).toEqual(kit.siteTypes);
    expect(shown.coversIn()[0]?.desktop?.source.from).toBe('release');
    // In a style the release drew covers in, those (#5133); in one it drew none in, none, never its own under that name.
    const [first, second] = (foundation.styleVariations ?? []).filter((v) => v.id !== kit.variation);
    const ownCovers = (kit.covers ?? []).filter((c) => !c.variation);
    const firstCovers = ownCovers.map((c) => ({ ...c, variation: first.id, file: `covers/${first.id}.${c.file.slice('covers/'.length)}` }));
    const [styled] = designThemes([
      { kind: 'installed', theme: { ...foundation, siteKits: [{ ...kit, covers: [...ownCovers, ...firstCovers] }] } }
    ]);
    const drawn = styled.kits[0].coversIn(first.id);
    expect(drawn).toHaveLength(kit.pages.length);
    for (const p of drawn)
      for (const viewport of ['desktop', 'phone'] as const) {
        const file = firstCovers.find((c) => c.page === p.key && c.viewport === viewport)!.file;
        expect(p[viewport]?.source, `${p.key} ${viewport}`).toEqual({ from: 'release', packId: foundation.id, file });
      }
    expect(styled.kits[0].coversIn(second.id).some((p) => p.desktop || p.phone)).toBe(false);
    expect(shown.samples).toBe(startersFor('foundation').find((st) => st.id === kit.id)!.samples ?? false);
    expect(own.kits.some((k) => k.samples)).toBe(true);
    expect(own.variations.map((v) => v.id)).toEqual((foundation.styleVariations ?? []).map((v) => v.id));
  });

  it('leaves out a kit the engine refuses to make, and puts the open site’s theme last for a redesign', () => {
    const refusedKit = foundation.siteKits![0].id;
    const [own] = designThemes([installed], { refused: new Map([['foundation', new Set([refusedKit])]]) });
    expect(own.kits.map((k) => k.id)).toEqual(foundation.siteKits!.map((k) => k.id).filter((id) => id !== refusedKit));
    expect([own.blank, own.showcase]).toEqual([true, true]);
    expect(designThemes([installed, available], { last: 'foundation' }).map((t) => t.id)).toEqual(['harbor', 'foundation']);
  });

  it('makes a blank site and the showcase only where the engine can, and the showcase never from a theme to download', () => {
    const [own, offered] = designThemes([installed, available], { refused: new Map([['foundation', new Set(['blank'])]]) });
    expect([own.blank, own.showcase]).toEqual([false, true]);
    expect([offered.blank, offered.showcase]).toEqual([true, false]);
    expect(blankTheme([own, offered])?.id).toBe('harbor');
    expect(designThemes([installed], { refused: new Map([['foundation', new Set(['showcase'])]]) })[0].showcase).toBe(false);
  });

  it('never shows a kit named as a blank site or the showcase, which could only be made as them', () => {
    const offers = harbor.releases[0].offers;
    const odd = { ...offers.siteKits[0], id: 'blank', name: 'Not blank' };
    const odder = { ...offers.siteKits[0], id: 'showcase', name: 'Not the showcase' };
    const release = { ...harbor.releases[0], offers: { ...offers, siteKits: [...offers.siteKits, odd, odder] } };
    const [offered] = designThemes([{ kind: 'available', theme: { ...harbor, releases: [release] }, release }]);
    expect(offered.kits.map((k) => k.id)).toEqual(['cafe', 'gallery']);
  });

  it('filters by the kinds of site kits are for, in the shared list’s order, and searches names, tags and themes', () => {
    const designs = galleryDesigns(designThemes([installed, available]));
    const types = gallerySiteTypes(designs);
    expect(types).toContain('hospitality');
    expect(types.indexOf('business')).toBeLessThan(types.indexOf('hospitality'));
    expect(filterGallery(designs, { type: 'hospitality' }).map((d) => d.kit.id)).toEqual(['cafe']);
    // Accents and case are ignored, and every word must be found somewhere.
    expect(filterGallery(designs, { query: 'CAFE' }).map((d) => d.kit.id)).toEqual(['cafe']);
    expect(filterGallery(designs, { query: 'coffee harbor' }).map((d) => d.kit.id)).toEqual(['cafe']);
    expect(filterGallery(designs, { query: 'harbor' }).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    expect(filterGallery(designs, { type: 'portfolio', query: 'art' }).map((d) => d.kit.id)).toEqual(['gallery']);
    expect(filterGallery(designs, { query: 'nothing like it' })).toEqual([]);
    expect(filterGallery(designs, {})).toHaveLength(designs.length);
  });

  it('makes a blank site from an installed theme first, another than the open one for a redesign, and else from the catalogue', () => {
    const both = designThemes([installed, available]);
    expect(blankTheme(both)?.id).toBe('foundation');
    expect(blankTheme(both, 'foundation')?.id).toBe('harbor');
    expect(blankTheme(designThemes([available]))?.id).toBe('harbor');
    expect(blankTheme(designThemes([installed]), 'foundation')?.id).toBe('foundation');
    expect(blankTheme([])).toBeNull();
  });

  it('finds a design chosen before New project opened in the release that was shown, or says it is gone (#5141)', () => {
    const shown = harbor.releases[0];
    const newer = { ...shown, version: '2.0.0', digest: 'e'.repeat(64), offers: { ...shown.offers, styleVariations: [] } };
    const listed: ProjectThemeChoice = { kind: 'available', theme: { ...harbor, releases: [newer, shown] }, release: newer };
    // The release shown, not the newest, is the one made from and downloaded.
    const made = chosenDesignTheme([installed, listed], { themeId: 'harbor', release: '1.0.0', variation: 'night' });
    expect(made?.choice).toMatchObject({ kind: 'available', release: { version: '1.0.0', digest: 'd'.repeat(64) } });
    expect(made?.variations.map((v) => v.id)).toEqual(['night']);
    // Without a release named, the one the catalogue offers.
    expect(chosenDesignTheme([listed], { themeId: 'harbor' })?.choice).toMatchObject({ release: { version: '2.0.0' } });
    // Gone: a release no longer offered, a style the release hasn't, a theme no longer there.
    expect(chosenDesignTheme([listed], { themeId: 'harbor', release: '0.9.0' })).toBeNull();
    expect(chosenDesignTheme([available], { themeId: 'harbor', variation: 'dusk' })).toBeNull();
    expect(chosenDesignTheme([installed], { themeId: 'harbor' })).toBeNull();
    // An installed theme is the design only in the release that was shown, and with its refused kits left out.
    expect(chosenDesignTheme([installed], { themeId: 'foundation', release: foundation.version })?.id).toBe('foundation');
    expect(chosenDesignTheme([installed], { themeId: 'foundation', release: '0.0.1' })).toBeNull();
    // A release the catalogue withdrew, matched by its digest, whether or not the design names it.
    const signed: ProjectThemeChoice = { kind: 'installed', theme: { ...foundation, digest: 'f'.repeat(64) } };
    const withdrawn = [{ theme: 'foundation', version: foundation.version, digest: 'f'.repeat(64), reason: 'Withdrawn.' }];
    expect(chosenDesignTheme([signed], { themeId: 'foundation', release: foundation.version }, undefined, withdrawn)).toBeNull();
    expect(chosenDesignTheme([signed], { themeId: 'foundation' }, undefined, withdrawn)).toBeNull();
    // Another pack of the same theme and version, from a file, is not the release withdrawn.
    const other = [{ ...withdrawn[0], digest: 'c'.repeat(64) }];
    expect(chosenDesignTheme([signed], { themeId: 'foundation' }, undefined, other)?.id).toBe('foundation');
    const refused = new Map([['foundation', new Set(['studio'])]]);
    expect(chosenDesignTheme([installed], { themeId: 'foundation' }, refused)?.kits.map((k) => k.id)).not.toContain('studio');
  });
});
