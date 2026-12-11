/**
 * New project's gallery of designs (#4988, renderer/src/lib/design-gallery.ts): every kit of every installed theme and
 * of every theme the catalogue offers, as one list, filtered by the kinds of site kits are for and searched by name and
 * tags; the development showcase is never one of them; a blank site is made from an installed theme first.
 */
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { getTheme } from '@catalogue/index';
import type { CatalogueCover, CatalogueOffers } from '@catalogue/catalogue-index';
import { PACK_FORMAT } from '@catalogue/pack';
import { startersFor } from '@catalogue/starter-options';
import { catalogueEntries, type ThemeCatalogueEntry } from '@catalogue/theme-catalogue';
import { installedCounts, type ProjectThemeChoice } from '@catalogue/theme-choices';
import {
  blankTheme,
  chosenDesignTheme,
  designDownloadsFirst,
  designInstalled,
  pickedDesignTheme,
  designThemes,
  filterGallery,
  GALLERY_SHOWCASE_MAX,
  GALLERY_THEME_FILTER_MIN,
  galleryControls,
  galleryDesigns,
  galleryFilterTypes,
  gallerySiteTypes,
  galleryThemes,
  rankGallery,
  searchDesignThemes,
  themeContentFacts,
  type Design
} from '../../src/renderer/src/lib/design-gallery';
import { GALLERY_CATALOGUE_KITS, galleryCatalogue } from './fixtures/gallery-catalogue';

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
    expect(cafe.coversIn()[0].desktop?.source).toEqual({ sha256: HASH });
    // Its own variation chosen by name is its own style: the same covers (#5133).
    expect(cafe.coversIn('night')).toEqual(cafe.coversIn());
    expect(offered.variations).toEqual([{ id: 'night', name: 'Night', swatches: ['#000', '#fff'] }]);
  });

  it('shows an installed theme the catalogue’s newer release updates as that release, with its full-length renders, still installed', () => {
    const release = harbor.releases[0];
    const render = {
      ...release.offers.covers[0],
      width: 1440,
      height: 9000,
      url: 'https://example.test/c-full.webp',
      sha256: 'b'.repeat(64)
    };
    const dawn = { id: 'dawn', name: 'Dawn', swatches: ['#fed', '#123'] };
    const newest = {
      ...release,
      version: '2.0.0',
      offers: { ...release.offers, styleVariations: [...release.offers.styleVariations, dawn], renders: [render] }
    };
    const older = { ...foundation, id: 'harbor', name: 'Harbor', version: '1.0.0', source: 'user' as const, firstParty: true };
    const [theme] = designThemes([{ kind: 'available', theme: { ...harbor, releases: [newest] }, release: newest, installed: older }]);
    // What a site is made from is the newest release: its kits, styles and pictures, never the installed release's.
    expect(theme.kits.map((k) => k.id)).toEqual(['cafe', 'gallery']);
    expect(theme.update).toBe('1.0.0');
    expect(theme.variations.map((v) => v.id)).toEqual(['night', 'dawn']);
    const [home] = theme.kits.find((k) => k.id === 'cafe')!.coversIn();
    // The whole page, to scroll, beside its first screen.
    expect(home.desktop).toMatchObject({ source: { sha256: HASH }, height: 900 });
    expect(home.full?.desktop).toMatchObject({ source: { sha256: 'b'.repeat(64) }, height: 9000 });
    // Installed, and downloaded first all the same: the update comes before the site.
    expect(designInstalled(theme)).toBe(true);
    expect(designDownloadsFirst(theme, () => true)).toBe(true);
    const [offered] = designThemes([available]);
    expect([designInstalled(offered), designDownloadsFirst(offered, () => true), designDownloadsFirst(offered, () => false)]).toEqual([
      false,
      false,
      true
    ]);
    // Held back by the project open now, the installed release is shown, and names the newer one.
    const [held] = designThemes([{ kind: 'installed', theme: foundation, newer: '9.0.0' }]);
    expect([held.download, held.newer, held.update]).toEqual([false, '9.0.0', undefined]);
    expect([designInstalled(held), designDownloadsFirst(held, () => false)]).toEqual([true, false]);
    // A blank site is made from a theme on this computer before one to download, an update's included.
    expect(blankTheme([offered, theme])).toBe(theme);
  });

  it('lets a design picked go once another release of its theme takes the place of the one it was picked from', () => {
    const [own, offered] = designThemes([installed, available]);
    expect(pickedDesignTheme([own, offered], { themeId: 'harbor', release: '1.0.0' })).toBe(offered);
    // Installed meanwhile at that release, it is the same design.
    const landed = {
      ...own,
      id: 'harbor',
      choice: { kind: 'installed' as const, theme: { ...foundation, id: 'harbor', version: '1.0.0' } }
    };
    expect(pickedDesignTheme([landed], { themeId: 'harbor', release: '1.0.0' })).toBe(landed);
    // Another release in its place (an update taken back, or one installed from App settings) may differ: no longer offered.
    const other = { ...landed, choice: { ...landed.choice, theme: { ...landed.choice.theme, version: '0.9.0' } } };
    expect(pickedDesignTheme([other], { themeId: 'harbor', release: '1.0.0' })).toBeNull();
    // Picked with no release recorded, it follows its theme; a theme gone takes it along.
    expect(pickedDesignTheme([own], { themeId: own.id })).toBe(own);
    expect(pickedDesignTheme([own], { themeId: 'harbor' })).toBeNull();
  });

  it('draws an installed kit from its release’s own covers, else what the catalogue lists of it, Home first, with its own sample pictures', () => {
    const kit = foundation.siteKits![0];
    // The catalogue's covers of the kit's pages, in its own style and in one other (#5133).
    const [first, second] = (foundation.styleVariations ?? []).filter((v) => v.id !== kit.variation);
    const picture = (page: string, viewport: 'desktop' | 'phone', variation?: string): CatalogueCover => ({
      kit: kit.id,
      page,
      viewport,
      ...(variation ? { variation } : {}),
      url: `https://themes.example/${page}.${viewport}.${variation ?? 'own'}.webp`,
      size: 1,
      sha256: `${page}-${viewport}-${variation ?? 'own'}`.padEnd(64, '0'),
      width: viewport === 'desktop' ? 2560 : 780,
      height: viewport === 'desktop' ? 1600 : 1688,
      alt: ''
    });
    const offers: CatalogueOffers = {
      siteKits: [
        {
          id: kit.id,
          name: kit.name,
          description: '',
          siteTypes: kit.siteTypes ?? [],
          tags: [],
          pages: kit.pages.map((p) => ({ key: p.key, title: p.title })),
          home: kit.pages.find((p) => p.route === '/')!.key,
          ...(kit.variation ? { variation: kit.variation } : {}),
          samplePictures: true
        }
      ],
      styleVariations: [],
      fonts: [],
      covers: kit.pages.flatMap((p) =>
        (['desktop', 'phone'] as const).flatMap((viewport) => [picture(p.key, viewport), picture(p.key, viewport, first.id)])
      )
    };
    const [own] = designThemes([{ kind: 'installed', theme: foundation, offers }]);
    const shown = own.kits.find((k) => k.id === kit.id)!;
    expect(shown.pages[0]).toBe(kit.pages.find((p) => p.route === '/')!.title);
    expect(shown.siteTypes).toEqual(kit.siteTypes);
    const home = kit.pages.find((p) => p.route === '/')!.key;
    // In its own style, by the covers its release carries (#5301), which picture exactly the release installed.
    const ownFile = kit.covers!.find((c) => c.page === home && c.viewport === 'desktop' && !c.variation)!.file;
    expect(shown.coversIn()[0]?.desktop?.source).toEqual({ pack: 'foundation', file: ownFile });
    // In a style the catalogue lists covers in, those (#5133); in one it lists none in, none, never its own under that name.
    const drawn = shown.coversIn(first.id);
    expect(drawn).toHaveLength(kit.pages.length);
    for (const p of drawn)
      for (const viewport of ['desktop', 'phone'] as const)
        expect(p[viewport]?.source, `${p.key} ${viewport}`).toEqual({ sha256: picture(p.key, viewport, first.id).sha256 });
    expect(shown.coversIn(second.id).some((p) => p.desktop || p.phone)).toBe(false);
    // Without the catalogue's word on the theme, an installed kit is still pictured by its release's own covers (#5301),
    // in the styles the release drew them in and no other.
    const [unlisted] = designThemes([installed]);
    const alone = unlisted.kits.find((k) => k.id === kit.id)!;
    expect(alone.coversIn().map((p) => p.key)).toEqual(shown.pages.map((title) => kit.pages.find((p) => p.title === title)!.key));
    expect(alone.coversIn()[0]?.desktop?.source).toEqual({ pack: 'foundation', file: ownFile });
    expect(alone.coversIn(first.id)).toEqual([]);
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
    // A tag, with the theme's name (Foundation's Plus Jakarta Sans holds "art" too).
    expect(filterGallery(designs, { type: 'portfolio', query: 'art harbor' }).map((d) => d.kit.id)).toEqual(['gallery']);
    expect(filterGallery(designs, { query: 'nothing like it' })).toEqual([]);
    expect(filterGallery(designs, {})).toHaveLength(designs.length);
    // A theme the catalogue offers is found by the catalogue's tags too, as App settings › Themes found it (#5148).
    const tagged = galleryDesigns(
      designThemes([installed, { kind: 'available', theme: { ...harbor, tags: ['seaside'] }, release: harbor.releases[0] }])
    );
    expect(filterGallery(tagged, { query: 'seaside' }).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    expect(filterGallery(designs, { query: 'seaside' })).toEqual([]);
  });

  it('ranks a search by how closely each design holds it, finds kinds of site by their words, and never a theme’s blurb', () => {
    const designs = galleryDesigns(designThemes([installed, available]));
    // "art" is the Gallery's own tag, and only in the name of one of Foundation's fonts: the Gallery comes first, though
    // Foundation's designs come before it in the gallery's order.
    const art = filterGallery(designs, { query: 'art' });
    expect(art[0].kit.id).toBe('gallery');
    expect(art.slice(1).every((d) => d.theme.id === 'foundation')).toBe(true);
    expect(rankGallery(designs, 'art')[0].kit.id).toBe('gallery');
    // A name beats a tag, a tag a description; ties keep the order they came in, and no query keeps it all.
    const gallery = designs.find((d) => d.kit.id === 'gallery')!;
    const cafe = designs.find((d) => d.kit.id === 'cafe')!;
    const named = { ...gallery, kit: { ...gallery.kit, name: 'Menus', tags: [] } };
    const tagged = { ...cafe, kit: { ...cafe.kit, tags: ['menus'], description: '' } };
    const described = { ...cafe, kit: { ...cafe.kit, id: 'other', tags: [] } };
    expect(rankGallery([described, tagged, named], 'menus').map((d) => d.kit.name)).toEqual(['Menus', 'Café', 'Café']);
    expect(rankGallery([described, tagged, named], 'menus')[1]).toBe(tagged);
    expect(rankGallery([described, tagged], '')).toEqual([described, tagged]);
    // A kind of site is found by the words it is shown by.
    const words = (t: string) => (t === 'hospitality' ? 'Restaurants, cafés and venues' : t);
    expect(filterGallery(designs, { query: 'restaurants', typeLabel: words }).map((d) => d.kit.id)).toEqual(['cafe']);
    expect(filterGallery(designs, { query: 'restaurants' })).toEqual([]);
    // A theme's description is about all its designs at once, so it finds none of them.
    expect(filterGallery(designs, { theme: 'harbor', query: 'calm' })).toEqual([]);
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

  it('finds a recommended design in the very copy of the release it names, the one installed under a newer offer too (#5340)', () => {
    const copy = 'f'.repeat(64);
    const pack = { ...foundation, digest: copy };
    const entry: ThemeCatalogueEntry = {
      ...harbor,
      id: 'foundation',
      name: foundation.name,
      releases: [
        { ...harbor.releases[0], version: '99.0.0', digest: 'e'.repeat(64) },
        { ...harbor.releases[0], version: foundation.version, digest: copy }
      ]
    };
    // Installed, with a newer release the gallery offers in its place: a design naming the installed release is made
    // from what is installed, pictured as the catalogue lists that very copy.
    const update: ProjectThemeChoice = { kind: 'available', theme: entry, release: entry.releases[0], installed: pack };
    const made = chosenDesignTheme([update], { themeId: 'foundation', release: foundation.version, digest: copy });
    expect(made?.choice).toMatchObject({ kind: 'installed', theme: { digest: copy }, exact: true });
    expect(made?.download).toBe(false);
    expect(made?.kits.length).toBeGreaterThan(0);
    // The newer release, when it is the one named.
    expect(chosenDesignTheme([update], { themeId: 'foundation', release: '99.0.0' })?.choice).toMatchObject({
      kind: 'available',
      release: { version: '99.0.0' }
    });
    // Another copy of the same version (a file install) is not the design recommended, installed or under an offer.
    const other = 'c'.repeat(64);
    expect(chosenDesignTheme([update], { themeId: 'foundation', release: foundation.version, digest: other })).toBeNull();
    const signed: ProjectThemeChoice = { kind: 'installed', theme: pack };
    expect(chosenDesignTheme([signed], { themeId: 'foundation', release: foundation.version, digest: copy })?.id).toBe('foundation');
    expect(chosenDesignTheme([signed], { themeId: 'foundation', release: foundation.version, digest: other })).toBeNull();
    // A catalogue release is found by its digest as well as its version.
    expect(chosenDesignTheme([available], { themeId: 'harbor', release: '1.0.0', digest: 'd'.repeat(64) })?.id).toBe('harbor');
    expect(chosenDesignTheme([available], { themeId: 'harbor', release: '1.0.0', digest: other })).toBeNull();
    // An installed release withdrawn is gone under an offer too.
    const withdrawn = [{ theme: 'foundation', version: foundation.version, digest: copy, reason: 'Withdrawn.' }];
    expect(chosenDesignTheme([update], { themeId: 'foundation', release: foundation.version }, undefined, withdrawn)).toBeNull();
  });
});

/** The large signed catalogue (#5139) as New project offers it beside the installed Foundation: 37 designs, eight themes. */
function manyDesigns(): Design[] {
  const now = new Date('2026-12-09T12:00:00Z');
  const { index } = galleryCatalogue(now);
  const app = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
  const entries = catalogueEntries(index, app, now, { packs: [], committed: new Set() });
  const choices: ProjectThemeChoice[] = entries.map((theme) => ({ kind: 'available', theme, release: theme.releases[0] }));
  return galleryDesigns(designThemes([installed, ...choices]));
}

describe('the gallery fitted to how many designs there are (#5146)', () => {
  const foundationDesigns = galleryDesigns(designThemes([installed]));
  const many = manyDesigns();

  it('holds its thresholds: a showcase of three, a search at any number of designs, a theme filter from two themes', () => {
    expect([GALLERY_SHOWCASE_MAX, GALLERY_THEME_FILTER_MIN]).toEqual([3, 2]);
    expect(galleryControls([]).search).toBe(false);
    expect(galleryControls(many.slice(0, 1)).search).toBe(true);
  });

  it('shows a handful of designs as a showcase, searchable, with no kinds of site to narrow them by', () => {
    expect(foundationDesigns.length).toBeLessThanOrEqual(GALLERY_SHOWCASE_MAX);
    expect(galleryControls(foundationDesigns)).toEqual({ layout: 'showcase', types: false, search: true, themes: false });
    // Even kinds of site that would narrow them: a few designs are read faster than filtered. Two themes still offer
    // the theme filter, so a search across them can be kept to one.
    const few = galleryDesigns(designThemes([available])).concat(foundationDesigns.slice(0, 1));
    expect(few.length).toBe(GALLERY_SHOWCASE_MAX);
    expect(gallerySiteTypes(few).length).toBeGreaterThan(1);
    expect(galleryControls(few)).toEqual({ layout: 'showcase', types: false, search: true, themes: true });
    expect(galleryControls([])).toEqual({ layout: 'showcase', types: false, search: false, themes: false });
  });

  it('moves to a grid past the showcase, and offers each control once it has something to do', () => {
    // More than a showcase, from two themes: a grid, searched, and filtered by kind of site and theme.
    const five = galleryDesigns(designThemes([installed, available]));
    expect(five.length).toBeGreaterThan(GALLERY_SHOWCASE_MAX);
    expect(galleryControls(five)).toEqual({ layout: 'grid', types: true, search: true, themes: true });
    // A kind of site every design is for narrows nothing, and isn't offered; one that is for some of them alone is.
    const alike = many.slice(0, GALLERY_SHOWCASE_MAX + 1).map((d) => ({ ...d, kit: { ...d.kit, siteTypes: ['business' as const] } }));
    expect(galleryFilterTypes(alike)).toEqual([]);
    expect(galleryControls(alike).types).toBe(false);
    const one = alike.map((d, i) => (i ? d : { ...d, kit: { ...d.kit, siteTypes: ['business' as const, 'shop' as const] } }));
    expect(galleryFilterTypes(one)).toEqual(['shop']);
    expect(galleryControls(one).types).toBe(true);
    // Another theme's designs alone don't make a theme filter.
    expect(galleryControls(foundationDesigns.concat(foundationDesigns, foundationDesigns)).themes).toBe(false);
    // A theme filter from GALLERY_THEME_FILTER_MIN themes.
    const fromThemes = (n: number) => many.filter((d) => galleryThemes(many).slice(0, n).includes(d.theme));
    expect(galleryControls(fromThemes(GALLERY_THEME_FILTER_MIN - 1)).themes).toBe(false);
    expect(galleryControls(fromThemes(GALLERY_THEME_FILTER_MIN)).themes).toBe(true);
  });

  it('offers every control over the large signed catalogue, with no change made for any of its themes', () => {
    expect(many).toHaveLength(GALLERY_CATALOGUE_KITS + foundationDesigns.length);
    expect(galleryControls(many)).toEqual({ layout: 'grid', types: true, search: true, themes: true });
    // The themes to narrow to, each once, in the gallery's order: the installed one first.
    const themes = galleryThemes(many);
    expect(themes.map((t) => t.id)).toEqual([...new Set(many.map((d) => d.theme.id))]);
    expect(themes[0].id).toBe('foundation');
    const meadow = filterGallery(many, { theme: 'meadow' });
    expect(meadow.length).toBeGreaterThan(0);
    expect(meadow.every((d) => d.theme.id === 'meadow')).toBe(true);
    // A theme and a kind of site narrow together.
    const both = filterGallery(many, { theme: 'meadow', type: 'shop' });
    expect(both.map((d) => d.kit.id)).toEqual(['florist']);
  });

  it('finds designs by the fonts and style variation names of their theme', () => {
    // The fixture's odd themes bring Fraunces as well as Inter; Foundation brings both among its own.
    const fraunces = filterGallery(many, { query: 'fraunces' });
    expect(new Set(fraunces.map((d) => d.theme.id))).toEqual(
      new Set(
        galleryThemes(many)
          .filter((t) => t.fonts.includes('Fraunces'))
          .map((t) => t.id)
      )
    );
    expect(fraunces.some((d) => d.theme.id === 'foundation')).toBe(true);
    expect(fraunces.some((d) => d.theme.id === 'harbor')).toBe(false);
    expect(filterGallery(many, { query: 'plus jakarta' }).every((d) => d.theme.id === 'foundation')).toBe(true);
    expect(filterGallery(many, { query: 'plus jakarta' })).toHaveLength(foundationDesigns.length);
    // A style variation by its name, accents and case ignored, and with other words.
    expect(filterGallery(many, { query: 'TERRACOTTA' })).toHaveLength(foundationDesigns.length);
    const night = filterGallery(many, { query: 'night bakery' });
    expect(night.map((d) => `${d.theme.id}/${d.kit.id}`)).toEqual(['harbor/bakery']);
    // A catalogue release's fonts, which no installed theme brings, find its designs alone.
    const offers = { ...harbor.releases[0].offers, fonts: ['Lexend Deca'] };
    const release = { ...harbor.releases[0], offers };
    const lexend = galleryDesigns(designThemes([installed, { kind: 'available', theme: { ...harbor, releases: [release] }, release }]));
    expect(filterGallery(lexend, { query: 'lexend' }).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    // A style variation by its name, not its ID: Foundation's Monochrome is `mono`.
    expect(foundation.styleVariations?.find((v) => v.name === 'Monochrome')?.id).not.toBe('monochrome');
    expect(filterGallery(many, { query: 'monochrome' }).map((d) => d.key)).toEqual(foundationDesigns.map((d) => d.key));
    // Themes without a site kit are searched the same way.
    const themes = designThemes([installed, available]);
    expect(searchDesignThemes(themes, 'terracotta').map((t) => t.id)).toEqual(['foundation']);
    expect(searchDesignThemes(themes, 'plus jakarta').map((t) => t.id)).toEqual(['foundation']);
    expect(searchDesignThemes(themes, 'night').map((t) => t.id)).toEqual(['foundation', 'harbor']);
    expect(searchDesignThemes(themes, 'calm coastal').map((t) => t.id)).toEqual(['harbor']);
    expect(searchDesignThemes(themes, '')).toHaveLength(2);
    // An installed theme's fonts are its release's, each named once.
    const [own] = designThemes([installed]);
    expect(own.fonts).toEqual([...new Set(foundation.fonts.map((f) => f.name))]);
    expect(own.fonts).toContain('Fraunces');
  });

  it('says what a design’s theme brings: its counts, download size and the fonts of each style (#5150)', () => {
    // An installed theme is counted from its release, its shell parts aside; it downloads nothing.
    const [own, offered] = designThemes([installed, available]);
    expect(own.counts).toEqual({
      components: foundation.components.filter((c) => c.category !== 'shell').length,
      pageLayouts: foundation.pageLayouts!.length,
      patterns: foundation.patterns!.length
    });
    expect(own.counts!.patterns).toBeGreaterThan(0);
    expect(own.counts!.pageLayouts).toBeGreaterThan(0);
    expect(installedCounts(foundation)).toEqual(own.counts);
    expect(own.counts!.components).toBe(foundation.components.filter((c) => c.category !== 'shell').length);
    expect(own.counts!.components).toBeLessThan(foundation.components.length);
    expect(own.downloadSize).toBeUndefined();
    // A catalogue theme says nothing it doesn't know: no counts without the index's, and the release's download size.
    expect(offered.counts).toBeUndefined();
    expect(themeContentFacts(offered)).toEqual([]);
    expect(offered.downloadSize).toBe(harbor.releases[0].size);
    const counts = { components: 1, pageLayouts: 4, patterns: 0 };
    const release = { ...harbor.releases[0], size: 2048, offers: { ...harbor.releases[0].offers, counts } };
    const [counted] = designThemes([{ kind: 'available', theme: { ...harbor, releases: [release] }, release }]);
    expect(counted.counts).toEqual(counts);
    expect(counted.downloadSize).toBe(2048);
    // A zero is a count, said as none.
    expect(themeContentFacts(counted)).toEqual(['1 component', '4 page layouts', 'No patterns']);
    // Each of an installed theme's styles names the fonts it sets headings and text in, by the theme's own names;
    // a catalogue style has only its colours.
    expect(own.type).toEqual([
      { role: 'display', name: 'Fraunces', stack: expect.stringContaining('Fraunces') },
      { role: 'body', name: 'Inter', stack: expect.stringContaining('Inter') }
    ]);
    // Harbour sets its headings in Lora; Monochrome sets them in its text's Inter, one font for both.
    const harbour = own.variations.find((v) => v.id === 'harbour')!;
    expect(harbour.type).toEqual([
      { role: 'display', name: 'Lora', stack: foundation.styleVariations!.find((v) => v.id === 'harbour')!.tokens['font.display'] },
      own.type![1]
    ]);
    expect(own.variations.find((v) => v.id === 'mono')!.type).toEqual([{ ...own.type![1], role: 'both' }]);
    expect(offered.variations.every((v) => v.type === undefined)).toBe(true);
    expect(offered.type).toBeUndefined();
  });
});
