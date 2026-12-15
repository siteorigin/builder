/**
 * Loading theme packs from disk: valid releases load from the app's resources and the person's packs folder,
 * and a malformed or unsafe one is refused whole with a reason, while the others still load.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, sep } from 'node:path';
import sharp from 'sharp';
import type { ComponentDefinition, OutlineNode, SplitHandle } from '@shared/types';
import { BUNDLED_PACK_IDS, type AuthoredPack, type PackManifest } from '@catalogue/pack';
import { COVER_SCALE, COVER_VIEWPORTS, SITE_TYPES, coverFile, coverPixels } from '@catalogue/content';
import { P, createPack } from '@catalogue/dsl';
import { builtinFont } from '@catalogue/builtin-fonts';
import { buildPack, fileSource, writeRelease } from '../../src/main/packs/build';
import { loadPackDir, loadPacks, reusesBeyond, type PackRoot } from '../../src/main/packs/loader';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import { installPackFile, removeInstalledPack } from '../../src/main/packs/install-file';
import { webpPixels } from '../../src/main/packs/verify';
import { zipEntries } from '../../src/main/zip';
import { readPackFile, registerPackFiles } from '../../src/main/packs/files';
import {
  launchPackRoots,
  loadInstalledPacks,
  packPreview,
  packRoots,
  reviewedWithout,
  shippedPackCode
} from '../../src/main/packs/installed';
import { devPackDirs, withoutInstalled } from '../../src/main/packs/dev-packs';
import { defaultTheme, findTheme, listThemes, registerPacks, themeRelease } from '@catalogue/index';
import {
  dropKeptRelease,
  dropUnneededKept,
  keepRelease,
  keptReleaseFolders,
  recoverInstalls,
  unneededSince
} from '../../src/main/packs/install-recovery';
import { createStarterState } from '@catalogue/starters';
import { copyEditableLookup } from '@engine/copy-editor';
import { FOUNDATION_PAINT } from './fixtures/foundation-paint';
import { defFile } from '@shared/component-paths';
import { sha } from '../../src/main/project/fsutil';
import { ROOT, metaOf, restorePacks } from './fixtures/packs';
import { asManaged } from './fixtures/managed';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { STATIC_PAGE_JS, staticHtmlVerdict, staticPageModule } from '@generator/static-pages';
import { LOCKED_RELEASES } from '../../scripts/packs/locked-releases';

const dirs: string[] = [];
// Some tests load packs the way the app does, which replaces the registered packs and their files: each test starts
// from the committed releases again, whether the one before it passed or not, and its folders go only after that.
afterEach(async () => {
  await restorePacks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-packs-'));
  dirs.push(d);
  return d;
};

/**
 * A third-party pack: Foundation's components, as the app loads them, under another identity, with one font. `reuse`
 * keeps Foundation's own code components as they are; otherwise the pack brings data only.
 */
/** One entry layout holding `tree`, as a pack's collection layouts. */
const entryLayout = (tree: unknown) => [
  { id: 'article', name: 'Article', description: 'One entry.', target: 'entry' as const, tree: tree as never }
];

function studio(id = 'studio', reuse = false, change: (c: ComponentDefinition) => ComponentDefinition = (c) => c): AuthoredPack {
  // Foundation itself, never the default theme standing in for it when another load has replaced the registry.
  const foundation = findTheme('foundation');
  if (!foundation) throw new Error('Foundation is not registered.');
  // Without Foundation's content, which shows sample pictures a release built here does not carry.
  const author = createPack(
    metaOf(foundation, {
      id,
      name: 'Studio',
      version: '1.0.0',
      license: 'MIT',
      devOnly: undefined,
      fonts: [builtinFont('Lora')],
      pageLayouts: undefined,
      patterns: undefined,
      siteKits: undefined,
      collectionLayouts: undefined,
      defaults: undefined
    })
  );
  return author.define(foundation.components.map((c) => author.adopt(change(c.kind === 'code' && !reuse ? asManaged(c) : c))));
}
/** Copy a release the app ships (Foundation, or the development fixture) into `root`, as it is committed. */
function shipped(root: string, packId: 'foundation' | 'foundation-alt'): void {
  const r = LOCKED_RELEASES.find((x) => x.id === packId)!;
  cpSync(join(ROOT, r.dir, packId), join(root, packId), { recursive: true });
}
/**
 * Foundation as it is committed, copied once for the whole file, for the many cases that change only its manifest or
 * its covers: each call puts both back as committed and returns the copy. A test that changes any other of its files
 * makes a copy of its own (`shipped`).
 */
let committedFoundation: { root: string; dir: string; manifest: Buffer } | undefined;
function foundationCopy(): { root: string; dir: string } {
  if (!committedFoundation) {
    const root = mkdtempSync(join(tmpdir(), 'so-packs-'));
    shipped(root, 'foundation');
    const dir = join(root, 'foundation');
    committedFoundation = { root, dir, manifest: readFileSync(join(dir, 'pack.json')) };
  }
  const { root, dir, manifest } = committedFoundation;
  writeFileSync(join(dir, 'pack.json'), manifest);
  rmSync(join(dir, 'covers'), { recursive: true, force: true });
  const r = LOCKED_RELEASES.find((x) => x.id === 'foundation')!;
  cpSync(join(ROOT, r.dir, 'foundation', 'covers'), join(dir, 'covers'), { recursive: true });
  return { root, dir };
}
afterAll(() => {
  if (committedFoundation) rmSync(committedFoundation.root, { recursive: true, force: true });
});
/** Make a component of a release a code component with this source. */
const asCode = (m: PackManifest, i: number, source: string) => {
  Object.assign(m.components[i], { kind: 'code', source });
  delete m.components[i].tree;
};

let light: Buffer;
let dark: Buffer;
/** Write a release of `pack` into `root`, with two (different) preview images. Returns its folder. */
async function release(root: string, pack: AuthoredPack = studio()): Promise<string> {
  light ??= await sharp({ create: { width: 8, height: 5, channels: 3, background: '#e0e0e0' } })
    .webp()
    .toBuffer();
  dark ??= await sharp({ create: { width: 8, height: 5, channels: 3, background: '#202020' } })
    .webp()
    .toBuffer();
  const { pack: built, files } = buildPack(pack);
  const previews = {
    'hero.split': { default: 'previews/hero.split.webp', variants: { tone: { inverse: 'previews/hero.split--tone-inverse.webp' } } }
  };
  const dir = join(root, built.id);
  writeRelease(
    dir,
    { ...built, previews },
    files,
    new Map([
      ['previews/hero.split.webp', light],
      ['previews/hero.split--tone-inverse.webp', dark]
    ])
  );
  return dir;
}

const user = (dir: string): PackRoot => ({ dir, source: 'user' });
const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as PackManifest;
/** Change a release's manifest (and nothing else). */
function edit(dir: string, change: (m: PackManifest) => void) {
  const m = manifestOf(dir);
  change(m);
  writeFileSync(join(dir, 'pack.json'), JSON.stringify(m));
}
/** Replace a file in a release and list its new size and hash, so only the content check can catch it. */
function replaceListed(dir: string, file: string, bytes: Buffer) {
  writeFileSync(join(dir, file), bytes);
  edit(dir, (m) => (m.files[file] = { size: bytes.length, sha256: sha(bytes) }));
}
const firstFont = (dir: string) => manifestOf(dir).fonts[0].faces[0].file;

/**
 * Properties marking sample content at every place a mark can stand (shared/sample-defaults.ts): a text, a rich text,
 * a list's starting items and its fields' new-item values, an object's text field (beside a link that is not), and a
 * table, with a label ready to publish left unmarked.
 */
const sampleProperties = () => ({
  sampleHeadline: P.sample(P.str('Headline', 'Gardens planted to last')),
  sampleIntro: P.sample(P.rich('Intro', ['Tell visitors what you grow and where.'])),
  searchLabel: P.str('Search label', 'Search'),
  samplePlans: P.sample(
    P.list('Plans', 'Plan', { name: P.sample(P.str('Name', 'New plan')), period: P.str('Period', 'Monthly') }, [
      { name: 'Starter', period: 'Monthly' }
    ])
  ),
  sampleAction: P.object('Action', { label: P.sample(P.str('Label', 'Book a visit')), link: P.link('Link') }),
  sampleSpecs: P.sample({
    type: 'table' as const,
    label: 'Specs',
    default: { columns: [{ id: 'col_a', label: 'Size' }], rows: [{ id: 'row_a', cells: { col_a: [{ text: 'Large' }] } }] }
  })
});
/** A computed list of a collection's entries (or of a feed named `feed`), with fields the feed fills and none marked. */
const computedList = (feed = 'entries'): Record<string, unknown> => ({
  type: 'list',
  label: 'Posts',
  itemLabel: 'Post',
  feed,
  fields: {
    title: { type: 'string', label: 'Title', default: '' },
    pageLink: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
  },
  default: []
});
/** Add the sample-marked properties to a release's centered hero, then change them (and nothing else). */
function editSampled(dir: string, change: (props: Record<string, Record<string, unknown>>) => void) {
  edit(dir, (m) => {
    const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
    hero.properties = { ...hero.properties, ...structuredClone(sampleProperties()) };
    change(hero.properties as unknown as Record<string, Record<string, unknown>>);
  });
}
/** Studio, its centered hero authored with the sample-marked properties. */
const sampled = (): AuthoredPack =>
  studio('studio', false, (c) =>
    c.componentId === 'hero.centered' ? { ...c, properties: { ...c.properties, ...sampleProperties() } } : c
  );

const FORMER_COMMERCIAL_LICENSE = 'LicenseRef-SiteOrigin-Commercial-1.0';

describe('loading a theme pack release', () => {
  it('loads a pack whose design and collection layout draw decorative dividers (issue #356)', async () => {
    const root = tmp();
    const dir = await release(root);
    edit(dir, (m) => {
      const def = m.components.find((c) => c.componentId === 'media.carousel')!;
      def.tree!.nodes.caption = { id: 'caption', kind: 'divider', shape: 'icon', icon: 'leaf' } as never;
      m.collectionLayouts = entryLayout({ rootIds: ['d'], nodes: { d: { id: 'd', kind: 'divider', shape: 'wave' } } });
    });
    const { pack } = await loadPackDir(dir, user(root));
    expect(pack.components.find((c) => c.componentId === 'media.carousel')!.tree!.nodes.caption).toMatchObject({
      shape: 'icon',
      icon: 'leaf'
    });
    expect(Object.values(pack.collectionLayouts![0].tree.nodes)).toContainEqual(
      expect.objectContaining({ kind: 'divider', shape: 'wave' })
    );
  });

  it('loads a valid pack exactly as it was built, with its digest and files', async () => {
    const root = tmp();
    const dir = await release(root);
    const { pack, files } = await loadPackDir(dir, user(root));
    expect(pack.id).toBe('studio');
    expect(pack.source).toBe('user');
    expect(pack.digest).toBe(sha(readFileSync(join(dir, 'pack.json'))));
    // Definitions are kept byte for byte, so their lock hashes match what the author built.
    expect(JSON.stringify(pack.components)).toBe(JSON.stringify(studio().components));
    expect(pack.components[0].id).toBe('studio.shell.header');
    expect(pack.fonts.map((f) => f.name)).toEqual(['Lora']);
    // The theme's content comes through as built.
    expect(pack.styleVariations).toEqual(studio().styleVariations);
    expect([...files.keys()].sort()).toEqual(Object.keys(manifestOf(dir).files).sort());
    expect(files.get(firstFont(dir))!.sha256).toBe(fileSource(join(dir, firstFont(dir))).sha256);
  });

  it('loads the thumbnails drawn in a style variation, which count as used (#4053)', async () => {
    const root = tmp();
    const dir = await release(root);
    const night = { night: { variants: { tone: { inverse: 'previews/hero.split--tone-inverse.webp' } } } };
    edit(dir, (m) => (m.previews!['hero.split'].variations = night));
    // Nothing else names the inverse thumbnail once the theme's own variant forgets it: the variation's use keeps it listed.
    edit(dir, (m) => delete m.previews!['hero.split'].variants);
    const { pack } = await loadPackDir(dir, user(root));
    expect(pack.previews!['hero.split'].variations).toEqual(night);
  });

  it('loads the motion style a pack declares as its default, and a pack without one has none (#3510)', async () => {
    const root = tmp();
    const plain = await release(root);
    expect((await loadPackDir(plain, user(root))).pack.defaults?.motion).toBeUndefined();
    edit(plain, (m) => (m.defaults = { motion: { entrance: 'fade', speed: 'brisk' } }));
    expect((await loadPackDir(plain, user(root))).pack.defaults).toEqual({ motion: { entrance: 'fade', speed: 'brisk' } });
    // `none` is a style too: the theme was designed without entrances, at the speed its designs' own play.
    edit(plain, (m) => (m.defaults = { motion: { entrance: 'none', speed: 'leisurely' } }));
    expect((await loadPackDir(plain, user(root))).pack.defaults?.motion).toEqual({ entrance: 'none', speed: 'leisurely' });
    for (const bad of [
      { entrance: 'zoom', speed: 'standard' },
      { entrance: 'lift', speed: 'slow' },
      { entrance: 'lift' },
      { entrance: 'lift', speed: 'standard', delay: 1 },
      'lift'
    ]) {
      edit(plain, (m) => (m.defaults = { motion: bad as never }));
      await expect(loadPackDir(plain, user(root)), JSON.stringify(bad)).rejects.toThrow(/malformed at defaults\.motion/);
    }
  });

  it('loads the kinds of site a kit names from the shared list, and refuses one outside it, none, or one twice (#5057)', async () => {
    const { root, dir } = foundationCopy();
    const load = () => loadPackDir(dir, { dir: root, source: 'bundled' });
    // A kit naming none still loads: only a theme SiteOrigin Studio offers must name one for each (packKitProblems).
    edit(dir, (m) => m.siteKits!.forEach((k) => delete k.siteTypes));
    expect((await load()).pack.siteKits!.every((k) => k.siteTypes === undefined)).toBe(true);
    edit(dir, (m) => (m.siteKits![0] = { ...m.siteKits![0], siteTypes: ['business', 'other'], tags: ['services', 'small business'] }));
    expect((await load()).pack.siteKits![0]).toMatchObject({ siteTypes: ['business', 'other'], tags: ['services', 'small business'] });
    // Every kind on the list, all at once.
    edit(dir, (m) => (m.siteKits![0].siteTypes = [...SITE_TYPES]));
    expect((await load()).pack.siteKits![0].siteTypes).toEqual([...SITE_TYPES]);
    for (const [bad, reason] of [
      [['bakery'], /malformed at siteKits\.0\.siteTypes\.0/],
      [[], /malformed at siteKits\.0\.siteTypes/],
      [['shop', 'shop'], /malformed at siteKits\.0\.siteTypes: names a site type twice/],
      ['business', /malformed at siteKits\.0\.siteTypes/]
    ] as const) {
      edit(dir, (m) => (m.siteKits![0].siteTypes = bad as never));
      await expect(load(), JSON.stringify(bad)).rejects.toThrow(reason);
    }
  });

  it('loads a kit’s sample shop, its pictures the pack’s own, and refuses one that is not (#5045)', async () => {
    const { root, dir } = foundationCopy();
    const load = () => loadPackDir(dir, { dir: root, source: 'bundled' });
    let media = '';
    const shop = (image: unknown, handle = 'bread') => ({ collections: [{ handle, title: 'Bread', image }] });
    edit(dir, (m) => {
      media = m.media![0].id;
      m.siteKits![0].shopSamples = shop({ assetId: `@media:${media}` }) as never;
    });
    expect((await load()).pack.siteKits![0].shopSamples).toEqual(shop({ assetId: `@media:${media}` }));
    for (const [bad, reason] of [
      [shop({ assetId: 'a_pic' }), /its sample shop shows "a_pic", which is not one of the pack's pictures/],
      // An address outside the pack: never drawn into its covers, nor left out with its pictures.
      [
        shop({ url: 'https://example.com/bread.jpg' }),
        /its sample shop shows "https:\/\/example\.com\/bread\.jpg", which is not one of the pack's pictures/
      ],
      // One in a product too.
      [
        { products: [{ handle: 'loaf', title: 'Loaf', price: '5', images: [{ url: 'https://example.com/loaf.jpg' }] }] },
        /its sample shop shows "https:\/\/example\.com\/loaf\.jpg", which is not one of the pack's pictures/
      ],
      [shop({ assetId: '@media:nope' }), /its sample shop shows the sample picture "nope", which the pack does not have/],
      [shop({ assetId: `@media:${media}` }, 'Bread Loaves'), /malformed at siteKits\.0\.shopSamples\.collections\.0\.handle/]
    ] as const) {
      edit(dir, (m) => (m.siteKits![0].shopSamples = bad as never));
      await expect(load(), JSON.stringify(bad)).rejects.toThrow(reason);
    }
  });

  it('loads sample-content marks exactly as the author wrote them (issue #1639)', async () => {
    const root = tmp();
    const dir = await release(root, sampled());
    const { pack } = await loadPackDir(dir, user(root));
    const hero = pack.components.find((c) => c.componentId === 'hero.centered')!;
    expect(JSON.stringify(pack.components)).toBe(JSON.stringify(sampled().components));
    // Every mark the author wrote, as written, through define, build and load.
    const written = sampleProperties() as Record<string, unknown>;
    expect(Object.fromEntries(Object.keys(written).map((k) => [k, hero.properties[k]]))).toEqual(written);
    const props = hero.properties as Record<string, { sampleDefault?: true; fields?: Record<string, { sampleDefault?: true }> }>;
    for (const name of ['sampleHeadline', 'sampleIntro', 'samplePlans', 'sampleSpecs']) expect(props[name].sampleDefault, name).toBe(true);
    expect(props.searchLabel.sampleDefault).toBeUndefined();
    expect(props.samplePlans.fields!.name.sampleDefault).toBe(true);
    expect(props.samplePlans.fields!.period.sampleDefault).toBeUndefined();
    expect(props.sampleAction.sampleDefault).toBeUndefined();
    expect(props.sampleAction.fields!.label.sampleDefault).toBe(true);
    expect(props.sampleAction.fields!.link.sampleDefault).toBeUndefined();
  });

  it('loads a computed list with no sample-content marks beside the marked properties (issue #1639)', async () => {
    const root = tmp();
    const dir = await release(root, sampled());
    // A field the entries leave alone shows its own default on every row, so it may be marked.
    const list = computedList();
    (list.fields as Record<string, unknown>).readMore = {
      type: 'string',
      label: 'Read more',
      default: 'Keep reading',
      sampleDefault: true
    };
    editSampled(dir, (props) => (props.posts = list));
    const { pack } = await loadPackDir(dir, user(root));
    expect(pack.components.find((c) => c.componentId === 'hero.centered')!.properties.posts).toEqual(list);
  });

  const refusals: Array<[string, (dir: string) => void | Promise<void>, RegExp]> = [
    ['a manifest that is not JSON', (d) => writeFileSync(join(d, 'pack.json'), '{ "id": '), /pack\.json is not valid JSON/],
    [
      'a dependency the pack does not have',
      (d) => edit(d, (m) => (m.components.find((c) => c.kind === 'managed')!.dependencies = ['studio.nope'])),
      /depends on "studio\.nope", which the pack does not have/
    ],
    ['a newer release format', (d) => edit(d, (m) => (m.format = 3)), /release format 3; this app reads format 2/],
    // The site grid's count is a whole number of columns in range, the theme's own and a variation's (#4899).
    ...(
      [
        ['no columns', '0'],
        ['too many columns', '25'],
        ['part of a column', '8.5'],
        ['a column count with a unit', '12px']
      ] as const
    ).map(([what, count]): [string, (dir: string) => void, RegExp] => [
      `a site grid of ${what}`,
      (d) => edit(d, (m) => (m.tokens.find((t) => t.id === 'grid.columns')!.value = count)),
      /is not a column count for Grid columns\. Use a whole number from 1 to 24/
    ]),
    [
      'a site grid count spelt other than the editor writes it',
      (d) => edit(d, (m) => (m.tokens.find((t) => t.id === 'grid.columns')!.value = '012')),
      /"012" is a column count for Grid columns written another way: write it as 12/
    ],
    [
      'a site style listed twice',
      (d) => edit(d, (m) => m.tokens.push({ ...m.tokens.find((t) => t.id === 'grid.columns')!, value: '30' })),
      /Two site styles have the ID "grid\.columns"/
    ],
    [
      'a width that follows the site grid count',
      (d) => edit(d, (m) => (m.tokens.find((t) => t.id === 'container.content')!.value = { token: 'grid.columns' })),
      /follows the site's column count, which is a number of columns, not a size/
    ],
    [
      'a style variation that has a width follow the site grid count',
      (d) =>
        edit(d, (m) => {
          m.styleVariations = [
            { id: 'odd', name: 'Odd', description: 'A width on the count.', tokens: { 'container.content': { token: 'grid.columns' } } }
          ];
        }),
      /Style variation Odd has "container\.content" follow the site's column count/
    ],
    [
      'a style variation whose site grid count is spelt other than the editor writes it',
      (d) =>
        edit(d, (m) => {
          m.styleVariations = [{ id: 'odd', name: 'Odd', description: 'Eight columns.', tokens: { 'grid.columns': '008' } }];
        }),
      /"008" is a column count for style variation Odd written another way: write it as 8/
    ],
    [
      'two site styles that write the same custom property',
      (d) => edit(d, (m) => m.tokens.push({ ...m.tokens.find((t) => t.id === 'grid.columns')!, id: 'grid-columns', value: '30' })),
      /"grid\.columns" and "grid-columns" both write --so-grid-columns/
    ],
    [
      'a width property inside an object that starts on the site grid count',
      (d) =>
        edit(d, (m) => {
          const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
          hero.properties = {
            ...hero.properties,
            frame: {
              type: 'object',
              label: 'Frame',
              fields: { width: { type: 'token', label: 'Width', tokenGroup: 'container', default: { token: 'grid.columns' } } },
              default: { width: { token: 'grid.columns' } }
            }
          } as unknown as typeof hero.properties;
        }),
      /the property "frame" starts on the site's column count/
    ],
    [
      'a list whose token field’s starting item is on the site grid count',
      (d) =>
        edit(d, (m) => {
          const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
          hero.properties = {
            ...hero.properties,
            bands: {
              type: 'list',
              label: 'Bands',
              itemLabel: 'Band',
              fields: { width: { type: 'token', label: 'Width', tokenGroup: 'container', default: { token: 'container.content' } } },
              default: [{ width: { token: 'grid.columns' } }]
            }
          } as unknown as typeof hero.properties;
        }),
      /the property "bands" starts on the site's column count/
    ],
    [
      'a list item whose object’s token field is on the site grid count',
      (d) =>
        edit(d, (m) => {
          const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
          const width = { type: 'token', label: 'Width', tokenGroup: 'container', default: { token: 'container.content' } };
          hero.properties = {
            ...hero.properties,
            bands: {
              type: 'list',
              label: 'Bands',
              itemLabel: 'Band',
              fields: { frame: { type: 'object', label: 'Frame', fields: { width }, default: { width: width.default } } },
              default: [{ frame: { width: { token: 'grid.columns' } } }]
            }
          } as unknown as typeof hero.properties;
        }),
      /the property "bands" starts on the site's column count/
    ],
    [
      'a spacing style that overwrites a text style’s metric',
      (d) =>
        edit(d, (m) => {
          const text = m.tokens.find((t) => t.group === 'text')!;
          m.tokens.push({ ...m.tokens.find((t) => t.id === 'grid.gutter')!, id: `${text.id}-size`, value: '4px' });
        }),
      /both write --so-text-.*-size/
    ],
    [
      'a site grid count that follows another style',
      (d) => edit(d, (m) => (m.tokens.find((t) => t.id === 'grid.columns')!.value = { token: 'container.content' })),
      /Grid columns needs a column count/
    ],
    [
      'a style variation that gives the site grid too many columns',
      (d) =>
        edit(d, (m) => {
          m.styleVariations = [{ id: 'wide', name: 'Wide', description: 'Many columns.', tokens: { 'grid.columns': '30' } }];
        }),
      /"30" is not a column count for style variation Wide/
    ],
    [
      'a site grid gutter filed as a corner',
      (d) => edit(d, (m) => (m.tokens.find((t) => t.id === 'grid.gutter')!.group = 'radius')),
      /files grid\.gutter with its radius styles; it is a spacing size/
    ],
    ['a missing name', (d) => edit(d, (m) => delete (m as Partial<PackManifest>).name), /malformed at name/],
    // Theme content names components by their ID in the pack: a project's definition could be one the project lacks.
    [
      'a collection layout that names a project definition',
      (d) =>
        edit(
          d,
          (m) =>
            (m.collectionLayouts = entryLayout({
              rootIds: ['a'],
              nodes: { a: { id: 'a', kind: 'instance', definitionId: 'x', props: {} } }
            }))
        ),
      /node "a" names a project definition/
    ],
    // Style presets are a project's own (#5388): theme content and a theme's components link none.
    [
      'theme content that links style presets',
      (d) =>
        edit(
          d,
          (m) =>
            (m.collectionLayouts = entryLayout({
              rootIds: ['a'],
              nodes: { a: { id: 'a', kind: 'element', tag: 'div', children: [], stylePresets: ['sp_card0001'] } as never }
            }))
        ),
      /node "a" links style presets, which only a project has/
    ],
    [
      'a collection layout that places a component the pack lacks',
      (d) =>
        edit(
          d,
          (m) =>
            (m.collectionLayouts = entryLayout({
              rootIds: ['a'],
              nodes: { a: { id: 'a', kind: 'instance', componentId: 'nope.nope', props: {} } }
            }))
        ),
      /places "nope\.nope", which the pack does not have/
    ],
    [
      'an unknown top-level field (an install hook)',
      (d) => edit(d, (m) => Object.assign(m, { postinstall: 'node evil.js' })),
      /malformed at the top level/
    ],
    ['a folder named for another pack', (d) => edit(d, (m) => (m.id = 'other')), /folder is named "studio" but holds the pack "other"/],
    [
      'a component under another pack ID',
      (d) => edit(d, (m) => (m.components[2].id = 'foundation.hero.centered')),
      /must be "studio\.hero\.centered"/
    ],
    [
      'a component that claims another pack',
      (d) => edit(d, (m) => (m.components[2].provenance = { ...m.components[2].provenance, pack: 'foundation' })),
      /comes from another pack/
    ],
    [
      'a licence that forbids publishing',
      (d) => edit(d, (m) => (m.components[3].license = 'LicenseRef-Proprietary')),
      /does not allow it to be published/
    ],
    [
      'a font licence that forbids publishing',
      (d) => edit(d, (m) => (m.fonts[0].license = 'LicenseRef-Desktop-Only')),
      /font Lora has the license/
    ],
    [
      'an element whose child is missing',
      (d) =>
        edit(d, (m) => (m.components[2].tree!.nodes[m.components[2].tree!.rootIds[0]] as { children: string[] }).children.push('ghost')),
      /lists a child "ghost" that does not exist/
    ],
    [
      'a component part with no element',
      (d) => edit(d, (m) => (Object.values(m.components[2].parts)[0].nodeId = 'ghost')),
      /refers to an element that does not exist/
    ],
    ['base CSS that imports a stylesheet', (d) => edit(d, (m) => (m.baseCss += '\n@import "https://example.com/x.css";')), /@import/],
    [
      'base CSS that loads a resource',
      (d) => edit(d, (m) => (m.baseCss += '\nbody { background: url(https://example.com/pixel.gif); }')),
      /loads a resource/
    ],
    [
      'a code component with code that reads files',
      (d) =>
        edit(d, (m) =>
          asCode(m, 0, `<script>\n\timport { readFileSync } from 'node:fs';\n</script>\n<p>{readFileSync('/etc/hosts', 'utf8')}</p>`)
        ),
      /shell\.header has code of its own, which an installed pack may not bring/
    ],
    ['even harmless code of its own', (d) => edit(d, (m) => asCode(m, 0, `<p>Hello</p>\n`)), /shell\.header has code of its own/],
    [
      'an element inside its own child',
      (d) =>
        edit(d, (m) => {
          const def = m.components[2];
          const root = def.tree!.rootIds[0];
          const child = (def.tree!.nodes[root] as { children: string[] }).children[0];
          def.tree!.nodes[child] = { ...def.tree!.nodes[child], kind: 'element', tag: 'div', children: [root] } as never;
        }),
      /contains itself/
    ],
    [
      'base CSS that loads a resource between two strings that look like a comment',
      (d) =>
        edit(
          d,
          (m) =>
            (m.baseCss +=
              '\n.a::before { content: "/*"; } body { background: url(https://example.com/pixel.gif); } .b::after { content: "*/"; }')
        ),
      /loads a resource/
    ],
    [
      'a code component that names its own source file',
      (d) => edit(d, (m) => Object.assign(m.components[0], { sourcePath: 'src/routes/+layout.svelte' })),
      /names a source file/
    ],
    [
      'two slots that would generate one name',
      (d) => edit(d, (m) => (m.components[2].slots = { '1up': { label: 'One' }, _1up: { label: 'Other' } })),
      /the slots "1up" and "_1up" would generate the same name/
    ],
    [
      'base CSS that hides url() after an escaped quote',
      (d) => edit(d, (m) => (m.baseCss += '\n.a\\"b { background: url(https://example.com/pixel.gif); }')),
      /loads a resource/
    ],
    ['a development fixture', (d) => edit(d, (m) => (m.devOnly = true)), /Development fixtures cannot be installed/],
    [
      'a file path that leaves the pack',
      (d) => edit(d, (m) => (m.files['fonts/../../../evil.woff2'] = { size: 1, sha256: '0'.repeat(64) })),
      /malformed at files/
    ],
    ['a used file that is not listed', (d) => edit(d, (m) => delete m.files[m.fonts[0].faces[0].file]), /is used but not listed/],
    [
      'a listed file nothing uses',
      (d) => edit(d, (m) => (m.files['previews/extra.webp'] = m.files['previews/hero.split.webp'])),
      /previews\/extra\.webp is listed but nothing in the pack uses it/
    ],
    [
      'a preview for a component the pack does not have',
      (d) => edit(d, (m) => (m.previews!['ghost.section'] = { default: 'previews/hero.split.webp' })),
      /preview for ghost\.section, which the pack does not have/
    ],
    [
      'a preview drawn in a style variation the pack does not have (#4053)',
      (d) => edit(d, (m) => (m.previews!['hero.split'].variations = { ghost: { default: 'previews/hero.split--tone-inverse.webp' } })),
      /preview of hero\.split is drawn in a style variation, ghost, which the pack does not have/
    ],
    [
      'a style variation’s preview that is not listed (#4053)',
      (d) =>
        edit(
          d,
          (m) =>
            (m.previews!['hero.split'].variations = {
              night: { variants: { tone: { inverse: 'previews/night_hero.split--tone-inverse.webp' } } }
            })
        ),
      /previews\/night_hero\.split--tone-inverse\.webp is used but not listed/
    ],
    [
      'a style variation’s preview outside the previews folder (#4053)',
      (d) => edit(d, (m) => (m.previews!['hero.split'].variations = { night: { default: firstFont(d) } })),
      /is not a \.webp image in the previews folder/
    ],
    [
      'UI state with a name that cannot be an identifier',
      (d) => edit(d, (m) => (m.components[2].state = { 'open-now': { type: 'boolean', label: 'Open', initial: false } })),
      /"open-now" is not a name UI state can have/
    ],
    [
      'a condition that reads UI state the component does not declare',
      (d) => edit(d, (m) => (m.components[2].tree!.nodes[m.components[2].tree!.rootIds[0]].when = { $state: 'open' })),
      /reads the UI state "open", which the component does not declare/
    ],
    [
      'a comparison with UI state the component does not declare',
      (d) => edit(d, (m) => (m.components[2].tree!.nodes[m.components[2].tree!.rootIds[0]].unless = { ref: { $state: 'tab' }, eq: 'a' })),
      /reads the UI state "tab", which the component does not declare/
    ],
    [
      'a yes/no state compared with text',
      (d) =>
        edit(d, (m) => {
          const c = m.components[2];
          c.state = { open: { type: 'boolean', label: 'Open', initial: false } };
          c.tree!.nodes[c.tree!.rootIds[0]].when = { ref: { $state: 'open' }, eq: 'true' };
        }),
      /compares a yes\/no state with "true"/
    ],
    [
      'UI state read as text',
      (d) =>
        edit(d, (m) => {
          const c = m.components[2];
          c.state = { open: { type: 'boolean', label: 'Open', initial: false } };
          const text = Object.values(c.tree!.nodes).find((n) => n.kind === 'text');
          if (!text || text.kind !== 'text') throw new Error('The component has no text to test with.');
          text.text = { $state: 'open' } as never;
        }),
      /reads UI state as its text/
    ],
    [
      'a condition naming UI state that is neither a read nor one comparison',
      (d) =>
        edit(d, (m) => {
          const c = m.components[2];
          c.state = { open: { type: 'boolean', label: 'Open', initial: false } };
          c.tree!.nodes[c.tree!.rootIds[0]].when = { ref: { $state: 'open' }, eq: true, ne: false } as never;
        }),
      /neither UI state nor a comparison of it with one value/
    ],
    [
      'a category filter on an element that is not a repeat',
      (d) =>
        edit(
          d,
          (m) =>
            ((m.components[2].tree!.nodes[m.components[2].tree!.rootIds[0]] as unknown as { filter: unknown }).filter = { field: 'title' })
        ),
      /has a category filter, which only a repeat can/
    ],
    [
      'more UI state than a component may have',
      (d) =>
        edit(
          d,
          (m) =>
            (m.components[2].state = Object.fromEntries(
              Array.from({ length: 21 }, (_, i) => [`flag${i}`, { type: 'boolean', label: 'Flag', initial: false }])
            ))
        ),
      /more than 20 UI state variables/
    ],
    [
      'a button that toggles a choice',
      (d) =>
        edit(d, (m) => {
          const c = m.components[2];
          c.state = {
            tab: {
              type: 'enum',
              label: 'Tab',
              options: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' }
              ],
              initial: 'a'
            }
          };
          const link = Object.values(c.tree!.nodes).find((n) => n.kind === 'link');
          if (!link || link.kind !== 'link') throw new Error('The component has no button to test with.');
          link.stateAction = { state: 'tab', op: 'toggle' };
        }),
      /toggles the choice "tab"/
    ],
    [
      'a button that sets a choice to a value it does not offer',
      (d) =>
        edit(d, (m) => {
          const c = m.components[2];
          c.state = {
            tab: {
              type: 'enum',
              label: 'Tab',
              options: [
                { value: 'a', label: 'A' },
                { value: 'b', label: 'B' }
              ],
              initial: 'a'
            }
          };
          const link = Object.values(c.tree!.nodes).find((n) => n.kind === 'link');
          if (!link || link.kind !== 'link') throw new Error('The component has no button to test with.');
          link.stateAction = { state: 'tab', op: 'set', value: 'c' };
        }),
      /sets "tab" to "c", which is not one of its options/
    ],
    [
      'a font file changed after it was built',
      (d) => writeFileSync(join(d, firstFont(d)), Buffer.concat([readFileSync(join(d, firstFont(d))), Buffer.from('x')])),
      /bytes, but the pack lists/
    ],
    [
      'a font file with the same size but other bytes',
      (d) => {
        const f = join(d, firstFont(d));
        const b = readFileSync(f);
        b[b.length - 1] ^= 0xff;
        writeFileSync(f, b);
      },
      /does not match the hash the pack lists/
    ],
    [
      'a font that is not a WOFF2 file',
      (d) => replaceListed(d, firstFont(d), Buffer.from('<script>alert(1)</script>')),
      /is not a WOFF2 font/
    ],
    [
      'a preview that is not a WebP image',
      (d) => replaceListed(d, 'previews/hero.split.webp', Buffer.from('GIF89a')),
      /is not a WebP image/
    ],
    [
      'a font file that is a link',
      (d) => {
        const f = join(d, firstFont(d));
        const elsewhere = join(tmp(), 'font.woff2');
        cpSync(f, elsewhere);
        rmSync(f);
        symlinkSync(elsewhere, f);
      },
      /is a link, which packs may not contain/
    ],
    [
      'a fonts folder that is a link',
      (d) => {
        const elsewhere = join(tmp(), 'fonts');
        cpSync(join(d, 'fonts'), elsewhere, { recursive: true });
        rmSync(join(d, 'fonts'), { recursive: true });
        symlinkSync(elsewhere, join(d, 'fonts'));
      },
      /fonts is a link/
    ],
    [
      'a font larger than the limit',
      (d) => edit(d, (m) => (m.files[m.fonts[0].faces[0].file].size = 5 * 1024 * 1024)),
      /is larger than 4096 KB/
    ],
    [
      'a pack licence that forbids publishing',
      (d) => edit(d, (m) => (m.license = 'LicenseRef-Proprietary')),
      /The pack's license "LicenseRef-Proprietary" does not allow/
    ],
    [
      'an element ID that could break out of generated markup',
      (d) =>
        edit(d, (m) => {
          const def = m.components[2];
          const root = def.tree!.rootIds[0];
          const bad = 'x" onmouseover="alert(1)';
          def.tree!.nodes[bad] = { ...def.tree!.nodes[root], id: bad };
          delete def.tree!.nodes[root];
          def.tree!.rootIds[0] = bad;
          for (const part of Object.values(def.parts)) if (part.nodeId === root) part.nodeId = bad;
        }),
      /the element ID "x" onmouseover="alert\(1\)" may only use letters, digits/
    ],
    [
      'an element inside itself',
      (d) =>
        edit(d, (m) => {
          const def = m.components[2];
          const root = def.tree!.rootIds[0];
          (def.tree!.nodes[root] as { children: string[] }).children.push(root);
        }),
      /contains itself/
    ],
    [
      'base CSS that hides url() behind escapes',
      (d) => edit(d, (m) => (m.baseCss += '\nbody { background: \\75 rl(https://example.com/pixel.gif); }')),
      /loads a resource/
    ],
    [
      'base CSS that loads a resource beside an inline image',
      (d) =>
        edit(
          d,
          (m) => (m.baseCss += '\nbody { background: url("data:image/png;base64,iVBORw0KGgo="), url(https://example.com/pixel.gif); }')
        ),
      /loads a resource/
    ],
    [
      'base CSS that hides url() between strings that look like an inline image',
      (d) =>
        edit(
          d,
          (m) =>
            (m.baseCss += `\n.a::before { content: 'url("data:image/'; } body { background: url(https://example.com/pixel.gif); } .b::after { content: '")'; }`)
        ),
      /loads a resource/
    ],
    [
      'base CSS that writes an inline image with an escape',
      (d) => edit(d, (m) => (m.baseCss += '\nbody { background: url("data:image/svg+xml,\\") url(https://example.com/pixel.gif) "); }')),
      /loads a resource/
    ],
    [
      'base CSS that inlines something other than an image',
      (d) => edit(d, (m) => (m.baseCss += '\nbody { background: url("data:text/css,body{}"); }')),
      /loads a resource/
    ],
    [
      'base CSS that hides @import behind escapes',
      (d) => edit(d, (m) => (m.baseCss = '@\\69 mport "https://example.com/x.css";\n' + m.baseCss)),
      /@import/
    ],
    [
      'a token that refers to a token by number',
      (d) => edit(d, (m) => ((m.tokens[0] as { value: unknown }).value = { token: 7 })),
      /malformed at tokens\.0\.value/
    ],
    [
      'a token value that could leave its rule',
      (d) => edit(d, (m) => ((m.tokens[0] as { value: unknown }).value = 'red; } body { display: none')),
      /malformed at tokens\.0\.value/
    ],
    ['a contrast pair without its colours', (d) => edit(d, (m) => (m.contrastPairs = [{} as never])), /malformed at contrastPairs\.0/],
    [
      "a contrast pair named as one of the site's element styles (#5386)",
      (d) => edit(d, (m) => (m.contrastPairs = [{ ...m.contrastPairs![0], id: 'element-p-panel' }])),
      /malformed at contrastPairs\.0\.id/
    ],
    ['a component listed twice', (d) => edit(d, (m) => m.components.push(structuredClone(m.components[3]))), /is listed twice/],
    [
      'a variant option ID the generator cannot use',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.variantAxes?.tone)!;
          def.variantAxes!.tone.options['dark mode'] = { label: 'Dark mode' };
        }),
      /variant or option ID that is not allowed/
    ],
    [
      'a list property without fields',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => Object.values(c.properties).some((p) => p.type === 'list'))!;
          const name = Object.keys(def.properties).find((k) => def.properties[k].type === 'list')!;
          delete (def.properties[name] as { fields?: unknown }).fields;
        }),
      /the list property "[^"]+" has no fields/
    ],
    [
      'an object property without fields (issue #96)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).action = { type: 'object', label: 'Action', default: {} };
        }),
      /the object property "action" has no fields or no default/
    ],
    [
      'an object field that is no field (issue #96)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).action = {
            type: 'object',
            label: 'Action',
            fields: { caption: null },
            default: {}
          };
        }),
      /the field "caption" of "action" has no type or no default/
    ],
    [
      'a choice field without options inside an object (issue #96)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).action = {
            type: 'object',
            label: 'Action',
            fields: { size: { type: 'enum', label: 'Size', default: 'small' } },
            default: { size: 'small' }
          };
        }),
      /the choice field "size" of "action" has no options/
    ],
    [
      'slot content that names no element (issue #96)',
      (d) =>
        edit(d, (m) => {
          const host = m.components.find((c) => c.kind === 'managed' && c.tree)!;
          const target = m.components.find((c) => c.slots)!;
          const root = host.tree!.rootIds[0];
          host.tree!.nodes.placed = {
            id: 'placed',
            kind: 'instance',
            definitionId: target.id,
            props: {},
            slots: { [Object.keys(target.slots!)[0]]: ['ghost'] }
          } as never;
          (host.tree!.nodes[root] as { children: string[] }).children.push('placed');
        }),
      /puts "ghost" in a slot, which does not exist/
    ],
    [
      'a condition reading an item field outside any list (issue #96)',
      (d) =>
        edit(d, (m) => {
          const def = m.components[2];
          def.tree!.nodes[def.tree!.rootIds[0]].when = { $item: 'nope' };
        }),
      /uses the item field "nope"/
    ],
    [
      'a token property without its group (issue #96)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).accent = {
            type: 'token',
            label: 'Accent',
            default: { token: 'color.brand' }
          };
        }),
      /the token property "accent" has no token group/
    ],
    [
      'a Shopify property that names neither products nor collections (#3220)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).item = { type: 'shopify', label: 'Item', default: null };
        }),
      /the Shopify property "item" names neither products nor collections, or has a default/
    ],
    [
      'an object that starts with one store’s product in a field (#3220)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).promo = {
            type: 'object',
            label: 'Promo',
            fields: { offer: { type: 'shopify', label: 'Offer', bindingKind: 'product', default: null } },
            default: { offer: { kind: 'product', connectionId: 'demo', id: 'gid://shopify/Product/1', handle: 'x' } }
          };
        }),
      /the property "promo" starts with one store's choice: the "offer" in its default must be null/
    ],
    [
      'a list that starts with one store’s collection in an item (#3220)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).shelves = {
            type: 'list',
            label: 'Shelves',
            itemLabel: 'Shelf',
            fields: { shelf: { type: 'shopify', label: 'Shelf', bindingKind: 'collection', default: null } },
            default: [
              { id: 'a', shelf: null },
              { id: 'b', shelf: { kind: 'collection', connectionId: 'demo', id: 'gid://shopify/Collection/1', handle: 'x' } }
            ]
          };
        }),
      /the property "shelves" starts with one store's choice: the "shelf" in its default must be null/
    ],
    [
      'a Shopify property with one store’s product as its default (#3220)',
      (d) =>
        edit(d, (m) => {
          (m.components[2].properties as Record<string, unknown>).item = {
            type: 'shopify',
            label: 'Item',
            bindingKind: 'product',
            default: { kind: 'product', connectionId: 'demo', id: 'gid://shopify/Product/1', handle: 'x' }
          };
        }),
      /the Shopify property "item" names neither products nor collections, or has a default/
    ],
    [
      'a slot limit that is not a whole number (issue #96)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.slots)!;
          (def.slots![Object.keys(def.slots!)[0]] as { max?: unknown }).max = -1;
        }),
      /malformed at components\.\d+\.slots/
    ],
    [
      'a condition reading an object field the property does not have (issue #96)',
      (d) =>
        edit(d, (m) => {
          const def = m.components[2];
          const root = def.tree!.rootIds[0];
          (def.properties as Record<string, unknown>).action = {
            type: 'object',
            label: 'Action',
            fields: { label: { type: 'string', label: 'Label', default: '' } },
            default: { label: '' }
          };
          def.tree!.nodes[root].when = { ref: { $prop: 'action', field: 'colour' }, eq: 'red' };
        }),
      /uses the field "colour" of "action"/
    ],
    [
      'a field bound to a property of a type it cannot show (#4312)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { text?: unknown }).text = { $item: 'image' };
        }),
      /node "caption" shows a image property as its text, which needs a string or number or enum property/
    ],
    [
      'a style that follows a property the design does not have (issue #1801)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { styles?: unknown }).styles = { base: { color: { $prop: 'missing' } } };
        }),
      /node "caption" has a color style that follows "missing": The component has no property "missing"/
    ],
    [
      'a carousel mark on a list that is no longer a plain list (issue #381)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.track as { tag: string }).tag = 'div';
        }),
      /node "track" is marked as a carousel, which only a bulleted list \(ul\)/
    ],
    [
      'a component node that links style presets (#5388)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { stylePresets?: string[] }).stylePresets = ['sp_card0001'];
        }),
      /node "caption" links style presets, which only a project has/
    ],
    [
      'a data attribute a design names by one of the site’s own names (#5390)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { dataAttributes?: unknown }).dataAttributes = { 'data-so-node': 'x' };
        }),
      /node "caption" has data attributes that can’t be written\. data-so-node is used by the site itself/
    ],
    [
      'a carousel mark on text (issue #381)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { carousel?: boolean }).carousel = true;
        }),
      /node "caption" is marked as a carousel/
    ],
    [
      'a divider shape there is no drawing for (issue #356)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          def.tree!.nodes.caption = { id: 'caption', kind: 'divider', shape: 'zigzag' } as never;
        }),
      /node "caption" has a shape that is not one of line, angle, wave, icon/
    ],
    [
      'an icon on a divider that shows none (issue #356)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          def.tree!.nodes.caption = { id: 'caption', kind: 'divider', shape: 'wave', icon: 'star' } as never;
        }),
      /node "caption" names an icon, which only a divider of shape "icon" shows/
    ],
    [
      'a divider shape written as a binding (issue #356)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          def.tree!.nodes.caption = { id: 'caption', kind: 'divider', shape: { $prop: 'edge' } } as never;
        }),
      /node "caption" has a shape that is not one of/
    ],
    [
      'an icon divider naming an icon there is none of (issue #356)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          def.tree!.nodes.caption = { id: 'caption', kind: 'divider', shape: 'icon', icon: 'not-an-icon' } as never;
        }),
      /node "caption" names an icon that is not available/
    ],
    [
      'a divider shape in a collection layout (issue #356)',
      (d) =>
        edit(
          d,
          (m) => (m.collectionLayouts = entryLayout({ rootIds: ['d'], nodes: { d: { id: 'd', kind: 'divider', shape: 'zigzag' } } }))
        ),
      /Collection layout Article: node "d" has a shape that is not one of/
    ],
    [
      'a dialog mark on text (issue #378)',
      (d) =>
        edit(d, (m) => {
          const def = m.components.find((c) => c.componentId === 'media.carousel')!;
          (def.tree!.nodes.caption as { overlay?: string }).overlay = 'dialog';
        }),
      /node "caption" shows over the page as a dialog or drawer, which only a container can/
    ],
    [
      'copy declared by a managed design, which marks its properties copyEditable instead (#3805)',
      (d) => edit(d, (m) => (m.components.find((c) => c.componentId === 'hero.centered')!.copyFields = ['heading'])),
      /only a code component declares copyFields/
    ],
    [
      'when text shows declared by a managed design, whose own conditions say it (#3808)',
      (d) => edit(d, (m) => (m.components.find((c) => c.componentId === 'hero.centered')!.shownWhen = { heading: { has: ['lead'] } })),
      /only a code component declares shownWhen/
    ],
    [
      'paint declared by a managed design, which is read from its own tree (#3809)',
      (d) => edit(d, (m) => (m.components.find((c) => c.componentId === 'hero.centered')!.paint = { tag: 'section', classes: ['hero'] })),
      /only a code component declares paint/
    ],
    [
      'clipped pictures declared by a managed design (#3809)',
      (d) => edit(d, (m) => (m.components.find((c) => c.componentId === 'features.bento')!.clippedPictures = ['cardImage'])),
      /only a code component declares clippedPictures/
    ],
    [
      'a sample-content mark not true (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleHeadline.sampleDefault = 'yes';
        }),
      /the property "sampleHeadline" is marked wrongly: sampleDefault must be true, or left out/
    ],
    [
      'a sample-content mark written as a string (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleHeadline.sampleDefault = 'true';
        }),
      /the property "sampleHeadline" is marked wrongly: sampleDefault must be true, or left out/
    ],
    [
      'a sample-content mark written as null (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleHeadline.sampleDefault = null;
        }),
      /the property "sampleHeadline" is marked wrongly: sampleDefault must be true, or left out/
    ],
    [
      'a sample-content mark written as false (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.searchLabel.sampleDefault = false;
        }),
      /the property "searchLabel" is marked wrongly: sampleDefault must be true/
    ],
    [
      'a sample-content mark on a whole object (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.plainAction = {
            type: 'object',
            label: 'Plain',
            fields: { label: { type: 'string', label: 'Label', default: 'Go' } },
            default: { label: 'Go' },
            sampleDefault: true
          };
        }),
      /the property "plainAction" is marked wrongly: an object cannot have a sample default; mark its text fields instead/
    ],
    [
      'a sample-content mark on a whole object with a marked field (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleAction.sampleDefault = true;
        }),
      /the property "sampleAction" is marked wrongly: an object cannot have a sample default; mark its text fields instead/
    ],
    [
      'a table’s mark that it shows in full written as false (issue #3443)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleSpecs.published = false;
        }),
      /the property "sampleSpecs" is marked wrongly: published must be true, or left out/
    ],
    [
      'a mark that it shows in full on a property that holds no table (issue #3443)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleHeadline.published = true;
        }),
      /the property "sampleHeadline" is marked wrongly: only a table property can be published/
    ],
    [
      'a mark that it shows in full on an object’s field, a table as one too (issue #3443)',
      (d) =>
        editSampled(d, (props) => {
          (props.sampleAction.fields as Record<string, unknown>).hours = {
            type: 'table',
            label: 'Hours',
            default: { columns: [{ id: 'col_a', label: 'Day' }], rows: [] },
            published: true
          };
        }),
      /the field "hours" of "sampleAction" is marked wrongly: only a table property can be published/
    ],
    [
      'a sample-content mark on a property that holds no copy (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleNumber = { type: 'number', label: 'Count', default: 3, sampleDefault: true };
        }),
      /the property "sampleNumber" is marked wrongly: only a text, rich text, list or table property/
    ],
    [
      'a sample-content mark on a switch (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.sampleSwitch = { type: 'boolean', label: 'Show', default: true, sampleDefault: true };
        }),
      /the property "sampleSwitch" is marked wrongly: only a text, rich text, list or table property/
    ],
    [
      'a sample-content mark on a computed list (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.posts = { ...computedList(), sampleDefault: true };
        }),
      /the property "posts" is marked wrongly: a computed list has no items of its own/
    ],
    [
      'a sample-content mark on a field of a computed list (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          const list = computedList();
          (list.fields as Record<string, Record<string, unknown>>).title.sampleDefault = true;
          props.posts = list;
        }),
      /the property "posts" is marked wrongly: the field "title" of a computed list is filled from a collection's entries/
    ],
    // Pages are no longer dated articles (#2320): a list of them, or of the page it is on, is a feed no project has.
    [
      'a computed list of dated article pages (issue #2320)',
      (d) => editSampled(d, (props) => (props.posts = computedList('articles'))),
      /the list property "posts" fills itself from "articles", which this app does not have\. A computed list's feed is "entries"/
    ],
    [
      'a computed list of the page it is on (issue #2320)',
      (d) => editSampled(d, (props) => (props.posts = computedList('currentPage'))),
      /the list property "posts" fills itself from "currentPage", which this app does not have/
    ],
    [
      'a computed list whose feed is not a name (issue #2320)',
      (d) => editSampled(d, (props) => (props.posts = computedList(7 as never))),
      /the list property "posts" fills itself from 7, which this app does not have/
    ],
    [
      'a computed list whose feed is a falsy value (issue #2320)',
      (d) => editSampled(d, (props) => (props.posts = computedList(0 as never))),
      /the list property "posts" fills itself from 0, which this app does not have/
    ],
    [
      'a sample-content mark on a link field of an object (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          (props.sampleAction.fields as Record<string, Record<string, unknown>>).link.sampleDefault = true;
        }),
      /the field "link" of "sampleAction" is marked wrongly: only a text or rich text field/
    ],
    [
      'a list whose fields are written as an array, so no field is checked (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          props.samplePlans.fields = [{ type: 'string', label: 'Name', default: 'Plan', sampleDefault: false }];
        }),
      /the list property "samplePlans" has no fields or no default items/
    ],
    [
      'a sample-content mark on a link field of a list (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          (props.samplePlans.fields as Record<string, Record<string, unknown>>).link = {
            type: 'link',
            label: 'Link',
            default: { type: 'none', target: '' },
            sampleDefault: true
          };
        }),
      /the field "link" of "samplePlans" is marked wrongly: only a text or rich text field/
    ],
    [
      'a malformed sample-content mark on an object field (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          (props.sampleAction.fields as Record<string, Record<string, unknown>>).label.sampleDefault = 'yes';
        }),
      /the field "label" of "sampleAction" is marked wrongly: sampleDefault must be true/
    ],
    [
      'a malformed sample-content mark on a list field (issue #1639)',
      (d) =>
        editSampled(d, (props) => {
          (props.samplePlans.fields as Record<string, Record<string, unknown>>).name.sampleDefault = 1;
        }),
      /the field "name" of "samplePlans" is marked wrongly: sampleDefault must be true/
    ],
    [
      'styles on a list, which renders no element of its own (issue #3091)',
      (d) =>
        edit(d, (m) => {
          const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
          hero.properties = { ...hero.properties, ...structuredClone(sampleProperties()) };
          const root = hero.tree!.rootIds[0];
          hero.tree!.nodes.plans = {
            id: 'plans',
            kind: 'repeat',
            list: { $prop: 'samplePlans' },
            children: [],
            styles: { base: { layout: 'grid' } }
          } as never;
          (hero.tree!.nodes[root] as { children: string[] }).children.push('plans');
        }),
      /node "plans" is a list, which renders no element of its own, so it cannot have styles/
    ],
    [
      'a look that styles a list, which renders no element of its own (issue #3091)',
      (d) =>
        edit(d, (m) => {
          const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
          hero.properties = { ...hero.properties, ...structuredClone(sampleProperties()) };
          const root = hero.tree!.rootIds[0];
          hero.tree!.nodes.plans = { id: 'plans', kind: 'repeat', list: { $prop: 'samplePlans' }, children: [] } as never;
          (hero.tree!.nodes[root] as { children: string[] }).children.push('plans');
          hero.variantAxes = {
            look: {
              label: 'Look',
              default: 'plain',
              options: { plain: { label: 'Plain' }, grid: { label: 'Grid', styles: { plans: { base: { layout: 'grid' } } } } }
            }
          } as never;
        }),
      /a look styles node "plans", a list, which renders no element of its own/
    ],
    [
      'a WOFF2 file cut short',
      (d) => {
        const f = firstFont(d);
        replaceListed(d, f, readFileSync(join(d, f)).subarray(0, 200));
      },
      /is not a WOFF2 font/
    ],
    [
      'an image listed as a font face',
      (d) => {
        const m = manifestOf(d);
        const face = m.fonts[0].faces[0].file;
        writeFileSync(join(d, 'fonts', 'face.webp'), readFileSync(join(d, 'previews', 'hero.split.webp')));
        edit(d, (x) => {
          x.fonts[0].faces[0].file = 'fonts/face.webp';
          x.files['fonts/face.webp'] = x.files['previews/hero.split.webp'];
          delete x.files[face];
        });
      },
      /fonts\/face\.webp, which is not a \.woff2 file/
    ]
  ];

  it('accepts base CSS that only mentions url() in a comment or a string or draws an inline image, and element IDs a generator can use', async () => {
    const root = tmp();
    const dir = await release(root);
    edit(dir, (m) => {
      m.baseCss += '\n/* Fonts come from the pack, never url() or @import. */\n.note::before { content: "\\75 rl() is not loaded here"; }';
      // An icon written inline loads nothing.
      m.baseCss += `\n.badge::after { background: rgb(0 0 0 / 0.6) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3C/svg%3E") center / 1rem no-repeat; }`;
      const def = m.components[2];
      const root = def.tree!.rootIds[0];
      def.tree!.nodes['2up'] = { ...def.tree!.nodes[root], id: '2up' };
      delete def.tree!.nodes[root];
      def.tree!.rootIds[0] = '2up';
      for (const part of Object.values(def.parts)) if (part.nodeId === root) part.nodeId = '2up';
    });
    await expect(loadPackDir(dir, user(root))).resolves.toBeTruthy();
  });

  it.each(refusals)('refuses %s, saying why', async (_what, damage, reason) => {
    const root = tmp();
    const dir = await release(root);
    await damage(dir);
    await expect(loadPackDir(dir, user(root))).rejects.toThrow(reason);
  });

  it('loads a text field that happens to be called token, and a style named like a text style it writes no metric of (#4899)', async () => {
    const root = tmp();
    const dir = await release(root);
    edit(dir, (m) => {
      const hero = m.components.find((c) => c.componentId === 'hero.centered')!;
      hero.properties = {
        ...hero.properties,
        note: {
          type: 'object',
          label: 'Note',
          fields: { token: { type: 'string', label: 'Token', default: '' } },
          default: { token: 'grid.columns' }
        }
      } as unknown as typeof hero.properties;
      const text = m.tokens.find((t) => t.group === 'text')!;
      m.tokens.push({ ...m.tokens.find((t) => t.id === 'grid.gutter')!, id: text.id.replace('.', '-'), label: 'Lookalike', value: '4px' });
    });
    const { pack } = await loadPackDir(dir, user(root));
    expect(pack.components.find((c) => c.componentId === 'hero.centered')!.properties.note).toBeDefined();
  });

  it('loads two components whose IDs differ only in punctuation, each with files of its own (#3799)', async () => {
    const root = tmp();
    const dir = await release(root);
    let twin = '';
    edit(dir, (m) => {
      const copy = structuredClone(m.components[3]);
      twin = m.components[3].componentId!.replace('.', '-');
      Object.assign(copy, { componentId: twin, id: `studio.${twin}`, provenance: { ...copy.provenance, componentId: twin } });
      m.components.push(copy);
    });
    const { pack } = await loadPackDir(dir, user(root));
    const twins = pack.components.filter((c) => c.componentId!.replace('.', '-') === twin);
    expect(twins).toHaveLength(2);
    expect(new Set(twins.map(defFile)).size).toBe(2);
  });

  it('refuses a pack folder that is itself a link', async () => {
    const elsewhere = tmp();
    const dir = await release(elsewhere);
    const root = tmp();
    symlinkSync(dir, join(root, 'studio'));
    const { packs, refused } = await loadPacks([user(root)]);
    expect(packs).toEqual([]);
    expect(refused).toEqual([{ dir: join(root, 'studio'), reason: expect.stringMatching(/is a link/) }]);
  });
});

describe('loading every installed pack', () => {
  it('loads valid packs from the app and the packs folder, and refuses a bad one without stopping', async () => {
    const bundled = tmp();
    const mine = tmp();
    await release(bundled, studio('studio'));
    await release(mine, studio('atelier'));
    const broken = await release(mine, studio('broken'));
    writeFileSync(join(broken, 'pack.json'), 'not json');
    mkdirSync(join(mine, '.cache'));
    const { packs, refused } = await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine), user(join(mine, 'missing'))]);
    expect(packs.map((p) => [p.pack.id, p.pack.source])).toEqual([
      ['studio', 'bundled'],
      ['atelier', 'user']
    ]);
    expect(refused).toEqual([{ dir: broken, reason: expect.stringMatching(/^pack\.json is not valid JSON/) }]);
  });

  it('loads two installed packs whose component IDs differ only in punctuation (#3799)', async () => {
    const mine = tmp();
    // "studio.hero.hero.centered" and "studio-hero.hero.centered" once made the same file.
    await release(
      mine,
      studio('studio', false, (c) => (c.componentId === 'hero.centered' ? { ...c, componentId: 'hero.hero.centered' } : c))
    );
    await release(mine, studio('studio-hero'));
    const { packs, refused } = await loadPacks([user(mine)]);
    expect(refused).toEqual([]);
    expect(packs.map((p) => p.pack.id).sort()).toEqual(['studio', 'studio-hero']);
    const ids = ['studio.hero.hero.centered', 'studio-hero.hero.centered'];
    const defs = ids.map((id) => packs.flatMap((p) => p.pack.components).find((c) => c.id === id)!);
    expect(defs.map((d) => d?.id)).toEqual(ids);
    expect(defFile(defs[0])).not.toBe(defFile(defs[1]));
  });

  it('still refuses two installed packs with one ID', async () => {
    const one = tmp();
    const two = tmp();
    await release(one, studio('atelier'));
    await release(two, studio('atelier'));
    const { packs, refused } = await loadPacks([user(one), user(two)]);
    expect(packs).toEqual([]);
    expect(refused).toHaveLength(2);
    for (const r of refused) expect(r.reason).toMatch(/More than one installed pack has the ID "atelier"/);
  });

  it('never lets an unsigned installed pack replace one that ships with the app', async () => {
    const bundled = tmp();
    const mine = tmp();
    await release(bundled);
    const theirs = await release(mine);
    const { packs, refused } = await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine)]);
    expect(packs.map((p) => p.pack.source)).toEqual(['bundled']);
    expect(refused).toEqual([
      {
        dir: theirs,
        packId: 'studio',
        reason: '"studio" is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed can be installed with it.'
      }
    ]);
  });

  it('keeps the built-in IDs from unsigned installed packs even when the app’s own releases are missing', async () => {
    const mine = tmp();
    const theirs = [];
    for (const id of BUNDLED_PACK_IDS) theirs.push(await release(mine, studio(id)));
    const { packs, refused } = await loadPacks([{ dir: tmp(), source: 'bundled' }, user(mine)]);
    expect(packs).toEqual([]);
    // Installed packs load by folder name, so the refusals follow it.
    expect(refused).toEqual(
      expect.arrayContaining(
        theirs.map((dir, i) => ({
          dir,
          packId: BUNDLED_PACK_IDS[i],
          reason: expect.stringMatching(/is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed can be installed/)
        }))
      )
    );
    expect(refused).toHaveLength(BUNDLED_PACK_IDS.length);
  });

  it('loads the packs the app ships in their own order, not by name, so Foundation stays the default (#390)', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    // A folder the list does not name comes after the ones it does.
    const { pack, files } = buildPack(studio('aardvark'));
    writeRelease(join(bundled, 'aardvark'), pack, files);
    // The development fixtures' folder follows, as packaged builds list it.
    const fixtures = tmp();
    shipped(fixtures, 'foundation-alt');
    const { packs, refused } = await loadPacks([
      { dir: bundled, source: 'bundled' },
      { dir: fixtures, source: 'bundled' }
    ]);
    expect(refused).toEqual([]);
    expect(packs.map((p) => p.pack.id)).toEqual(['foundation', 'aardvark', 'foundation-alt']);
    registerPacks(packs.map((p) => p.pack));
    expect(defaultTheme().id).toBe('foundation');
    await restorePacks();
  });

  it('keeps the copy a bundled section declares for a copy editor, and refuses copy no copy editor could hold (#3805)', async () => {
    const { root, dir } = foundationCopy();
    const { pack } = await loadPackDir(dir, { dir: root, source: 'bundled' });
    expect(pack.components.find((c) => c.componentId === 'faq.list')!.copyFields).toEqual([
      'eyebrow',
      'heading',
      'lead',
      'items.question',
      'items.answer'
    ]);
    const paragraphs = (c: ComponentDefinition) => delete (c.properties.body as { codeForm?: string }).codeForm;
    const cases: Array<[string, string[], RegExp, ((c: ComponentDefinition) => void)?]> = [
      ['hero.split', ['primaryLink'], /“primaryLink” is link, not text, rich text or a picture/],
      ['hero.split', ['headingLevel'], /“headingLevel” is enum/],
      ['hero.split', ['nope'], /“nope” is not one of the component’s properties/],
      ['hero.split', ['heading', 'heading'], /names “heading” twice/],
      ['hero.split', ['heading.text'], /“heading” is not a list/],
      ['features.grid', ['items'], /“items” is a list: name each field of its items as “items.field”/],
      ['features.grid', ['items.link'], /The “link” field of “items” is link/],
      ['features.grid', ['items.nope'], /“items” items have no “nope” field/],
      ['blog.posts', ['items.title'], /“items” is filled from a collection/],
      ['blog.posts', ['category'], /“category” chooses the entries the component’s list shows/],
      ['features.grid', ['items.id'], /“items.id” is what each item is known by, not copy/],
      ['content.text', ['body'], /“body” is rich text the code receives as paragraphs/, paragraphs]
    ];
    for (const [componentId, fields, reason, change] of cases) {
      const copy = foundationCopy();
      edit(copy.dir, (m) => {
        const def = m.components.find((c) => c.componentId === componentId)!;
        def.copyFields = fields;
        change?.(def);
      });
      await expect(loadPackDir(copy.dir, { dir: copy.root, source: 'bundled' }), `${componentId} ${fields.join()}`).rejects.toThrow(reason);
    }
  });

  it('keeps the outline a bundled section declares for its Markdown, and refuses one the Markdown copies could not read (#3807)', async () => {
    const { root, dir } = foundationCopy();
    const { pack } = await loadPackDir(dir, { dir: root, source: 'bundled' });
    // Kept whole, as the release declares it, down to the answers inside each row.
    const outline = pack.components.find((c) => c.componentId === 'faq.list')!.outline!;
    expect(outline).toEqual(
      JSON.parse(readFileSync(join(root, 'foundation', 'pack.json'), 'utf8')).components.find(
        (c: ComponentDefinition) => c.componentId === 'faq.list'
      ).outline
    );
    expect(JSON.stringify(outline)).toContain('"$item":"answer"');
    const cases: Array<[string, (def: ComponentDefinition) => void, RegExp]> = [
      [
        'a managed design',
        (def) => {
          delete def.copyFields;
          Object.assign(def, asManaged(def), { outline: { root: { kind: 'text', id: 'say', tag: 'p', text: 'Hi' } } });
        },
        /only a code component declares an outline/
      ],
      [
        'a script',
        (def) => (def.outline = { root: { kind: 'element', id: 'root', tag: 'script', children: [] } as never }),
        /the node “root”’s tag is not one an element has/
      ],
      [
        'an item outside a repeat',
        (def) => (def.outline = { root: { kind: 'text', id: 'q', tag: 'p', text: { $item: 'question' } } }),
        /reads the item field “question” outside a repeat/
      ],
      [
        'a property it does not have',
        (def) => (def.outline = { root: { kind: 'text', id: 'q', tag: 'p', text: { $prop: 'nope' } } }),
        /reads “nope”, which is not one of the component’s properties/
      ]
    ];
    for (const [what, change, reason] of cases) {
      const copy = foundationCopy();
      edit(copy.dir, (m) => change(m.components.find((c) => c.componentId === 'faq.list')!));
      await expect(loadPackDir(copy.dir, { dir: copy.root, source: 'bundled' }), what).rejects.toThrow(reason);
    }
  });

  it('keeps an outline that places each of a section’s slots, and refuses one that misses, invents or repeats one (#6714)', async () => {
    /** The Split hero with a Supporting block after its buttons, its outline placing it with `place`. */
    const slotted = (place: (content: OutlineNode[]) => void) => (m: { components: ComponentDefinition[] }) => {
      const def = m.components.find((c) => c.componentId === 'hero.split')!;
      def.slots = { supplement: { label: 'Supporting block' } } as ComponentDefinition['slots'];
      const root = def.outline!.root as { children: Array<{ children: Array<{ children: OutlineNode[] }> }> };
      const content = root.children[0].children[0].children;
      place(content);
    };
    const supplement: OutlineNode = { kind: 'slot', id: 'supporting-block', slot: 'supplement' };
    const kept = foundationCopy();
    edit(
      kept.dir,
      slotted((content) => content.push(supplement))
    );
    const { pack } = await loadPackDir(kept.dir, { dir: kept.root, source: 'bundled' });
    // Kept whole, slot node and all, as the release declares it.
    const hero = pack.components.find((c) => c.componentId === 'hero.split')!;
    const declared = JSON.parse(readFileSync(join(kept.dir, 'pack.json'), 'utf8')).components.find(
      (c: ComponentDefinition) => c.componentId === 'hero.split'
    );
    expect(hero.slots).toEqual({ supplement: { label: 'Supporting block' } });
    expect(hero.outline).toEqual(declared.outline);
    expect(JSON.stringify(hero.outline)).toContain('"kind":"slot","id":"supporting-block","slot":"supplement"');
    const cases: Array<[string, (content: OutlineNode[]) => void, RegExp]> = [
      ['a slot left out', () => {}, /hero\.split.*no node places the slot “supplement”/],
      [
        'a slot it does not declare',
        (content) => content.push(supplement, { kind: 'slot', id: 'aside', slot: 'aside' }),
        /places the slot “aside”, which the component does not declare/
      ],
      ['a slot named twice', (content) => content.push(supplement, { ...supplement, id: 'again' }), /the slot “supplement” is placed twice/]
    ];
    for (const [what, place, reason] of cases) {
      const copy = foundationCopy();
      edit(copy.dir, slotted(place));
      await expect(loadPackDir(copy.dir, { dir: copy.root, source: 'bundled' }), what).rejects.toThrow(reason);
    }
  });

  it('keeps how a bundled section paints its text and which pictures it clips, and refuses a declaration it can’t read (#3809)', async () => {
    const { root, dir } = foundationCopy();
    const { pack } = await loadPackDir(dir, { dir: root, source: 'bundled' });
    const section = pack.components.find((c) => c.componentId === 'layout.section')!.paint;
    expect(section).toEqual(FOUNDATION_PAINT['layout.section']);
    expect(JSON.stringify(section)).toBe(JSON.stringify(FOUNDATION_PAINT['layout.section']));
    expect(pack.components.find((c) => c.componentId === 'features.bento')!.clippedPictures).toEqual(['featuredImage', 'cardImage']);
    const cases: Array<[string, (c: ComponentDefinition) => void, RegExp]> = [
      [
        'layout.section',
        (c) => (c.paint!.rules!['tone-nope'] = { opacity: 0.5 }),
        /layout\.section: paint: \.section has a rule for “tone-nope”, which is not one of the component’s options/
      ],
      ['layout.section', (c) => (c.paint!.children![0].slot = 'nope'), /renders “nope”, which is not one of the component’s slots/],
      ['layout.section', (c) => ((c as { paint: unknown }).paint = ['section']), /malformed at components/],
      [
        'features.bento',
        (c) => (c.clippedPictures = ['featuredImage', 'nope']),
        /clippedPictures: “nope” is not one of the component’s parts/
      ],
      ['block.feature', (c) => (c.clippedPictures = ['link']), /“link” is not a picture part whose controls take Zoom image/]
    ];
    for (const [componentId, change, reason] of cases) {
      const copy = foundationCopy();
      edit(copy.dir, (m) => change(m.components.find((c) => c.componentId === componentId)!));
      await expect(loadPackDir(copy.dir, { dir: copy.root, source: 'bundled' }), `${componentId} ${reason}`).rejects.toThrow(reason);
    }
  });

  it('loads a section’s part variables and the split bound to one, and refuses a declaration it can’t read', async () => {
    const declare = (c: ComponentDefinition) => {
      c.parts.content = { ...c.parts.content, styleControls: ['maxWidth', 'gap'] };
      c.parts.figure = { ...c.parts.figure, styleControls: ['width', 'maxWidth', 'height', 'aspectRatio'] };
      c.parts.container = {
        ...c.parts.container,
        variables: { copyShare: { css: '--hero-split', kind: 'number', label: 'Copy width', min: 3, max: 9, step: 1, default: 5 } }
      };
      c.handles = [
        {
          kind: 'split',
          label: 'Copy and picture',
          part: 'container',
          variable: 'copyShare',
          between: ['content', 'figure'],
          of: 12,
          sizing: 'tracks'
        }
      ];
    };
    const { root, dir } = foundationCopy();
    edit(dir, (m) => declare(m.components.find((c) => c.componentId === 'hero.split')!));
    const { pack } = await loadPackDir(dir, { dir: root, source: 'bundled' });
    const hero = pack.components.find((c) => c.componentId === 'hero.split')!;
    expect(hero.parts.container.variables?.copyShare).toMatchObject({ css: '--hero-split', min: 3, max: 9, default: 5 });
    expect(hero.handles).toEqual([
      {
        kind: 'split',
        label: 'Copy and picture',
        part: 'container',
        variable: 'copyShare',
        between: ['content', 'figure'],
        of: 12,
        sizing: 'tracks'
      }
    ]);
    const cases: Array<[string, (c: ComponentDefinition) => void, RegExp]> = [
      [
        'a variable the contract owns',
        (c) => (c.parts.container.variables!.copyShare.css = '--so-split'),
        /hero\.split: part "container": the variable copyShare has the CSS name "--so-split"/
      ],
      ['a default off its bounds', (c) => (c.parts.container.variables!.copyShare.default = 12), /default that is not one of its values/],
      [
        'a split of a part the section lacks',
        (c) => ((c.handles![0] as SplitHandle).between = ['content', 'nope']),
        /needs "between": two different parts/
      ],
      [
        'an edge bound to a variable its part lacks',
        (c) =>
          c.handles!.push({ kind: 'edge', label: 'Rise', part: 'content', variable: 'copyShare', edge: 'top', grows: 'left' } as never),
        /handle 2 \(Rise\) binds copyShare, which part "content" does not declare/
      ],
      ['a split that does not say how it sizes', (c) => delete (c.handles![0] as Partial<SplitHandle>).sizing, /"sizing" is "tracks"/],
      [
        'a split bound to a CSS name',
        (c) => (c.handles![0].variable = '--hero-split'),
        /binds --hero-split, which part "container" does not declare/
      ],
      [
        'a split of parts that place their own columns',
        (c) => (c.parts.figure.styleControls = ['columnSpan']),
        /splits part "figure", which declares columnSpan/
      ],
      [
        'a variable belonging to a layout the section lacks',
        (c) => (c.parts.container.variables!.copyShare.variants = { layout: ['grid'] }),
        /the variable copyShare names the layout "grid", which the component does not have/
      ],
      [
        'a variable whose second axis the section lacks',
        (c) => (c.parts.container.variables!.copyShare.variants = { layout: ['default'], shape: ['round'] }),
        /the variable copyShare names the variant axis "shape"/
      ],
      [
        'a split belonging to an axis the section lacks',
        (c) => (c.handles![0].variants = { shape: ['round'] }),
        /names the variant axis "shape", which the component does not have/
      ]
    ];
    // A variable and a split that belong to the layouts the section has load as declared (#5625).
    const layered = foundationCopy();
    edit(layered.dir, (m) => {
      const c = m.components.find((x) => x.componentId === 'hero.split')!;
      declare(c);
      c.parts.container.variables!.copyShare.variants = { layout: ['default'] };
      c.handles![0].variants = { layout: ['default'], proportions: ['5-7', '6-6'] };
    });
    const loaded = (await loadPackDir(layered.dir, { dir: layered.root, source: 'bundled' })).pack.components.find(
      (c) => c.componentId === 'hero.split'
    )!;
    expect(loaded.parts.container.variables?.copyShare.variants).toEqual({ layout: ['default'] });
    expect(loaded.handles?.[0].variants).toEqual({ layout: ['default'], proportions: ['5-7', '6-6'] });
    for (const [what, change, reason] of cases) {
      const copy = foundationCopy();
      edit(copy.dir, (m) => {
        const c = m.components.find((x) => x.componentId === 'hero.split')!;
        declare(c);
        change(c);
      });
      await expect(loadPackDir(copy.dir, { dir: copy.root, source: 'bundled' }), what).rejects.toThrow(reason);
    }
  });

  it('loads a bundled theme of its own with the copy its sections declare, and a copy editor gets exactly that (#3805)', async () => {
    const root = tmp();
    const declare = (c: ComponentDefinition): ComponentDefinition => {
      const { copyFields: _foundation, ...rest } = c;
      void _foundation;
      return c.componentId === 'hero.split'
        ? { ...rest, copyFields: ['heading'] }
        : c.componentId === 'faq.list'
          ? { ...rest, copyFields: ['items.question'] }
          : rest;
    };
    const dir = await release(root, studio('acme', true, declare));
    const { pack } = await loadPackDir(dir, { dir: root, source: 'bundled' });
    expect(pack.source).toBe('bundled');
    const def = (componentId: string) => pack.components.find((c) => c.componentId === componentId)!;
    expect(def('hero.split').copyFields).toEqual(['heading']);
    expect(def('faq.list').copyFields).toEqual(['items.question']);
    expect(def('hero.centered')).not.toHaveProperty('copyFields');
    try {
      registerPacks([...listThemes(), pack]);
      const placed = [def('hero.split'), def('faq.list'), def('hero.centered')].map((c) => structuredClone(c));
      const editable = copyEditableLookup({
        ...createStarterState('blank', 'Acme', false),
        components: Object.fromEntries(placed.map((c) => [c.id, c]))
      });
      expect(editable('acme.hero.split', 'heading')).toBe(true);
      expect(editable('acme.hero.split', 'lead')).toBe(false);
      expect(editable('acme.faq.list', 'items', 'question')).toBe(true);
      expect(editable('acme.faq.list', 'items', 'answer')).toBe(false);
      // Foundation's own centered hero grants its heading; Acme's declares nothing, and grants nothing.
      expect(editable('acme.hero.centered', 'heading')).toBe(false);
    } finally {
      await restorePacks();
    }
  });

  it('#3803: refuses a bundled theme whose sample picture is not in the public domain, which an installed one may be', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    // The committed release declares every picture CC0-1.0, which the one notice exported sites carry says.
    expect(manifestOf(join(bundled, 'foundation')).media!.map((m) => m.license)).toEqual(Array(9).fill('CC0-1.0'));
    expect((await loadPacks([{ dir: bundled, source: 'bundled' }])).refused).toEqual([]);
    for (const license of ['CC-BY-4.0', 'MIT-0', 'Unlicense', 'LicenseRef-SiteOrigin']) {
      edit(join(bundled, 'foundation'), (m) => (m.media![1].license = license));
      const { packs, refused } = await loadPacks([{ dir: bundled, source: 'bundled' }]);
      expect(packs).toEqual([]);
      expect(refused).toEqual([
        {
          dir: join(bundled, 'foundation'),
          reason: `The sample picture studio has the license "${license}", but a SiteOrigin theme dedicates its sample pictures to the public domain (CC0-1.0).`
        }
      ]);
    }
    // An installed theme's pictures keep any licence that lets websites publish them.
    const mine = tmp();
    const dir = await release(mine, studio('atelier'));
    edit(
      dir,
      (m) =>
        (m.media = [{ ...manifestOf(join(bundled, 'foundation')).media![0], license: 'CC-BY-4.0', attribution: 'Photo by A. Painter' }])
    );
    mkdirSync(join(dir, 'media'));
    replaceListed(dir, 'media/hero.webp', readFileSync(join(bundled, 'foundation', 'media', 'hero.webp')));
    const { pack } = await loadPackDir(dir, user(mine));
    expect(pack.media!.map((m) => m.license)).toEqual(['CC-BY-4.0']);
  });

  it("lets an installed pack reuse the app's own code unchanged, and only then", async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const mine = tmp();
    const reuses = await release(mine, studio('atelier', true));
    const loaded = await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine)]);
    expect(loaded.packs.map((p) => p.pack.id)).toEqual(['foundation', 'atelier']);
    // Without the app's own pack to compare with, the same code is the pack's own, which it may not bring.
    const alone = await loadPacks([user(mine)]);
    expect(alone.refused).toEqual([{ dir: reuses, reason: expect.stringMatching(/has code of its own/) }]);
  });

  it("refuses an installed pack that reuses the app's code under properties the code does not take", async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const mine = tmp();
    const reuses = await release(mine, studio('atelier', true));
    edit(reuses, (m) => {
      const code = m.components.find((c) => c.kind === 'code')!;
      code.properties = { ...code.properties, extra: { type: 'string', label: 'Extra', default: '' } };
    });
    const { packs, refused } = await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine)]);
    expect(packs.map((p) => p.pack.id)).toEqual(['foundation']);
    expect(refused).toEqual([
      { dir: reuses, reason: expect.stringMatching(/The “Extra” property arrives in extra, which the code never takes from \$props\(\)/) }
    ]);
  });

  it('loads neither of two installed packs that claim one ID', async () => {
    const a = tmp();
    const b = tmp();
    await release(a);
    await release(b);
    const { packs, refused } = await loadPacks([user(a), user(b)]);
    expect(packs).toEqual([]);
    expect(refused.map((r) => r.reason)).toEqual([
      expect.stringMatching(/More than one installed pack has the ID "studio"/),
      expect.stringMatching(/More than one/)
    ]);
  });

  it('reports no damage when no theme comes with the app, and registers what did load (#5060)', async () => {
    const mine = tmp();
    await release(mine);
    const catalogue = await loadInstalledPacks([{ dir: tmp(), source: 'bundled' }, user(mine)]);
    expect(catalogue.packs.map((p) => p.id)).toEqual(['studio']);
    expect(catalogue.refused).toEqual([]);
    expect(catalogue.userDir).toBe(mine);
    expect(findTheme('studio')?.source).toBe('user');
    const shown = (url: string | null) => {
      expect(url).toMatch(/^data:image\/webp;base64,/);
      return Buffer.from(url!.replace(/^data:image\/webp;base64,/, ''), 'base64');
    };
    expect(shown(await packPreview('studio', 'previews/hero.split.webp')).equals(light)).toBe(true);
    expect(shown(await packPreview('studio', 'previews/hero.split--tone-inverse.webp')).equals(dark)).toBe(true);
    // Only listed preview images are served, never fonts or paths outside the pack.
    expect(await packPreview('studio', firstFont(join(mine, 'studio')))).toBeNull();
    expect(await packPreview('studio', 'previews/../pack.json')).toBeNull();
  });
});

describe('development theme folders (#3781)', () => {
  const dev = (dir: string): PackRoot => ({ dir, source: 'dev' });
  const bundledRoot = (dir: string): PackRoot => ({ dir, source: 'bundled' });
  /** A release of `id` whose first component has Svelte code of its own, optionally under another licence. */
  async function ownCode(root: string, id = 'studio', license?: string): Promise<string> {
    const dir = await release(root, studio(id));
    edit(dir, (m) => {
      const props = Object.keys(m.components[0].properties);
      asCode(m, 0, `<script>\n  let { ${props.join(', ')} } = $props();\n</script>\n<p data-own="${id}">{${props[0] ?? "'Hello'"}}</p>\n`);
      if (license) {
        m.license = license;
        for (const c of m.components) c.license = license;
      }
    });
    return dir;
  }
  /** Foundation as it is committed, rebuilt in a development folder under a name of its own. */
  function rebuiltFoundation(root: string): string {
    shipped(root, 'foundation');
    const dir = join(root, 'foundation');
    edit(dir, (m) => {
      m.name = 'Foundation (rebuilt)';
    });
    return dir;
  }

  it('reads the folders a launch names, and none for a test launch that does not pass them on purpose', () => {
    const cwd = tmp();
    const installed = join(cwd, 'userData', 'packs');
    mkdirSync(installed, { recursive: true });
    // A junction on Windows, which needs no privilege; elsewhere the type is ignored.
    symlinkSync(installed, join(cwd, 'installed-link'), 'junction');
    const named = [' dist/packs ', join(cwd, 'dist', 'packs-dev'), '', 'dist/packs', installed, 'installed-link'];
    // Separated as this system's PATH is: a `:` would cut a Windows path at its drive letter.
    const env = { SITEORIGIN_DEV_PACKS: named.join(delimiter) };
    const opts = { automated: false, installedDir: installed, cwd };
    // In the order named, relative ones read from where the app started, each once; never the installed themes folder.
    expect(devPackDirs(env, opts)).toEqual([join(cwd, 'dist', 'packs'), join(cwd, 'dist', 'packs-dev')]);
    expect(devPackDirs({}, opts)).toEqual([]);
    expect(devPackDirs({ SITEORIGIN_DEV_PACKS: ' ' }, opts)).toEqual([]);
    // A test launch inherits the developer's shell, so it reads them only when its launcher also says to.
    expect(devPackDirs(env, { ...opts, automated: true })).toEqual([]);
    expect(devPackDirs({ ...env, SITEORIGIN_ALLOW_DEV_PACKS: 'yes' }, { ...opts, automated: true })).toEqual([]);
    expect(devPackDirs({ ...env, SITEORIGIN_ALLOW_DEV_PACKS: '1' }, { ...opts, automated: true })).toEqual([
      join(cwd, 'dist', 'packs'),
      join(cwd, 'dist', 'packs-dev')
    ]);
    // Without any, the app reads themes from where it always has.
    expect(packRoots('/app', '/data')).toEqual([
      bundledRoot(join('/app', 'resources', 'packs')),
      bundledRoot(join('/app', 'resources', 'packs-dev')),
      user(join('/data', 'packs'))
    ]);
    expect(packRoots('/app', '/data', ['/dev/a'])).toEqual([
      bundledRoot(join('/app', 'resources', 'packs')),
      bundledRoot(join('/app', 'resources', 'packs-dev')),
      dev('/dev/a'),
      user(join('/data', 'packs'))
    ]);
  });

  it('reads the releases committed to a checkout only in an automated launch, so a person’s launch gets its themes from the catalogue', () => {
    const roots = packRoots('/app', '/data', ['/dev/a']);
    const withoutCommitted = [dev('/dev/a'), user(join('/data', 'packs'))];
    // `npm run dev` and `npm start` read what a packaged app reads: the development folders named, and what is installed,
    // so an installed Foundation loads and updates in place of the committed one.
    expect(launchPackRoots(roots, { automated: false })).toEqual(withoutCommitted);
    // Asking for the committed releases by hand changes nothing: only a test can.
    expect(launchPackRoots(roots, { automated: false, skipBundled: false })).toEqual(withoutCommitted);
    expect(launchPackRoots(roots, { automated: false, skipBundled: true })).toEqual(withoutCommitted);
    // Tests, the driver and screencasts keep them, unless a test starts as a fresh install does (#5060).
    expect(launchPackRoots(roots, { automated: true })).toEqual(roots);
    expect(launchPackRoots(roots, { automated: true, skipBundled: true })).toEqual(withoutCommitted);
  });

  it('loads code of its own from a development folder only, and keeps the code an installed pack may reuse to what ships', async () => {
    const folder = tmp();
    const dir = await ownCode(folder, 'aurora');
    const loaded = await loadPacks([dev(folder)]);
    expect(loaded.refused).toEqual([]);
    expect(loaded.packs.map((p) => [p.pack.id, p.pack.source, p.pack.signed])).toEqual([['aurora', 'dev', undefined]]);
    expect(loaded.packs[0].pack.components[0].kind).toBe('code');
    expect(loaded.shipped.size).toBe(0);
    // The same release installed, unsigned: its code is not allowed.
    const mine = tmp();
    cpSync(dir, join(mine, 'aurora'), { recursive: true });
    expect((await loadPacks([user(mine)])).refused).toEqual([
      { dir: join(mine, 'aurora'), reason: expect.stringMatching(/has code of its own, which an installed pack may not bring/) }
    ]);
    // Development code that does not take what its manifest declares is refused, as an installed pack's is.
    edit(dir, (m) => {
      m.components[0].properties = { ...m.components[0].properties, extra: { type: 'string', label: 'Extra', default: '' } };
    });
    expect((await loadPacks([dev(folder)])).refused).toEqual([
      {
        dir,
        dev: true,
        reason: expect.stringMatching(/The “Extra” property arrives in extra, which the code never takes from \$props\(\)/)
      }
    ]);
  });

  it('puts a development release of a bundled theme in its place, so it is the default, while installed packs may still reuse the shipped code', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const fixtures = tmp();
    shipped(fixtures, 'foundation-alt');
    const folder = tmp();
    rebuiltFoundation(folder);
    await ownCode(folder, 'aurora');
    const mine = tmp();
    await release(mine, studio('atelier', true));
    const {
      packs,
      refused,
      shipped: code,
      shadowed
    } = await loadPacks([bundledRoot(bundled), bundledRoot(fixtures), dev(folder), user(mine)]);
    expect(refused).toEqual([]);
    // The shipped release it stands in for, which a theme installed from a file is still checked against.
    expect(shadowed.map((p) => [p.id, p.source, p.name])).toEqual([['foundation', 'bundled', 'Foundation']]);
    expect(packs.map((p) => [p.pack.id, p.pack.source])).toEqual([
      ['foundation', 'dev'],
      ['foundation-alt', 'bundled'],
      ['aurora', 'dev'],
      ['atelier', 'user']
    ]);
    expect(packs[0].pack.name).toBe('Foundation (rebuilt)');
    // The code an installed pack may reuse is still the shipped release's, and never a development release's own.
    const foundationCode = manifestOf(join(bundled, 'foundation')).components.flatMap((c) =>
      c.kind === 'code' && c.source ? [c.source] : []
    );
    expect(foundationCode.length).toBeGreaterThan(0);
    for (const c of foundationCode) expect(code.has(c)).toBe(true);
    expect([...code].some((c) => c.includes('data-own="aurora"'))).toBe(false);
    registerPacks(packs.map((p) => p.pack));
    expect(defaultTheme()).toBe(packs[0].pack);
  });

  it('keeps the shipped release when its development release is refused, and says why with the folder', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const folder = tmp();
    const broken = rebuiltFoundation(folder);
    writeFileSync(join(broken, 'pack.json'), '{');
    const { packs, refused } = await loadPacks([bundledRoot(bundled), dev(folder)]);
    expect(packs.map((p) => [p.pack.id, p.pack.source])).toEqual([['foundation', 'bundled']]);
    expect(refused).toEqual([{ dir: broken, dev: true, reason: expect.stringMatching(/^pack\.json is not valid JSON/) }]);
  });

  it('leaves an installed theme its ID, and loads no release two development folders both have', async () => {
    const mine = tmp();
    await release(mine, studio('studio'));
    const a = tmp();
    const b = tmp();
    const ours = await ownCode(a, 'studio');
    const twinA = await ownCode(a, 'aurora');
    const twinB = await ownCode(b, 'aurora');
    const { packs, refused } = await loadPacks([dev(a), dev(b), user(mine)]);
    expect(packs.map((p) => [p.pack.id, p.pack.source])).toEqual([['studio', 'user']]);
    expect(refused).toEqual([
      {
        dir: twinA,
        packId: 'aurora',
        dev: true,
        reason: expect.stringMatching(/More than one development folder has a release with the ID "aurora"/)
      },
      {
        dir: ours,
        packId: 'studio',
        dev: true,
        reason: expect.stringMatching(/An installed theme has the ID "studio".*Remove the installed theme/)
      },
      { dir: twinB, packId: 'aurora', dev: true, reason: expect.stringMatching(/More than one development folder/) }
    ]);
  });

  it('counts a development release of the built-in theme as the built-in theme, and gives the catalogue its folders', async () => {
    const folder = tmp();
    rebuiltFoundation(folder);
    const missing = tmp();
    await release(missing, studio('broken'));
    writeFileSync(join(missing, 'broken', 'pack.json'), 'not json');
    const catalogue = await loadInstalledPacks([bundledRoot(tmp()), dev(folder), dev(missing), user(tmp())]);
    expect(catalogue.packs.map((p) => [p.id, p.source])).toEqual([['foundation', 'dev']]);
    expect(catalogue.devDirs).toEqual([folder, missing]);
    expect(catalogue.refused).toEqual([{ dir: join(missing, 'broken'), dev: true, reason: expect.stringMatching(/not valid JSON/) }]);
    expect(findTheme('foundation')?.source).toBe('dev');
  });

  it('reads a folder named twice through a link once, and leaves out one linked to the installed themes folder since launch', () => {
    const cwd = tmp();
    const real = join(cwd, 'dist', 'packs');
    mkdirSync(real, { recursive: true });
    symlinkSync(real, join(cwd, 'alias'));
    const installed = join(cwd, 'userData', 'packs');
    mkdirSync(installed, { recursive: true });
    expect(
      devPackDirs({ SITEORIGIN_DEV_PACKS: 'dist/packs:alias' }, { automated: false, installedDir: installed, cwd, delimiter: ':' })
    ).toEqual([real]);
    const link = join(cwd, 'moving');
    symlinkSync(real, link);
    expect(withoutInstalled([link], installed)).toEqual([link]);
    rmSync(link);
    symlinkSync(installed, link);
    expect(withoutInstalled([link], installed)).toEqual([]);
  });

  it('refuses a development release, or one of its components, under a licence the app does not know', async () => {
    const folder = tmp();
    const dir = await ownCode(folder, 'aurora', 'LicenseRef-Unknown-1.0');
    expect((await loadPacks([dev(folder)])).refused).toEqual([
      { dir, dev: true, reason: expect.stringMatching(/LicenseRef-Unknown-1\.0/) }
    ]);
    edit(dir, (m) => void (m.license = 'MIT'));
    expect((await loadPacks([dev(folder)])).refused).toEqual([
      { dir, dev: true, reason: expect.stringMatching(/LicenseRef-Unknown-1\.0/) }
    ]);
  });

  it('reads the app’s own releases first, whatever order the folders come in, so an installed pack may still reuse their code', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const folder = tmp();
    rebuiltFoundation(folder);
    const mine = tmp();
    await release(mine, studio('atelier', true));
    const { packs, refused } = await loadPacks([user(mine), dev(folder), bundledRoot(bundled)]);
    expect(refused).toEqual([]);
    expect(packs.map((p) => [p.pack.id, p.pack.source])).toEqual([
      ['foundation', 'dev'],
      ['atelier', 'user']
    ]);
  });

  it('loads neither twin when one of them fails its checks part way through a rebuild', async () => {
    const a = tmp();
    const b = tmp();
    const whole = await ownCode(a, 'aurora');
    const half = await ownCode(b, 'aurora');
    edit(half, (m) => void (m.files[Object.keys(m.files)[0]].size += 1));
    const { packs, refused } = await loadPacks([dev(a), dev(b)]);
    expect(packs).toEqual([]);
    expect(refused).toEqual([
      {
        dir: whole,
        packId: 'aurora',
        dev: true,
        reason: expect.stringMatching(/More than one development folder has a release with the ID "aurora"/)
      },
      { dir: half, dev: true, reason: expect.any(String) }
    ]);
  });

  it('keeps the themes the app ships in their order ahead of development themes of their own, also when the shipped one is missing', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const folder = tmp();
    await ownCode(folder, 'a-studio');
    shipped(folder, 'foundation-alt');
    expect((await loadPacks([bundledRoot(bundled), dev(folder)])).packs.map((p) => [p.pack.id, p.pack.source])).toEqual([
      ['foundation', 'bundled'],
      ['foundation-alt', 'dev'],
      ['a-studio', 'dev']
    ]);
    const solo = tmp();
    await ownCode(solo, 'a-studio');
    rebuiltFoundation(solo);
    const { packs } = await loadPacks([bundledRoot(tmp()), dev(solo)]);
    expect(packs.map((p) => p.pack.id)).toEqual(['foundation', 'a-studio']);
    registerPacks(packs.map((p) => p.pack));
    expect(defaultTheme().id).toBe('foundation');
  });

  it('keeps the development releases last read when a theme is installed or removed, and reads them again on their own reload', async () => {
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const folder = tmp();
    const dir = rebuiltFoundation(folder);
    const mine = tmp();
    const roots = [bundledRoot(bundled), dev(folder), user(mine)];
    await loadInstalledPacks(roots);
    expect(findTheme('foundation')?.name).toBe('Foundation (rebuilt)');
    // Part way through a rebuild, a theme is installed: the open project keeps the development release it uses.
    writeFileSync(join(dir, 'pack.json'), '{');
    await release(mine, studio('atelier'));
    const installed = await loadInstalledPacks(roots, { rescanDev: false });
    expect(installed.packs.map((p) => [p.id, p.source])).toEqual([
      ['foundation', 'dev'],
      ['atelier', 'user']
    ]);
    expect(installed.refused).toEqual([]);
    // A folder not read before is read, while the ones read before stay as they were; one left out since is dropped.
    const more = tmp();
    await ownCode(more, 'aurora');
    const widened = await loadInstalledPacks([bundledRoot(bundled), dev(folder), dev(more), user(mine)], { rescanDev: false });
    expect(widened.packs.map((p) => [p.id, p.source])).toEqual([
      ['foundation', 'dev'],
      ['aurora', 'dev'],
      ['atelier', 'user']
    ]);
    const narrowed = await loadInstalledPacks([bundledRoot(bundled), dev(more), user(mine)], { rescanDev: false });
    expect(narrowed.packs.map((p) => [p.id, p.source])).toEqual([
      ['foundation', 'bundled'],
      ['aurora', 'dev'],
      ['atelier', 'user']
    ]);
    // Their own reload reads the folders again.
    const reloaded = await loadInstalledPacks(roots);
    expect(reloaded.packs.map((p) => [p.id, p.source])).toEqual([
      ['foundation', 'bundled'],
      ['atelier', 'user']
    ]);
    expect(reloaded.refused).toEqual([{ dir, dev: true, reason: expect.stringMatching(/not valid JSON/) }]);
  });
});

describe('site kit covers (#5058)', () => {
  const bundled = (root: string): PackRoot => ({ dir: root, source: 'bundled' });
  const business = (m: PackManifest) => m.siteKits!.find((k) => k.id === 'business')!;

  it('loads every kit page on each screen a cover shows, at that screen’s size and within its weight, and the editor can show them', async () => {
    const { root, dir } = foundationCopy();
    const { pack, files } = await loadPackDir(dir, bundled(root));
    expect(pack.siteKits!.length).toBeGreaterThan(1);
    for (const kit of pack.siteKits!) {
      // Each page, in the kit's order, at desktop width and then on a phone, in its own style and any other it is drawn in.
      const styles = [...new Set(kit.covers!.map((c) => c.variation))];
      expect(styles[0]).toBeUndefined();
      for (const style of styles)
        expect(kit.covers!.filter((c) => c.variation === style).map((c) => `${c.page} ${c.viewport}`)).toEqual(
          kit.pages.flatMap((p) => [`${p.key} desktop`, `${p.key} phone`])
        );
      for (const c of kit.covers!) {
        const screen = COVER_VIEWPORTS[c.viewport];
        expect(c.file).toBe(coverFile(kit.id, c.page, c.viewport, c.variation));
        // Its screen's size at a whole density up to the one covers are drawn at (#5210).
        const scale = c.width / screen.width;
        expect(Number.isInteger(scale) && scale >= 1 && scale <= COVER_SCALE, `${c.file} is ${c.width}×${c.height}`).toBe(true);
        expect([c.width, c.height]).toEqual([screen.width * scale, screen.height * scale]);
        const style = c.variation ? ` in its ${pack.styleVariations!.find((v) => v.id === c.variation)!.name} style` : '';
        expect(c.alt).toBe(
          `Foundation: the ${kit.pages.find((p) => p.key === c.page)!.title} page of its ${kit.name} site kit${style}, ${c.viewport === 'phone' ? 'on a phone' : 'at desktop width'}.`
        );
        expect(files.get(c.file)!.size).toBeLessThanOrEqual(screen.maxBytes);
        const picture = await sharp(join(dir, c.file)).metadata();
        expect([picture.format, picture.width, picture.height]).toEqual(['webp', c.width, c.height]);
      }
    }
    // The editor reads a cover as it reads a thumbnail, and nothing else of the release.
    registerPackFiles(pack.id, files);
    expect(await packPreview(pack.id, business(manifestOf(dir)).covers![1].file)).toMatch(/^data:image\/webp;base64,./);
    expect(await packPreview(pack.id, firstFont(dir))).toBeNull();
  });

  it('refuses covers that are not each kit page once on every screen, at its size, in the covers folder and within its weight', async () => {
    const cases: Array<[string, (m: PackManifest) => void, string | RegExp]> = [
      [
        'a cover of a page the kit does not have',
        (m) => (business(m).covers![0].page = 'nowhere'),
        'Site kit Business has a cover of the page "nowhere", which the kit does not have.'
      ],
      [
        'a cover drawn at another size',
        (m) => (business(m).covers![1].height = 800),
        'Site kit Business\'s phone cover of the page "home" is 390×800; a phone cover is 390×844 or 780×1688.'
      ],
      [
        'a cover drawn at another width only',
        (m) => (business(m).covers![0].width = 1440),
        'Site kit Business\'s desktop cover of the page "home" is 1440×800; a desktop cover is 1280×800 or 2560×1600.'
      ],
      [
        'a cover drawn denser than covers are drawn',
        (m) => Object.assign(business(m).covers![0], coverPixels('desktop', COVER_SCALE + 1)),
        'Site kit Business\'s desktop cover of the page "home" is 3840×2400; a desktop cover is 1280×800 or 2560×1600.'
      ],
      [
        'a cover drawn at a density between two whole ones',
        (m) => Object.assign(business(m).covers![1], { width: 585, height: 1266 }),
        'Site kit Business\'s phone cover of the page "home" is 585×1266; a phone cover is 390×844 or 780×1688.'
      ],
      [
        'a desktop cover drawn at a density between two whole ones',
        (m) => Object.assign(business(m).covers![0], { width: 1920, height: 1200 }),
        'Site kit Business\'s desktop cover of the page "home" is 1920×1200; a desktop cover is 1280×800 or 2560×1600.'
      ],
      [
        'two covers drawn to one file',
        (m) => (business(m).covers![1].file = business(m).covers![0].file),
        'covers/desktop.business.home.webp is named for more than one use.'
      ],
      [
        'two of one page on one screen',
        (m) => business(m).covers!.push({ ...business(m).covers![0] }),
        'Site kit Business has two desktop covers of the page "home".'
      ],
      [
        'a page with no cover on a phone',
        (m) => business(m).covers!.splice(1, 1),
        'Site kit Business has covers, but none of the page "home" on a phone screen.'
      ],
      [
        'a cover outside the covers folder',
        (m) => (business(m).covers![0].file = 'previews/hero.split.webp'),
        'Site kit Business\'s cover of the page "home" names previews/hero.split.webp, which is not a .webp image in the covers folder.'
      ],
      [
        'a cover that is not a picture',
        (m) => (business(m).covers![0].file = 'covers/desktop.business.home.woff2'),
        'Site kit Business\'s cover of the page "home" names covers/desktop.business.home.woff2, which is not a .webp image in the covers folder.'
      ],
      [
        'a cover heavier than its screen allows',
        (m) => (m.files[business(m).covers![1].file].size = COVER_VIEWPORTS.phone.maxBytes + 1),
        `covers/phone.business.home.webp is larger than ${COVER_VIEWPORTS.phone.maxBytes / 1024} KB.`
      ],
      [
        'a desktop cover heavier than a desktop cover may be',
        (m) => (m.files[business(m).covers![0].file].size = COVER_VIEWPORTS.desktop.maxBytes + 1),
        `covers/desktop.business.home.webp is larger than ${COVER_VIEWPORTS.desktop.maxBytes / 1024} KB.`
      ]
    ];
    for (const [name, change, reason] of cases) {
      const { root, dir } = foundationCopy();
      edit(dir, change);
      await expect(loadPackDir(dir, bundled(root)), name).rejects.toThrow(reason);
    }
    // A phone cover whose file is the desktop picture, listed with its own size and hash, is not the picture the manifest names.
    const { root, dir } = foundationCopy();
    replaceListed(dir, 'covers/phone.business.home.webp', readFileSync(join(dir, 'covers/desktop.business.home.webp')));
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(
      'covers/phone.business.home.webp is 1280×800, but the pack lists 390×844.'
    );
    // Wrong in one dimension only, and light enough for a phone cover.
    const short = await sharp({ create: { width: 390, height: 800, channels: 3, background: '#808080' } })
      .webp()
      .toBuffer();
    expect(short.length).toBeLessThan(COVER_VIEWPORTS.phone.maxBytes);
    const other = foundationCopy();
    replaceListed(other.dir, 'covers/phone.business.home.webp', short);
    await expect(loadPackDir(other.dir, bundled(other.root))).rejects.toThrow(
      'covers/phone.business.home.webp is 390×800, but the pack lists 390×844.'
    );
    // And wrong in its width only.
    const narrow = await sharp({ create: { width: 360, height: 844, channels: 3, background: '#808080' } })
      .webp()
      .toBuffer();
    const third = foundationCopy();
    replaceListed(third.dir, 'covers/phone.business.home.webp', narrow);
    await expect(loadPackDir(third.dir, bundled(third.root))).rejects.toThrow(
      'covers/phone.business.home.webp is 360×844, but the pack lists 390×844.'
    );
  });

  it('loads covers drawn at the density the pack build draws them at, and holds each picture to the size its record gives (#5210)', async () => {
    const { root, dir } = foundationCopy();
    const covers = business(manifestOf(dir)).covers!;
    // Each of Business's own covers drawn again at COVER_SCALE, listed with its new size and hash.
    const dense = new Map<string, Buffer>();
    for (const c of covers.filter((x) => x.variation === undefined)) {
      const { width, height } = coverPixels(c.viewport);
      dense.set(c.file, await sharp(join(dir, c.file)).resize(width, height).webp({ quality: 80 }).toBuffer());
    }
    for (const [file, bytes] of dense) replaceListed(dir, file, bytes);
    edit(dir, (m) => {
      for (const c of business(m).covers!) if (dense.has(c.file)) Object.assign(c, coverPixels(c.viewport));
    });
    const { pack } = await loadPackDir(dir, bundled(root));
    const loaded = pack
      .siteKits!.find((k) => k.id === 'business')!
      .covers!.find((c) => c.variation === undefined && c.viewport === 'phone')!;
    expect([loaded.width, loaded.height]).toEqual([780, 1688]);
    expect([loaded.width, loaded.height]).toEqual([COVER_VIEWPORTS.phone.width * COVER_SCALE, COVER_VIEWPORTS.phone.height * COVER_SCALE]);

    // A record of a dense cover whose file still holds the picture drawn at 1× is not the picture it names.
    const stale = foundationCopy();
    edit(stale.dir, (m) => Object.assign(business(m).covers![1], coverPixels('phone')));
    await expect(loadPackDir(stale.dir, bundled(stale.root))).rejects.toThrow(
      'covers/phone.business.home.webp is 390×844, but the pack lists 780×1688.'
    );
  });

  /** Business's covers drawn again in `variation`: each of its own covers' pictures, listed under its file in that style. */
  const styled = (dir: string, variation: string) =>
    edit(dir, (m) => {
      const kit = business(m);
      for (const c of kit.covers!.filter((x) => !x.variation)) {
        const file = coverFile(kit.id, c.page, c.viewport, variation);
        cpSync(join(dir, c.file), join(dir, file));
        m.files[file] = m.files[c.file];
        kit.covers!.push({ ...c, variation, file });
      }
    });

  it('loads a kit’s covers in another of the theme’s style variations beside its own, and the editor can show them (#5133)', async () => {
    const { root, dir } = foundationCopy();
    styled(dir, 'night');
    const { pack, files } = await loadPackDir(dir, bundled(root));
    const kit = pack.siteKits!.find((k) => k.id === 'business')!;
    const night = kit.covers!.filter((c) => c.variation === 'night');
    expect(night.map((c) => `${c.page} ${c.viewport}`)).toEqual(kit.pages.flatMap((p) => [`${p.key} desktop`, `${p.key} phone`]));
    expect(night[0].file).toBe('covers/desktop-style.business.home.night.webp');
    registerPackFiles(pack.id, files);
    expect(await packPreview(pack.id, night[0].file)).toMatch(/^data:image\/webp;base64,./);
  });

  it('refuses covers in another style that the theme lacks, that are the kit’s own, or that miss a page or a screen (#5133)', async () => {
    const cases: Array<[string, (dir: string) => void, string]> = [
      [
        'covers in a style the theme does not have',
        (dir) => styled(dir, 'dawn'),
        'Site kit Business\'s cover of the page "home" is drawn in the style variation "dawn", which the pack does not have.'
      ],
      [
        'covers that name the kit’s own style',
        (dir) => {
          styled(dir, 'night');
          edit(dir, (m) => (business(m).variation = 'night'));
        },
        'Site kit Business\'s cover of the page "home" names the kit\'s own style variation "night": its own covers name none.'
      ],
      [
        'a page with no cover on a phone in that style',
        (dir) => {
          styled(dir, 'night');
          edit(dir, (m) => {
            const kit = business(m);
            const at = kit.covers!.findIndex((c) => c.variation === 'night' && c.viewport === 'phone');
            delete m.files[kit.covers![at].file];
            kit.covers!.splice(at, 1);
          });
        },
        'Site kit Business has covers in the style variation "night", but none of the page "home" on a phone screen in it.'
      ],
      [
        'a whole set in another style and none in the kit’s own',
        (dir) => {
          styled(dir, 'night');
          edit(dir, (m) => {
            const kit = business(m);
            for (const c of kit.covers!.filter((x) => !x.variation)) delete m.files[c.file];
            kit.covers = kit.covers!.filter((c) => c.variation);
          });
        },
        'Site kit Business has covers, but none of the page "home" on a desktop screen.'
      ],
      [
        'two of one page on one screen in that style',
        (dir) => {
          styled(dir, 'night');
          edit(dir, (m) => {
            const kit = business(m);
            const first = kit.covers!.find((c) => c.variation === 'night')!;
            kit.covers!.push({ ...first, file: 'covers/desktop-style.business.home.night2.webp' });
          });
        },
        'Site kit Business has two desktop covers of the page "home" in the style variation "night".'
      ]
    ];
    for (const [name, change, reason] of cases) {
      const { root, dir } = foundationCopy();
      change(dir);
      await expect(loadPackDir(dir, bundled(root)), name).rejects.toThrow(reason);
    }
  });

  it('reads the size a WebP picture says it is, lossy, lossless or extended', async () => {
    const make = (o: { alpha?: boolean; lossless?: boolean }) =>
      sharp({
        create: { width: 37, height: 21, channels: o.alpha ? 4 : 3, background: { r: 200, g: 40, b: 40, alpha: o.alpha ? 0.5 : 1 } }
      })
        .webp({ lossless: !!o.lossless })
        .toBuffer();
    for (const o of [{}, { lossless: true }, { alpha: true }, { alpha: true, lossless: true }])
      expect(webpPixels(await make(o)), JSON.stringify(o)).toEqual({ width: 37, height: 21 });
    expect(webpPixels(Buffer.from('RIFF0000WEBPVP8 nothing here at all'))).toBeNull();
    // The smallest lossless picture: 28 bytes, a 390×844 one with a single colour.
    const tiny = Buffer.from('5249464614000000574542505650384c080000002f85c1d210888808', 'hex');
    expect(webpPixels(tiny)).toEqual({ width: 390, height: 844 });
    // Cut short of its sizes, or of a version other than 0, it says no size.
    expect(webpPixels(tiny.subarray(0, 24))).toBeNull();
    const versioned = Buffer.from(tiny);
    versioned[24] |= 0x20;
    expect(webpPixels(versioned)).toBeNull();
    // A chunk that says it ends before its sizes do, whatever bytes follow it.
    const cut = Buffer.from(tiny);
    cut.writeUInt32LE(4, 16);
    expect(webpPixels(cut)).toBeNull();
    // A first chunk that says it runs past the file's end, lossy or lossless, says no size: its picture is cut short.
    const lossy = await make({});
    expect(lossy.subarray(12, 16).toString('latin1')).toBe('VP8 ');
    for (const whole of [lossy, tiny]) {
      const long = Buffer.from(whole);
      long.writeUInt32LE(long.readUInt32LE(16) + 2, 16);
      expect(webpPixels(long)).toBeNull();
    }
    // A lossy frame that is not a key frame has no size of its own to give.
    const inter = Buffer.from(lossy);
    inter[20] |= 1;
    expect(webpPixels(inter)).toBeNull();
  });

  it('accepts a kit with no covers, as a build without a browser leaves it', async () => {
    const { root, dir } = foundationCopy();
    edit(dir, (m) => {
      const kit = business(m);
      for (const c of kit.covers!) delete m.files[c.file];
      delete kit.covers;
    });
    const { pack } = await loadPackDir(dir, bundled(root));
    expect(pack.siteKits!.find((k) => k.id === 'business')!.covers).toBeUndefined();
  });
});

describe('reading a loaded pack file', () => {
  it('returns the validated bytes, and refuses a file replaced after loading', async () => {
    const root = tmp();
    const dir = await release(root);
    const { pack, files } = await loadPackDir(dir, user(root));
    registerPackFiles(pack.id, files);
    const font = firstFont(dir);
    expect(sha(await readPackFile('studio', font))).toBe(files.get(font)!.sha256);
    const b = readFileSync(join(dir, font));
    b[b.length - 1] ^= 0xff;
    writeFileSync(join(dir, font), b);
    await expect(readPackFile('studio', font)).rejects.toThrow(/changed after it was loaded/);
    // A file grown far past its listed size is refused without being read whole.
    writeFileSync(join(dir, font), Buffer.alloc(files.get(font)!.size * 4));
    await expect(readPackFile('studio', font)).rejects.toThrow(/changed after it was loaded/);
    await expect(readPackFile('studio', 'fonts/other.woff2')).rejects.toThrow(/has no file/);
  });
});

describe('signed releases (packs/signing.ts) and installing from a file (packs/install-file.ts)', () => {
  const keys = newPackKeyPair();
  const sign = (dir: string, keyId = 'test-key', privateKey = keys.privateKey) =>
    writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(readFileSync(join(dir, 'pack.json')), privateKey, keyId));
  const trusted = () => trustPackKeyForTests('test-key', keys.publicKey);
  /** A release whose first component has code of its own, which only a signed release may bring. */
  async function withCode(root: string): Promise<string> {
    const dir = await release(root);
    edit(dir, (m) => {
      // Code that takes every property its manifest declares, as reused code must.
      const props = Object.keys(m.components[0].properties);
      asCode(m, 0, `<script>\n  let { ${props.join(', ')} } = $props();\n</script>\n<p>{${props[0] ?? "'Hello'"}}</p>\n`);
    });
    return dir;
  }

  it('loads a release a trusted key signed with code of its own, marked signed', async () => {
    const root = tmp();
    const dir = await withCode(root);
    sign(dir);
    const untrust = trusted();
    try {
      const { pack } = await loadPackDir(dir, user(root));
      expect(pack.signed).toBe(true);
      expect(pack.components[0].kind).toBe('code');
    } finally {
      untrust();
    }
  });

  it('refuses the former commercial licence, signed or not', async () => {
    const root = tmp();
    const dir = await withCode(root);
    edit(dir, (m) => {
      m.license = 'LicenseRef-SiteOrigin-Commercial-1.0';
      for (const c of m.components) c.license = 'LicenseRef-SiteOrigin-Commercial-1.0';
    });
    sign(dir);
    const untrust = trusted();
    try {
      await expect(loadPackDir(dir, user(root))).rejects.toThrow(/does not allow/);
      await expect(loadPackDir(dir, { dir: root, source: 'dev' })).rejects.toThrow(/does not allow/);
    } finally {
      untrust();
    }
  });

  it('refuses the same release unsigned, signed by a key it does not trust, or changed after signing', async () => {
    const root = tmp();
    const dir = await withCode(root);
    await expect(loadPackDir(dir, user(root))).rejects.toThrow(/code of its own/);
    sign(dir);
    await expect(loadPackDir(dir, user(root))).rejects.toThrow(/does not trust/);
    const untrust = trusted();
    try {
      edit(dir, (m) => void (m.description = 'Changed after signing.'));
      await expect(loadPackDir(dir, user(root))).rejects.toThrow(/does not match the pack/);
    } finally {
      untrust();
    }
  });

  it('serves a page as plain HTML by the checks a signed installed release records, never by an unsigned one’s (#4980)', async () => {
    const LANDING = 'pg_landing';
    const page = { kind: 'page' as const, id: LANDING };
    // A landing page of Foundation's sections, without the header, asking to be served as plain HTML, on a site made
    // with the theme below.
    const made = applyOperations(createStarterState('business', 'Plain Studio', false), [
      { type: 'page.create', pageId: LANDING, title: 'Landing', route: '/landing/' },
      { type: 'node.insert', owner: page, componentId: 'hero.centered', index: 0 } as EditOperation,
      { type: 'page.update', pageId: LANDING, showHeader: false, preferStaticHtml: true }
    ]).state;
    const s = { ...made, site: { ...made.site, themeId: 'signal' } };
    const module = staticPageModule(s.pages[LANDING]);
    // Another theme shipping Foundation's code as it is, and recording Foundation's checks of it as its own.
    const foundation = findTheme('foundation')!;
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const mine = tmp();
    const dir = await release(mine, studio('signal', true));
    edit(dir, (m) => void (m.staticHtml = structuredClone(foundation.staticHtml)));
    const load = async () => {
      const { packs, refused } = await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine)]);
      expect(refused).toEqual([]);
      return packs.find((p) => p.pack.id === 'signal')!.pack;
    };
    // Unsigned, it loads (its code is the app's own) with its record, which nothing takes: only it is loaded, so
    // nothing else records Foundation's code, and the page keeps its scripts.
    const unsigned = await load();
    expect(unsigned.signed).toBeUndefined();
    expect(unsigned.staticHtml).toEqual(foundation.staticHtml);
    registerPacks([unsigned]);
    expect(staticHtmlVerdict(s, LANDING)).toMatchObject({ static: false, blocker: 'code' });
    expect(generateProject(s).get(module)).not.toBe(STATIC_PAGE_JS);
    // Signed by a key the app trusts, the same record serves the page as plain HTML.
    sign(dir);
    const untrust = trusted();
    try {
      const signed = await load();
      expect(signed.signed).toBe(true);
      registerPacks([signed]);
      expect(staticHtmlVerdict(s, LANDING)).toEqual({ static: true });
      expect(generateProject(s).get(module)).toBe(STATIC_PAGE_JS);
    } finally {
      untrust();
    }
  });

  it('refuses a release whose plain-HTML record names code it does not ship, signed or not (#4980)', async () => {
    const foundation = findTheme('foundation')!;
    const bundled = tmp();
    shipped(bundled, 'foundation');
    const reason = async (change: (m: PackManifest) => void, signed = true) => {
      const mine = tmp();
      const dir = await release(mine, studio('signal', true));
      edit(dir, (m) => {
        m.staticHtml = structuredClone(foundation.staticHtml);
        change(m);
      });
      if (signed) sign(dir);
      const untrust = trusted();
      try {
        return (await loadPacks([{ dir: bundled, source: 'bundled' }, user(mine)])).refused.map((r) => r.reason);
      } finally {
        untrust();
      }
    };
    expect(await reason(() => undefined)).toEqual([]);
    expect(await reason((m) => void (m.staticHtml!['hero.split'] = m.staticHtml!['hero.centered']))).toEqual([
      'The pack records a plain-HTML check of hero.split for code other than the code it ships.'
    ]);
    expect(await reason((m) => void (m.staticHtml!['hero.missing'] = m.staticHtml!['hero.centered']))).toEqual([
      'The pack records a plain-HTML check of hero.missing, which is not one of its code components.'
    ]);
    expect(await reason((m) => void (m.staticHtml!['hero.split'] = m.staticHtml!['hero.centered']), false)).toEqual([
      'The pack records a plain-HTML check of hero.split for code other than the code it ships.'
    ]);
    expect(await reason((m) => void (m.staticHtml!['hero.split'] = { ...m.staticHtml!['hero.split'], unmarked: 'abc' }))).toEqual([
      expect.stringMatching(/staticHtml/)
    ]);
    // Whether a release is signed is the loader's to say, never its manifest's.
    expect(await reason((m) => void Object.assign(m, { signed: true }), false)).toEqual([expect.stringMatching(/signed/)]);
    expect(await reason((m) => void (m.staticHtml!['hero.split'] = { ...m.staticHtml!['hero.split'], check: 'maybe' as never }))).toEqual([
      expect.stringMatching(/staticHtml/)
    ]);
  });

  it('installs a .sopack into the themes folder, replacing an older release in one step, and refuses one that does not load', async () => {
    const src = tmp();
    const dir = await release(src);
    const zip = async (from: string, out: string) => {
      const entries = (await import('node:fs'))
        .readdirSync(from, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const abs = join(e.parentPath, e.name);
          return {
            name: `studio/${abs
              .slice(from.length + 1)
              .split('\\')
              .join('/')}`,
            data: readFileSync(abs)
          };
        });
      writeFileSync(out, await zipEntries(entries));
    };
    // A file the manifest does not list rides along in the archive, and is left out of the installed theme.
    writeFileSync(join(dir, 'notes.txt'), 'Not listed.');
    const file = join(src, 'studio.sopack');
    await zip(dir, file);
    const themes = tmp();
    const r = await installPackFile(file, themes, new Set());
    expect(r).toMatchObject({ ok: true, id: 'studio', signed: false, replaced: null });
    expect(readFileSync(join(themes, 'studio', 'pack.json'), 'utf8')).toBe(readFileSync(join(dir, 'pack.json'), 'utf8'));
    expect(existsSync(join(themes, 'studio', 'notes.txt'))).toBe(false);
    const listed = Object.keys((JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as { files: object }).files);
    expect(listed.length).toBeGreaterThan(0);
    for (const rel of listed) expect(readFileSync(join(themes, 'studio', rel))).toEqual(readFileSync(join(dir, rel)));
    // An older release than the one installed is refused.
    expect(await installPackFile(file, themes, new Set(), { inUse: (id) => (id === 'studio' ? 'In use.' : null) })).toMatchObject({
      ok: false,
      message: 'In use.'
    });
    expect(await installPackFile(file, themes, new Set(), { installedVersion: () => '9.0.0' })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/newer/)
    });
    // Asked to keep what did not load (a live session's guest, #4995): the release loaded from its folder is replaced,
    // and anything else in its place is left as it is.
    const before = readFileSync(join(themes, 'studio', 'pack.json'), 'utf8');
    writeFileSync(join(themes, 'studio', 'pack.json'), '{ "id": "studio", ');
    expect(await installPackFile(file, themes, new Set(), { keepUnloaded: true })).toMatchObject({ ok: false, reason: 'clash' });
    expect(readFileSync(join(themes, 'studio', 'pack.json'), 'utf8')).toBe('{ "id": "studio", ');
    writeFileSync(join(themes, 'studio', 'pack.json'), before);
    const version = (JSON.parse(before) as { version: string }).version;
    expect(await installPackFile(file, themes, new Set(), { keepUnloaded: true, installedVersion: () => version })).toMatchObject({
      ok: true,
      replaced: version
    });
    // A damaged release leaves the installed one as it was.
    edit(dir, (m) => void (m.files[Object.keys(m.files)[0]].size += 1));
    const bad = join(src, 'bad.sopack');
    await zip(dir, bad);
    expect(await installPackFile(bad, themes, new Set())).toMatchObject({ ok: false, message: expect.stringMatching(/not installed/) });
    expect(existsSync(join(themes, 'studio', 'pack.json'))).toBe(true);
    expect((await import('node:fs')).readdirSync(themes)).toEqual(['studio']);
    expect(await removeInstalledPack('studio', themes)).toEqual({ ok: true });
    expect(existsSync(join(themes, 'studio'))).toBe(false);
    expect(await removeInstalledPack('foundation', themes)).toMatchObject({ ok: false });
  });
});

describe('first-party releases (#4981)', () => {
  const keys = newPackKeyPair();
  const sign = (dir: string, keyId = 'test-key', privateKey = keys.privateKey) =>
    writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(readFileSync(join(dir, 'pack.json')), privateKey, keyId));
  const bundledRoot = (dir: string): PackRoot => ({ dir, source: 'bundled' });
  const dev = (dir: string): PackRoot => ({ dir, source: 'dev' });
  let untrust: (() => void) | undefined;
  beforeEach(() => {
    untrust = trustPackKeyForTests('test-key', keys.publicKey);
  });
  afterEach(() => {
    untrust?.();
    untrust = undefined;
  });
  /** Foundation as it is committed, signed in `root` as the catalogue publishes it. Returns its folder. */
  function signedFoundation(root: string): string {
    shipped(root, 'foundation');
    sign(join(root, 'foundation'));
    return join(root, 'foundation');
  }
  /** The code a release's components bring. */
  const codeOf = (dir: string) =>
    manifestOf(dir)
      .components.flatMap((c) => (c.kind === 'code' && c.source ? [c.source] : []))
      .sort();
  /** A release folder as a .sopack file: its one folder, named `id`, holding every file in it. */
  async function sopack(from: string, id: string, out: string): Promise<string> {
    const entries = readdirSync(from, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const abs = join(e.parentPath, e.name);
        return { name: `${id}/${relative(from, abs).split(sep).join('/')}`, data: readFileSync(abs) };
      });
    writeFileSync(out, await zipEntries(entries));
    return out;
  }

  it('treats a release installed with a valid SiteOrigin signature as first-party, as it does a committed one, and a development release as it did', async () => {
    const mine = tmp();
    const foundation = signedFoundation(mine);
    await release(mine, studio('atelier'));
    const { packs, refused, shipped: code } = await loadPacks([user(mine)]);
    expect(refused).toEqual([]);
    expect(packs.map((p) => [p.pack.id, p.pack.source, !!p.pack.signed, !!p.pack.firstParty])).toEqual([
      ['atelier', 'user', false, false],
      ['foundation', 'user', true, true]
    ]);
    // Its code is what an unsigned release may reuse.
    expect([...code].sort()).toEqual(codeOf(foundation));
    // The release committed to this repository, as a checkout loads it.
    const committed = tmp();
    shipped(committed, 'foundation');
    expect((await loadPackDir(join(committed, 'foundation'), bundledRoot(committed))).pack.firstParty).toBe(true);
    // A development release keeps the trust it has: SiteOrigin's for the launch, never first-party.
    const folder = tmp();
    shipped(folder, 'foundation');
    const built = await loadPacks([dev(folder)]);
    expect(built.packs.map((p) => [p.pack.id, p.pack.source, !!p.pack.firstParty])).toEqual([['foundation', 'dev', false]]);
    expect(built.shipped.size).toBe(0);
  });

  it('builds what counts as reviewed from first-party releases before any unsigned release is checked, whatever order the folders are read in', async () => {
    const theirs = tmp();
    const reuses = await release(theirs, studio('atelier', true));
    const ours = tmp();
    signedFoundation(ours);
    for (const roots of [
      [user(theirs), user(ours)],
      [user(ours), user(theirs)]
    ]) {
      const { packs, refused } = await loadPacks(roots);
      expect(refused).toEqual([]);
      expect(packs.map((p) => [p.pack.id, !!p.pack.firstParty]).sort()).toEqual([
        ['atelier', false],
        ['foundation', true]
      ]);
    }
    // In one folder, the unsigned release sorts first.
    const both = tmp();
    cpSync(reuses, join(both, 'atelier'), { recursive: true });
    signedFoundation(both);
    expect((await loadPacks([user(both)])).refused).toEqual([]);
    // Without the signed release, the same code is the unsigned release's own.
    expect((await loadPacks([user(theirs)])).refused).toEqual([{ dir: reuses, reason: expect.stringMatching(/has code of its own/) }]);
  });

  it('gives an unsigned release that copies first-party code the allowance to reuse it, and nothing else', async () => {
    const ours = tmp();
    const foundation = signedFoundation(ours);
    const theirs = tmp();
    const reuses = await release(theirs, studio('atelier', true));
    const { packs, shipped: code } = await loadPacks([user(ours), user(theirs)]);
    const atelier = packs.find((p) => p.pack.id === 'atelier')!.pack;
    expect([!!atelier.signed, !!atelier.firstParty]).toEqual([false, false]);
    expect(atelier.components.some((c) => c.kind === 'code')).toBe(true);
    expect([...code].sort()).toEqual(codeOf(foundation));
    // No first-party grant: not the commercial licence a signed release may carry.
    edit(reuses, (m) => {
      m.license = FORMER_COMMERCIAL_LICENSE;
      for (const c of m.components) c.license = FORMER_COMMERCIAL_LICENSE;
    });
    expect((await loadPacks([user(ours), user(theirs)])).refused).toEqual([
      { dir: reuses, reason: expect.stringMatching(/license "LicenseRef-SiteOrigin-Commercial-1\.0" does not allow/) }
    ]);
    // Not even on one of its components alone.
    edit(reuses, (m) => {
      for (const c of m.components) c.license = 'MIT';
      m.license = 'MIT';
      m.components.find((c) => c.kind === 'code')!.license = FORMER_COMMERCIAL_LICENSE;
    });
    expect((await loadPacks([user(ours), user(theirs)])).refused).toEqual([
      { dir: reuses, reason: expect.stringMatching(/^Component .* has the license "LicenseRef-SiteOrigin-Commercial-1\.0"/) }
    ]);
    // An unsigned release never decides what counts as reviewed: code of its own stays its own for every other one.
    const first = tmp();
    const own = await release(first, studio('aardvark'));
    edit(own, (m) => {
      const props = Object.keys(m.components[0].properties);
      asCode(m, 0, `<script>\n  let { ${props.join(', ')} } = $props();\n</script>\n<p data-own>{${props[0] ?? "'Hello'"}}</p>\n`);
    });
    const copy = await release(first, studio('zebra'));
    edit(copy, (m) => asCode(m, 0, manifestOf(own).components[0].source!));
    expect((await loadPacks([user(ours), user(first)])).refused.map((r) => [r.dir, r.reason])).toEqual([
      [own, expect.stringMatching(/has code of its own/)],
      [copy, expect.stringMatching(/has code of its own/)]
    ]);
    // Nor does an unsigned release take Foundation's ID, with no other release of it to stand behind.
    const unsigned = tmp();
    const impostor = await release(unsigned, studio('foundation'));
    const loaded = await loadPacks([user(unsigned)]);
    expect(loaded.packs).toEqual([]);
    expect(loaded.refused).toEqual([
      { dir: impostor, packId: 'foundation', reason: expect.stringMatching(/^"foundation" is the ID of a theme SiteOrigin publishes/) }
    ]);
  });

  it('holds a signed release’s sample pictures to the licence first-party pictures carry', async () => {
    const mine = tmp();
    const foundation = signedFoundation(mine);
    edit(foundation, (m) => (m.media![1].license = 'CC-BY-4.0'));
    sign(foundation);
    expect((await loadPacks([user(mine)])).refused).toEqual([
      { dir: foundation, reason: expect.stringMatching(/The sample picture studio has the license "CC-BY-4\.0", but .* \(CC0-1\.0\)\./) }
    ]);
  });

  it('installs a signed Foundation from a file, loads it again and removes it like any theme, and a committed Foundation takes precedence over it', async () => {
    const src = tmp();
    const dir = signedFoundation(src);
    const file = await sopack(dir, 'foundation', join(src, 'foundation.sopack'));
    const themes = tmp();
    expect(await installPackFile(file, themes, new Set())).toMatchObject({ ok: true, id: 'foundation', signed: true, replaced: null });
    const reloaded = await loadPacks([user(themes)]);
    expect(reloaded.refused).toEqual([]);
    expect(reloaded.packs.map((p) => [p.pack.id, p.pack.source, p.pack.firstParty])).toEqual([['foundation', 'user', true]]);
    // Loaded as the app loads its themes, it stands in for the Foundation this copy of the app does not have.
    expect((await loadInstalledPacks([bundledRoot(tmp()), user(themes)])).refused).toEqual([]);
    expect(findTheme('foundation')).toMatchObject({ source: 'user', signed: true, firstParty: true });
    // A checkout's committed release is used in its place, and the app says so.
    const committed = tmp();
    shipped(committed, 'foundation');
    const checkout = await loadPacks([bundledRoot(committed), user(themes)]);
    expect(checkout.packs.map((p) => [p.pack.id, p.pack.source])).toEqual([['foundation', 'bundled']]);
    expect(checkout.refused).toEqual([
      {
        dir: join(themes, 'foundation'),
        packId: 'foundation',
        reason: 'The release of "foundation" committed to this copy of SiteOrigin Studio is used in its place.'
      }
    ]);
    // Not installed again there, since it would never load; where nothing takes its place, installed over itself, then removed.
    expect(await installPackFile(file, themes, new Set(), { committed: checkout.committed })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/committed to this copy of SiteOrigin Studio is used in place of an installed one/)
    });
    const installedVersion = (id: string) => reloaded.packs.find((p) => p.pack.id === id)?.pack.version;
    expect(await installPackFile(file, themes, new Set(), { installedVersion })).toMatchObject({
      ok: true,
      id: 'foundation',
      signed: true,
      replaced: '0.1.0'
    });
    expect(await removeInstalledPack('foundation', themes)).toEqual({ ok: true });
    expect(existsSync(join(themes, 'foundation'))).toBe(false);
    expect((await loadPacks([user(themes)])).packs).toEqual([]);
    // Unsigned, the same release does not install under Foundation's ID, even where its code counts as reviewed.
    rmSync(join(dir, PACK_SIGNATURE));
    await sopack(dir, 'foundation', file);
    expect(await installPackFile(file, themes, new Set(codeOf(dir)))).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /"foundation" is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed can be installed with it/
      )
    });
    expect(existsSync(join(themes, 'foundation'))).toBe(false);
  });

  it('refuses a release signed with a key it does not trust, installed or from a file, never loading it as unsigned', async () => {
    const src = tmp();
    const dir = signedFoundation(src);
    const other = newPackKeyPair();
    sign(dir, 'other-key', other.privateKey);
    const unknown = await sopack(dir, 'foundation', join(tmp(), 'foundation.sopack'));
    expect(await installPackFile(unknown, tmp(), new Set(codeOf(dir)))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/"other-key", which this version of SiteOrigin Studio does not trust/)
    });
    expect((await loadPacks([user(src)])).refused).toEqual([
      { dir, reason: expect.stringMatching(/"other-key", which this version of SiteOrigin Studio does not trust/) }
    ]);
    // A key this app does not trust under the ID of one it does.
    sign(dir, 'test-key', other.privateKey);
    expect((await loadPacks([user(src)])).refused).toEqual([{ dir, reason: expect.stringMatching(/does not match the pack/) }]);
    const file = await sopack(dir, 'foundation', join(tmp(), 'foundation.sopack'));
    const themes = tmp();
    expect(await installPackFile(file, themes, new Set(codeOf(dir)))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/does not match the pack/)
    });
    expect(existsSync(join(themes, 'foundation'))).toBe(false);
  });

  it('keeps a signed release’s code reviewed while the committed release takes its ID, and only while all of it checks out', async () => {
    const committed = tmp();
    shipped(committed, 'foundation');
    // A signed Foundation whose code differs from the committed one's.
    const ours = tmp();
    const foundation = signedFoundation(ours);
    let changed = '';
    let own = '';
    edit(foundation, (m) => {
      const c = m.components.find((x) => x.kind === 'code')!;
      changed = c.componentId!;
      own = c.source = `<!-- Signed release -->\n${c.source}`;
      // Its plain-HTML check names the code it shipped with (#4980), which this edit changes.
      if (m.staticHtml) delete m.staticHtml[changed];
    });
    sign(foundation);
    // An unsigned release that reuses it, read before it.
    const theirs = tmp();
    const copier = await release(theirs, studio('atelier', true));
    edit(copier, (m) => void (m.components.find((x) => x.componentId === changed)!.source = own));
    const roots = [bundledRoot(committed), user(theirs), user(ours)];
    const loaded = await loadPacks(roots);
    expect(loaded.packs.map((p) => [p.pack.id, p.pack.source])).toEqual([
      ['foundation', 'bundled'],
      ['atelier', 'user']
    ]);
    expect(loaded.refused).toEqual([{ dir: foundation, packId: 'foundation', reason: expect.stringMatching(/is used in its place/) }]);
    expect(loaded.shipped.has(own)).toBe(true);
    // As the app loads its themes, which a file install is checked against.
    await loadInstalledPacks(roots);
    expect(shippedPackCode().has(own)).toBe(true);
    // A file install checks against the same code.
    const file = await sopack(copier, 'atelier', join(tmp(), 'atelier.sopack'));
    const themes = tmp();
    expect(await installPackFile(file, themes, loaded.shipped)).toMatchObject({ ok: true, id: 'atelier', signed: false });
    // A listed file of the signed release changed: it is refused, and its code is reviewed no longer.
    const font = firstFont(foundation);
    const b = readFileSync(join(foundation, font));
    b[b.length - 1] ^= 0xff;
    writeFileSync(join(foundation, font), b);
    const broken = await loadPacks(roots);
    expect(broken.shipped.has(own)).toBe(false);
    expect(broken.refused.map((r) => r.dir)).toEqual([copier, foundation]);
    expect(broken.refused[0].reason).toMatch(/has code of its own/);
  });

  /** A release of `id` whose first component is code of its own, taking every property it declares. */
  async function withCode(root: string, id: string): Promise<string> {
    const dir = await release(root, studio(id));
    edit(dir, (m) => {
      const props = Object.keys(m.components[0].properties);
      asCode(m, 0, `<script>\n  let { ${props.join(', ')} } = $props();\n</script>\n<p data-own="${id}">{${props[0] ?? "'Hello'"}}</p>\n`);
    });
    return dir;
  }

  it('never replaces a signed release with an unsigned one that reuses code only it brings, and says which themes need its code', async () => {
    const themes = tmp();
    // A signed theme with code of its own, and an unsigned one that reuses it and sorts before it.
    const zebra = await withCode(themes, 'zebra');
    sign(zebra);
    const aardvark = await release(themes, studio('aardvark'));
    edit(aardvark, (m) => asCode(m, 0, manifestOf(zebra).components[0].source!));
    const catalogue = await loadInstalledPacks([bundledRoot(tmp()), user(themes)]);
    expect(catalogue.packs.map((p) => [p.id, !!p.firstParty])).toEqual([
      ['aardvark', false],
      ['zebra', true]
    ]);
    // Its own unsigned copy, a newer release: it would replace the only release that vouches for its code.
    const copy = join(tmp(), 'zebra');
    cpSync(zebra, copy, { recursive: true });
    rmSync(join(copy, PACK_SIGNATURE));
    edit(copy, (m) => {
      m.version = '1.0.1';
      for (const c of m.components) c.provenance = { ...c.provenance!, packVersion: '1.0.1' };
    });
    const unsigned = await sopack(copy, 'zebra', join(tmp(), 'zebra.sopack'));
    expect(await installPackFile(unsigned, themes, shippedPackCode(), { reviewedWithout })).toMatchObject({
      ok: false,
      message: 'The theme was not installed: it reuses code that only the installed release of "zebra" brings, which it would replace.'
    });
    expect(existsSync(join(themes, 'zebra', PACK_SIGNATURE))).toBe(true);
    // Signed, the same release vouches for its own code, and the theme that reuses it is told nothing is lost.
    sign(copy);
    const signed = await sopack(copy, 'zebra', join(tmp(), 'zebra-signed.sopack'));
    let after: ReadonlySet<string> | undefined;
    const inUse = (_id: string, reviewed?: ReadonlySet<string>) => ((after = reviewed), null);
    expect(await installPackFile(signed, themes, shippedPackCode(), { reviewedWithout, inUse })).toMatchObject({ ok: true, signed: true });
    expect(reusesBeyond(findTheme('aardvark'), after!)).toBe(false);
    // Removing it would leave the unsigned theme's code unreviewed; removing that one leaves the signed theme's alone.
    expect(reusesBeyond(findTheme('aardvark'), reviewedWithout('zebra'))).toBe(true);
    expect(reusesBeyond(findTheme('aardvark'), reviewedWithout('aardvark'))).toBe(false);
    expect(reusesBeyond(findTheme('zebra'), new Set())).toBe(false);
    // A signed release is still held to the code it declares.
    edit(join(themes, 'zebra'), (m) => {
      m.components[0].properties = { ...m.components[0].properties, extra: { type: 'string', label: 'Extra', default: '' } };
    });
    sign(join(themes, 'zebra'));
    expect((await loadPacks([user(themes)])).refused.map((r) => r.reason)).toEqual([
      expect.stringMatching(/has code of its own/),
      expect.stringMatching(/The “Extra” property arrives in extra, which the code never takes from \$props\(\)/)
    ]);
  });

  it('lets a signed release hold a SiteOrigin ID beside an unsigned release refused for it, or where the app’s own release does not load', async () => {
    const ours = tmp();
    signedFoundation(ours);
    const theirs = tmp();
    const impostor = await release(theirs, studio('foundation'));
    for (const roots of [
      [user(ours), user(theirs)],
      [user(theirs), user(ours)]
    ]) {
      const { packs, refused } = await loadPacks(roots);
      expect(packs.map((p) => [p.pack.id, p.pack.source, !!p.pack.signed])).toEqual([['foundation', 'user', true]]);
      expect(refused).toEqual([
        { dir: impostor, packId: 'foundation', reason: expect.stringMatching(/^"foundation" is the ID of a theme SiteOrigin publishes/) }
      ]);
    }
    // The app's own folder claims its ID even when its release does not load: only a signed release takes it then.
    const committed = tmp();
    mkdirSync(join(committed, 'aurora'));
    const mine = tmp();
    const unsigned = await release(mine, studio('aurora'));
    const loaded = await loadPacks([bundledRoot(committed), user(mine)]);
    expect(loaded.packs).toEqual([]);
    expect(loaded.refused.map((r) => [r.dir, r.reason])).toEqual([
      [join(committed, 'aurora'), expect.any(String)],
      [unsigned, expect.stringMatching(/^"aurora" is the ID of a theme SiteOrigin publishes/)]
    ]);
    sign(unsigned);
    expect((await loadPacks([bundledRoot(committed), user(mine)])).packs.map((p) => [p.pack.id, p.pack.firstParty])).toEqual([
      ['aurora', true]
    ]);
  });
});

describe('earlier releases kept for the projects that adopted them (#5350)', () => {
  /** `dir` (a release of `id`) as a .sopack file in `out`. */
  async function sopackOf(dir: string, id: string, out: string): Promise<string> {
    const entries = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const abs = join(e.parentPath, e.name);
        return { name: `${id}/${relative(dir, abs).split(sep).join('/')}`, data: readFileSync(abs) };
      });
    writeFileSync(out, await zipEntries(entries));
    return out;
  }
  /** Studio at `version`, with its own base stylesheet, as a .sopack file, and its digest. */
  async function studioFile(version: string, css: string): Promise<{ file: string; digest: string }> {
    const src = tmp();
    const dir = await release(src);
    edit(dir, (m) => {
      m.version = version;
      m.baseCss = css;
      for (const c of m.components) if (c.provenance) c.provenance.packVersion = version;
    });
    return {
      file: await sopackOf(dir, 'studio', join(src, `studio-${version}.sopack`)),
      digest: sha(readFileSync(join(dir, 'pack.json')))
    };
  }
  const keptDir = (themes: string, digest: string) => join(themes, '.releases', 'studio', digest, 'studio');
  afterEach(async () => {
    await restorePacks();
  });

  it('keeps the release a newer one replaces, loads it beside it, and finds it only by its exact release', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const newer = await studioFile('1.1.0', 'body { color: red; }');
    const third = await studioFile('1.2.0', 'body { color: blue; }');
    const fourth = await studioFile('1.3.0', 'body { color: green; }');
    const themes = tmp();
    expect(await installPackFile(older.file, themes, new Set())).toMatchObject({ ok: true, replaced: null });
    const asked: string[] = [];
    const keep = (id: string, digest: string) => (asked.push(`${id} ${digest}`), true);
    expect(await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.0.0', keep })).toMatchObject({
      ok: true,
      version: '1.1.0',
      replaced: '1.0.0'
    });
    expect(asked).toEqual([`studio ${older.digest}`]);
    expect(manifestOf(join(themes, 'studio')).version).toBe('1.1.0');
    expect(manifestOf(keptDir(themes, older.digest)).version).toBe('1.0.0');
    // Nothing else is left in the themes folder: no release moved aside, no staging.
    expect(readdirSync(themes).sort()).toEqual(['.releases', 'studio']);
    const catalogue = await loadInstalledPacks([user(themes)]);
    expect(catalogue.refused).toEqual([]);
    expect(catalogue.packs.map((p) => [p.id, p.version])).toEqual([['studio', '1.1.0']]);
    expect(catalogue.kept.map((p) => [p.id, p.version, p.digest])).toEqual([['studio', '1.0.0', older.digest]]);
    expect(findTheme('studio')?.version).toBe('1.1.0');
    expect(listThemes().map((t) => t.id)).toEqual(['studio']);
    const kept = themeRelease('studio', older.digest)!;
    expect(kept).toMatchObject({ version: '1.0.0', baseCss: 'body { color: teal; }', source: 'user' });
    expect(themeRelease('studio', newer.digest)).toBe(findTheme('studio'));
    // Its files are read from where it is kept, as validated; the current release's from its own folder.
    const font = kept.fonts[0].faces[0].file;
    expect(await readPackFile('studio', font, older.digest)).toEqual(readFileSync(join(keptDir(themes, older.digest), font)));
    expect(await readPackFile('studio', font)).toEqual(readFileSync(join(themes, 'studio', font)));
    expect(await readPackFile('studio', font, newer.digest)).toEqual(readFileSync(join(themes, 'studio', font)));
    await expect(readPackFile('studio', font, 'f'.repeat(64))).rejects.toThrow(/has no file/);
    // The same release installed again is not kept a second time, and one the caller lets go (withdrawn) is deleted.
    expect(await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.1.0', keep: () => true })).toMatchObject({
      ok: true
    });
    expect(readdirSync(join(themes, '.releases', 'studio'))).toEqual([older.digest]);
    expect(await installPackFile(third.file, themes, new Set(), { installedVersion: () => '1.1.0', keep: () => false })).toMatchObject({
      ok: true
    });
    expect(readdirSync(join(themes, '.releases', 'studio'))).toEqual([older.digest]);
    // Not asked to keep it (the command line, a folder named with --themes-dir), the release replaced is deleted.
    expect(await installPackFile(fourth.file, themes, new Set(), { installedVersion: () => '1.2.0' })).toMatchObject({ ok: true });
    expect(readdirSync(join(themes, '.releases', 'studio'))).toEqual([older.digest]);
    // Removing the theme removes every release of it kept for projects.
    expect(await removeInstalledPack('studio', themes)).toEqual({ ok: true });
    expect(readdirSync(themes)).toEqual(['.releases']);
    expect(readdirSync(join(themes, '.releases'))).toEqual([]);
    expect((await loadInstalledPacks([user(themes)])).kept).toEqual([]);
  });

  it('puts a release a project adopted beside a newer one installed, which stays the theme’s', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const newer = await studioFile('1.1.0', 'body { color: red; }');
    const themes = tmp();
    // With no release installed, beside is an ordinary install.
    expect(await installPackFile(older.file, themes, new Set(), { beside: true })).toMatchObject({ ok: true, replaced: null });
    expect(existsSync(join(themes, '.releases'))).toBe(false);
    await removeInstalledPack('studio', themes);
    expect(await installPackFile(newer.file, themes, new Set())).toMatchObject({ ok: true });
    // An older release is refused in place of the newer, and put beside it when asked to be.
    expect(await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.1.0' })).toMatchObject({
      ok: false,
      reason: 'downgrade'
    });
    const inUse = () => 'The open project uses this theme.';
    expect(await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.1.0', beside: true, inUse })).toEqual({
      ok: true,
      id: 'studio',
      name: expect.any(String),
      version: '1.0.0',
      signed: false,
      replaced: null,
      beside: true
    });
    expect(manifestOf(join(themes, 'studio')).version).toBe('1.1.0');
    expect(manifestOf(keptDir(themes, older.digest)).version).toBe('1.0.0');
    // A kept copy with the same manifest but a damaged file gives way to the release just verified.
    const font = manifestOf(keptDir(themes, older.digest)).fonts[0].faces[0].file;
    const good = readFileSync(join(keptDir(themes, older.digest), font));
    writeFileSync(join(keptDir(themes, older.digest), font), 'damaged');
    expect(await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.1.0', beside: true })).toMatchObject({
      ok: true
    });
    expect(readFileSync(join(keptDir(themes, older.digest), font))).toEqual(good);
    // Again: kept once. The release installed itself, asked for beside itself: nothing moves.
    expect(await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.1.0', beside: true })).toMatchObject({
      ok: true
    });
    expect(await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.1.0', beside: true })).toMatchObject({
      ok: true
    });
    expect(readdirSync(join(themes, '.releases', 'studio'))).toEqual([older.digest]);
    expect(readdirSync(themes).sort()).toEqual(['.releases', 'studio']);
    // Withdrawn while it downloaded: refused before it is put beside.
    rmSync(join(themes, '.releases'), { recursive: true });
    expect(
      await installPackFile(older.file, themes, new Set(), {
        installedVersion: () => '1.1.0',
        beside: true,
        recheck: () => ({ reason: 'withdrawn', message: 'Withdrawn.' })
      })
    ).toMatchObject({ ok: false, reason: 'withdrawn' });
    expect(existsSync(join(themes, '.releases'))).toBe(false);
    await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.1.0', beside: true });
    await loadInstalledPacks([user(themes)]);
    expect(findTheme('studio')?.version).toBe('1.1.0');
    expect(themeRelease('studio', older.digest)?.version).toBe('1.0.0');
  });

  it('keeps a release a stopped install moved aside once its replacement is in place, and refuses a kept folder that holds another release', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const newer = await studioFile('1.1.0', 'body { color: red; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    // The app stopped after the new release went in place, before the one it replaced was kept.
    const aside = join(themes, '.old-studio-0123456789ab');
    const saved = join(tmp(), 'studio');
    cpSync(join(themes, 'studio'), saved, { recursive: true });
    await removeInstalledPack('studio', themes);
    await installPackFile(newer.file, themes, new Set());
    cpSync(saved, aside, { recursive: true });
    await recoverInstalls(themes);
    expect(readdirSync(themes).sort()).toEqual(['.releases', 'studio']);
    expect(manifestOf(keptDir(themes, older.digest)).version).toBe('1.0.0');
    // Stopped before the replacement went in place, it is put back as the installed release, as before.
    cpSync(join(themes, 'studio'), aside, { recursive: true });
    rmSync(join(themes, 'studio'), { recursive: true });
    await recoverInstalls(themes);
    expect(manifestOf(join(themes, 'studio')).version).toBe('1.1.0');
    expect(existsSync(aside)).toBe(false);
    // A kept folder must hold the release its name says: another one is refused, apart from the themes that didn't load.
    const wrong = join(themes, '.releases', 'studio', 'a'.repeat(64), 'studio');
    cpSync(keptDir(themes, older.digest), wrong, { recursive: true });
    const catalogue = await loadInstalledPacks([user(themes)]);
    expect(catalogue.refused).toEqual([]);
    expect(catalogue.kept.map((p) => p.digest)).toEqual([older.digest]);
    expect(themeRelease('studio', 'a'.repeat(64))).toBeUndefined();
    // Folders that are no release's are passed over.
    mkdirSync(join(themes, '.releases', 'studio', 'not-a-digest'), { recursive: true });
    mkdirSync(join(themes, '.releases', 'Not An ID'), { recursive: true });
    expect((await keptReleaseFolders(themes)).map((k) => k.digest)).toEqual([older.digest, 'a'.repeat(64)].sort());
    // Letting a kept release go takes its folder, and the theme's once it keeps none.
    await dropKeptRelease(themes, 'studio', 'a'.repeat(64));
    await dropKeptRelease(themes, 'studio', older.digest);
    expect(readdirSync(join(themes, '.releases', 'studio'))).toEqual(['not-a-digest']);
    expect(readdirSync(themes).filter((n) => n.startsWith('.gone-'))).toEqual([]);
  });

  it('keeps a release in place of a damaged copy, never through a link, and takes a theme’s folder once it keeps none', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    const copy = () => {
      const dir = join(themes, `.copy-${Math.random().toString(16).slice(2)}`);
      cpSync(join(themes, 'studio'), dir, { recursive: true });
      return dir;
    };
    // A damaged copy where the release goes makes way for it.
    mkdirSync(keptDir(themes, older.digest), { recursive: true });
    writeFileSync(join(keptDir(themes, older.digest), 'pack.json'), '{"id":"studio"}');
    expect(await keepRelease(themes, 'studio', copy(), older.digest)).toBe(true);
    expect(sha(readFileSync(join(keptDir(themes, older.digest), 'pack.json')))).toBe(older.digest);
    // So does the same release kept before, its manifest whole and a file of it gone: the copy that just loaded replaces it.
    const file = readdirSync(keptDir(themes, older.digest)).find((n) => n !== 'pack.json' && !n.startsWith('.'))!;
    rmSync(join(keptDir(themes, older.digest), file), { recursive: true });
    const again = copy();
    expect(await keepRelease(themes, 'studio', again, older.digest)).toBe(true);
    expect(existsSync(again)).toBe(false);
    expect(existsSync(join(keptDir(themes, older.digest), file))).toBe(true);
    expect(sha(readFileSync(join(keptDir(themes, older.digest), 'pack.json')))).toBe(older.digest);
    // A digest that isn't one, or a release with another ID's name: nothing kept.
    expect(await keepRelease(themes, 'studio', copy(), 'not-a-digest')).toBe(false);
    expect(await keepRelease(themes, 'Studio', copy(), older.digest)).toBe(false);
    // The theme's folder of kept releases linked elsewhere: never listed, written through or deleted through.
    const outside = tmp();
    cpSync(join(themes, '.releases', 'studio'), join(outside, 'studio'), { recursive: true });
    rmSync(join(themes, '.releases', 'studio'), { recursive: true });
    symlinkSync(join(outside, 'studio'), join(themes, '.releases', 'studio'));
    expect(await keptReleaseFolders(themes)).toEqual([]);
    await dropKeptRelease(themes, 'studio', older.digest);
    expect(existsSync(join(outside, 'studio', older.digest, 'studio', 'pack.json'))).toBe(true);
    // Keeping through it is an error, so an install leaves the release it replaced aside for the next load to keep.
    const aside = copy();
    await expect(keepRelease(themes, 'studio', aside, 'b'.repeat(64))).rejects.toThrow(/not a folder/);
    expect(existsSync(join(aside, 'pack.json'))).toBe(true);
    expect(readdirSync(join(outside, 'studio'))).toEqual([older.digest]);
    // Nor the whole store, removing the theme included.
    rmSync(join(themes, '.releases'), { recursive: true });
    symlinkSync(outside, join(themes, '.releases'));
    expect(await keptReleaseFolders(themes)).toEqual([]);
    await dropKeptRelease(themes, 'studio', older.digest);
    expect(existsSync(join(outside, 'studio', older.digest))).toBe(true);
    // A release of it moved aside to be kept goes with the theme, so the next load never puts it back in its place.
    const pending = join(themes, '.old-studio-0123456789ab');
    cpSync(join(themes, 'studio'), pending, { recursive: true });
    expect(await removeInstalledPack('studio', themes)).toEqual({ ok: true });
    expect(existsSync(pending)).toBe(false);
    expect(existsSync(join(outside, 'studio', older.digest, 'studio', 'pack.json'))).toBe(true);
    await recoverInstalls(themes);
    expect(existsSync(join(themes, 'studio'))).toBe(false);
    await installPackFile(older.file, themes, new Set());
    // A digest's folder linked elsewhere in a store of its own is passed over too.
    rmSync(join(themes, '.releases'));
    mkdirSync(join(themes, '.releases', 'studio'), { recursive: true });
    symlinkSync(join(outside, 'studio', older.digest), join(themes, '.releases', 'studio', older.digest));
    expect(await keptReleaseFolders(themes)).toEqual([]);
    // The theme's own folder goes with its last kept release.
    rmSync(join(themes, '.releases'), { recursive: true });
    expect(await keepRelease(themes, 'studio', copy(), older.digest)).toBe(true);
    await dropKeptRelease(themes, 'studio', older.digest);
    expect(readdirSync(join(themes, '.releases'))).toEqual([]);
  });

  it('lets an unneeded kept release go only once it has stayed unneeded for its grace, and a withdrawn one at once', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const withdrawn = await studioFile('1.1.0', 'body { color: navy; }');
    const themes = tmp();
    for (const r of [older, withdrawn]) {
      await installPackFile(r.file, themes, new Set());
      const copy = join(themes, `.copy-${r.digest.slice(0, 8)}`);
      cpSync(join(themes, 'studio'), copy, { recursive: true });
      expect(await keepRelease(themes, 'studio', copy, r.digest)).toBe(true);
    }
    const day = 24 * 60 * 60 * 1000;
    // As collection does: the folders kept now, every one unneeded unless it is needed this time.
    const collect = async (now: number, needed = false) => {
      const folders = await keptReleaseFolders(themes);
      const unneeded = needed ? [] : folders;
      return dropUnneededKept(themes, { folders, unneeded, revoked: (d) => d === withdrawn.digest, now, graceMs: 30 * day });
    };
    const kept = async () => (await keptReleaseFolders(themes)).map((k) => k.digest);
    const t0 = 1_800_000_000_000;
    // The withdrawn one goes at once; the other is first found unneeded now, and stays.
    expect(await collect(t0)).toBe(true);
    expect(await kept()).toEqual([older.digest]);
    expect(await collect(t0 + 29 * day)).toBe(false);
    expect(await kept()).toEqual([older.digest]);
    // Needed again (a lock read again, a release that loads again): its grace starts afresh the next time it isn't.
    expect(await collect(t0 + 29 * day, true)).toBe(false);
    expect(await collect(t0 + 31 * day)).toBe(false);
    expect(await kept()).toEqual([older.digest]);
    expect(await collect(t0 + 61 * day)).toBe(true);
    expect(await kept()).toEqual([]);
  });

  it('undoes an update whose replaced release projects need can’t be kept, the earlier release back in its place', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const newer = await studioFile('1.1.0', 'body { color: navy; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    // The store isn't a folder: nothing can be kept in it.
    writeFileSync(join(themes, '.releases'), 'not a folder');
    const r = await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.0.0', keep: () => true });
    expect(r).toMatchObject({ ok: false, reason: 'failed' });
    expect((r as { message: string }).message).toMatch(/could not be kept for the projects that use it/);
    expect(sha(readFileSync(join(themes, 'studio', 'pack.json')))).toBe(older.digest);
    expect(readdirSync(themes).filter((n) => n.startsWith('.') && n !== '.releases')).toEqual([]);
    // Not needed by any project (withdrawn), it goes and the update lands.
    expect(await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.0.0', keep: () => false })).toMatchObject({
      ok: true
    });
    expect(sha(readFileSync(join(themes, 'studio', 'pack.json')))).toBe(newer.digest);
  });

  it('undoes an update whose loaded predecessor’s manifest can’t be read, and lets one stand that can’t be undone', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const newer = await studioFile('1.1.0', 'body { color: navy; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    // Larger than any manifest is read: not read this time, though the release loaded.
    truncateSync(join(themes, 'studio', 'pack.json'), 17 * 1024 * 1024);
    const r = await installPackFile(newer.file, themes, new Set(), { installedVersion: () => '1.0.0', keep: () => true });
    expect(r).toMatchObject({ ok: false, reason: 'failed' });
    expect((r as { message: string }).message).toMatch(/its manifest could not be read/);
    expect(readFileSync(join(themes, 'studio', 'pack.json')).length).toBe(17 * 1024 * 1024);
    // The same version installed again repairs the copy in place: the unreadable one is left aside, never undone.
    expect(await installPackFile(older.file, themes, new Set(), { installedVersion: () => '1.0.0', keep: () => true })).toMatchObject({
      ok: true
    });
    expect(sha(readFileSync(join(themes, 'studio', 'pack.json')))).toBe(older.digest);
    for (const n of readdirSync(themes).filter((n) => n.startsWith('.old-studio-'))) rmSync(join(themes, n), { recursive: true });
    truncateSync(join(themes, 'studio', 'pack.json'), 17 * 1024 * 1024);
    // A predecessor that didn't load (nothing to keep it for) is left aside, and the install lands.
    expect(await installPackFile(newer.file, themes, new Set(), { keep: () => true })).toMatchObject({ ok: true });
    expect(sha(readFileSync(join(themes, 'studio', 'pack.json')))).toBe(newer.digest);
    expect(readdirSync(themes).filter((n) => n.startsWith('.old-studio-'))).toHaveLength(1);

    // The store unusable and the earlier release unable to go back: the update stands, the earlier release aside.
    const again = tmp();
    await installPackFile(older.file, again, new Set());
    writeFileSync(join(again, '.releases'), 'not a folder');
    const rename = fsp.rename.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'rename')
      .mockImplementation(((from: string, to: string) =>
        /\.old-studio-/.test(String(from)) && String(to) === join(again, 'studio')
          ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
          : rename(from, to)) as typeof fsp.rename);
    try {
      expect(await installPackFile(newer.file, again, new Set(), { installedVersion: () => '1.0.0', keep: () => true })).toMatchObject({
        ok: true
      });
    } finally {
      spy.mockRestore();
    }
    expect(sha(readFileSync(join(again, 'studio', 'pack.json')))).toBe(newer.digest);
    const aside = readdirSync(again).filter((n) => n.startsWith('.old-studio-'));
    expect(aside).toHaveLength(1);
    expect(sha(readFileSync(join(again, aside[0], 'pack.json')))).toBe(older.digest);
  });

  it('records when a kept release was first unneeded in a file of its own, never through a link', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    const copy = join(themes, '.copy');
    cpSync(join(themes, 'studio'), copy, { recursive: true });
    await keepRelease(themes, 'studio', copy, older.digest);
    const record = join(themes, '.releases', 'studio', older.digest, 'unneeded-since');
    const outside = join(tmp(), 'target');
    writeFileSync(outside, 'kept');
    symlinkSync(outside, record);
    expect(await unneededSince(themes, 'studio', older.digest, 5000)).toBe(5000);
    expect(readFileSync(outside, 'utf8')).toBe('kept');
    expect(readFileSync(record, 'utf8')).toBe('5000');
    // The time recorded first stands; a damaged one, or one from a clock set ahead, is made new.
    expect(await unneededSince(themes, 'studio', older.digest, 9000)).toBe(5000);
    writeFileSync(record, 'soon');
    expect(await unneededSince(themes, 'studio', older.digest, 9000)).toBe(9000);
    writeFileSync(record, '99999');
    expect(await unneededSince(themes, 'studio', older.digest, 9500)).toBe(9500);
    await expect(unneededSince(themes, 'studio', 'b'.repeat(64), 9500)).rejects.toThrow(/not a folder/);
  });

  it('leaves a release moved aside whose manifest is there but can’t be read, and lets one with none go', async () => {
    const older = await studioFile('1.0.0', 'body { color: teal; }');
    const themes = tmp();
    await installPackFile(older.file, themes, new Set());
    const unreadable = join(themes, '.old-studio-0123456789ab');
    cpSync(join(themes, 'studio'), unreadable, { recursive: true });
    // Larger than any manifest is read: there, and not read this time.
    truncateSync(join(unreadable, 'pack.json'), 17 * 1024 * 1024);
    const empty = join(themes, '.old-studio-ba9876543210');
    mkdirSync(empty);
    await recoverInstalls(themes);
    expect(existsSync(join(unreadable, 'pack.json'))).toBe(true);
    expect(existsSync(empty)).toBe(false);
    expect(await keptReleaseFolders(themes)).toEqual([]);
    // A manifest a read can't reach at all this time (a disk error, not one that isn't there) is no manifest gone either.
    mkdirSync(empty);
    const lstat = fsp.lstat.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'lstat')
      .mockImplementation(((path: Parameters<typeof lstat>[0], ...rest: unknown[]) =>
        String(path).startsWith(empty)
          ? Promise.reject(Object.assign(new Error('i/o error'), { code: 'EIO' }))
          : (lstat as (...a: unknown[]) => Promise<unknown>)(path, ...rest)) as typeof fsp.lstat);
    try {
      await recoverInstalls(themes);
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(empty)).toBe(true);
  });
});
