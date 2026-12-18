/**
 * New project's gallery of designs (#4988, renderer/src/lib/design-gallery.ts): every kit of every installed theme and
 * of every theme the catalogue offers, as one list, filtered by the kinds of site kits are for and searched by name and
 * tags; the development showcase is never one of them; a blank site is made from an installed theme first.
 */
import { describe, expect, it } from 'vitest';
import { searchDesigns, searchProjectDesigns } from '@catalogue/design-search';
import { SITE_TYPES, type SiteType } from '@catalogue/content';
import { SCHEMA_VERSION } from '@shared/types';
import { getTheme } from '@catalogue/index';
import type { CatalogueCover, CatalogueKit, CatalogueOffers } from '@catalogue/catalogue-index';
import { PACK_FORMAT } from '@catalogue/pack';
import { startersFor } from '@catalogue/starter-options';
import { catalogueEntries, type ThemeCatalogueEntry } from '@catalogue/theme-catalogue';
import { installedCounts, type ProjectThemeChoice } from '@catalogue/theme-choices';
import {
  blankTheme,
  showcaseTheme,
  chosenDesignTheme,
  designDownloadsFirst,
  designInstalled,
  designKey,
  designRelease,
  designSteps,
  pickedDesignTheme,
  designThemes,
  filterGallery,
  galleryMatches,
  GALLERY_SHOWCASE_MAX,
  GALLERY_THEME_FILTER_MIN,
  galleryControls,
  galleryDesigns,
  galleryFacetCounts,
  galleryFilterTypes,
  gallerySiteTypes,
  galleryTagSuggestions,
  galleryThemes,
  rankGallery,
  searchTerms,
  SHORTER_SEARCH_MAX,
  SHORTER_SEARCH_TERMS,
  shorterSearches,
  themeContentFacts,
  type Design,
  type DesignKit,
  type DesignTheme
} from '../../src/renderer/src/lib/design-gallery';
import { GALLERY_CATALOGUE_KITS, galleryCatalogue } from './fixtures/gallery-catalogue';

/** Search the choices as main does, then filter this gallery by the returned keys. */
async function search(
  designs: readonly Design[],
  {
    query,
    typeLabel,
    ...filter
  }: { query: string; typeLabel?: (type: string) => string; theme?: string; type?: (typeof SITE_TYPES)[number] }
) {
  const choices = galleryThemes(designs).map((t) => t.choice);
  const matches = galleryMatches(await searchDesigns(choices, query, typeLabel ? SITE_TYPES.map(typeLabel) : []));
  return filterGallery(designs, { ...filter, matches });
}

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
    expect(cafe.coversIn()[0].desktop?.source).toEqual({ sha256: HASH, sizes: [] });
    // Its own variation chosen by name is its own style: the same covers (#5133).
    expect(cafe.coversIn('night')).toEqual(cafe.coversIn());
    expect(offered.variations).toEqual([{ id: 'night', name: 'Night', swatches: ['#000', '#fff'] }]);
  });

  it('searches the same installed releases and available updates as each gallery', async () => {
    const copy = { ...foundation, source: 'user' as const, firstParty: true, tags: ['fjord'] };
    const update: ThemeCatalogueEntry = {
      ...harbor,
      id: copy.id,
      installed: { state: 'update-available', version: copy.version, source: 'user' }
    };
    const view = {
      state: 'fresh' as const,
      checkedAt: '2026-12-01T00:00:00.000Z',
      index: null,
      themes: [update, harbor],
      revoked: [],
      featured: [],
      canCheck: false
    };
    // Foundation also has a style tagged "coastal". The two words together identify the catalogue listings.
    const matches = async (scope: 'all' | 'installed' | 'saved', held?: string) =>
      (await searchProjectDesigns(view, [copy], 'harbor coastal', [], scope, held)).ranked.flat();
    const available = harbor.releases[0].offers.siteKits.map((k) => designKey(harbor.id, k.id));
    expect(await matches('all')).toEqual([...harbor.releases[0].offers.siteKits.map((k) => designKey(copy.id, k.id)), ...available]);
    expect(await matches('all', copy.id)).toEqual(available);
    expect(await matches('saved')).toEqual(available);
    expect(await matches('installed')).toEqual([]);
    expect((await searchProjectDesigns(view, [copy], 'fjord', [], 'installed')).ranked.flat()).toEqual(
      copy.siteKits!.map((k) => designKey(copy.id, k.id))
    );
  });

  it('keeps the installed designs on a slow connection and the chosen release when an update is offered again', () => {
    const copy = { ...foundation, digest: 'c'.repeat(64) };
    const newest = { ...harbor.releases[0], version: '99.0.0' };
    const update: ProjectThemeChoice = {
      kind: 'available',
      theme: { ...harbor, id: copy.id, releases: [newest] },
      release: newest,
      installed: copy
    };
    const choices = [update, available];
    const local = designThemes(choices, { preferInstalled: true }).filter((t) => !t.download);
    expect(local).toHaveLength(1);
    expect(local[0].choice).toMatchObject({ kind: 'installed', theme: { digest: copy.digest } });
    expect(local[0].kits.map((k) => k.id)).toEqual(designThemes([installed])[0].kits.map((k) => k.id));
    const picked = { themeId: copy.id, release: designRelease(local[0]), digest: copy.digest };
    expect(designRelease(designThemes(choices)[0])).toBe(newest.version);
    expect(chosenDesignTheme(choices, picked)?.download).toBe(false);
    expect(chosenDesignTheme([{ ...update, installed: { ...copy, digest: 'e'.repeat(64) } }], picked)).toBeNull();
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
        expect(p[viewport]?.source, `${p.key} ${viewport}`).toEqual({ sha256: picture(p.key, viewport, first.id).sha256, sizes: [] });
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

  it('filters by the kinds of site kits are for, in the shared list’s order, and searches names, tags and themes', async () => {
    const designs = galleryDesigns(designThemes([installed, available]));
    const types = gallerySiteTypes(designs);
    expect(types).toContain('hospitality');
    expect(types.indexOf('business')).toBeLessThan(types.indexOf('hospitality'));
    expect(filterGallery(designs, { type: 'hospitality' }).map((d) => d.kit.id)).toEqual(['cafe']);
    // Accents and case are ignored, and every word must be found somewhere.
    expect((await search(designs, { query: 'CAFE' })).map((d) => d.kit.id)).toEqual(['cafe']);
    expect((await search(designs, { query: 'coffee harbor' })).map((d) => d.kit.id)).toEqual(['cafe']);
    expect((await search(designs, { query: 'harbor' })).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    // A tag, with the theme's name (Foundation's Plus Jakarta Sans holds "art" too).
    expect((await search(designs, { type: 'portfolio', query: 'art harbor' })).map((d) => d.kit.id)).toEqual(['gallery']);
    expect(await search(designs, { query: 'nothing like it' })).toEqual([]);
    expect(filterGallery(designs, {})).toHaveLength(designs.length);
    // A theme the catalogue offers is found by the catalogue's tags too, as App settings › Themes found it (#5148).
    const tagged = galleryDesigns(
      designThemes([installed, { kind: 'available', theme: { ...harbor, tags: ['seaside'] }, release: harbor.releases[0] }])
    );
    expect((await search(tagged, { query: 'seaside' })).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    expect(await search(designs, { query: 'seaside' })).toEqual([]);
  });

  it('indexes pages, styles, collections and installed tags, and forgets a replaced release of the same version', async () => {
    const old = harbor.releases[0];
    const [gallery, cafe] = old.offers.siteKits;
    const next = {
      ...old,
      offers: {
        ...old.offers,
        styleVariations: [{ ...old.offers.styleVariations[0], description: 'Earthy sienna and linen' }],
        siteKits: [gallery, { ...cafe, collections: [{ key: 'posts', name: 'Recipe books' }], hasShop: true }]
      }
    };
    const choices: ProjectThemeChoice[] = [{ kind: 'available', theme: harbor, release: next }];
    const find = async (query: string) => (await searchDesigns(choices, query, [])).ranked.flat();
    expect(await find('work sienna')).toEqual(['harbor\ngallery']);
    expect(await find('shop recipe linen CAFÉ')).toEqual(['harbor\ncafe']);
    expect(await find('work coffee')).toEqual([]);
    expect((await searchDesigns([available], 'recipe', [])).ranked.flat()).toEqual([]);
    const tagged = { ...foundation, tags: ['fjord'] };
    expect((await searchDesigns([{ kind: 'installed', theme: tagged }], 'FJORD', [])).ranked.flat()).toHaveLength(
      foundation.siteKits!.length
    );
    const own: ProjectThemeChoice = { kind: 'installed', theme: tagged };
    const [first] = galleryDesigns(designThemes([own]));
    const refused = designThemes([own], { refused: new Map([[tagged.id, new Set([first.kit.id])]]) });
    const found = await search(galleryDesigns(refused), { query: 'fjord' });
    expect(found.map((d) => d.key)).not.toContain(first.key);
    expect(found).toHaveLength(foundation.siteKits!.length - 1);
  });

  it('ranks a search by how closely each design holds it, finds kinds of site by their words, and never a theme’s blurb', async () => {
    const designs = galleryDesigns(designThemes([installed, available]));
    // "art" is the Gallery's own tag, and only in the name of one of Foundation's fonts: the Gallery comes first, though
    // Foundation's designs come before it in the gallery's order.
    const art = await search(designs, { query: 'art' });
    expect(art[0].kit.id).toBe('gallery');
    expect(art.slice(1).every((d) => d.theme.id === 'foundation')).toBe(true);
    const matches = galleryMatches(await searchDesigns([installed, available], 'art', []));
    expect(rankGallery(art, matches)[0].kit.id).toBe('gallery');
    // A name beats a tag, a tag a description; ties keep the order they came in, and no query keeps it all.
    const release = harbor.releases[0];
    const [gallery, cafe] = release.offers.siteKits;
    const siteKits = [
      { ...cafe, id: 'other', tags: [] },
      { ...cafe, tags: ['menus'], description: '' },
      { ...gallery, name: 'Menus', tags: [] }
    ];
    const edited = { ...release, offers: { ...release.offers, siteKits, defaultKit: 'other' } };
    const [described, tagged, named] = galleryDesigns(designThemes([{ kind: 'available', theme: harbor, release: edited }]));
    const ranked = await search([described, tagged, named], { query: 'menus' });
    expect(ranked.map((d) => d.kit.name)).toEqual(['Menus', 'Café', 'Café']);
    expect(ranked[1]).toBe(tagged);
    expect(await search([described, tagged], { query: '' })).toEqual([described, tagged]);
    // A kind of site is found by the words it is shown by.
    const words = (t: string) => (t === 'hospitality' ? 'Places to eat, stay and visit' : t);
    expect((await search(designs, { query: 'stay', typeLabel: words })).map((d) => d.kit.id)).toEqual(['cafe']);
    expect(await search(designs, { query: 'stay' })).toEqual([]);
    // A theme's description is about all its designs at once, so it finds none of them.
    expect(await search(designs, { theme: 'harbor', query: 'calm' })).toEqual([]);
  });

  it('ranks a design’s own tag above a match on only its broad kind of site, whatever the catalogue order (#6817)', async () => {
    const release = harbor.releases[0];
    const [gallery, cafe] = release.offers.siteKits;
    // The broad match comes first in catalogue order; the tagged design comes last.
    const siteKits: CatalogueKit[] = [
      { ...gallery, id: 'hotel', name: 'Hotel', tags: [], siteTypes: ['hospitality'] },
      { ...cafe, id: 'bistro', name: 'Bistro', tags: ['restaurant'], siteTypes: ['hospitality'] }
    ];
    const edited = { ...release, offers: { ...release.offers, siteKits, defaultKit: 'hotel' } };
    const designs = galleryDesigns(designThemes([{ kind: 'available', theme: harbor, release: edited }]));
    const words = (t: string) => (t === 'hospitality' ? 'restaurants and stays' : t);
    expect((await search(designs, { query: 'restaurant', typeLabel: words })).map((d) => d.kit.id)).toEqual(['bistro', 'hotel']);
  });

  it('makes a blank site from an installed theme first, another than the open one for a redesign, and else from the catalogue', () => {
    const both = designThemes([installed, available]);
    expect(blankTheme(both)?.id).toBe('foundation');
    expect(blankTheme(both, 'foundation')?.id).toBe('harbor');
    expect(blankTheme(designThemes([available]))?.id).toBe('harbor');
    expect(blankTheme(designThemes([available]), undefined, false)).toBeNull();
    expect(blankTheme(both, 'foundation', false)?.id).toBe('foundation');
    expect(blankTheme(designThemes([installed]), 'foundation')?.id).toBe('foundation');
    expect(blankTheme([])).toBeNull();
  });

  it('starts a blank site and the showcase from the theme the designs are narrowed to, while it can make them (#6175)', () => {
    const both = designThemes([installed, available]);
    expect(blankTheme(both, undefined, true, 'harbor')?.id).toBe('harbor');
    // The filter is the author's own choice, over the open site's theme a redesign would otherwise leave for another.
    expect(blankTheme(both, 'foundation', true, 'foundation')?.id).toBe('foundation');
    // One that has to be downloaded and can't be, or that the engine refuses, leaves the default.
    expect(blankTheme(both, undefined, false, 'harbor')?.id).toBe('foundation');
    const refused = designThemes([installed, available], { refused: new Map([['foundation', new Set(['blank', 'showcase'])]]) });
    expect(blankTheme(refused, undefined, true, 'foundation')?.id).toBe('harbor');
    const second = { kind: 'installed' as const, theme: { ...foundation, id: 'second', name: 'Second' } };
    const two = designThemes([installed, second, available]);
    expect(showcaseTheme(two)?.id).toBe('foundation');
    expect(showcaseTheme(two, 'second')?.id).toBe('second');
    // Only an installed theme makes the showcase.
    expect(showcaseTheme(two, 'harbor')?.id).toBe('foundation');
    expect(showcaseTheme(designThemes([available]), 'harbor')).toBeNull();
    expect(showcaseTheme(refused, 'foundation')).toBeNull();
    // Refused the showcase alone, a theme still makes a blank site.
    const bare = designThemes([installed], { refused: new Map([['foundation', new Set(['showcase'])]]) });
    expect([blankTheme(bare)?.id, showcaseTheme(bare)]).toEqual(['foundation', null]);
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

  it('finds designs by the fonts and style variation names of their theme', async () => {
    // The fixture's odd themes bring Fraunces as well as Inter; Foundation brings both among its own.
    const fraunces = await search(many, { query: 'fraunces' });
    expect(new Set(fraunces.map((d) => d.theme.id))).toEqual(
      new Set(
        galleryThemes(many)
          .filter((t) => t.fonts.includes('Fraunces'))
          .map((t) => t.id)
      )
    );
    expect(fraunces.some((d) => d.theme.id === 'foundation')).toBe(true);
    expect(fraunces.some((d) => d.theme.id === 'harbor')).toBe(false);
    expect((await search(many, { query: 'plus jakarta' })).every((d) => d.theme.id === 'foundation')).toBe(true);
    expect(await search(many, { query: 'plus jakarta' })).toHaveLength(foundationDesigns.length);
    // A style variation by its name, accents and case ignored, and with other words.
    expect(await search(many, { query: 'TERRACOTTA' })).toHaveLength(foundationDesigns.length);
    const night = await search(many, { query: 'night bakery' });
    expect(night.map((d) => `${d.theme.id}/${d.kit.id}`)).toEqual(['harbor/bakery']);
    // A catalogue release's fonts, which no installed theme brings, find its designs alone.
    const offers = { ...harbor.releases[0].offers, fonts: ['Lexend Deca'] };
    const release = { ...harbor.releases[0], offers };
    const lexend = galleryDesigns(designThemes([installed, { kind: 'available', theme: { ...harbor, releases: [release] }, release }]));
    expect((await search(lexend, { query: 'lexend' })).map((d) => d.kit.id)).toEqual(['cafe', 'gallery']);
    // A style variation by its name, not its ID: Foundation's Monochrome is `mono`.
    expect(foundation.styleVariations?.find((v) => v.name === 'Monochrome')?.id).not.toBe('monochrome');
    expect((await search(many, { query: 'monochrome' })).map((d) => d.key)).toEqual(foundationDesigns.map((d) => d.key));
    // Themes without a site kit are searched the same way.
    const themeIds = async (query: string) => (await searchDesigns([installed, available], query, [])).themes;
    expect(await themeIds('terracotta')).toEqual(['foundation']);
    expect(await themeIds('plus jakarta')).toEqual(['foundation']);
    expect(await themeIds('night')).toEqual(['foundation', 'harbor']);
    expect(await themeIds('calm coastal')).toEqual(['harbor']);
    expect(await themeIds('')).toHaveLength(2);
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

describe('the finder (#5145)', () => {
  /** A design of theme `theme`, for kinds of site `types`, tagged `tags`. */
  const design = (theme: string, id: string, types: SiteType[], tags: string[] = []): Design =>
    ({
      key: designKey(theme, id),
      theme: { id: theme, name: theme[0].toUpperCase() + theme.slice(1) } as DesignTheme,
      kit: { id, name: id, siteTypes: types, tags } as unknown as DesignKit
    }) as Design;
  const designs = [
    design('cruet', 'bakery', ['hospitality', 'shop'], ['bakery', 'cafe', 'wedding catering', 'wedding packages']),
    design('cruet', 'truck', ['hospitality'], ['street food', 'catering']),
    design('mullion', 'studio', ['portfolio'], ['architect', 'wedding']),
    design('mullion', 'shopfront', ['shop', 'portfolio'], ['ceramics']),
    design('rondo', 'planner', ['business'], ['wedding planner', 'events', 'catering'])
  ];

  it('counts each kind of site and theme against the other filter and the search, never its own', () => {
    const all = galleryFacetCounts(designs, { type: null, theme: null, matches: null });
    expect(all.kinds.get(null)).toBe(5);
    expect(all.kinds.get('hospitality')).toBe(2);
    expect(all.kinds.get('shop')).toBe(2);
    expect(all.kinds.get('portfolio')).toBe(2);
    expect(all.themes.get(null)).toBe(5);
    expect(all.themes.get('cruet')).toBe(2);
    // A kind chosen narrows the themes' counts, and leaves the kinds' own as they were, so another can be compared.
    const shop = galleryFacetCounts(designs, { type: 'shop', theme: null, matches: null });
    expect(shop.kinds).toEqual(all.kinds);
    expect([...shop.themes]).toEqual([
      [null, 2],
      ['cruet', 1],
      ['mullion', 1]
    ]);
    expect(shop.themes.has('rondo')).toBe(false);
    // A theme chosen narrows the kinds' counts the same way.
    const mullion = galleryFacetCounts(designs, { type: null, theme: 'mullion', matches: null });
    expect(mullion.kinds.get(null)).toBe(2);
    expect(mullion.kinds.get('portfolio')).toBe(2);
    expect(mullion.kinds.get('hospitality')).toBeUndefined();
    expect(mullion.themes).toEqual(all.themes);
    // A search narrows both.
    const matches = galleryMatches({ ranked: [[designKey('cruet', 'bakery'), designKey('mullion', 'studio')]], themes: [] });
    const found = galleryFacetCounts(designs, { type: null, theme: null, matches });
    expect(found.kinds.get(null)).toBe(2);
    expect(found.themes.get('rondo')).toBeUndefined();
    expect(found.kinds.get('portfolio')).toBe(1);
  });

  it('suggests the tags that hold what is typed, a tag starting with it first, one design never taking every place', () => {
    expect(galleryTagSuggestions(designs, 'w')).toEqual([]);
    // Word starts first: "wedding" and "wedding …" before nothing else holds "wed"; the bakery's two wedding tags are
    // its own alone, so it is suggested once.
    const wed = galleryTagSuggestions(designs, 'wed').map((s) => s.tag);
    expect(wed).toEqual(['wedding', 'wedding catering', 'wedding planner']);
    // Among tags that start with it (or a word of them does), one more designs carry first.
    expect(galleryTagSuggestions(designs, 'cater').map((s) => s.tag)).toEqual(['catering', 'wedding catering']);
    // The whole search is not suggested back, accents and case ignored.
    expect(galleryTagSuggestions(designs, 'Wedding').map((s) => s.tag)).toEqual(['wedding catering', 'wedding planner']);
    expect(galleryTagSuggestions(designs, 'cafe')).toEqual([]);
    // No more than asked for.
    expect(galleryTagSuggestions(designs, 'e', 2)).toEqual([]);
    expect(galleryTagSuggestions(designs, 'er', 2)).toHaveLength(2);
  });
});

describe('a shorter search when every word together finds nothing (#6818)', () => {
  const many = manyDesigns();
  const choices = galleryThemes(many).map((t) => t.choice);
  type Filter = { type?: SiteType | null; theme?: string | null };
  /** What the gallery shows for a search, by kit name, with the filters chosen. */
  const shown = async (query: string, filter: Filter = {}) =>
    filterGallery(many, { ...filter, matches: galleryMatches(await searchDesigns(choices, query, [])) }).map((d) => d.kit.name);
  /** What an empty gallery offers, from each word searched alone as the gallery asks. */
  const offered = async (query: string, filter: Filter = {}) => {
    const terms = searchTerms(query);
    const matched = await Promise.all(terms.map(async (t) => galleryMatches(await searchDesigns(choices, t.word, []))));
    return shorterSearches(many, filter, terms, matched);
  };
  /** Each search offered finds exactly as many designs as it says, and the search it replaces found none. */
  const honest = async (query: string, filter: Filter = {}) => {
    expect(await shown(query, filter)).toEqual([]);
    const result = await offered(query, filter);
    for (const s of result) expect((await shown(s.query, filter)).length).toBe(s.count);
    return result;
  };

  it('tells the words apart as the search does, each once, in the author’s own spelling', () => {
    expect(searchTerms('  Emergency   PLUMBING emergency ')).toEqual([
      { word: 'emergency', typed: 'Emergency' },
      { word: 'plumbing', typed: 'PLUMBING' }
    ]);
    expect(searchTerms('Café')).toEqual([{ word: 'cafe', typed: 'Café' }]);
    // A spacing diaeresis folds into a space: two words, as the search reads them.
    expect(searchTerms('emergency¨photographer').map((t) => t.word)).toEqual(['emergency', 'photographer']);
    expect(searchTerms('')).toEqual([]);
  });

  it('offers the word that finds a design when another word hides it', async () => {
    expect(await shown('photographer')).toEqual(['Photographer']);
    expect(await honest('emergency photographer')).toEqual([{ query: 'photographer', dropped: ['emergency'], count: 1 }]);
    // Typed as the author typed it.
    expect(await honest('Emergency Photographer')).toEqual([{ query: 'Photographer', dropped: ['Emergency'], count: 1 }]);
  });

  it('offers each word that finds designs alone, the last word first, and says how many each finds', async () => {
    const result = await honest('wedding photographer');
    expect(result.map((s) => s.query)).toEqual(['photographer', 'wedding']);
    expect(result.map((s) => s.dropped)).toEqual([['wedding'], ['photographer']]);
    expect(result[0].count).toBe(1);
    expect(result[1].count).toBe((await shown('wedding')).length);
  });

  it('keeps as many words as still find designs, and offers no more than three', async () => {
    expect(await shown('wedding home')).not.toEqual([]);
    expect(await honest('qqqa wedding home')).toEqual([
      { query: 'wedding home', dropped: ['qqqa'], count: (await shown('wedding home')).length }
    ]);
    const five = await honest('qqqa qqqb qqqc qqqd photographer');
    expect(five.map((s) => s.query)).toEqual(['photographer']);
    expect(five[0].dropped).toEqual(['qqqa', 'qqqb', 'qqqc', 'qqqd']);
    // Three words that each find designs, but never two together: three searches, no more.
    for (const word of ['photographer', 'wedding', 'florist', 'bakery']) expect(await shown(word)).toHaveLength(1);
    const each = await honest('photographer wedding florist bakery');
    expect(each.map((s) => s.query)).toEqual(['bakery', 'florist', 'wedding']);
    expect(each).toHaveLength(SHORTER_SEARCH_MAX);
  });

  it('leaves out the earliest words first among searches that find designs as closely', async () => {
    // Photographer has a Galleries page and Wedding a Travel page: two pairs, each found by a page title.
    expect(await honest('wedding photographer galleries travel')).toEqual([
      { query: 'photographer galleries', dropped: ['wedding', 'travel'], count: 1 },
      { query: 'wedding travel', dropped: ['photographer', 'galleries'], count: 1 }
    ]);
  });

  it('prefers words that find a design by its name to words found only in a theme’s fonts or styles', async () => {
    // "jakarta" is only in the name of one of Foundation's fonts: it finds Foundation's designs, but by their theme.
    expect(await shown('jakarta')).not.toEqual([]);
    expect((await honest('photographer jakarta')).map((s) => s.query)).toEqual(['photographer', 'jakarta']);
  });

  it('counts within the kind of site and theme chosen, which a shorter search keeps', async () => {
    const theme = many.find((d) => d.kit.name === 'Photographer')!.theme.id;
    expect(await honest('wedding photographer', { theme })).toEqual([{ query: 'photographer', dropped: ['wedding'], count: 1 }]);
    // "travel" finds Tidal's Travel blog and Meadow's Wedding, both personal sites, the blog a publication too.
    expect(await honest('qqqa travel')).toEqual([{ query: 'travel', dropped: ['qqqa'], count: 2 }]);
    expect(await honest('qqqa travel', { theme: 'tidal' })).toEqual([{ query: 'travel', dropped: ['qqqa'], count: 1 }]);
    expect(await honest('qqqa travel', { type: 'publication' })).toEqual([{ query: 'travel', dropped: ['qqqa'], count: 1 }]);
    expect(await honest('qqqa travel', { type: 'personal' })).toEqual([{ query: 'travel', dropped: ['qqqa'], count: 2 }]);
    // Nothing in another kind of site: no shorter search offered, only the honest empty gallery.
    expect(await honest('emergency photographer', { type: 'shop' })).toEqual([]);
  });

  it('offers nothing for a search no word of finds, a single word, or one- and two-letter words alone', async () => {
    expect(await honest('qqqa qqqb')).toEqual([]);
    expect(await offered('qqqa')).toEqual([]);
    expect(await offered('photographer')).toEqual([]);
    // "a" finds nearly every design, Photographer among them, and is never offered for that.
    expect(await shown('a')).toContain('Photographer');
    expect(await honest('a qqqa')).toEqual([]);
    // Nor is a word of no letter or digit, found in any design's punctuation.
    expect(await honest('qqqa -')).toEqual([]);
    // "in" is found inside nearly every design's text, so it is never kept: not on its own, and not beside a word
    // that finds designs, where it would only seem to narrow them.
    expect(await honest('in qqqa')).toEqual([]);
    expect(await honest('photographer in qqqa')).toEqual([{ query: 'photographer', dropped: ['in', 'qqqa'], count: 1 }]);
  });

  it('tries the words that find designs together, wherever they are, and offers nothing past sixteen words', async () => {
    expect(await honest('photographer qqqa qqqb qqqc qqqd qqqe qqqf')).toEqual([
      { query: 'photographer', dropped: ['qqqa', 'qqqb', 'qqqc', 'qqqd', 'qqqe', 'qqqf'], count: 1 }
    ]);
    // Words that find nothing don't take the place of one that does, wherever it is.
    expect((await honest('qqqa qqqb qqqc qqqd qqqe qqqf photographer')).map((s) => s.query)).toEqual(['photographer']);
    // Six words that each find designs, all of them together.
    expect(await honest('wedding home story travel rsvp personal qqqa')).toEqual([
      { query: 'wedding home story travel rsvp personal', dropped: ['qqqa'], count: 1 }
    ]);
    // Seven words that each find designs: tried together too, and the search their designs share is offered.
    expect(await shown('wedding home story travel rsvp personal meadow')).toEqual(['Wedding']);
    expect(await honest('wedding home story travel rsvp personal meadow qqqa')).toEqual([
      { query: 'wedding home story travel rsvp personal meadow', dropped: ['qqqa'], count: 1 }
    ]);
    const many = (n: number) => ['photographer', ...Array.from({ length: n - 1 }, (_, i) => `qqq${String.fromCharCode(97 + i)}`)].join(' ');
    expect((await honest(many(SHORTER_SEARCH_TERMS))).map((s) => s.query)).toEqual(['photographer']);
    expect(searchTerms(many(SHORTER_SEARCH_TERMS + 1))).toHaveLength(SHORTER_SEARCH_TERMS + 1);
    expect(await offered(many(SHORTER_SEARCH_TERMS + 1))).toEqual([]);
  });

  it('finds the words a design shares however many others each find a design alone', () => {
    // Twelve words that each find a design by its name, the last instead by a listing, and one design that holds the
    // first and the last together.
    const words = Array.from({ length: 12 }, (_, i) => `word${String.fromCharCode(97 + i)}`);
    const finds = (...keys: string[]) => ({ ranks: new Map(keys.map((k) => [k, 0])), themes: new Set<string>() });
    const matched = words.map((_, i) => finds(many[i].key));
    matched[11] = { ranks: new Map([[many[0].key, 2]]), themes: new Set<string>() };
    expect(shorterSearches(many, {}, searchTerms(['qqqa', ...words].join(' ')), [finds(), ...matched])).toEqual([
      { query: 'worda wordl', dropped: ['qqqa', ...words.slice(1, 11)], count: 1 }
    ]);
  });

  it('offers nothing from a partial answer, and keeps a short word of another script', async () => {
    const [photographer] = many.filter((d) => d.kit.name === 'Photographer');
    const finds = (...keys: string[]) => ({ ranks: new Map(keys.map((k) => [k, 0])), themes: new Set<string>() });
    // What each word found has to be every word's: one answer of two offers nothing.
    expect(shorterSearches(many, {}, searchTerms('qqqa photographer'), [finds(photographer.key)])).toEqual([]);
    expect(shorterSearches(many, {}, searchTerms('qqqa 商店'), [finds(), finds(photographer.key)])).toEqual([
      { query: '商店', dropped: ['qqqa'], count: 1 }
    ]);
  });
});

describe('stepping through the results a design was opened from (#6988)', () => {
  const design = (key: string) => ({ key }) as Design;
  const [a, b, c, late] = ['a', 'b', 'c', 'late'].map(design);

  it('goes by the order the gallery showed, not the order on offer, and stops at either end', () => {
    const steps = (current: string) => designSteps(['c', 'a', 'b'], [a, b, c], current);
    expect(steps('c')).toEqual({ position: 1, count: 3, previous: null, next: a });
    expect(steps('a')).toEqual({ position: 2, count: 3, previous: c, next: b });
    expect(steps('b')).toEqual({ position: 3, count: 3, previous: a, next: null });
  });

  it('passes over a design no longer on offer, and takes none that came since', () => {
    expect(designSteps(['a', 'b', 'c'], [late, c, a], 'a')).toEqual({ position: 1, count: 2, previous: null, next: c });
    expect(designSteps(['a', 'b', 'c'], [late, c, a], 'c')).toEqual({ position: 2, count: 2, previous: a, next: null });
  });

  it('goes to the design as it is offered now', () => {
    const now = { ...b };
    expect(designSteps(['b', 'c'], [now, c], 'c')?.previous).toBe(now);
    expect(designSteps(['a', 'b'], [a, now], 'a')?.next).toBe(now);
  });

  it('has nowhere to go from a lone result, or from a design that is none of the results', () => {
    expect(designSteps(['a'], [a, b], 'a')).toBeNull();
    expect(designSteps(['a', 'b'], [a], 'a')).toBeNull();
    expect(designSteps(['a', 'b', 'c'], [a, c], 'b')).toBeNull();
    expect(designSteps(['a', 'b'], [a, b, c], 'c')).toBeNull();
    expect(designSteps([], [a, b], 'a')).toBeNull();
  });
});
