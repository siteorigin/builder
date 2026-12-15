/**
 * A WordPress site's own taxonomies (#6153): each one's terms fill a grouping of their own, never Categories, so a
 * neighbourhood and an amenity, or two taxonomies' terms of one name, stay apart; the grouping is called what the site
 * registered the taxonomy as; and its terms' old archive addresses keep working, and the texts' and menus' links to them
 * reach their archives here, only where the site says where it served them (a database's rewrite rules). An export,
 * which never says, has them flagged in the review instead of guessed from a taxonomy's key.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { LinkValue, ProjectState, RichBlock } from '@shared/types';
import { readWxr } from '../../src/main/posts-import/wxr';
import { readDumpSite } from '../../src/main/posts-import/wordpress-dump';
import { keptItem, keptSiteHeader, wordpressSource } from '../../src/main/posts-import/wordpress-source';
import { folderLookup } from '../../src/main/posts-import/pictures';
import {
  checkPlan,
  MAX_IMPORT_REDIRECTS,
  planOperations,
  planPostImport,
  selectPlan,
  type PostImportPlan
} from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import {
  registeredTaxonomies,
  rewriteArchives,
  rewriteTaxonomies,
  siteTaxonomies,
  taxonomyLabel,
  termPaths
} from '../../src/main/posts-import/wordpress-taxonomies';
import type { ParsedSource } from '../../src/main/posts-import/source';
import type { WordPressItem, WordPressSite, WordPressTerm } from '../../src/main/posts-import/wordpress-site';
import { postMeta } from '../../src/main/posts-import/wordpress-meta';
import { archiveFolderProblem } from '@shared/redirects';
import { WORDPRESS_MIGRATION_URL } from '@shared/wordpress-migration';
import { dumpOfSite } from './wordpress-dump-fixture';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-taxonomies-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A value as PHP's serialize() writes it: lengths in bytes. */
function ser(v: unknown): string {
  if (v === null || v === undefined) return 'N;';
  if (typeof v === 'boolean') return `b:${v ? 1 : 0};`;
  if (typeof v === 'number') return `i:${v};`;
  if (typeof v === 'string') return `s:${Buffer.byteLength(v, 'utf8')}:"${v}";`;
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x] as const) : Object.entries(v as Record<string, unknown>);
  return `a:${entries.length}:{${entries.map(([k, x]) => `${typeof k === 'number' ? `i:${k};` : ser(k)}${ser(x)}`).join('')}}`;
}

const cdata = (s: string) => `<![CDATA[${s}]]>`;
const field = (k: string, v: string) => `<${k}>${cdata(v)}</${k}>`;
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${cdata(key)}</wp:meta_key><wp:meta_value>${cdata(value)}</wp:meta_value></wp:postmeta>`;
const filed = (domain: string, nicename: string, label: string) =>
  `<category domain="${domain}" nicename="${nicename}">${cdata(label)}</category>`;
const defined = (id: number, taxonomy: string, slug: string, name: string, parent = '') =>
  `<wp:term><wp:term_id>${id}</wp:term_id>${field('wp:term_taxonomy', taxonomy)}${field('wp:term_slug', slug)}${parent ? field('wp:term_parent', parent) : ''}${field('wp:term_name', name)}</wp:term>`;
const item = (id: number, type: string, title: string, slug: string, link: string, body: string, extra = '', status = 'publish') =>
  `<item>${field('title', title)}${field('link', link)}<wp:post_id>${id}</wp:post_id>${field('wp:post_type', type)}${field('wp:post_name', slug)}${field('wp:status', status)}${field('wp:post_date', '2026-11-02 10:00:00')}${field('wp:post_date_gmt', '2026-11-02 10:00:00')}<content:encoded>${cdata(body)}</content:encoded>${extra}</item>`;
const menuItem = (id: number, order: number, object: string, objectId: number) =>
  `<item>${field('title', '')}<wp:post_id>${id}</wp:post_id>${field('wp:status', 'publish')}${field('wp:post_type', 'nav_menu_item')}<wp:menu_order>${order}</wp:menu_order>${filed('nav_menu', 'header', 'Header')}${meta('_menu_item_type', 'taxonomy')}${meta('_menu_item_menu_item_parent', '0')}${meta('_menu_item_object_id', String(objectId))}${meta('_menu_item_object', object)}${meta('_menu_item_target', '')}${meta('_menu_item_url', '')}</item>`;
const exportOf = (home: string, parts: string[]) =>
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>Haven</title><link>${home}</link><wp:base_site_url>${home}</wp:base_site_url><wp:base_blog_url>${home}</wp:base_blog_url><wp:wxr_version>1.2</wp:wxr_version>${parts.join('')}</channel></rss>`;

/** ACF's record of a taxonomy it registers (6.1+): its settings, serialized, with its key and names. */
const acfTaxonomy = (id: number, key: string, name: string) =>
  item(id, 'acf-taxonomy', name, `taxonomy_${key}`, '', ser({ taxonomy: key, labels: { name, singular_name: name }, active: true }));

/**
 * The first site (SiteOrigin Vantage, ACF): properties in a neighbourhood with amenities, ACF's names for those two
 * taxonomies, a third (`feature`) with a term named as an amenity is, an ordinary post filed under a neighbourhood that
 * links to its archive, and a header menu linking to that neighbourhood.
 */
const HAVEN = exportOf('https://haven.example', [
  // Another taxonomy's term of a parent's slug, first, which a parent is never looked for in.
  defined(3, 'feature', 'cape-town', 'Cape Town'),
  defined(4, 'neighbourhood', 'cape-town', 'Cape Town'),
  defined(5, 'neighbourhood', 'kalk-bay', 'Kalk Bay', 'cape-town'),
  defined(6, 'neighbourhood', 'muizenberg', 'Muizenberg', 'cape-town'),
  defined(7, 'amenity', 'garage', 'Garage'),
  defined(8, 'amenity', 'garden', 'Garden'),
  defined(9, 'feature', 'garden', 'Garden'),
  defined(10, 'nav_menu', 'header', 'Header'),
  `<wp:category><wp:term_id>2</wp:term_id>${field('wp:category_nicename', 'news')}${field('wp:category_parent', '')}${field('wp:cat_name', 'News')}</wp:category>`,
  item(
    11,
    'property',
    'Seaside cottage',
    'seaside-cottage',
    'https://haven.example/property/seaside-cottage/',
    '<p>Near the harbour.</p>',
    filed('neighbourhood', 'kalk-bay', 'Kalk Bay') +
      filed('amenity', 'garage', 'Garage') +
      filed('amenity', 'garden', 'Garden') +
      filed('feature', 'garden', 'Garden')
  ),
  item(
    12,
    'property',
    'Harbour flat',
    'harbour-flat',
    'https://haven.example/property/harbour-flat/',
    '<p>Above the station.</p>',
    filed('neighbourhood', 'muizenberg', 'Muizenberg') + filed('amenity', 'garden', 'Garden')
  ),
  item(
    13,
    'post',
    'A local guide',
    'a-local-guide',
    'https://haven.example/a-local-guide/',
    '<p>Walk around <a href="https://haven.example/neighbourhood/kalk-bay/">Kalk Bay</a>.</p>',
    filed('category', 'news', 'News') + filed('neighbourhood', 'kalk-bay', 'Kalk Bay')
  ),
  acfTaxonomy(20, 'neighbourhood', 'Neighbourhoods'),
  acfTaxonomy(21, 'amenity', 'Amenities'),
  menuItem(30, 1, 'neighbourhood', 5),
  // And another after it: the parent is the one of the term's own taxonomy, whichever comes first or last.
  defined(16, 'amenity', 'cape-town', 'Cape Town')
]);

const state = createStarterState('business', 'Haven', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
const lookup = () => {
  const dir = mkdtempSync(join(scratch, 'pictures-'));
  return folderLookup(dir, realpathSync(dir));
};

async function fromExport(text: string, postTypes: string[]): Promise<ParsedSource> {
  return wordpressSource(readWxr(text, 'export.xml'), { label: 'export.xml', pictures: lookup(), pages, postTypes, readFrom: 'export' });
}

/** The plugin ACF is active as, whose taxonomies a dump reads only while it is (#6209). */
const ACF_ACTIVE = 'advanced-custom-fields-pro/acf.php';

/**
 * The site of export `text` read again from its database's dump, with `options` beside its own (`rewrite_rules`): ACF
 * active unless they name the active plugins themselves.
 */
async function fromDump(
  text: string,
  postTypes: string[],
  options: Array<[string, string]>,
  structure = '/%postname%/'
): Promise<ParsedSource> {
  const plugins: Array<[string, string]> = options.some(([name]) => name === 'active_plugins')
    ? []
    : [['active_plugins', ser([ACF_ACTIVE])]];
  const bytes = Buffer.from(dumpOfSite(readWxr(text, 'export.xml'), { structure, options: [...plugins, ...options] }), 'utf8');
  const site = await readDumpSite(() =>
    (async function* () {
      yield new Uint8Array(bytes);
    })()
  );
  return wordpressSource(site, { label: 'dump.sql', pictures: lookup(), pages, postTypes, readFrom: 'dump' });
}

/** `state` with `plan` imported, as committing it does. */
function imported(at: ProjectState, plan: PostImportPlan): ProjectState {
  expect(plan.problems).toEqual([]);
  checkPlan(at, plan);
  expect(plan.problems).toEqual([]);
  return applyOperations(at, planOperations(plan, new Map(plan.media.map((m) => [m.key, m.key])), [], { site: at.site })).state;
}

const links = (blocks: RichBlock[]): LinkValue[] =>
  blocks.flatMap((b) => ('spans' in b ? (b.spans ?? []).flatMap((s) => (s.link ? [s.link] : [])) : []));

describe('a WordPress site’s own taxonomies (#6153)', () => {
  it('reads each taxonomy’s terms apart on every post, its terms’ parents, and the names ACF registered them with', async () => {
    const site = readWxr(HAVEN, 'export.xml');
    // A term's parent within its own taxonomy, by the slug the export names it by.
    const kalk = site.terms.find((t) => t.taxonomy === 'neighbourhood' && t.slug === 'kalk-bay')!;
    expect(site.terms.find((t) => t.id === kalk.parent)).toMatchObject({ taxonomy: 'neighbourhood', slug: 'cape-town' });
    expect(site.taxonomies).toEqual([
      { key: 'amenity', label: 'Amenities', public: true },
      { key: 'feature' },
      { key: 'neighbourhood', label: 'Neighbourhoods', public: true }
    ]);
    const source = await fromExport(HAVEN, ['post', 'property']);
    const [cottage, flat, guide] = source.posts;
    expect(cottage.categories).toEqual([]);
    expect(cottage.customTerms).toEqual({
      // With the name of the term it is under (#6282).
      neighbourhood: [{ label: 'Kalk Bay', slug: 'kalk-bay', parent: 'Cape Town' }],
      amenity: [
        { label: 'Garage', slug: 'garage' },
        { label: 'Garden', slug: 'garden' }
      ],
      feature: [{ label: 'Garden', slug: 'garden' }]
    });
    expect(flat.customTerms).toEqual({
      neighbourhood: [{ label: 'Muizenberg', slug: 'muizenberg', parent: 'Cape Town' }],
      amenity: [{ label: 'Garden', slug: 'garden' }]
    });
    // An ordinary post's own taxonomies are read too.
    expect(guide.categories).toEqual([{ label: 'News', slug: 'news' }]);
    expect(guide.customTerms).toEqual({ neighbourhood: [{ label: 'Kalk Bay', slug: 'kalk-bay', parent: 'Cape Town' }] });
    // A name made from its key where none was registered; and no folder, which an export never says.
    expect(source.taxonomies).toEqual([
      { key: 'amenity', label: 'Amenities', unknown: 'the export doesn’t say where the old site served them' },
      // Registered in code, so nothing says whether the site made it public either (#6209).
      {
        key: 'feature',
        label: 'Feature',
        unknown: 'the export doesn’t say where the old site served them',
        unsure: 'the export doesn’t say whether the old site made them public'
      },
      {
        key: 'neighbourhood',
        label: 'Neighbourhoods',
        unknown: 'the export doesn’t say where the old site served them',
        // Its terms' parents, which their addresses may have named once the author says where they were (#6198).
        paths: { 'kalk-bay': 'cape-town/kalk-bay', muizenberg: 'cape-town/muizenberg' }
      }
    ]);
  });

  it('fills a grouping of its own from each taxonomy, two of one term name apart, and flags the archives an export can’t place', async () => {
    const source = await fromExport(HAVEN, ['post', 'property']);
    const plan = planPostImport(state, source, '2026-12-14');
    expect(plan.problems).toEqual([]);
    // Each term remembers the WordPress term it was made of: the site and the slug (#6282).
    const of = (label: string, slug: string) => ({ label, wordpressSlug: `https://haven.example ${slug}` });
    expect(plan.taxonomies).toEqual({
      categories: { label: 'Categories', terms: { news: of('News', 'news') } },
      tags: { label: 'Tags', terms: {} },
      amenity: {
        label: 'Amenities',
        wordpressTaxonomy: 'amenity',
        terms: { garage: of('Garage', 'garage'), garden: of('Garden', 'garden') }
      },
      feature: { label: 'Feature', wordpressTaxonomy: 'feature', terms: { garden: of('Garden', 'garden') } },
      neighbourhood: {
        label: 'Neighbourhoods',
        wordpressTaxonomy: 'neighbourhood',
        terms: { 'kalk-bay': of('Kalk Bay', 'kalk-bay'), muizenberg: of('Muizenberg', 'muizenberg') }
      }
    });
    const cottage = plan.posts.find((p) => p.title === 'Seaside cottage')!;
    expect(cottage.terms).toEqual({ amenity: ['garage', 'garden'], feature: ['garden'], neighbourhood: ['kalk-bay'] });
    // No address is guessed from a key: the review says why they can't keep working.
    expect(plan.archiveRedirects.map((r) => r.from)).toEqual(['/category/news/']);
    const preview = postImportPreview('r', plan);
    expect(preview.archiveRedirects.unknown).toEqual([
      { label: 'Amenities', terms: 2, reason: 'the export doesn’t say where the old site served them' },
      { label: 'Feature', terms: 1, reason: 'the export doesn’t say where the old site served them' },
      { label: 'Neighbourhoods', terms: 2, reason: 'the export doesn’t say where the old site served them' }
    ]);
    expect(preview.newTerms).toEqual({
      categories: ['News'],
      tags: [],
      groupings: [
        { label: 'Amenities', terms: ['Garage', 'Garden'] },
        { label: 'Feature', terms: ['Garden'] },
        { label: 'Neighbourhoods', terms: ['Kalk Bay', 'Muizenberg'] }
      ]
    });
    expect(preview.posts.find((p) => p.title === 'Seaside cottage')?.groupings).toEqual([
      { label: 'Amenities', terms: ['Garage', 'Garden'] },
      { label: 'Feature', terms: ['Garden'] },
      { label: 'Neighbourhoods', terms: ['Kalk Bay'] }
    ]);
    // The guide's link to the neighbourhood stays the old site's: where its archive was isn't known.
    const guide = plan.posts.find((p) => p.title === 'A local guide')!;
    expect(links(guide.body)).toEqual([{ type: 'url', target: 'https://haven.example/neighbourhood/kalk-bay/' }]);
    // The header menu's link to the neighbourhood reaches its archive here, whatever its old address.
    expect(plan.menus![0].items[0].link).toEqual({
      type: 'collection',
      target: 'posts',
      term: { taxonomy: 'neighbourhood', id: 'kalk-bay' }
    });
    // Imported, the collection has the groupings, each remembering its taxonomy, and the archives of their terms.
    const after = imported(state, plan);
    expect(after.collections.posts.settings.taxonomies?.neighbourhood).toMatchObject({
      label: 'Neighbourhoods',
      wordpressTaxonomy: 'neighbourhood'
    });
    const entries = Object.values(after.collections.posts.entries);
    expect(entries.find((e) => e.title === 'Harbour flat')?.terms).toEqual({ amenity: ['garden'], neighbourhood: ['muizenberg'] });
    expect(entries.find((e) => e.title === 'Seaside cottage')?.terms).toEqual({
      amenity: ['garage', 'garden'],
      feature: ['garden'],
      neighbourhood: ['kalk-bay']
    });
  });

  it('keeps the old archive addresses a database’s rewrite rules place, and sends the texts’ links to them to the terms here', async () => {
    // The second site (Astra, Easy Property Listings): `location` served at /suburb/, `tax_feature` at /feature/, each
    // with a term named Garden; CPT UI's name for one of them.
    const EPL = exportOf('https://estate.example', [
      defined(4, 'location', 'millfield', 'Millfield'),
      defined(5, 'location', 'garden', 'Garden'),
      defined(6, 'tax_feature', 'garden', 'Garden'),
      item(
        11,
        'property',
        'Millfield house',
        'millfield-house',
        'https://estate.example/property/millfield-house/',
        '<p>See <a href="https://estate.example/suburb/millfield/">Millfield</a> and <a href="https://estate.example/feature/garden/">gardens</a>.</p>',
        filed('location', 'millfield', 'Millfield') + filed('tax_feature', 'garden', 'Garden')
      ),
      item(
        12,
        'property',
        'Garden villa',
        'garden-villa',
        'https://estate.example/property/garden-villa/',
        '<p>Quiet.</p>',
        filed('location', 'garden', 'Garden')
      ),
      item(
        13,
        'post',
        'Area guide',
        'area-guide',
        'https://estate.example/area-guide/',
        '<p>Visit <a href="https://estate.example/suburb/millfield/">Millfield</a>.</p>'
      )
    ]);
    const rules = ser({
      'property/([^/]+)/?$': 'index.php?property=$matches[1]',
      'suburb/([^/]+)/feed/(feed|rdf|rss|rss2|atom)/?$': 'index.php?location=$matches[1]&feed=$matches[2]',
      'suburb/([^/]+)/page/?([0-9]{1,})/?$': 'index.php?location=$matches[1]&paged=$matches[2]',
      'suburb/([^/]+)/?$': 'index.php?location=$matches[1]',
      'feature/([^/]+)/?$': 'index.php?tax_feature=$matches[1]',
      '(.?.+?)/?$': 'index.php?pagename=$matches[1]'
    });
    const cptui = ser({ tax_feature: { name: 'tax_feature', label: 'Features', singular_label: 'Feature' } });
    const source = await fromDump(
      EPL,
      ['property'],
      [
        ['rewrite_rules', rules],
        ['cptui_taxonomies', cptui],
        ['active_plugins', ser(['custom-post-type-ui/custom-post-type-ui.php', ACF_ACTIVE])]
      ]
    );
    // EPL registers `location` in code: its rule places its archives, but says nothing of whether they were public (#6209).
    expect(source.taxonomies).toEqual([
      { key: 'location', label: 'Location', folder: 'suburb', unsure: 'the database doesn’t say whether the old site made them public' },
      { key: 'tax_feature', label: 'Features', folder: 'feature' }
    ]);
    const plan = planPostImport(state, source, '2026-12-14');
    expect(plan.problems).toEqual([]);
    // `tax_feature` as an ID spells it; each Garden in its own grouping, at its own old address.
    expect(Object.keys(plan.taxonomies ?? {})).toEqual(['categories', 'tags', 'location', 'tax-feature']);
    expect(plan.archiveRedirects).toEqual([
      { from: '/suburb/millfield/', to: '/blog/location/millfield/' },
      { from: '/suburb/garden/', to: '/blog/location/garden/' },
      { from: '/feature/garden/', to: '/blog/tax-feature/garden/' }
    ]);
    expect(plan.archiveUnknown).toBeUndefined();
    expect(postImportPreview('r', plan).archiveRedirects.unknown).toBeUndefined();
    expect(postImportPreview('r', plan).archiveRedirects.unsure).toEqual([
      { label: 'Location', terms: 2, reason: 'the database doesn’t say whether the old site made them public' }
    ]);
    const house = plan.posts.find((p) => p.title === 'Millfield house')!;
    expect(links(house.body)).toEqual([
      { type: 'collection', target: 'posts', term: { taxonomy: 'location', id: 'millfield' } },
      { type: 'collection', target: 'posts', term: { taxonomy: 'tax-feature', id: 'garden' } }
    ]);
    // The migration record names each as a term's archive.
    expect(plan.archiveSeen?.filter((a) => a.kind === 'term').map((a) => [a.address, a.taxonomy, a.termId, a.status])).toEqual([
      ['/suburb/millfield/', 'location', 'millfield', 'redirect'],
      ['/suburb/garden/', 'location', 'garden', 'redirect'],
      ['/feature/garden/', 'tax-feature', 'garden', 'redirect']
    ]);
    // The record a migration batch keeps of it holds.
    const millfield = plan.archiveSeen!.find((a) => a.address === '/suburb/millfield/')!;
    expect(
      WORDPRESS_MIGRATION_URL.safeParse({
        kind: millfield.kind,
        from: millfield.address,
        status: millfield.status,
        to: millfield.to,
        target: { kind: 'collection', collectionId: 'posts', taxonomy: millfield.taxonomy, termId: millfield.termId }
      }).success
    ).toBe(true);
    // Imported, the site sends each old address to its term's archive.
    const after = imported(state, plan);
    expect(after.site.redirects?.map((r) => r.from)).toEqual(
      expect.arrayContaining(['/suburb/millfield/', '/suburb/garden/', '/feature/garden/'])
    );
    // A later import of the site's posts alone, none filed under a suburb: its link reaches the suburb imported before.
    const later = planPostImport(after, await fromDump(EPL, ['post'], [['rewrite_rules', rules]]), '2026-12-14');
    expect(later.problems).toEqual([]);
    expect(later.posts.map((p) => p.title)).toEqual(['Area guide']);
    expect(later.taxonomies).toBeNull();
    expect(links(later.posts[0].body)).toEqual([{ type: 'collection', target: 'posts', term: { taxonomy: 'location', id: 'millfield' } }]);
  });

  it('keeps a term’s address under its parents where the site’s addresses named them, and its own beside it', async () => {
    const NESTED = exportOf('https://estate.example', [
      defined(4, 'location', 'western-cape', 'Western Cape'),
      defined(5, 'location', 'millfield', 'Millfield', 'western-cape'),
      item(
        11,
        'property',
        'Millfield house',
        'millfield-house',
        'https://estate.example/property/millfield-house/',
        '<p>Hi.</p>',
        filed('location', 'millfield', 'Millfield')
      )
    ]);
    const source = await fromDump(NESTED, ['property'], [['rewrite_rules', ser({ 'suburb/(.+?)/?$': 'index.php?location=$matches[1]' })]]);
    expect(source.taxonomies).toEqual([
      {
        key: 'location',
        label: 'Location',
        folder: 'suburb',
        hierarchical: true,
        paths: { millfield: 'western-cape/millfield' },
        unsure: 'the database doesn’t say whether the old site made them public'
      }
    ]);
    const plan = planPostImport(state, source, '2026-12-14');
    expect(plan.archiveRedirects).toEqual([
      { from: '/suburb/western-cape/millfield/', to: '/blog/location/millfield/' },
      { from: '/suburb/millfield/', to: '/blog/location/millfield/' }
    ]);
  });

  it('fills the same groupings again on a later import, a hand-made one of the ID too, and never one another taxonomy filled', async () => {
    const source = await fromExport(HAVEN, ['post', 'property']);
    const once = imported(state, planPostImport(state, source, '2026-12-14'));
    // Again: the same groupings, nothing new.
    const again = planPostImport(once, await fromExport(HAVEN, ['post', 'property']), '2026-12-14');
    expect(again.problems).toEqual([]);
    expect(again.taxonomies).toBeNull();
    expect(again.posts.find((p) => p.title === 'Seaside cottage')?.terms).toMatchObject({
      neighbourhood: ['kalk-bay'],
      feature: ['garden']
    });

    // A grouping of the ID `feature` makes that another taxonomy filled (`feature_`) is never shared: the next number is its.
    const clash = structuredClone(once);
    clash.collections.posts.settings.taxonomies!.feature.wordpressTaxonomy = 'feature_';
    const numbered = planPostImport(clash, source, '2026-12-14');
    expect(numbered.taxonomies?.['feature-2']).toMatchObject({
      label: 'Feature',
      wordpressTaxonomy: 'feature',
      terms: { garden: { label: 'Garden' } }
    });
    // Never filed under the other taxonomy's grouping, which the update leaves as it is: the site has no such taxonomy.
    expect(numbered.posts.find((p) => p.title === 'Seaside cottage')?.terms.feature).toBeUndefined();
    expect(numbered.posts.find((p) => p.title === 'Seaside cottage')?.terms['feature-2']).toEqual(['garden']);

    // One made by hand of the ID a key makes is filled, keeping its name, and remembers the taxonomy from now on.
    const byHand = structuredClone(once);
    const t = byHand.collections.posts.settings.taxonomies!;
    t.amenity = { label: 'Facilities', terms: { pool: { label: 'Pool' } } };
    const filledByHand = planPostImport(byHand, source, '2026-12-14');
    expect(filledByHand.taxonomies?.amenity).toEqual({
      label: 'Facilities',
      wordpressTaxonomy: 'amenity',
      terms: {
        pool: { label: 'Pool' },
        garage: { label: 'Garage', wordpressSlug: 'https://haven.example garage' },
        garden: { label: 'Garden', wordpressSlug: 'https://haven.example garden' }
      }
    });
  });

  it('takes a WordPress taxonomy’s terms off a post an update brings when none of the posts is filed under it any more', async () => {
    const once = imported(state, planPostImport(state, await fromExport(HAVEN, ['post', 'property']), '2026-12-14'));
    // The feature taxonomy's one term taken off the cottage: no post is filed under it now.
    const without = HAVEN.replace(filed('feature', 'garden', 'Garden'), '');
    const planned = planPostImport(once, await fromExport(without, ['post', 'property']), '2026-12-14');
    // The review says the update changes the cottage's terms of that grouping, by the grouping's name.
    const cottage = planned.posts.find((p) => p.title === 'Seaside cottage')!;
    expect(cottage.existing?.differs).toContain('groupings');
    expect(cottage.existing?.compare?.fields).toContainEqual({ label: 'Feature', here: 'Garden', incoming: '' });
    // And so does the whole comparison, asked for later: the term taken away keeps its name.
    expect(planned.termLabels.feature).toMatchObject({ garden: 'Garden' });
    expect(postImportPreview('r', planned).posts.find((p) => p.title === 'Seaside cottage')?.differs).toContain('groupings');
    const plan = selectPlan(planned, 'update');
    expect(plan.problems).toEqual([]);
    expect(plan.posts.find((p) => p.title === 'Seaside cottage')?.terms.feature).toEqual([]);
    const after = imported(once, plan);
    expect(Object.values(after.collections.posts.entries).find((e) => e.title === 'Seaside cottage')?.terms).toEqual({
      amenity: ['garage', 'garden'],
      neighbourhood: ['kalk-bay']
    });
  });

  it('takes the last term of a taxonomy the site still registers off a post an update brings', async () => {
    const once = imported(state, planPostImport(state, await fromExport(HAVEN, ['post', 'property']), '2026-12-14'));
    // The amenities' terms all gone from the site, their taxonomy still registered with ACF.
    const gone = HAVEN.replace(
      /<wp:term><wp:term_id>\d+<\/wp:term_id><wp:term_taxonomy><!\[CDATA\[amenity\]\]>.*?<\/wp:term>/g,
      ''
    ).replace(/<category domain="amenity"[^>]*>.*?<\/category>/g, '');
    expect(gone).not.toContain('domain="amenity"');
    expect(gone).toContain('Amenities');
    const plan = selectPlan(planPostImport(once, await fromExport(gone, ['post', 'property']), '2026-12-14'), 'update');
    expect(plan.posts.find((p) => p.title === 'Seaside cottage')?.terms.amenity).toEqual([]);
    expect(plan.posts.find((p) => p.title === 'Harbour flat')?.terms.amenity).toEqual([]);
    const after = imported(once, plan);
    expect(Object.values(after.collections.posts.entries).find((e) => e.title === 'Harbour flat')?.terms).toEqual({
      neighbourhood: ['muizenberg']
    });
  });

  it('remembers the taxonomy of a grouping made by hand it fills, though it brings no term or grouping new', async () => {
    const once = imported(state, planPostImport(state, await fromExport(HAVEN, ['post', 'property']), '2026-12-14'));
    // The amenities as though made by hand, and the flat not imported yet.
    const byHand = structuredClone(once);
    delete byHand.collections.posts.settings.taxonomies!.amenity.wordpressTaxonomy;
    const flat = Object.values(byHand.collections.posts.entries).find((e) => e.title === 'Harbour flat')!;
    delete byHand.collections.posts.entries[flat.id];
    const plan = selectPlan(planPostImport(byHand, await fromExport(HAVEN, ['post', 'property']), '2026-12-14'), 'skip');
    expect(plan.posts.map((p) => p.title)).toEqual(['Harbour flat']);
    expect(plan.taxonomies?.amenity).toMatchObject({ label: 'Amenities', wordpressTaxonomy: 'amenity' });
    // Brought by none of the posts imported, it stays the author's own.
    const elsewhere = structuredClone(byHand);
    delete elsewhere.collections.posts.settings.taxonomies!.feature.wordpressTaxonomy;
    const skipping = selectPlan(planPostImport(elsewhere, await fromExport(HAVEN, ['post', 'property']), '2026-12-14'), 'skip');
    expect(skipping.taxonomies?.feature?.wordpressTaxonomy).toBeUndefined();
  });

  it('gives a new grouping another ID when a page is in the folder its archives would take', async () => {
    const withPage = applyOperations(state, [{ type: 'page.create', title: 'Area guide', route: '/blog/neighbourhood/guide/' }]).state;
    const plan = planPostImport(withPage, await fromExport(HAVEN, ['post', 'property']), '2026-12-14');
    expect(plan.problems).toEqual([]);
    expect(plan.taxonomies?.['neighbourhood-2']).toMatchObject({ label: 'Neighbourhoods', wordpressTaxonomy: 'neighbourhood' });
    expect(plan.taxonomies?.neighbourhood).toBeUndefined();
    const after = imported(withPage, plan);
    expect(Object.values(after.pages).some((p) => p.route === '/blog/neighbourhood/guide/')).toBe(true);
  });

  it('flags the archives of a site whose addresses were queries, which no folder names', async () => {
    const source = await fromDump(HAVEN, ['post', 'property'], [], '');
    const plan = planPostImport(state, source, '2026-12-14');
    expect(plan.archiveUnknown?.map((u) => [u.taxonomy, u.reason])).toEqual([
      ['amenity', 'the site’s address settings don’t say where it served them'],
      ['feature', 'the site’s address settings don’t say where it served them'],
      ['neighbourhood', 'the site’s address settings don’t say where it served them']
    ]);
  });

  it('leaves what the author filed by hand in groupings an update doesn’t fill from the site', async () => {
    // A region taxonomy the site serves at /region/ that no property is filed under, and two keys that make one ID.
    const SITE = exportOf('https://estate.example', [
      defined(4, 'location', 'millfield', 'Millfield'),
      defined(5, 'region', 'north', 'North'),
      defined(6, 'tax-feature', 'pool', 'Pool'),
      defined(7, 'tax_feature', 'garden', 'Garden'),
      item(
        11,
        'property',
        'Millfield house',
        'millfield-house',
        'https://estate.example/property/millfield-house/',
        '<p>Hi.</p>',
        filed('location', 'millfield', 'Millfield') + filed('tax_feature', 'garden', 'Garden')
      )
    ]);
    const rules: Array<[string, string]> = [
      [
        'rewrite_rules',
        ser({
          'suburb/([^/]+)/?$': 'index.php?location=$matches[1]',
          'region/([^/]+)/?$': 'index.php?region=$matches[1]',
          'pool/([^/]+)/?$': 'index.php?tax-feature=$matches[1]'
        })
      ]
    ];
    const plan = planPostImport(state, await fromDump(SITE, ['property'], rules), '2026-12-14');
    // The key the posts are filed under has the ID first; the region, which none is, makes no grouping.
    expect(Object.keys(plan.taxonomies ?? {})).toEqual(['categories', 'tags', 'location', 'tax-feature']);
    expect(plan.taxonomies?.['tax-feature']).toMatchObject({ wordpressTaxonomy: 'tax_feature' });
    const once = imported(state, plan);
    // The author's own groupings, by hand: Regions (the site's key, never filled from it) and Perks (another taxonomy's).
    const byHand = structuredClone(once);
    const t = byHand.collections.posts.settings.taxonomies!;
    t.region = { label: 'Regions', terms: { north: { label: 'North' } } };
    t.perks = { label: 'Perks', wordpressTaxonomy: 'perk', terms: { lift: { label: 'Lift' } } };
    const house = Object.values(byHand.collections.posts.entries).find((e) => e.title === 'Millfield house')!;
    house.terms = { ...house.terms, region: ['north'], perks: ['lift'] };
    const update = selectPlan(planPostImport(byHand, await fromDump(SITE, ['property'], rules), '2026-12-14'), 'update');
    expect(update.problems).toEqual([]);
    const after = imported(byHand, update);
    expect(Object.values(after.collections.posts.entries).find((e) => e.title === 'Millfield house')?.terms).toEqual({
      location: ['millfield'],
      'tax-feature': ['garden'],
      region: ['north'],
      perks: ['lift']
    });
    expect(after.collections.posts.settings.taxonomies?.region.wordpressTaxonomy).toBeUndefined();
  });

  it('gives a new grouping another ID when another collection’s pages are in its folder', async () => {
    const once = imported(state, planPostImport(state, await fromExport(HAVEN, ['post']), '2026-12-14'));
    // Pages of their own and no archive page, so nothing holds the folder's own address.
    const withAreas = applyOperations(once, [
      {
        type: 'collection.create',
        collectionId: 'areas',
        name: 'Areas',
        route: '/blog/amenity/rooms/',
        taxonomies: {},
        pages: { detail: true, archive: false }
      }
    ]).state;
    const plan = planPostImport(withAreas, await fromExport(HAVEN, ['post', 'property']), '2026-12-14');
    expect(plan.problems).toEqual([]);
    expect(plan.taxonomies?.['amenity-2']).toMatchObject({ label: 'Amenities', wordpressTaxonomy: 'amenity' });
    imported(withAreas, plan);
  });

  it('gives the groupings the posts are filed under room first, and names one there is no room for', async () => {
    const keys = Array.from({ length: 11 }, (_, i) => `kind${String.fromCharCode(97 + i)}`);
    const many = exportOf('https://haven.example', [
      item(
        11,
        'property',
        'Seaside cottage',
        'seaside-cottage',
        'https://haven.example/property/seaside-cottage/',
        '<p>Hi.</p>',
        keys.map((k) => filed(k, 'one', 'One')).join('')
      )
    ]);
    const plan = planPostImport(state, await fromExport(many, ['property']), '2026-12-14');
    expect(plan.problems).toEqual([]);
    // Ten of the eleven, and no room left for an empty category or tag grouping.
    expect(Object.keys(plan.taxonomies ?? {})).toEqual(keys.slice(0, 10));
    expect(plan.skipped).toContain('The posts’ Kindk: the Posts collection has as many groupings as it can, so it has no room for Kindk.');
  });
});

describe('the folder the author says a taxonomy’s archives were in (#6198)', () => {
  const TYPES = ['post', 'property'];
  /** A menu's custom link: an address typed by hand. */
  const customLink = (id: number, url: string) =>
    `<item>${field('title', 'Kalk Bay')}<wp:post_id>${id}</wp:post_id>${field('wp:status', 'publish')}${field('wp:post_type', 'nav_menu_item')}<wp:menu_order>${id}</wp:menu_order>${filed('nav_menu', 'header', 'Header')}${meta('_menu_item_type', 'custom')}${meta('_menu_item_menu_item_parent', '0')}${meta('_menu_item_object_id', String(id))}${meta('_menu_item_object', 'custom')}${meta('_menu_item_target', '')}${meta('_menu_item_url', url)}</item>`;
  const with_ = (...items: string[]) => HAVEN.replace('</channel>', `${items.join('')}</channel>`);
  const planned = async (archiveFolders?: Record<string, string>, text = HAVEN, at = state) =>
    planPostImport(at, await fromExport(text, TYPES), '2026-12-14', archiveFolders ? { archiveFolders } : {});
  const KALK_BAY = { type: 'collection', target: 'posts', term: { taxonomy: 'neighbourhood', id: 'kalk-bay' } };
  const rowOf = (plan: PostImportPlan, taxonomy: string) =>
    postImportPreview('r', plan).archiveFolders?.find((f) => f.taxonomy === taxonomy);

  it('suggests each unresolved taxonomy’s key and uses none until the author confirms it', async () => {
    const plan = await planned();
    expect(postImportPreview('r', plan).archiveFolders).toEqual([
      { taxonomy: 'amenity', label: 'Amenities', root: '/', folder: 'amenity', confirmed: false },
      { taxonomy: 'feature', label: 'Feature', root: '/', folder: 'feature', confirmed: false },
      { taxonomy: 'neighbourhood', label: 'Neighbourhoods', root: '/', folder: 'neighbourhood', confirmed: false }
    ]);
    expect(plan.archiveRedirects.map((r) => r.from)).toEqual(['/category/news/']);
  });

  it('keeps the terms’ old addresses in a confirmed folder, and sends the texts’ and menus’ links to them to the terms here', async () => {
    const text = with_(
      customLink(31, 'https://haven.example/neighbourhood/kalk-bay/'),
      customLink(32, 'https://haven.example/feature/garden/')
    );
    const plan = await planned({ neighbourhood: '/neighbourhood/', amenity: 'amenity' }, text);
    expect(plan.problems).toEqual([]);
    expect(plan.archiveRedirects).toEqual([
      { from: '/category/news/', to: '/blog/category/news/' },
      { from: '/amenity/garage/', to: '/blog/amenity/garage/' },
      { from: '/amenity/garden/', to: '/blog/amenity/garden/' },
      // Under its parents too, which the addresses may have named.
      { from: '/neighbourhood/cape-town/kalk-bay/', to: '/blog/neighbourhood/kalk-bay/' },
      { from: '/neighbourhood/kalk-bay/', to: '/blog/neighbourhood/kalk-bay/' },
      { from: '/neighbourhood/cape-town/muizenberg/', to: '/blog/neighbourhood/muizenberg/' },
      { from: '/neighbourhood/muizenberg/', to: '/blog/neighbourhood/muizenberg/' }
    ]);
    const preview = postImportPreview('r', plan);
    expect(preview.archiveRedirects.unknown?.map((u) => u.label)).toEqual(['Feature']);
    expect(preview.archiveFolders).toEqual([
      { taxonomy: 'amenity', label: 'Amenities', root: '/', folder: 'amenity', confirmed: true },
      { taxonomy: 'feature', label: 'Feature', root: '/', folder: 'feature', confirmed: false },
      { taxonomy: 'neighbourhood', label: 'Neighbourhoods', root: '/', folder: 'neighbourhood', confirmed: true }
    ]);
    expect(links(plan.posts.find((p) => p.title === 'A local guide')!.body)).toEqual([KALK_BAY]);
    // The menu's typed address goes to the term; one in a folder no one confirmed stays the old site's.
    expect(plan.menus![0].items.map((i) => i.link)).toEqual([
      KALK_BAY,
      KALK_BAY,
      { type: 'url', target: 'https://haven.example/feature/garden/' }
    ]);
    // The migration record names each as a term's.
    expect(
      plan.archiveSeen?.filter((a) => a.kind === 'term' && a.termId === 'kalk-bay').map((a) => [a.address, a.taxonomy, a.status])
    ).toEqual([
      ['/neighbourhood/cape-town/kalk-bay/', 'neighbourhood', 'redirect'],
      ['/neighbourhood/kalk-bay/', 'neighbourhood', 'redirect']
    ]);
    const after = imported(state, plan);
    expect(after.site.redirects?.map((r) => r.from)).toEqual(expect.arrayContaining(['/neighbourhood/kalk-bay/', '/amenity/garden/']));
    // Imported again, they are there already.
    const again = await planned({ neighbourhood: 'neighbourhood', amenity: 'amenity' }, text, after);
    expect(again.archiveRedirects).toEqual([]);
    expect(rowOf(again, 'neighbourhood')).toMatchObject({ confirmed: true });
    expect(again.archiveSeen?.find((a) => a.address === '/neighbourhood/kalk-bay/')?.status).toBe('existing');
  });

  it('uses the folder confirmed, whatever the key is, of a review’s kept copy of the site', async () => {
    const site = readWxr(HAVEN, 'export.xml');
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    const source = await wordpressSource(kept, { label: 'export.xml', pictures: lookup(), pages, postTypes: TYPES, readFrom: 'export' });
    const plan = planPostImport(state, source, '2026-12-14', { archiveFolders: { neighbourhood: 'places/area' } });
    expect(plan.archiveRedirects.map((r) => r.from)).toEqual([
      '/category/news/',
      '/places/area/cape-town/kalk-bay/',
      '/places/area/kalk-bay/',
      '/places/area/cape-town/muizenberg/',
      '/places/area/muizenberg/'
    ]);
    // The guide's link is to another folder, so to no term.
    expect(links(plan.posts.find((p) => p.title === 'A local guide')!.body)[0].type).toBe('url');
  });

  it('works for a site whose addresses were queries when its database was saved', async () => {
    const source = await fromDump(HAVEN, TYPES, [], '');
    const plan = planPostImport(state, source, '2026-12-14', { archiveFolders: { neighbourhood: 'neighbourhood' } });
    expect(plan.archiveRedirects.map((r) => r.from)).toContain('/neighbourhood/kalk-bay/');
    expect(plan.archiveUnknown?.map((u) => u.taxonomy)).toEqual(['amenity', 'feature']);
    expect(links(plan.posts.find((p) => p.title === 'A local guide')!.body)).toEqual([KALK_BAY]);
  });

  it('never takes a link to a confirmed folder’s term as showing where the categories were', async () => {
    // A category of the neighbourhood's slug too, which the guide's link alone would place at /neighbourhood/.
    const text = HAVEN.replace(
      filed('category', 'news', 'News') + filed('neighbourhood', 'kalk-bay', 'Kalk Bay'),
      filed('category', 'kalk-bay', 'Kalk Bay') + filed('neighbourhood', 'kalk-bay', 'Kalk Bay')
    );
    expect((await planned(undefined, text)).archiveRedirects.map((r) => r.from)).toEqual(['/neighbourhood/kalk-bay/']);
    const plan = await planned({ neighbourhood: 'neighbourhood' }, text);
    expect(rowOf(plan, 'neighbourhood')).toMatchObject({ confirmed: true });
    expect(plan.archiveRedirects.find((r) => r.from === '/neighbourhood/kalk-bay/')?.to).toBe('/blog/neighbourhood/kalk-bay/');
    expect(plan.archiveRedirects.find((r) => r.from === '/category/kalk-bay/')?.to).toBe('/blog/category/kalk-bay/');
    expect(links(plan.posts.find((p) => p.title === 'A local guide')!.body)).toEqual([KALK_BAY]);
  });

  it('refuses a folder that can’t be one, or that something else had, saying why', async () => {
    const refused = async (archiveFolders: Record<string, string>, at = state, text = HAVEN) => {
      const plan = await planned(archiveFolders, text, at);
      const row = rowOf(plan, 'neighbourhood')!;
      // Nothing of it is used, and the import goes ahead without it.
      expect(plan.problems).toEqual([]);
      expect(row.confirmed).toBe(false);
      expect(plan.archiveRedirects.filter((r) => r.to.startsWith('/blog/neighbourhood/'))).toEqual([]);
      expect(plan.archiveUnknown?.map((u) => u.taxonomy)).toContain('neighbourhood');
      expect(links(plan.posts.find((p) => p.title === 'A local guide')!.body)[0].type).toBe('url');
      return row.problem;
    };
    const one = (folder: string, at = state) => refused({ neighbourhood: folder }, at);
    expect(await one('')).toBe('Write the folder alone, such as topics.');
    for (const bad of ['https://haven.example/neighbourhood/', 'a//b', '../area', 'area?x=1', 'con', 'a/b/c/d/e/f/g'])
      expect(await one(bad), bad).toMatch(/\.$/);
    // The old site's other archives, one inside a category's included.
    expect(await one('category')).toBe('It is the folder of the old site’s category archives.');
    expect(await one('category/area')).toBe('It is the folder of the old site’s category archives.');
    expect(await one('author')).toBe('It is the folder of the old site’s author archives.');
    expect(await refused({ neighbourhood: 'place', amenity: 'place' })).toBe(
      'Amenities can’t have been there too, so give each its own folder.'
    );
    // A post's own address, the posts', and a page's, on the old site or here.
    expect(await one('a-local-guide')).toBe('It is the old address of the post “A local guide”.');
    expect(await one('property')).toBe('The old site had the post “Seaside cottage” in it.');
    const about = Object.values(state.pages).find((p) => p.route !== '/')!;
    expect(await one(about.route.slice(1, -1))).toMatch(/^It is the address of /);
    // The collection, and another grouping's archives there.
    expect(await one('blog')).toBe('It is the address of the Posts collection.');
    expect(await one('blog/amenity')).toBe('It is the address of the Posts collection’s archive pages.');
  });

  it('counts only folders the old site is known to have had, or the import keeps addresses in', async () => {
    const problem = async (source: ParsedSource, folder: string, at = state) =>
      rowOf(planPostImport(at, source, '2026-12-14', { archiveFolders: { neighbourhood: folder } }), 'neighbourhood')?.problem;
    // No post is tagged, so nothing is at the folder only guessed for tags; one that is takes it.
    expect(await problem(await fromExport(HAVEN, TYPES), 'tag')).toBeUndefined();
    const tagged = HAVEN.replace(filed('category', 'news', 'News'), filed('category', 'news', 'News') + filed('post_tag', 'sea', 'Sea'));
    expect(await problem(await fromExport(tagged, TYPES), 'tag')).toBe('It is the folder of the old site’s tag archives.');
    // A database that says the addresses were queries had no category folder at all.
    expect(await problem(await fromDump(HAVEN, TYPES, [], ''), 'category')).toBeUndefined();
    // One author's archive is in the authors' folder.
    expect(await problem(await fromExport(HAVEN, TYPES), 'author/sam')).toBe('It is the folder of the old site’s author archives.');
    // The posts page, as any other, has the addresses straight above and at its own.
    const listed = { ...(await fromExport(HAVEN, TYPES)), postsPage: { id: '50', oldPath: '/places/news/' } };
    expect(await problem(listed, 'places/news')).toBe('It is the old address of the page “Posts page”.');
    expect(await problem(listed, 'places')).toBe('The old site had the page “Posts page” in it.');
  });

  it('refuses a folder whose terms’ addresses another archive’s could be, and no other', async () => {
    const rule = (key: string, at: string) => ser({ [`${at}/([^/]+)/?$`]: `index.php?${key}=$matches[1]` });
    const asked = async (folder: string, rules: string) =>
      rowOf(
        planPostImport(state, await fromDump(HAVEN, TYPES, [['rewrite_rules', rules]]), '2026-12-14', {
          archiveFolders: { neighbourhood: folder }
        }),
        'neighbourhood'
      );
    // /places/city/garden/ is an amenity's, and would be a neighbourhood's under a parent "city".
    expect((await asked('places', rule('amenity', 'places/city')))?.problem).toBe('It is the folder of the old site’s Amenities archives.');
    expect((await asked('areas', rule('amenity', 'places/city')))?.confirmed).toBe(true);
    // An author's archive's later pages (/author/sam/page/2/) are theirs, and nothing else so deep is.
    for (const paged of ['author/sam/page', 'Author/sam/Page'])
      expect(rowOf(await planned({ neighbourhood: paged }), 'neighbourhood')?.problem).toBe(
        'It is the folder of the old site’s author archives.'
      );
    const deeper = await planned({ neighbourhood: 'author/sam/awards' });
    expect(rowOf(deeper, 'neighbourhood')).toMatchObject({ confirmed: true });
  });

  it('checks a folder again once refusing another shows where the categories were', async () => {
    // The refused folder's link is to a category of the slug an amenity has too.
    const text = HAVEN.replace(filed('category', 'news', 'News'), filed('category', 'garden', 'Garden'))
      .replace(field('wp:category_nicename', 'news'), field('wp:category_nicename', 'garden'))
      .replace('https://haven.example/neighbourhood/kalk-bay/', 'https://haven.example/a-local-guide/north/garden/');
    const plan = await planned({ amenity: 'a-local-guide', neighbourhood: 'a-local-guide/north' }, text);
    expect(rowOf(plan, 'amenity')?.problem).toBe('It is the old address of the post “A local guide”.');
    expect(rowOf(plan, 'neighbourhood')?.problem).toBe('It is the folder of the old site’s category archives.');
  });

  it('checks only a folder’s form before the planner, which knows where the old site was', () => {
    expect(archiveFolderProblem('assets')).toBeNull();
    expect(archiveFolderProblem('a/b/c/d/e/f')).toBeNull();
    for (const bad of ['a/b/c/d/e/f/g', 'a//b', 'area?x=1']) expect(archiveFolderProblem(bad), bad).not.toBeNull();
    expect(archiveFolderProblem('')).toBe('Write the folder alone, such as topics.');
  });

  it('still reads where the categories were from a link to a folder it refuses', async () => {
    const text = HAVEN.replace(
      filed('category', 'news', 'News') + filed('neighbourhood', 'kalk-bay', 'Kalk Bay'),
      filed('category', 'kalk-bay', 'Kalk Bay') + filed('neighbourhood', 'kalk-bay', 'Kalk Bay')
    );
    const plain = await planned(undefined, text);
    const plan = await planned({ neighbourhood: 'neighbourhood', amenity: 'neighbourhood' }, text);
    expect(plan.archiveFolders?.filter((f) => f.problem).map((f) => f.taxonomy)).toEqual(['amenity', 'neighbourhood']);
    expect(plan.archiveRedirects).toEqual(plain.archiveRedirects);
  });

  it('takes an address in a confirmed folder as a term’s only where the term’s archive could have been', async () => {
    const to = (path: string) => `<p><a href="https://haven.example/neighbourhood/${path}/">There</a></p>`;
    const at = (path: string) => HAVEN.replace('<p>Near the harbour.</p>', to(path));
    const linkIn = async (path: string) =>
      links((await planned({ neighbourhood: 'neighbourhood' }, at(path))).posts.find((p) => p.title === 'Seaside cottage')!.body)[0];
    expect(await linkIn('cape-town/kalk-bay')).toEqual(KALK_BAY);
    expect((await linkIn('events/kalk-bay')).type).toBe('url');
  });

  it('leaves an address a post had to the post', async () => {
    const moved = 'https://haven.example/neighbourhood/cape-town/kalk-bay/';
    const text = with_(customLink(31, moved)).replace('https://haven.example/property/harbour-flat/', moved);
    const plan = await planned({ neighbourhood: 'neighbourhood' }, text);
    expect(plan.archiveRedirects.map((r) => r.from)).not.toContain('/neighbourhood/cape-town/kalk-bay/');
    expect(plan.archiveRedirects.map((r) => r.from)).toContain('/neighbourhood/kalk-bay/');
    expect(plan.menus![0].items.at(-1)!.link).not.toEqual(KALK_BAY);
    // Nor once it is here, its address changed to that one since.
    const after = imported(state, await planned());
    const again = await planned({ neighbourhood: 'neighbourhood' }, text, after);
    expect(again.archiveRedirects.map((r) => r.from)).not.toContain('/neighbourhood/cape-town/kalk-bay/');
  });

  it('takes the folder the grouping’s own archives have here, which need no redirect', async () => {
    const plan = await planned({ neighbourhood: 'blog/neighbourhood' });
    expect(rowOf(plan, 'neighbourhood')).toMatchObject({ confirmed: true });
    expect(plan.archiveSeen?.find((a) => a.address === '/blog/neighbourhood/kalk-bay/')?.status).toBe('matched');
    expect(plan.archiveRedirectsLost).toEqual([]);
  });

  it('offers nothing for a grouping whose folder the database gave, and changes nothing of it', async () => {
    const rules = ser({ 'suburb/([^/]+)/?$': 'index.php?neighbourhood=$matches[1]' });
    const source = () => fromDump(HAVEN, TYPES, [['rewrite_rules', rules]]);
    const plan = planPostImport(state, await source(), '2026-12-14', { archiveFolders: { neighbourhood: 'neighbourhood' } });
    expect(plan.archiveFolders?.map((f) => f.taxonomy)).toEqual(['amenity', 'feature']);
    expect(plan.archiveRedirects).toEqual(planPostImport(state, await source(), '2026-12-14').archiveRedirects);
    expect(plan.archiveRedirects.map((r) => r.from)).toContain('/suburb/kalk-bay/');
    // Nor may another be said to have been there.
    const twin = planPostImport(state, await source(), '2026-12-14', { archiveFolders: { amenity: 'suburb' } });
    expect(rowOf(twin, 'amenity')?.problem).toBe('It is the folder of the old site’s Neighbourhoods archives.');
  });
});

describe('the old addresses of a site’s own taxonomies (#6153)', () => {
  it.each(['', '/news'])('keeps at most as many as an import keeps of any old addresses, after the posts’ (at “%s”)', async (home) => {
    const keys = ['area', 'block', 'court', 'dock', 'estate', 'field'];
    const slugs = Array.from({ length: 200 }, (_, i) => `t${i}`);
    // Four properties, each filed under a quarter of every taxonomy's 200 terms.
    const SITE = exportOf(`https://haven.example${home}`, [
      ...[0, 1, 2, 3].map((n) =>
        item(
          40 + n,
          'property',
          `Lot ${n}`,
          `lot-${n}`,
          `https://haven.example${home}/property/lot-${n}/`,
          '<p>Hi.</p>',
          keys.flatMap((k) => slugs.slice(n * 50, n * 50 + 50).map((s) => filed(k, s, `${k} ${s}`))).join('')
        )
      )
    ]);
    // The properties' own rule too, which places their old addresses in a database's dump (#6154).
    const rules = ser({
      'property/([^/]+)(?:/([0-9]+))?/?$': 'index.php?property=$matches[1]&page=$matches[2]',
      ...Object.fromEntries(keys.map((k) => [`${k}/([^/]+)/?$`, `index.php?${k}=$matches[1]`]))
    });
    const plan = planPostImport(state, await fromDump(SITE, ['property'], [['rewrite_rules', rules]]), '2026-12-14');
    expect(plan.problems).toEqual([]);
    const moved = plan.posts.filter((p) => p.redirectFrom).length;
    expect(moved).toBe(4);
    // The first thousand less the posts' are kept; the rest are named as past the budget.
    expect(plan.archiveRedirects).toHaveLength(MAX_IMPORT_REDIRECTS - moved);
    expect(plan.archiveRedirects[0].from).toBe(`${home}/area/t0/`);
    const past = plan.archiveRedirectsLost.filter(
      (r) => r.reason === `an import keeps at most ${MAX_IMPORT_REDIRECTS} old addresses working`
    );
    expect(past).toHaveLength(keys.length * slugs.length - (MAX_IMPORT_REDIRECTS - moved));
    expect(past.at(-1)?.from).toBe(`${home}/field/t199/`);
    // A site in a folder sets its lost addresses aside, for a Public URL to bring back; never those past the budget.
    const pastFrom = new Set(past.map((r) => r.from));
    expect((plan.archiveAsides ?? []).filter((r) => pastFrom.has(r.from))).toEqual([]);
  });

  it('sets aside no more than that of the addresses a website can’t redirect from, which it keeps for later', async () => {
    const keys = ['area', 'block', 'court', 'dock', 'estate', 'field'];
    // Each term's slug longer than a part of an old address can be, so its address is set aside, never redirected.
    const slug = (i: number) => `t${i}-`.padEnd(61, 'x');
    const SITE = exportOf('https://haven.example/news', [
      ...[0, 1, 2, 3].map((n) =>
        item(
          40 + n,
          'property',
          `Lot ${n}`,
          `lot-${n}`,
          `https://haven.example/news/property/lot-${n}/`,
          '<p>Hi.</p>',
          keys.flatMap((k) => Array.from({ length: 50 }, (_, i) => filed(k, slug(n * 50 + i), `${k} ${n * 50 + i}`))).join('')
        )
      )
    ]);
    const rules = ser(Object.fromEntries(keys.map((k) => [`${k}/([^/]+)/?$`, `index.php?${k}=$matches[1]`])));
    const placed = { ...state, site: { ...state.site, baseUrl: 'https://haven.example/news' } };
    const plan = planPostImport(placed, await fromDump(SITE, ['property'], [['rewrite_rules', rules]]), '2026-12-14');
    expect(plan.archiveRedirects).toEqual([]);
    expect(plan.archiveRedirectsLost.length).toBe(keys.length * 200);
    expect(plan.archiveAsides!.length + plan.posts.filter((p) => p.redirectFrom).length).toBe(MAX_IMPORT_REDIRECTS);
  });

  it('sets aside no more than that for a website published in another folder', async () => {
    const keys = ['area', 'block', 'court', 'dock', 'estate', 'field'];
    const SITE = exportOf('https://haven.example/news', [
      item(
        40,
        'property',
        'Lot',
        'lot',
        'https://haven.example/news/property/lot/',
        '<p>Hi.</p>',
        keys.flatMap((k) => Array.from({ length: 50 }, (_, i) => filed(k, `t${i}`, `${k} t${i}`))).join('')
      ),
      ...[1, 2, 3].map((n) =>
        item(
          40 + n,
          'property',
          `Lot ${n}`,
          `lot-${n}`,
          `https://haven.example/news/property/lot-${n}/`,
          '<p>Hi.</p>',
          keys.flatMap((k) => Array.from({ length: 50 }, (_, i) => filed(k, `t${n * 50 + i}`, `${k} t${n * 50 + i}`))).join('')
        )
      )
    ]);
    const rules = ser(Object.fromEntries(keys.map((k) => [`${k}/([^/]+)/?$`, `index.php?${k}=$matches[1]`])));
    const elsewhere = { ...state, site: { ...state.site, baseUrl: 'https://haven.example/preview' } };
    const plan = planPostImport(elsewhere, await fromDump(SITE, ['property'], [['rewrite_rules', rules]]), '2026-12-14');
    // Every old address is outside the folder the website is published in: kept aside, up to the budget.
    expect(plan.archiveRedirects).toEqual([]);
    expect(plan.archiveAsides).toHaveLength(MAX_IMPORT_REDIRECTS);
    expect(plan.archiveAsides?.some((r) => r.from === '/news/field/t199/')).toBe(false);
  });
});

describe('a term’s old address a post already here now has (#6153)', () => {
  it('goes on to the term’s archive, at its parents’ address or its own, and the update goes ahead', async () => {
    const at = (terms: string) =>
      exportOf('https://haven.example', [
        defined(70, 'region', 'north', 'North'),
        defined(71, 'region', 'market', 'Market', 'north'),
        item(60, 'post', 'Market report', 'market', 'https://haven.example/market/', '<p>Hi.</p>', terms)
      ]);
    const rules: Array<[string, string]> = [['rewrite_rules', ser({ 'regions/(.+?)/?$': 'index.php?region=$matches[1]' })]];
    const once = imported(state, planPostImport(state, await fromDump(at(''), ['post'], rules), '2026-12-14'));
    // Its permalink moved into the folder the site's regions are served from, where a region's own slug is too.
    const again = await fromDump(at(filed('region', 'market', 'Market')), ['post'], rules, '/regions/%postname%/');
    const planned = planPostImport(once, again, '2026-12-14');
    const post = planned.posts.find((p) => p.title === 'Market report')!;
    expect(post.redirectFrom).toBeUndefined();
    expect(post.lostReason).toBe('it is the old address of a term’s archive the import keeps');
    const plan = selectPlan(planned, 'update');
    expect(plan.updateProblems).toEqual([]);
    const after = imported(once, plan);
    const to = (from: string) => after.site.redirects?.filter((r) => r.from === from).map((r) => r.to);
    expect(to('/regions/market/')).toEqual(['/blog/region/market/']);
    expect(to('/regions/north/market/')).toEqual(['/blog/region/market/']);
  });
});

describe('a site’s own taxonomy past the most terms a grouping takes (#6153)', () => {
  it('keeps the terms with room and leaves the rest off the posts, never stopping the import', async () => {
    // Five posts, each filed under 50 suburbs of their own: 250, past the 200 a grouping takes.
    const SITE = exportOf('https://haven.example', [
      ...[0, 1, 2, 3, 4].map((n) =>
        item(
          50 + n,
          'post',
          `Market report ${n}`,
          `market-report-${n}`,
          `https://haven.example/market-report-${n}/`,
          '<p>Hi.</p>',
          Array.from({ length: 50 }, (_, i) => filed('suburb', `s${n * 50 + i}`, `Suburb ${n * 50 + i}`)).join('')
        )
      ),
      // And a header menu's link to one of the suburbs there's no room for (the dump numbers its terms from 1).
      defined(900, 'suburb', 's249', 'Suburb 249'),
      menuItem(901, 1, 'suburb', 1)
    ]);
    const rules = ser({ 'suburb/([^/]+)/?$': 'index.php?suburb=$matches[1]' });
    const plan = planPostImport(state, await fromDump(SITE, ['post'], [['rewrite_rules', rules]]), '2026-12-14');
    expect(plan.problems).toEqual([]);
    expect(plan.updateProblems).toEqual([]);
    expect(plan.skipped).toContain(
      'The posts’ Suburb: a grouping can have at most 200 terms, so 50 of the 250 new ones the posts bring are left off them, and their old addresses aren’t kept.'
    );
    expect(Object.keys(plan.taxonomies?.suburb.terms ?? {})).toHaveLength(200);
    expect(plan.posts.map((p) => p.terms.suburb?.length ?? 0)).toEqual([50, 50, 50, 50, 0]);
    expect(plan.menus![0].items[0].why).toBe('its term (Suburb 249) is one its grouping has no room for');
    expect(plan.archiveRedirects.filter((r) => r.from.startsWith('/suburb/'))).toHaveLength(200);
    const after = imported(state, plan);
    expect(Object.keys(after.collections.posts.settings.taxonomies?.suburb.terms ?? {})).toHaveLength(200);

    // Updated after the first post moved to a suburb there's no room for, and the second to one it has and one there's
    // no room for: the first keeps the suburbs it has here, the second gets the one with room, and the last post's 50
    // are still left out.
    const block = (n: number) => Array.from({ length: 50 }, (_, i) => filed('suburb', `s${n * 50 + i}`, `Suburb ${n * 50 + i}`)).join('');
    const moved = SITE.replace(block(0), filed('suburb', 's999', 'Suburb 999')).replace(
      block(1),
      filed('suburb', 's50', 'Suburb 50') + filed('suburb', 's998', 'Suburb 998')
    );
    expect(moved).not.toBe(SITE);
    const update = selectPlan(planPostImport(after, await fromDump(moved, ['post'], [['rewrite_rules', rules]]), '2026-12-14'), 'update');
    expect(update.problems).toEqual([]);
    expect(update.updateProblems).toEqual([]);
    expect(update.skipped).toContain(
      'The posts’ Suburb: a grouping can have at most 200 terms, so 52 new ones that updating the posts already here would bring are left out.'
    );
    const here = (at: ProjectState, title: string) => Object.values(at.collections.posts.entries).find((e) => e.title === title);
    expect(update.posts.find((p) => p.title === 'Market report 0')?.terms.suburb).toEqual(here(after, 'Market report 0')?.terms?.suburb);
    expect(Object.keys(update.taxonomies?.suburb.terms ?? after.collections.posts.settings.taxonomies?.suburb.terms ?? {})).toHaveLength(
      200
    );
    const again = imported(after, update);
    expect(here(again, 'Market report 0')?.terms?.suburb).toHaveLength(50);
    expect(here(again, 'Market report 1')?.terms?.suburb).toEqual(['s50']);
  });
});

describe('what a site says of its own taxonomies (#6153)', () => {
  it('reads a taxonomy’s archive folder from the first rule WordPress follows for it, and none it can’t be sure of', () => {
    const taxonomies = new Set(['location', 'tax_feature', 'region', 'zone']);
    const rules = ser({
      // The folder the front and `index.php/` make part of.
      '^blog/suburb/([^/]+)/?$': 'index.php?location=$matches[1]',
      // Two folders for one taxonomy: which its links name can't be told.
      'region/([^/]+)/?$': 'index.php?region=$matches[1]',
      'area/([^/]+)/?$': 'index.php?taxonomy=region&term=$matches[1]',
      // A folder an earlier rule took is never a later one's.
      'blog/suburb/([^/]+)/?$': 'index.php?zone=$matches[1]',
      // A query variable that isn't a taxonomy's key, and a folder with a pattern in it.
      'perks/([^/]+)/?$': 'index.php?feature=$matches[1]',
      'fe.ture/([^/]+)/?$': 'index.php?tax_feature=$matches[1]',
      'category/(.+?)/?$': 'index.php?category_name=$matches[1]'
    });
    expect([...rewriteArchives(rules, taxonomies)]).toEqual([['location', { folder: 'blog/suburb', hierarchical: false }]]);
    expect([...rewriteArchives('', taxonomies)]).toEqual([]);
    expect([...rewriteArchives('not serialized', taxonomies)]).toEqual([]);
    expect([
      ...rewriteArchives(ser({ 'index.php/feature/(.+?)/?$': 'index.php?taxonomy=tax_feature&term=$matches[1]' }), taxonomies)
    ]).toEqual([['tax_feature', { folder: 'index.php/feature', hierarchical: true }]]);
  });

  it('reads the names and visibility ACF and CPT UI registered a taxonomy with, ACF’s first, never a disabled one or WordPress’s own', () => {
    const acf = (status: string, settings: Record<string, unknown>, title = 'Title'): WordPressItem => ({
      id: '1',
      type: 'acf-taxonomy',
      status,
      password: false,
      date: '',
      dateGmt: '',
      modified: '',
      modifiedGmt: '',
      slug: 'taxonomy_1',
      parent: '',
      menuOrder: 0,
      title,
      content: ser(settings),
      excerpt: '',
      author: '',
      link: '',
      terms: [],
      meta: postMeta([])
    });
    const registered = registeredTaxonomies(
      [
        acf('publish', { taxonomy: 'neighbourhood', labels: { name: 'Neighbourhoods' } }),
        acf('publish', { taxonomy: 'amenity', labels: {} }, 'Amenities'),
        acf('acf-disabled', { taxonomy: 'zone', labels: { name: 'Zones' } }),
        acf('publish', { taxonomy: 'region', labels: { name: 'Regions' }, active: false }),
        acf('publish', { taxonomy: 'category', labels: { name: 'Sections' } }),
        // ACF keeps its switches as booleans: a taxonomy only the admin uses, and one public but not queryable (#6209).
        acf('publish', { taxonomy: 'editorial_review', labels: { name: 'Editorial review' }, public: false, publicly_queryable: false }),
        acf('publish', { taxonomy: 'shelf', labels: { name: 'Shelves' }, public: true, publicly_queryable: false }),
        acf('publish', { taxonomy: 'mood', labels: { name: 'Moods' }, public: false, publicly_queryable: true })
      ],
      ser({
        neighbourhood: { label: 'Areas' },
        tax_feature: { label: '<b>Features</b>' },
        post_translations: { label: 'Translations' },
        // CPT UI keeps them as words; `publicly_queryable` follows `public` when an older one has none.
        workflow: { label: 'Workflow', public: 'false' },
        stage: { label: 'Stages', public: 'false', publicly_queryable: 'true' },
        unnamed: { public: 'true' }
      })
    );
    expect([...registered]).toEqual([
      ['neighbourhood', { label: 'Neighbourhoods' }],
      ['amenity', { label: 'Amenities' }],
      ['editorial_review', { label: 'Editorial review', private: true }],
      ['shelf', { label: 'Shelves', private: true }],
      ['mood', { label: 'Moods' }],
      ['tax_feature', { label: 'Features' }],
      ['workflow', { label: 'Workflow', private: true }],
      ['stage', { label: 'Stages' }],
      ['unnamed', {}]
    ]);
  });

  it('keeps a taxonomy called language only where the site registered it, and Polylang keeps no translations', async () => {
    const course = (extra = '', registered = true) =>
      exportOf('https://haven.example', [
        item(
          11,
          'property',
          'Seaside cottage',
          'seaside-cottage',
          'https://haven.example/property/seaside-cottage/',
          '<p>Hi.</p>',
          filed('language', 'xhosa', 'Xhosa') + extra
        ),
        ...(registered ? [acfTaxonomy(20, 'language', 'Languages taught')] : [])
      ]);
    const own = await fromExport(course(), ['property']);
    expect(own.posts[0].customTerms).toEqual({ language: [{ label: 'Xhosa', slug: 'xhosa' }] });
    expect(own.taxonomies?.map((t) => t.label)).toEqual(['Languages taught']);
    // Polylang's: a post's translations, or a posts-only export with nothing but the language.
    for (const polylang of [course(filed('post_translations', 'pll_5f2a', 'pll_5f2a')), course('', false)]) {
      const read = await fromExport(polylang, ['property']);
      expect(read.posts[0].customTerms).toBeUndefined();
      expect(read.taxonomies).toBeUndefined();
    }
    // Polylang's languages and translated terms defined as terms of their own say so too.
    for (const marker of [defined(40, 'term_language', 'pll_en', 'English'), defined(41, 'term_translations', 'pll_7c', 'pll_7c')])
      expect((await fromExport(course().replace('<item>', `${marker}<item>`), ['property'])).posts[0].customTerms).toBeUndefined();
    // And a database whose Polylang is active, whatever registered a taxonomy of that name (#6172).
    const registered = await fromDump(course(), ['property'], []);
    expect(registered.posts[0].customTerms).toEqual({ language: [{ label: 'Xhosa', slug: 'xhosa' }] });
    const active = await fromDump(course(), ['property'], [['active_plugins', ser(['polylang/polylang.php'])]]);
    expect(active.posts[0].customTerms).toBeUndefined();
    expect(active.taxonomies).toBeUndefined();
  });

  it('names a taxonomy no registration names from its key, and WooCommerce’s as the shop does', () => {
    expect(['tax_feature', 'neighbourhood', 'product_cat', 'product_tag', 'pa_colour', 'pa_shoe_size', 'pa_'].map(taxonomyLabel)).toEqual([
      'Tax feature',
      'Neighbourhood',
      'Product categories',
      'Product tags',
      'Colour',
      'Shoe size',
      'Pa'
    ]);
  });

  it('makes a term’s path from its parents within its own taxonomy', () => {
    const terms: WordPressTerm[] = [
      { id: '1', taxonomy: 'location', slug: 'western-cape', name: 'Western Cape' },
      { id: '2', taxonomy: 'location', slug: 'cape-town', name: 'Cape Town', parent: '1' },
      { id: '3', taxonomy: 'location', slug: 'kalk-bay', name: 'Kalk Bay', parent: '2' },
      { id: '4', taxonomy: 'category', slug: 'news', name: 'News', parent: '1' }
    ];
    expect(termPaths(terms, 'location')).toEqual({ 'cape-town': 'western-cape/cape-town', 'kalk-bay': 'western-cape/cape-town/kalk-bay' });
    expect(termPaths(terms, 'category')).toEqual({});
  });
});

/** ACF's record of a taxonomy with its switches: `queryable` false keeps its terms from public pages. */
const acfTaxonomyWith = (id: number, key: string, name: string, queryable: boolean) =>
  item(
    id,
    'acf-taxonomy',
    name,
    `taxonomy_${key}`,
    '',
    ser({ taxonomy: key, labels: { name, singular_name: name }, active: true, public: queryable, publicly_queryable: queryable })
  );

/**
 * A site with an `editorial_review` taxonomy only the admin uses (#6209): two posts filed under its terms, one under a
 * neighbourhood too, and a header menu linking to one of its terms. `queryable` is what ACF registered it with.
 */
const REVIEWED = (queryable: boolean) =>
  exportOf('https://haven.example', [
    defined(4, 'neighbourhood', 'kalk-bay', 'Kalk Bay'),
    defined(5, 'editorial_review', 'legal-hold', 'Legal hold'),
    defined(6, 'editorial_review', 'embargoed', 'Embargoed'),
    defined(10, 'nav_menu', 'header', 'Header'),
    item(
      11,
      'post',
      'Harbour news',
      'harbour-news',
      'https://haven.example/harbour-news/',
      '<p>Hi.</p>',
      filed('neighbourhood', 'kalk-bay', 'Kalk Bay') +
        filed('editorial_review', 'legal-hold', 'Legal hold') +
        filed('editorial_review', 'embargoed', 'Embargoed')
    ),
    item(
      12,
      'post',
      'Quiet week',
      'quiet-week',
      'https://haven.example/quiet-week/',
      '<p>Hi.</p>',
      filed('editorial_review', 'legal-hold', 'Legal hold')
    ),
    acfTaxonomy(20, 'neighbourhood', 'Neighbourhoods'),
    acfTaxonomyWith(21, 'editorial_review', 'Editorial review', queryable),
    menuItem(30, 1, 'editorial_review', 5)
  ]);

describe('a WordPress site’s private taxonomies (#6209)', () => {
  const LEFT_OUT =
    '2 terms of Editorial review (“Embargoed” and “Legal hold”): the old site kept them private, and here each would get a public page.';

  it('leaves out the terms of a taxonomy ACF registered as private, and says so in the review', async () => {
    const site = readWxr(REVIEWED(false), 'export.xml');
    expect(site.taxonomies).toEqual([
      { key: 'editorial_review', label: 'Editorial review', public: false },
      { key: 'neighbourhood', label: 'Neighbourhoods', public: true }
    ]);
    const source = await fromExport(REVIEWED(false), ['post']);
    const [news, quiet] = source.posts;
    expect(news.customTerms).toEqual({ neighbourhood: [{ label: 'Kalk Bay', slug: 'kalk-bay' }] });
    expect(quiet.customTerms).toBeUndefined();
    expect(source.taxonomies?.map((t) => t.key)).toEqual(['neighbourhood']);
    // Still one of the site's own, so an update takes its terms off a post an earlier import filed under them.
    expect(source.ownTaxonomyKeys).toEqual(['editorial_review', 'neighbourhood']);
    expect(source.skipped).toContain(LEFT_OUT);
    // The menu's link to one of its terms has no archive here to reach.
    expect(source.menus?.[0].items[0].target).toEqual({
      kind: 'lost',
      why: 'it links to a grouping the old site kept private, which the import doesn’t bring'
    });
    const plan = planPostImport(state, source, '2026-12-14');
    expect(plan.problems).toEqual([]);
    expect(Object.keys(plan.taxonomies ?? {})).toEqual(['categories', 'tags', 'neighbourhood']);
    const preview = postImportPreview('r', plan);
    expect(preview.skipped).toContain(LEFT_OUT);
    expect(preview.newTerms.groupings).toEqual([{ label: 'Neighbourhoods', terms: ['Kalk Bay'] }]);
    expect(preview.archiveRedirects.unknown?.map((u) => u.label)).toEqual(['Neighbourhoods']);
    const after = imported(state, plan);
    expect(Object.keys(after.collections.posts.settings.taxonomies ?? {})).not.toContain('editorial-review');
  });

  it('keeps the terms of one registered as public', async () => {
    const source = await fromExport(REVIEWED(true), ['post']);
    expect(source.posts[1].customTerms).toEqual({ editorial_review: [{ label: 'Legal hold', slug: 'legal-hold' }] });
    expect(source.skipped).not.toContain(LEFT_OUT);
    expect(source.taxonomies?.find((t) => t.key === 'editorial_review')).toEqual({
      key: 'editorial_review',
      label: 'Editorial review',
      unknown: 'the export doesn’t say where the old site served them'
    });
  });

  it('takes a now-private taxonomy’s terms off the posts an update brings', async () => {
    const once = imported(state, planPostImport(state, await fromExport(REVIEWED(true), ['post']), '2026-12-14'));
    expect(Object.values(once.collections.posts.entries).find((e) => e.title === 'Quiet week')?.terms).toEqual({
      'editorial-review': ['legal-hold']
    });
    const plan = selectPlan(planPostImport(once, await fromExport(REVIEWED(false), ['post']), '2026-12-14'), 'update');
    expect(plan.problems).toEqual([]);
    expect(plan.posts.find((p) => p.title === 'Quiet week')?.terms['editorial-review']).toEqual([]);
    expect(plan.posts.find((p) => p.title === 'Harbour news')?.terms).toMatchObject({
      neighbourhood: ['kalk-bay'],
      'editorial-review': []
    });
  });

  it('reads CPT UI’s private taxonomies from a database, and says when the site can’t tell, with its rules’ hint', async () => {
    const DESK = REVIEWED(true)
      .replace(/<item><title><!\[CDATA\[Editorial review\]\]>.*?<\/item>/, '')
      .replace('<wp:term><wp:term_id>4</wp:term_id>', `${defined(7, 'desk', 'metro', 'Metro')}<wp:term><wp:term_id>4</wp:term_id>`)
      .replace(
        filed('neighbourhood', 'kalk-bay', 'Kalk Bay'),
        filed('neighbourhood', 'kalk-bay', 'Kalk Bay') + filed('desk', 'metro', 'Metro')
      );
    expect(DESK).not.toContain('acf-taxonomy</wp:post_type><wp:post_name><![CDATA[taxonomy_editorial_review');
    const rules = ser({
      'neighbourhood/([^/]+)/?$': 'index.php?neighbourhood=$matches[1]',
      'category/(.+?)/?$': 'index.php?category_name=$matches[1]'
    });
    const source = await fromDump(
      DESK,
      ['post'],
      [
        ['rewrite_rules', rules],
        ['cptui_taxonomies', ser({ editorial_review: { label: 'Editorial review', public: 'false' } })],
        ['active_plugins', ser(['custom-post-type-ui/custom-post-type-ui.php', ACF_ACTIVE])]
      ]
    );
    expect(source.posts[0].customTerms).toEqual({
      desk: [{ label: 'Metro', slug: 'metro' }],
      neighbourhood: [{ label: 'Kalk Bay', slug: 'kalk-bay' }]
    });
    expect(source.skipped).toContain(LEFT_OUT);
    // Registered in code and asked for by no rule: a hint, not proof, so its terms come and the review says why.
    expect(source.taxonomies).toEqual([
      {
        key: 'desk',
        label: 'Desk',
        unknown: 'the site’s address settings don’t say where it served them',
        unsure: 'the site’s address settings never name it, so the old site may have kept them private'
      },
      { key: 'neighbourhood', label: 'Neighbourhoods', folder: 'neighbourhood' }
    ]);
    // A deactivated CPT UI leaves its option behind and registers nothing: its word is no one's.
    const inactive = await fromDump(
      DESK,
      ['post'],
      [
        ['rewrite_rules', rules],
        ['cptui_taxonomies', ser({ editorial_review: { label: 'Editorial review', public: 'false' } })]
      ]
    );
    expect(inactive.posts[1].customTerms).toEqual({ editorial_review: [{ label: 'Legal hold', slug: 'legal-hold' }] });
    expect(inactive.skipped).not.toContain(LEFT_OUT);
  });

  it('reads each plugin’s switches as it does, and keeps private a taxonomy either plugin registers so', () => {
    const acf = (settings: Record<string, unknown>, title = ''): WordPressItem =>
      readWxr(
        exportOf('https://haven.example', [item(1, 'acf-taxonomy', title, 'taxonomy_x', '', ser({ active: true, ...settings }))]),
        'x'
      ).items[0];
    const registered = registeredTaxonomies(
      [
        // ACF casts what it saved with PHP's `(bool)`: an empty or `0` switch is off.
        acf({ taxonomy: 'blank', labels: { name: 'Blank' }, public: true, publicly_queryable: '' }),
        acf({ taxonomy: 'zero', labels: { name: 'Zero' }, public: 1, publicly_queryable: 0 }),
        acf({ taxonomy: 'one', labels: { name: 'One' }, public: '0', publicly_queryable: '1' }),
        // A record with none: ACF's own default, on, whatever `public` is.
        acf({ taxonomy: 'sparse', labels: { name: 'Sparse' }, public: false }),
        // Public in ACF, private in CPT UI: which registers it last can't be told, so it stays private.
        acf({ taxonomy: 'desk', labels: { name: 'Desks' }, public: true, publicly_queryable: true }),
        // No name in ACF: CPT UI's.
        acf({ taxonomy: 'region', labels: {}, public: true, publicly_queryable: true })
      ],
      ser({
        // CPT UI turns a switch off only for the word: an empty or `0` `publicly_queryable` follows `public`.
        quiet: { label: 'Quiet', public: 'true', publicly_queryable: '0' },
        hushed: { label: 'Hushed', public: 'false', publicly_queryable: '' },
        closed: { label: 'Closed', public: 'true', publicly_queryable: 'false' },
        desk: { label: 'Desk', public: 'false', publicly_queryable: 'false' },
        region: { label: 'Regions', public: 'true' }
      })
    );
    expect(Object.fromEntries(registered)).toEqual({
      blank: { label: 'Blank', private: true },
      zero: { label: 'Zero', private: true },
      one: { label: 'One' },
      sparse: { label: 'Sparse' },
      desk: { label: 'Desks', private: true },
      region: { label: 'Regions' },
      quiet: { label: 'Quiet' },
      hushed: { label: 'Hushed', private: true },
      closed: { label: 'Closed', private: true }
    });
  });

  it('gives a private taxonomy no archive though WordPress kept a rule for it, and says a rule proves nothing', async () => {
    const rules = ser({
      'editorial_review/([^/]+)/?$': 'index.php?editorial_review=$matches[1]',
      'neighbourhood/([^/]+)/?$': 'index.php?neighbourhood=$matches[1]'
    });
    const privately = await fromDump(REVIEWED(false), ['post'], [['rewrite_rules', rules]]);
    expect(privately.taxonomies?.map((t) => t.key)).toEqual(['neighbourhood']);
    const plan = planPostImport(state, privately, '2026-12-14');
    expect(plan.archiveRedirects.map((r) => r.from)).toEqual(['/neighbourhood/kalk-bay/']);
    expect(plan.visibilityUnknown).toBeUndefined();
    // Registered in code with a rule for its archives: its terms come, at their old addresses, and the review says
    // nothing says the old site made them public, since WordPress writes the rule for a private taxonomy too.
    const inCode = await fromDump(
      REVIEWED(true).replace(/<item><title><!\[CDATA\[Editorial review\]\]>.*?<\/item>/, ''),
      ['post'],
      [['rewrite_rules', rules]]
    );
    expect(inCode.taxonomies?.find((t) => t.key === 'editorial_review')).toEqual({
      key: 'editorial_review',
      label: 'Editorial review',
      folder: 'editorial_review',
      unsure: 'the database doesn’t say whether the old site made them public'
    });
    const unsure = planPostImport(state, inCode, '2026-12-14');
    expect(unsure.archiveRedirects.map((r) => r.from)).toContain('/editorial_review/legal-hold/');
    expect(postImportPreview('r', unsure).archiveRedirects.unsure).toEqual([
      { label: 'Editorial review', terms: 2, reason: 'the database doesn’t say whether the old site made them public' }
    ]);
    // Rules a site with plain addresses left behind hint at nothing.
    const plain = await fromDump(
      REVIEWED(true).replace(/<item><title><!\[CDATA\[Editorial review\]\]>.*?<\/item>/, ''),
      ['post'],
      [['rewrite_rules', ser({ 'neighbourhood/([^/]+)/?$': 'index.php?neighbourhood=$matches[1]' })]],
      ''
    );
    expect(plain.taxonomies?.find((t) => t.key === 'editorial_review')?.unsure).toBe(
      'the database doesn’t say whether the old site made them public'
    );
  });

  it('says nothing of WooCommerce’s product categories and tags, which it always makes public', () => {
    const terms: WordPressTerm[] = [
      { id: '1', taxonomy: 'product_cat', slug: 'bread', name: 'Bread' },
      { id: '2', taxonomy: 'pa_colour', slug: 'red', name: 'Red' }
    ];
    expect(siteTaxonomies(terms, [], new Map())).toEqual([{ key: 'pa_colour' }, { key: 'product_cat', public: true }]);
  });

  it('reads ACF’s records in a database whose ACF is active from a folder of another name', async () => {
    const renamed = await fromDump(REVIEWED(false), ['post'], [['active_plugins', ser(['acf-pro/acf.php'])]]);
    expect(renamed.posts[1].customTerms).toBeUndefined();
    expect(renamed.skipped).toContain(LEFT_OUT);
  });

  it('reads no ACF record in a database whose ACF is deactivated, which registers nothing', async () => {
    const inactive = await fromDump(REVIEWED(false), ['post'], [['active_plugins', ser([])]]);
    expect(inactive.posts[1].customTerms).toEqual({ editorial_review: [{ label: 'Legal hold', slug: 'legal-hold' }] });
    expect(inactive.skipped).not.toContain(LEFT_OUT);
    expect(inactive.taxonomies?.find((t) => t.key === 'editorial_review')?.unsure).toBe(
      'the database doesn’t say whether the old site made them public'
    );
  });

  it('leaves a private taxonomy’s terms out of a review read again from the site’s saved copy', async () => {
    const site = readWxr(REVIEWED(false), 'export.xml');
    const kept: WordPressSite = { ...keptSiteHeader(site), items: site.items.map((i) => keptItem(i)) };
    expect(kept.taxonomies).toEqual(site.taxonomies);
    const again = await wordpressSource(kept, { label: 'export.xml', pictures: lookup(), pages, postTypes: ['post'], readFrom: 'export' });
    expect(again.posts.map((p) => p.customTerms)).toEqual([{ neighbourhood: [{ label: 'Kalk Bay', slug: 'kalk-bay' }] }, undefined]);
    expect(again.skipped).toContain(LEFT_OUT);
  });

  it('names the taxonomies no rule asks for, only where the site has rules', () => {
    const taxonomies = new Set(['location', 'tax_feature', 'desk', 'shelf']);
    const rules = ser({
      'suburb/([^/]+)/?$': 'index.php?location=$matches[1]',
      'feature/([^/]+)/feed/(feed|rss2)/?$': 'index.php?taxonomy=tax_feature&term=$matches[1]&feed=$matches[2]',
      // A rule asking for it at another address than an archive's still serves it.
      '([^/]+)/shelf/?$': 'index.php?shelf=$matches[1]',
      'category/(.+?)/?$': 'index.php?category_name=$matches[1]'
    });
    const read = rewriteTaxonomies(rules, taxonomies);
    expect([...read.archives.keys()]).toEqual(['location']);
    expect([...read.unserved]).toEqual(['desk']);
    expect([...rewriteTaxonomies('', taxonomies).unserved]).toEqual([]);
    expect([...rewriteTaxonomies(ser({}), taxonomies).unserved]).toEqual([]);
  });
});
