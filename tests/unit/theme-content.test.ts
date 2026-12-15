// A theme's content (catalogue/content.ts): page layouts, patterns, site kits and style variations, placed into
// projects as ordinary content through the engine (engine/theme-content.ts, pipeline/site-kits.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImageValue, InstanceNode, LinkValue, ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import type { SiteKit, ThemeContent } from '@catalogue/content';
import { collectionLink, kitPage, pageLayout, pageLink, pattern, sampleImage, siteKit, styleVariation } from '@catalogue/content-dsl';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState, startersFor, starterProblem } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { placeTree, resolveRefs, sampleAssetId, samplesWanted } from '@engine/theme-content';
import { kitMedia } from '@pipeline/site-kits';
import { carryOver } from '@engine/redesign';
import { pageIds } from '@generator/checks';
import { layoutNote } from '../../src/renderer/src/lib/theme-content';
import { validateState } from '@pipeline/validate';
import { generateTokensCss } from '@generator/tokens';
import { packKitProblems } from '../../src/main/packs/build';
import { restorePacks } from './fixtures/packs';

const CONTENT: ThemeContent = {
  pageLayouts: [
    pageLayout({ id: 'intro', name: 'Page introduction', description: 'A title and a lead.', category: 'other' }, (b) => [
      b.place('intro.page', { heading: '{pageTitle}' })
    ]),
    pageLayout({ id: 'cta-only', name: 'Call to action', description: 'One button to a page.', category: 'other' }, (b) => [
      b.place('content.media', { heading: 'Talk to us', actionLink: pageLink('contact') })
    ]),
    pageLayout({ id: 'about-test', name: 'About', description: 'Who we are.', category: 'about' }, (b) => [
      b.place('intro.page', { heading: 'About {siteName}' }),
      b.place(
        'content.media',
        { heading: 'Our story', image: sampleImage('room'), actionLabel: 'Get in touch', actionLink: pageLink('contact') },
        { variant: { layout: 'media-end' } }
      )
    ])
  ],
  patterns: [
    pattern({ id: 'cta-pair', name: 'Two calls to action', description: 'A banner after a media split.', category: 'conversion' }, (b) => [
      b.place('content.media', { heading: 'Made here' }),
      b.place('cta.banner', { heading: 'Ready when you are', primaryLabel: 'Book', primaryLink: pageLink('home') })
    ])
  ],
  styleVariations: [
    styleVariation({ id: 'ink', name: 'Ink', description: 'Dark accents.', tokens: { 'color.brand': '#112233' } }),
    styleVariation({ id: 'paper', name: 'Paper', description: 'A pale ground.', tokens: { 'color.surface': '#fafaf5' } })
  ],
  media: [
    {
      id: 'room',
      file: 'media/room.webp',
      name: 'A room',
      alt: 'A bright room with a long table',
      width: 1600,
      height: 1067,
      license: 'CC0-1.0'
    }
  ],
  siteKits: [
    siteKit(
      {
        id: 'mini',
        name: 'Mini',
        description: 'Two pages and a journal.',
        siteTypes: ['portfolio', 'publication'],
        tags: ['studio', 'makers'],
        siteDescription: '{siteName} makes things.',
        variation: 'ink',
        pages: [
          kitPage({ key: 'home', title: 'Home', route: '/' }, (b) => [
            b.place('hero.split', {
              heading: 'Welcome to {siteName}',
              primaryLabel: 'About us',
              primaryLink: pageLink('about'),
              secondaryLabel: 'Journal',
              secondaryLink: collectionLink('journal'),
              image: sampleImage('room')
            })
          ]),
          kitPage({ key: 'about', title: 'About', route: '/about/', layout: 'about-test', description: 'About {siteName}.' })
        ],
        collections: [
          {
            key: 'journal',
            settings: { name: 'Journal', route: '/journal/', kind: 'editorial' },
            entries: [{ title: 'First post', featuredImage: '@media:room' }],
            inMenu: true
          }
        ],
        shopSamples: {
          collections: [{ handle: 'bread', title: 'Bread by {siteName}', image: { assetId: '@media:room' }, products: ['loaf'] }],
          products: [{ handle: 'loaf', title: 'Loaf', price: '5', images: [{ assetId: '@media:room', alt: 'A loaf' }] }]
        }
      },
      { header: (b) => [b.place('shell.header')], footer: (b) => [b.place('shell.footer', { tagline: 'Made by {siteName}' })] }
    )
  ],
  defaults: { siteKit: 'mini' }
};

let original: ThemePack[];
beforeAll(() => {
  original = listThemes();
  const foundation = getTheme('foundation');
  registerPacks(
    original.map((p) =>
      p.id === foundation.id
        ? { ...p, ...CONTENT, switchFamily: 'foundation' }
        : p.id === 'foundation-alt'
          ? { ...p, switchFamily: 'foundation' }
          : p
    )
  );
});
afterAll(async () => {
  await restorePacks();
});

const blank = () => createStarterState('blank', 'Kowhai Studio', false, 'foundation');
const instances = (s: ProjectState, pageId: string) =>
  Object.values(s.pages[pageId].nodes).filter((n): n is InstanceNode => n.kind === 'instance');

describe('page layouts', () => {
  it('places a layout on a new page, filling placeholders and clearing links to pages the site does not have', () => {
    const r = applyOperations(blank(), [{ type: 'page.create', title: 'Our story', route: '/story/', layoutId: 'about-test' }]);
    const page = r.state.pages[r.results[0].pageId as string];
    const [intro, media] = page.rootIds.map((id) => page.nodes[id] as InstanceNode);
    expect(intro.definitionId).toBe('foundation.intro.page');
    expect(intro.props.heading).toBe('About Kowhai Studio');
    expect(media.variants).toEqual({ layout: 'media-end' });
    // No Contact page: the button goes nowhere, so it is not there at all.
    expect(media.props.actionLink).toMatchObject({ type: 'none' });
    expect(media.props.actionLabel).toBe('');
    // No sample pictures in the library: the picture is left empty, keeping the theme's description.
    expect((media.props.image as ImageValue).assetId).toBeNull();
  });

  it('links to a page the site has by its address, and shows a sample picture once it is in the library', () => {
    let s = applyOperations(blank(), [{ type: 'page.create', title: 'Contact', route: '/contact/' }]).state;
    const contact = Object.values(s.pages).find((p) => p.route === '/contact/')!;
    const assetId = sampleAssetId('foundation', 'room');
    s = applyOperations(s, [
      {
        type: 'asset.add',
        asset: {
          id: assetId,
          name: 'A room',
          file: `static/assets/${assetId}.webp`,
          mime: 'image/webp',
          bytes: 10,
          width: 1600,
          height: 1067,
          hash: 'h',
          kind: 'image',
          createdAt: '2026-12-03T00:00:00.000Z'
        }
      }
    ]).state;
    const r = applyOperations(s, [{ type: 'page.create', title: 'About', route: '/about/', layoutId: 'about-test' }]);
    const media = instances(r.state, r.results[0].pageId as string).find((n) => n.definitionId === 'foundation.content.media')!;
    expect(media.props.actionLink).toEqual({ type: 'page', target: contact.id });
    expect(media.props.actionLabel).toBe('Get in touch');
    expect(media.props.image).toEqual({ assetId, alt: 'A bright room with a long table' });
  });

  it('refuses a layout the theme does not have, and makes nothing', () => {
    const s = blank();
    expect(() => applyOperations(s, [{ type: 'page.create', title: 'X', route: '/x/', layoutId: 'nope' }])).toThrow(/no page layout/i);
  });

  it('gives every placed node and list item an ID of its own', () => {
    const r = applyOperations(blank(), [
      { type: 'page.create', title: 'A', route: '/a/', layoutId: 'about-test' },
      { type: 'page.create', title: 'B', route: '/b/', layoutId: 'about-test' }
    ]);
    const a = r.state.pages[r.results[0].pageId as string];
    const b = r.state.pages[r.results[1].pageId as string];
    expect(a.rootIds.some((id) => b.rootIds.includes(id))).toBe(false);
  });
});

describe('patterns', () => {
  it('inserts a pattern at a position on a page, as one step', () => {
    const s = blank();
    const home = s.site.homePageId;
    const r = applyOperations(s, [{ type: 'pattern.insert', owner: { kind: 'page', id: home }, patternId: 'cta-pair', index: 0 }]);
    const page = r.state.pages[home];
    expect(page.rootIds).toHaveLength(2);
    expect((page.nodes[page.rootIds[1]] as InstanceNode).props.primaryLink).toEqual({ type: 'page', target: home });
    expect(r.results[0].nodeIds).toEqual(page.rootIds);
  });

  it('is refused in the shared header', () => {
    expect(() =>
      applyOperations(blank(), [{ type: 'pattern.insert', owner: { kind: 'shell', id: 'header' }, patternId: 'cta-pair' }])
    ).toThrow(/Patterns go on a page/);
  });
});

describe('style variations', () => {
  it('sets the tokens it gives as the site’s own values', () => {
    const r = applyOperations(blank(), [{ type: 'theme.applyVariation', variationId: 'ink' }]);
    expect(r.state.tokens.overrides['color.brand']).toBe('#112233');
  });
});

describe('site kits', () => {
  it('are offered first by New project, the theme’s default kit first, with sample pictures when they show any', () => {
    const offered = startersFor('foundation');
    expect(offered[0]).toMatchObject({ id: 'mini', kit: true, samples: true, pages: ['Home', 'About'] });
    expect(offered.map((o) => o.id)).toContain('blank');
    // With the kinds of site each is for, and its own search words, for a gallery to filter and search kits by (#5057).
    expect(offered[0]).toMatchObject({ siteTypes: ['portfolio', 'publication'], tags: ['studio', 'makers'] });
    expect(offered.filter((o) => !o.kit).every((o) => o.siteTypes === undefined && o.tags === undefined)).toBe(true);
    // A kit naming neither still offers both, empty, so a filter reads every kit the same way.
    const themes = listThemes();
    const theme = getTheme('foundation');
    const bare = { ...theme.siteKits![0], id: 'bare', siteTypes: undefined, tags: undefined };
    try {
      registerPacks([...themes.filter((t) => t.id !== 'foundation'), { ...theme, siteKits: [...theme.siteKits!, bare] }]);
      expect(startersFor('foundation').find((o) => o.id === 'bare')).toMatchObject({ kit: true, siteTypes: [], tags: [] });
    } finally {
      registerPacks(themes);
    }
    expect(starterProblem('mini', 'foundation')).toBeNull();
    expect(starterProblem('missing', 'foundation')).toMatch(/no starting point/);
  });

  it('each name a kind of site in a theme SiteOrigin Studio offers, or the release is refused, naming the kit (#5057)', () => {
    const kit = (id: string, siteTypes?: SiteKit['siteTypes']) => ({ id, name: id.toUpperCase(), siteTypes });
    expect(packKitProblems({})).toEqual([]);
    expect(packKitProblems({ siteKits: [kit('a', ['business']), kit('b', ['other', 'personal'])] })).toEqual([]);
    expect(packKitProblems({ siteKits: [kit('a', ['shop']), kit('b'), kit('c', [])] })).toEqual([
      'The B site kit (b) names no site type: give it one or more of SITE_TYPES.',
      'The C site kit (c) names no site type: give it one or more of SITE_TYPES.'
    ]);
  });

  it('make every page, resolving links between them, the collection, its entries, menus and the variation', () => {
    const s = createStarterState('mini', 'Kowhai Studio', true, 'foundation');
    const pages = Object.values(s.pages);
    const home = pages.find((p) => p.route === '/')!;
    const about = pages.find((p) => p.route === '/about/')!;
    expect(s.site.homePageId).toBe(home.id);
    expect(s.site.pageOrder).toEqual([home.id, about.id]);
    expect(s.site.description).toBe('Kowhai Studio makes things.');
    expect(about.seo.description).toBe('About Kowhai Studio.');
    expect(s.tokens.overrides['color.brand']).toBe('#112233');
    const hero = instances(s, home.id)[0];
    expect(hero.props.heading).toBe('Welcome to Kowhai Studio');
    expect(hero.props.primaryLink).toEqual({ type: 'page', target: about.id });
    expect(hero.props.secondaryLink).toEqual({ type: 'collection', target: 'journal' } satisfies LinkValue);
    // The sample picture's record is made with the site, for the editor to import its file into.
    const assetId = sampleAssetId('foundation', 'room');
    expect(s.assets.assets[assetId]).toMatchObject({ kind: 'image', altSuggestion: 'A bright room with a long table' });
    expect((hero.props.image as ImageValue).assetId).toBe(assetId);
    expect(s.collections.journal.settings.name).toBe('Journal');
    // The menu holds the kit's pages and the collection it lists, in order.
    const header = Object.values(s.site.shell.header.nodes)[0] as InstanceNode;
    const links = header.props.links as Array<{ label: string; link: LinkValue }>;
    expect(links.map((l) => l.label)).toEqual(['Home', 'About', 'Journal']);
    const footer = Object.values(s.site.shell.footer.nodes)[0] as InstanceNode;
    expect(footer.props.tagline).toBe('Made by Kowhai Studio');
    expect(s.manifest.starterKit).toEqual({ theme: 'foundation', kit: 'mini' });
    // Its sample shop (#5045), its pictures the theme's, as the site's own.
    expect(s.site.shopSamples).toEqual({
      collections: [
        { handle: 'bread', title: 'Bread by Kowhai Studio', image: { assetId, alt: 'A bright room with a long table' }, products: ['loaf'] }
      ],
      products: [{ handle: 'loaf', title: 'Loaf', price: '5', images: [{ assetId, alt: 'A loaf' }] }]
    });
    expect(validateState(s).filter((d) => d.code === 'SHOP_SAMPLES_INVALID')).toEqual([]);
  });

  it('without sample pictures make no library records and leave pictures empty', () => {
    const s = createStarterState('mini', 'Kowhai Studio', false, 'foundation');
    expect(Object.keys(s.assets.assets)).toEqual([]);
    // The sample shop shows its products and collections with none.
    expect(s.site.shopSamples).toEqual({
      collections: [{ handle: 'bread', title: 'Bread by Kowhai Studio', products: ['loaf'] }],
      products: [{ handle: 'loaf', title: 'Loaf', price: '5', images: [] }]
    });
    const home = Object.values(s.pages).find((p) => p.route === '/')!;
    expect((instances(s, home.id)[0].props.image as ImageValue).assetId).toBeNull();
  });

  it('name the sample pictures they show', () => {
    const pack = getTheme('foundation');
    expect(kitMedia(pack, pack.siteKits![0])).toEqual(['room']);
    // Its sample shop's alone (#5045).
    const empty = { rootIds: [], nodes: {} };
    expect(kitMedia(pack, { ...pack.siteKits![0], header: empty, footer: empty, pages: [], collections: [] })).toEqual(['room']);
  });

  it('keep their sample shop’s own words where the site’s name would make two options alike (#5045)', () => {
    const pack = getTheme('foundation');
    const kit = pack.siteKits![0];
    const loaf = { handle: 'loaf', title: 'Loaf by {siteName}', price: '5', options: [{ name: 'Size', values: ['{siteName}', 'Large'] }] };
    registerPacks(listThemes().map((p) => (p.id === pack.id ? { ...p, siteKits: [{ ...kit, shopSamples: { products: [loaf] } }] } : p)));
    try {
      expect(createStarterState('mini', 'Large', false, 'foundation').site.shopSamples!.products![0]).toMatchObject({
        title: 'Loaf by {siteName}',
        options: [{ name: 'Size', values: ['{siteName}', 'Large'] }]
      });
      expect(createStarterState('mini', 'Small', false, 'foundation').site.shopSamples!.products![0]).toMatchObject({
        title: 'Loaf by Small',
        options: [{ name: 'Size', values: ['Small', 'Large'] }]
      });
    } finally {
      registerPacks(listThemes().map((p) => (p.id === pack.id ? pack : p)));
    }
  });

  it('a chosen variation replaces the kit’s own, and null means none', () => {
    expect(createStarterState('mini', 'K', false, 'foundation', null).tokens.overrides).toEqual({});
  });
});

describe('placing theme content', () => {
  it('refuses a node reached twice', () => {
    const s = blank();
    const tree = { rootIds: ['a', 'a'], nodes: { a: { id: 'a', kind: 'instance', componentId: 'intro.page', props: {} } } } as never;
    expect(() => placeTree(s, getTheme('foundation'), tree, { owner: { kind: 'page', id: s.site.homePageId } }, 'Test')).toThrow();
  });

  it('resolves placeholders inside nested values', () => {
    const s = blank();
    expect(resolveRefs(s, getTheme('foundation'), { a: ['{siteName}', { b: '@page:home' }] }, { siteName: 'K' })).toEqual({
      a: ['K', { b: s.site.homePageId }]
    });
  });
});

describe('theme families', () => {
  it('switch in place between themes of one family, and refuse a theme of another design', () => {
    const s = blank();
    expect(applyOperations(s, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state.site.themeId).toBe('foundation-alt');
    const other = getTheme('foundation');
    registerPacks([
      ...listThemes(),
      {
        ...other,
        id: 'lone',
        name: 'Lone',
        switchFamily: undefined,
        components: other.components.map((c) => ({
          ...c,
          id: c.id.replace(/^foundation\./, 'lone.'),
          provenance: c.provenance ? { ...c.provenance, pack: 'lone' } : c.provenance
        }))
      }
    ]);
    try {
      expect(() => applyOperations(s, [{ type: 'theme.apply', themeId: 'lone' }])).toThrow(/different design/);
    } finally {
      registerPacks(listThemes().filter((t) => t.id !== 'lone'));
    }
  });
});

describe('placing content, as the review found it', () => {
  it('clears the component’s own default label with a link the site cannot have', () => {
    const r = applyOperations(blank(), [{ type: 'page.create', title: 'Talk', route: '/talk/', layoutId: 'cta-only' }]);
    const media = instances(r.state, r.results[0].pageId as string)[0];
    expect(media.props.actionLink).toMatchObject({ type: 'none' });
    expect(media.props.actionLabel).toBe('');
  });

  it('does not let pack data set an object’s prototype', () => {
    const value = JSON.parse(
      '{"link": {"__proto__": {"type": "page", "target": "pg_evil"}, "type": "url", "target": "https://example.com"}}'
    );
    const out = resolveRefs(blank(), getTheme('foundation'), value, {}) as { link: Record<string, unknown> };
    expect(Object.getPrototypeOf(out.link)).toBe(Object.prototype);
    expect(out.link).toEqual({ type: 'url', target: 'https://example.com' });
  });
});

describe('redesign (engine/redesign.ts)', () => {
  it('carries the site’s details, collections, sources and library, and only redirects that still lead somewhere', () => {
    let old = applyOperations(blank(), [
      { type: 'page.create', title: 'About', route: '/about/' },
      { type: 'page.create', title: 'Gone', route: '/gone/' }
    ]).state;
    const about = Object.values(old.pages).find((p) => p.route === '/about/')!;
    const gone = Object.values(old.pages).find((p) => p.route === '/gone/')!;
    old.site.description = 'We make tables.';
    old.site.redirects = [
      { from: '/old-about/', pageId: about.id },
      { from: '/old-gone/', pageId: gone.id },
      { from: '/elsewhere/', to: 'https://example.com/' },
      // The new site has a page here: it answers, not the redirect.
      { from: '/about/', to: '/' },
      // And its journal's index: the same.
      { from: '/journal/', to: '/' }
    ];
    old = applyOperations(old, [
      { type: 'collection.create', collectionId: 'work', name: 'Work', route: '/work/', kind: 'editorial' }
    ]).state;
    old.collections.work.settings.sourceId = 'feed';
    old.sources = {
      feed: {
        schemaVersion: 1,
        id: 'feed',
        name: 'Feed',
        adapter: 'rest',
        collectionId: 'work',
        config: { url: 'https://example.com/feed.json' } as never
      }
    };
    old.assets.assets.a_photo = {
      id: 'a_photo',
      name: 'Photo',
      file: 'static/assets/photo-1.jpg',
      variants: [{ width: 640, file: 'static/assets/photo-1-640.jpg' }],
      mime: 'image/jpeg',
      bytes: 1,
      width: 10,
      height: 10,
      hash: 'h',
      kind: 'image',
      createdAt: '2026-12-03T00:00:00.000Z'
    };
    // The library comes over, so a redirect to a document in it does; one to a document that is gone does not.
    old.assets.assets.a_fees = {
      id: 'a_fees',
      name: 'Fees',
      file: 'static/assets/fees-1.pdf',
      mime: 'application/pdf',
      bytes: 1,
      hash: 'f',
      kind: 'document',
      createdAt: '2026-12-03T00:00:00.000Z'
    };
    old.site.redirects = [
      ...old.site.redirects!,
      { from: '/fees.pdf', assetId: 'a_fees', suffix: '#page=2' },
      { from: '/old-fees.pdf', assetId: 'a_gone' }
    ];

    const fresh = createStarterState('mini', 'Kowhai Studio', false, 'foundation');
    const carried = carryOver(fresh, old, pageIds);
    expect(fresh.site.description).toBe('We make tables.');
    const newAbout = Object.values(fresh.pages).find((p) => p.route === '/about/')!;
    expect(fresh.site.redirects).toEqual([
      { from: '/old-about/', pageId: newAbout.id },
      { from: '/elsewhere/', to: 'https://example.com/' },
      { from: '/fees.pdf', assetId: 'a_fees', suffix: '#page=2' }
    ]);
    expect(fresh.collections.work.settings.sourceId).toBe('feed');
    expect(fresh.sources?.feed.collectionId).toBe('work');
    expect(carried.files.sort()).toEqual(['static/assets/fees-1.pdf', 'static/assets/photo-1-640.jpg', 'static/assets/photo-1.jpg']);
    expect(validateState(fresh).filter((d) => d.severity === 'error')).toEqual([]);
  });
});

describe('the sample pictures a batch places (engine/theme-content.ts samplesWanted, #4055)', () => {
  it('names each picture a layout or pattern shows that the library lacks, once, and nothing for content it cannot find', () => {
    const s = blank();
    const page = { kind: 'page' as const, id: s.site.homePageId };
    const about = { type: 'page.create', title: 'About', route: '/about/', layoutId: 'about-test' };
    const wanted = (ops: unknown[], st = s) => samplesWanted(st, ops).map(({ pack, media }) => [pack.id, media]);
    expect(wanted([about, { ...about, route: '/about-2/' }])).toEqual([['foundation', ['room']]]);
    // A layout with no pictures, a pattern with none, and content or a theme the project can't find add none.
    expect(
      wanted([
        { type: 'page.create', title: 'Intro', route: '/intro/', layoutId: 'intro' },
        { type: 'pattern.insert', owner: page, parentId: null, patternId: 'cta-pair' },
        { ...about, layoutId: 'missing' },
        { ...about, layoutTheme: 'not-installed' },
        { type: 'page.create', title: 'Plain', route: '/plain/' },
        null
      ])
    ).toEqual([]);
    // One already in the library is not wanted again.
    const room = sampleAssetId('foundation', 'room');
    const held = { ...s, assets: { ...s.assets, assets: { ...s.assets.assets, [room]: { id: room } as never } } };
    expect(wanted([about], held)).toEqual([]);
    // So is one the batch adds itself.
    expect(wanted([{ type: 'asset.add', asset: { id: room } }, about])).toEqual([]);
  });
});

describe('style variations, one after another', () => {
  it('puts back what the last variation set before applying the next, and keeps the site’s other choices', () => {
    let s = blank();
    s.tokens.overrides['space.section'] = '6rem';
    s = applyOperations(s, [{ type: 'theme.applyVariation', variationId: 'ink' }]).state;
    expect(s.tokens.overrides['color.brand']).toBe('#112233');
    s = applyOperations(s, [{ type: 'theme.applyVariation', variationId: 'paper' }]).state;
    expect(s.tokens.overrides['color.surface']).toBe('#fafaf5');
    expect(Object.hasOwn(s.tokens.overrides, 'color.brand')).toBe(false);
    expect(s.tokens.overrides['space.section']).toBe('6rem');
  });
});

describe('the variation a site’s styles start from (#4064)', () => {
  it('is recorded with the values it gave, by Site styles and by New project, and changes nothing in the exported CSS', () => {
    const applied = applyOperations(blank(), [{ type: 'theme.applyVariation', variationId: 'ink' }]).state;
    expect(applied.tokens.variation).toEqual({ id: 'ink', name: 'Ink', tokens: { 'color.brand': '#112233' } });
    expect(applied.tokens.overrides['color.brand']).toBe('#112233');
    const created = createStarterState('blank', 'Kowhai Studio', false, 'foundation', 'ink');
    expect(created.tokens.variation).toEqual(applied.tokens.variation);
    const bare = structuredClone(applied);
    delete bare.tokens.variation;
    expect(generateTokensCss(applied)).toBe(generateTokensCss(bare));
    expect(generateTokensCss(applied)).toContain('#112233');
  });

  it('a kit’s own variation is the one its site starts from', () => {
    expect(createStarterState('mini', 'Kowhai Studio', false, 'foundation').tokens.variation).toEqual({
      id: 'ink',
      name: 'Ink',
      tokens: { 'color.brand': '#112233' }
    });
  });

  it('goes back to the theme’s own look with a null variation, keeping the site’s other changes', () => {
    let s = blank();
    s.tokens.overrides['space.section'] = '6rem';
    s = applyOperations(s, [
      { type: 'theme.applyVariation', variationId: 'ink' },
      // Another variation's style, set since: the theme's own look has the theme's value for it too.
      { type: 'token.set', tokenId: 'color.surface', value: '#010203' }
    ]).state;
    s = applyOperations(s, [{ type: 'theme.applyVariation', variationId: null }]).state;
    expect(Object.hasOwn(s.tokens.overrides, 'color.brand')).toBe(false);
    expect(Object.hasOwn(s.tokens.overrides, 'color.surface')).toBe(false);
    expect(s.tokens.variation).toBeUndefined();
    expect(s.tokens.overrides['space.section']).toBe('6rem');
  });

  it('puts back the tokens of a recorded variation the theme no longer offers', () => {
    const s = blank();
    s.tokens.overrides['color.accent'] = '#445566';
    s.tokens.variation = { id: 'retired', name: 'Retired', tokens: { 'color.accent': '#445566' } };
    const r = applyOperations(s, [{ type: 'theme.applyVariation', variationId: 'paper' }]).state;
    expect(Object.hasOwn(r.tokens.overrides, 'color.accent')).toBe(false);
    expect(r.tokens.variation?.id).toBe('paper');
    const own = applyOperations(s, [{ type: 'theme.applyVariation', variationId: null }]).state;
    expect(Object.hasOwn(own.tokens.overrides, 'color.accent')).toBe(false);
    expect(own.tokens.variation).toBeUndefined();
  });

  it('is gone once every style is reset to the theme', () => {
    const s = applyOperations(blank(), [{ type: 'theme.applyVariation', variationId: 'ink' }]).state;
    const r = applyOperations(s, [{ type: 'token.resetAll' }]).state;
    expect(r.tokens.variation).toBeUndefined();
    expect(Object.hasOwn(r.tokens.overrides, 'color.brand')).toBe(false);
  });

  it('a record that is not one is said, and no start for the next variation', () => {
    const s = blank();
    (s.tokens as { variation?: unknown }).variation = { id: 'ink', name: 'Ink', tokens: null };
    expect(validateState(s).some((d) => /style variation recorded/.test(d.message))).toBe(true);
    expect(applyOperations(s, [{ type: 'theme.applyVariation', variationId: 'paper' }]).state.tokens.variation?.id).toBe('paper');
    (s.tokens as { variation?: unknown }).variation = { id: 'ink', name: 'Ink', tokens: ['#112233'] };
    expect(validateState(s).some((d) => /style variation recorded/.test(d.message))).toBe(true);
    (s.tokens as { variation?: unknown }).variation = { id: 'ink', name: 'Ink', tokens: { 'color.brand': { token: { toString: null } } } };
    expect(validateState(s).some((d) => /style variation recorded/.test(d.message))).toBe(true);
    (s.tokens as { variation?: unknown }).variation = { id: 'ink', name: 'Ink', tokens: { 'space.section': { toString: 'bad' } } };
    expect(validateState(s).some((d) => /style variation recorded/.test(d.message))).toBe(true);
    (s.tokens as { variation?: unknown }).variation = {
      id: 'ink',
      name: 'Ink',
      tokens: {
        'color.brand': '#112233',
        'text.h1': { family: { token: 'font.display' }, size: '3rem', weight: 700 },
        'text.h2': { family: 'Inter', weight: 'bold' }
      }
    };
    expect(validateState(s).some((d) => /style variation recorded/.test(d.message))).toBe(false);
  });
});

describe('what Add page says a layout starts with (renderer/lib/theme-content.ts layoutNote)', () => {
  const pack = () => getTheme('foundation');
  const layout = (id: string) => pack().pageLayouts!.find((l) => l.id === id)!;

  it('leaves out the one section a layout is named for, which the picker already names', () => {
    const intro = layout('intro');
    expect(intro.name).toBe('Page introduction');
    expect(layoutNote(pack(), intro)).toBe(intro.description);
    expect(layoutNote(pack(), intro)).not.toMatch(/Page introduction\.$/);
    // However its name is spaced or capitalised.
    expect(layoutNote(pack(), { ...intro, name: ' page  Introduction ' })).toBe(intro.description);
  });

  it('lists the sections of any other layout by their Insert names, as a sentence of its own', () => {
    const name = (id: string) => pack().components.find((c) => c.componentId === id)!.name;
    const about = layout('about-test');
    expect(layoutNote(pack(), about)).toBe(`Who we are. Starts with ${name('intro.page')} and ${name('content.media')}.`);
    // A third section of its own, beside the two the layout places.
    const cta = layout('cta-only');
    const three = {
      ...about,
      tree: {
        rootIds: [...about.tree.rootIds, 'third'],
        nodes: { ...about.tree.nodes, third: { ...cta.tree.nodes[cta.tree.rootIds[0]], id: 'third' } }
      }
    };
    expect(new Set(three.tree.rootIds).size).toBe(3);
    expect(layoutNote(pack(), three)).toBe(
      `Who we are. Starts with ${name('intro.page')}, ${name('content.media')} and ${name('content.media')}.`
    );
  });

  it('names a lone section called something else, and ends a description without a stop before the list', () => {
    const one = { name: 'Welcome', description: 'A first word', tree: layout('intro').tree };
    expect(layoutNote(pack(), one)).toBe('A first word. Starts with Page introduction.');
    expect(layoutNote(pack(), { ...one, description: '' })).toBe('Starts with Page introduction.');
    expect(layoutNote(pack(), { ...one, tree: { rootIds: [], nodes: {} } })).toBe('A first word.');
  });
});
