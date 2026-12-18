/**
 * Collections (#392): blog posts, projects or case studies kept apart from the site's pages, each entry a document of
 * its own. Their addresses share one namespace with the pages and old page addresses, links to an entry are guarded
 * or pointed elsewhere when it goes, and pictures they show count as uses of the library's images.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, EntryDoc, InstanceNode, LinkValue, ProjectState, RichText } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages, captureClipboard } from '@pipeline/apply';
import { normalizeLink, normalizeRichText } from '@engine/values';
import { EngineError } from '@engine/tree';
import { entryLinkUses, pageLinkUses } from '@engine/page-links';
import { validateState } from '@pipeline/validate';
import { entryPickerLabel, orderedEntries, routeOwners } from '@shared/collections';
import { byPublication } from '@shared/entry-feed';
import { todayDate } from '@shared/dates';
import { featuredPicture } from '@shared/entry-fields';
import { resolveLink } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { linkFromTarget, linkToTarget, parseRichText, richTextToMarkdown } from '@shared/richtext';
import { blocksFromDom } from '@shared/richtext-tree';
import { collectionIndexRoutes, linkRoutes, linkShown } from '@shared/archives';
import { keepUnshownLinks } from '../../src/renderer/src/lib/richtext';
import { toolDefinitions } from '@agent/tools';
import { checkProps } from '@agent/macros';

const image = (id: string): AssetRecord => ({
  id,
  name: `Photo ${id}`,
  file: `static/assets/${id}-1a2b3c4d.png`,
  mime: 'image/png',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});
const doc = (id: string): AssetRecord => ({
  id,
  name: `Guide ${id}`,
  file: `static/assets/${id}-1a2b3c4d.pdf`,
  mime: 'application/pdf',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
});

function site(): ProjectState {
  const s = createStarterState('business', 'Riverside Studio', false);
  s.assets.assets.img_a = image('img_a');
  s.assets.assets.img_b = image('img_b');
  s.assets.assets.doc_a = doc('doc_a');
  return s;
}

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops);
const run = (s: ProjectState, ...ops: EditOperation[]) => apply(s, ops).state;
const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route)!;

/** The ready-made blog with two posts, the later one added first. */
function blog() {
  return run(
    site(),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_winter', title: 'Winter hours', publishedAt: '2026-11-14' }
  );
}

describe('collections', () => {
  it('creates the ready-made blog and a custom collection with readable settings', () => {
    const s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.create', collectionId: 'case-studies' }
    );
    const { template, ...settings } = s.collections.posts.settings;
    expect(settings).toEqual({
      schemaVersion: SCHEMA_VERSION,
      id: 'posts',
      name: 'Posts',
      route: '/blog/',
      taxonomies: { categories: { label: 'Categories', terms: {} }, tags: { label: 'Tags', terms: {} } },
      fields: {}
    });
    // Each collection starts with the theme's article layout, its elements its own.
    expect(template.rootIds).toHaveLength(1);
    expect(Object.values(template.nodes).some((n) => n.kind === 'text' && JSON.stringify(n.text) === '{"$entry":"title"}')).toBe(true);
    const other = s.collections['case-studies'].settings.template;
    expect(Object.values(other.nodes).some((n) => n.kind === 'text' && JSON.stringify(n.text) === '{"$entry":"title"}')).toBe(true);
    expect(Object.keys(other.nodes).filter((id) => Object.hasOwn(template.nodes, id))).toEqual([]);
    expect(s.collections['case-studies'].settings).toMatchObject({
      name: 'Case studies',
      route: '/case-studies/',
      taxonomies: {},
      fields: {}
    });
    // What is given wins over the ready-made blog's settings.
    const named = run(site(), { type: 'collection.create', collectionId: 'posts', name: 'Journal', route: '/journal/', taxonomies: {} });
    expect(named.collections.posts.settings).toMatchObject({ name: 'Journal', route: '/journal/', taxonomies: {} });
    const custom = run(site(), {
      type: 'collection.create',
      collectionId: 'projects',
      name: 'Projects',
      route: 'work/projects',
      taxonomies: { sector: { label: 'Sector', terms: { housing: { label: 'Housing' } } } },
      fields: {
        client: { type: 'string', label: 'Client' },
        budget: { type: 'number', label: 'Budget', min: 0 },
        hero: { type: 'image', label: 'Hero' }
      }
    });
    expect(custom.collections.projects.settings).toMatchObject({
      route: '/work/projects/',
      taxonomies: { sector: { terms: { housing: { label: 'Housing' } } } }
    });
    expect(custom.collections.projects.settings.fields.client).toMatchObject({ type: 'string', label: 'Client', default: '' });
    expect(custom.collections.projects.settings.fields.hero).toMatchObject({ type: 'image', default: { assetId: null, alt: '' } });
    expect(custom.collections.projects.settings.fields.budget).toMatchObject({ type: 'number', min: 0, default: 0 });
    expect(() => apply(custom, [{ type: 'entry.create', collectionId: 'projects', title: 'X', values: { budget: -1 } }])).toThrow(
      /at least 0/
    );
    // Two terms readers cannot tell apart.
    expect(() =>
      apply(site(), [
        {
          type: 'collection.create',
          collectionId: 'news',
          taxonomies: { tags: { label: 'Tags', terms: { a: { label: 'Housing' }, b: { label: 'housing' } } } }
        }
      ])
    ).toThrow(/two terms called “housing”/);
  });

  it('keeps the WordPress taxonomy a grouping was filled from through later changes that leave it out (#6153)', () => {
    const s = run(site(), {
      type: 'collection.create',
      collectionId: 'listings',
      taxonomies: { location: { label: 'Suburbs', wordpressTaxonomy: 'location', terms: { millfield: { label: 'Millfield' } } } }
    });
    expect(s.collections.listings.settings.taxonomies.location).toEqual({
      label: 'Suburbs',
      wordpressTaxonomy: 'location',
      terms: { millfield: { label: 'Millfield' } }
    });
    // Renamed, with a term more: still the taxonomy's.
    const renamed = run(s, {
      type: 'collection.update',
      collectionId: 'listings',
      taxonomies: { location: { label: 'Areas', terms: { millfield: { label: 'Millfield' }, garden: { label: 'Garden' } } } }
    });
    expect(renamed.collections.listings.settings.taxonomies.location.wordpressTaxonomy).toBe('location');
    // A key WordPress never makes is refused by the operation's checks, and never kept by the engine.
    const odd: EditOperation = {
      type: 'collection.create',
      collectionId: 'listings',
      taxonomies: { location: { label: 'Suburbs', wordpressTaxonomy: 'Location!', terms: {} } }
    };
    expect(validateOperation(odd).ok).toBe(false);
    const long = (key: string): EditOperation => ({
      type: 'collection.create',
      collectionId: 'listings',
      taxonomies: { location: { label: 'Suburbs', wordpressTaxonomy: key, terms: {} } }
    });
    expect(validateOperation(long('l'.repeat(32))).ok).toBe(true);
    expect(validateOperation(long('l'.repeat(33))).ok).toBe(false);
    expect(run(site(), long('l'.repeat(33))).collections.listings.settings.taxonomies.location.wordpressTaxonomy).toBeUndefined();
    expect(run(site(), odd).collections.listings.settings.taxonomies.location).toEqual({ label: 'Suburbs', terms: {} });
  });

  it('refuses bad IDs, a second collection with the same ID and unusable addresses', () => {
    const s = run(site(), { type: 'collection.create', collectionId: 'posts' });
    expect(() => apply(s, [{ type: 'collection.create', collectionId: 'posts' }])).toThrow(/already exists/);
    for (const id of ['Posts', 'case_studies', 'con', '-x', 'a--b', '__proto__', 'constructor', 'prototype'])
      expect(() => apply(site(), [{ type: 'collection.create', collectionId: id }]), id).toThrow();
    expect(() => apply(site(), [{ type: 'collection.create', collectionId: 'prototype' }])).toThrow(/not a collection ID/);
    expect(() => apply(site(), [{ type: 'collection.create', collectionId: 'news', route: '/' }])).toThrow(/Home page/);
    expect(() => apply(site(), [{ type: 'collection.create', collectionId: 'news', route: '/a/b/c/d/' }])).toThrow(/at most 3 levels/);
    expect(() => apply(site(), [{ type: 'collection.create', collectionId: 'news', route: '/api/' }])).toThrow(
      /kept for the website’s own files/
    );
    expect(() =>
      apply(site(), [{ type: 'collection.create', collectionId: 'news', fields: { mood: { type: 'icon', label: 'Mood' } } }])
    ).toThrow(/type of string, number, boolean, enum, image, link, richtext, date, reference, gallery, audio, list\.$/);
  });

  it('creates entries as drafts dated today with a slug of the title, and returns the new ID and address', () => {
    const r = apply(run(site(), { type: 'collection.create', collectionId: 'posts' }), [
      { type: 'entry.create', collectionId: 'posts', title: 'Hello, World!' }
    ]);
    const { entryId, slug, route } = r.results[0] as { entryId: string; slug: string; route: string };
    expect(entryId).toMatch(/^en_[a-z0-9]{8}$/);
    expect({ slug, route }).toEqual({ slug: 'hello-world', route: '/blog/hello-world/' });
    expect(r.state.collections.posts.entries[entryId]).toEqual({
      schemaVersion: SCHEMA_VERSION,
      id: entryId,
      slug: 'hello-world',
      title: 'Hello, World!',
      publishedAt: todayDate(),
      draft: true,
      terms: {},
      values: {},
      body: []
    });
    const two = apply(r.state, [{ type: 'entry.create', collectionId: 'posts', title: 'Again' }]);
    expect(two.results[0].entryId).not.toBe(entryId);
    expect(Object.keys(two.state.collections.posts.entries)).toHaveLength(2);
    // A title that is a name Windows keeps for a device gets a numbered slug, as one another entry holds would.
    const aux = apply(r.state, [{ type: 'entry.create', collectionId: 'posts', title: 'Aux' }]);
    expect(aux.results[0]).toMatchObject({ slug: 'aux-2', route: '/blog/aux-2/' });
    expect(() => apply(r.state, [{ type: 'entry.create', collectionId: 'posts', title: 'Null', slug: 'nul' }])).toThrow(/is not a slug/);
    // IDs are unique across the project, not only within a collection.
    const other = run(r.state, { type: 'collection.create', collectionId: 'projects' });
    expect(() => apply(other, [{ type: 'entry.create', collectionId: 'projects', entryId, title: 'Copy' }])).toThrow(/already exists/);
  });

  it('numbers a slug whose address a page, an old page address or another entry already has', () => {
    let s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'page.create', title: 'Launch', route: '/blog/launch/' }
    );
    // An old address kept for the About page at /blog/news/.
    s.site.redirects = [{ from: '/blog/news/', pageId: pageAt(s, '/about/').id }];
    s = run(
      s,
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_launch1', title: 'Launch' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_launch2', title: 'Launch' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_news', title: 'News' }
    );
    const e = s.collections.posts.entries;
    expect([e.en_launch1.slug, e.en_launch2.slug, e.en_news.slug]).toEqual(['launch-2', 'launch-3', 'news-2']);
    // Kept within 60 characters, with no hyphen left before the number.
    const long = `${'a'.repeat(58)} b`;
    const t = run(
      s,
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_long1', title: long },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_long2', title: long }
    );
    expect(t.collections.posts.entries.en_long1.slug).toBe(`${'a'.repeat(58)}-b`);
    expect(t.collections.posts.entries.en_long2.slug).toBe(`${'a'.repeat(58)}-2`);
    expect(validateState(t).filter((d) => d.code.startsWith('ROUTE'))).toEqual([]);
    // Two-digit numbers still fit in 60 characters.
    const ten = run(
      t,
      ...Array.from({ length: 8 }, (_, i): EditOperation => ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId: `en_long${i + 3}`,
        title: long
      }))
    );
    expect(ten.collections.posts.entries.en_long10.slug).toBe(`${'a'.repeat(57)}-10`);
    expect(validateState(ten).filter((d) => d.code.startsWith('ROUTE'))).toEqual([]);
    // Another collection's own address counts too.
    const nested = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.create', collectionId: 'launches', route: '/blog/launch/' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_launch', title: 'Launch' }
    );
    expect(nested.collections.posts.entries.en_launch.slug).toBe('launch-2');
  });

  it('refuses a slug or a collection address that a page, an old page address or another entry has', () => {
    let s = blog();
    s.site.redirects = [{ from: '/blog/old-news/', pageId: pageAt(s, '/about/').id }];
    s = run(s, { type: 'page.create', title: 'Team', route: '/blog/team/' });
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'team' }])).toThrow(
      /\/blog\/team\/ is already the address of the page “Team”/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'old-news' }])).toThrow(
      /old address of “About/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'spring-open-studio' }])).toThrow(
      /the entry “Spring open studio”/
    );
    expect(() => apply(s, [{ type: 'entry.create', collectionId: 'posts', title: 'X', slug: 'Not a slug!' }])).toThrow(/is not a slug/);
    expect(() => apply(s, [{ type: 'collection.create', collectionId: 'about', route: '/about/' }])).toThrow(/the page “About/);
    expect(() => apply(s, [{ type: 'collection.create', collectionId: 'news', route: '/blog/' }])).toThrow(/the Posts collection/);
    expect(() => apply(s, [{ type: 'entry.create', collectionId: 'posts', title: 'Team', slug: 'team' }])).toThrow(/the page “Team”/);
    expect(() => apply(s, [{ type: 'collection.update', collectionId: 'posts', route: '/about/' }])).toThrow(
      /\/about\/ is already the address of the page “About/
    );
    // A new collection never takes an entry's address.
    expect(() => apply(s, [{ type: 'collection.create', collectionId: 'spring', route: '/blog/spring-open-studio/' }])).toThrow(
      /the entry “Spring open studio”/
    );
    // An entry keeps its own slug, and a collection its own address.
    expect(
      run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'winter-hours' }).collections.posts.entries
        .en_winter.slug
    ).toBe('winter-hours');
    expect(run(s, { type: 'collection.update', collectionId: 'posts', route: '/blog/' }).collections.posts.settings.route).toBe('/blog/');
    expect(apply(s, [{ type: 'entry.create', collectionId: 'posts', title: 'Free', slug: 'free' }]).results[0].route).toBe('/blog/free/');
  });

  it('keeps pages off collection and entry addresses, and gives a new page a free one', () => {
    const s = blog();
    expect(() => apply(s, [{ type: 'page.create', title: 'Blog', route: '/blog/' }])).toThrow(
      /\/blog\/ is the address of the Posts collection/
    );
    expect(() => apply(s, [{ type: 'page.create', title: 'Spring', route: '/blog/spring-open-studio/' }])).toThrow(
      /the entry “Spring open studio”/
    );
    expect(() => apply(s, [{ type: 'page.update', pageId: pageAt(s, '/about/').id, route: '/blog/winter-hours/' }])).toThrow(
      /the entry “Winter hours”/
    );
    expect(() => apply(s, [{ type: 'page.update', pageId: pageAt(s, '/about/').id, route: '/BLOG/' }])).toThrow(/the Posts collection/);
    const r = apply(s, [{ type: 'page.create', title: 'Blog' }]);
    expect(r.results[0].route).toBe('/blog-2/');
    // Making another page Home moves the old Home to a free address of its own, never a collection's.
    const withPosts = run(site(), { type: 'collection.create', collectionId: 'posts', route: '/home/' });
    const moved = run(withPosts, { type: 'page.setHome', pageId: pageAt(withPosts, '/about/').id, keepOldAddress: false });
    expect(moved.pages[withPosts.site.homePageId].route).toBe('/home-2/');
  });

  it('keeps the pages inside a moved page off collection and entry addresses too', () => {
    const s = run(
      site(),
      { type: 'collection.create', collectionId: 'posts', route: '/updates/blog/' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring open studio' },
      { type: 'page.create', title: 'Old', route: '/old/' },
      { type: 'page.create', title: 'Blog', route: '/old/blog/' },
      { type: 'page.create', title: 'Spring', route: '/old/blog/spring-open-studio/' }
    );
    const old = pageAt(s, '/old/').id;
    expect(() => apply(s, [{ type: 'page.update', pageId: old, route: '/updates/' }])).toThrow(
      /would move “Blog” to \/updates\/blog\/, which is the address of the Posts collection/
    );
    // Elsewhere the whole branch moves, and no page sits on an entry's address.
    const moved = run(s, { type: 'page.update', pageId: old, route: '/archive/' });
    expect(Object.values(moved.pages).map((p) => p.route)).toEqual(
      expect.arrayContaining(['/archive/', '/archive/blog/', '/archive/blog/spring-open-studio/'])
    );
  });

  it('moves a collection with its entries only when every new address is free', () => {
    let s = run(blog(), { type: 'page.create', title: 'Winter', route: '/news/winter-hours/' });
    expect(() => apply(s, [{ type: 'collection.update', collectionId: 'posts', route: '/news/' }])).toThrow(
      /would give “Winter hours” the address \/news\/winter-hours\/, which is the page “Winter”/
    );
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', slug: 'winter' });
    // An old page address on a new entry address stops the move too.
    const kept = structuredClone(s);
    kept.site.redirects = [{ from: '/news/winter/', pageId: pageAt(s, '/about/').id }];
    expect(() => apply(kept, [{ type: 'collection.update', collectionId: 'posts', route: '/news/' }])).toThrow(/old address of “About/);
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/news/', name: 'News' });
    expect(s.collections.posts.settings).toMatchObject({ route: '/news/', name: 'News' });
    expect(
      routeOwners(s)
        .filter((o) => o.kind === 'entry')
        .map((o) => o.route)
        .sort()
    ).toEqual(['/news/spring-open-studio/', '/news/winter/']);
    // Its old address is free again.
    expect(apply(s, [{ type: 'page.create', title: 'Blog', route: '/blog/' }]).results[0].route).toBe('/blog/');
  });

  it('publishes, unpublishes, backdates and renames an entry, its address following its title before any export (#6936)', () => {
    let s = blog();
    s = run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter opening hours',
      draft: false,
      publishedAt: '2020-01-05',
      updatedAt: '2026-12-01',
      authors: [{ credit: '  Ana Ruiz ' }],
      excerpt: 'Shorter days.'
    });
    expect(s.collections.posts.entries.en_winter).toMatchObject({
      title: 'Winter opening hours',
      slug: 'winter-opening-hours',
      draft: false,
      publishedAt: '2020-01-05',
      updatedAt: '2026-12-01',
      authors: [{ credit: 'Ana Ruiz' }],
      excerpt: 'Shorter days.'
    });
    s = run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      draft: true,
      updatedAt: null,
      authors: null,
      excerpt: ''
    });
    expect(s.collections.posts.entries.en_winter).not.toHaveProperty('updatedAt');
    expect(s.collections.posts.entries.en_winter).not.toHaveProperty('authors');
    expect(s.collections.posts.entries.en_winter).not.toHaveProperty('excerpt');
    expect(s.collections.posts.entries.en_winter.draft).toBe(true);
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', publishedAt: '2027-02-30' }])).toThrow(
      /not a calendar date/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', updatedAt: '2027-02-30' }])).toThrow(
      /revision date/
    );
    // A link made by address names the entry, so a new title and slug keep it.
    const linked = run(
      s,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: ['[Hours](/blog/winter-opening-hours/)'] },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', title: 'Opening hours', slug: 'opening-hours' }
    );
    expect(linked.collections.posts.entries.en_winter).toMatchObject({ id: 'en_winter', slug: 'opening-hours' });
    expect(JSON.stringify(linked.collections.posts.entries.en_spring.body)).toContain('{"type":"entry","target":"en_winter"}');
    // The entry it now names is a draft: the only problem is the one the website export stops on.
    expect(
      validateState(linked)
        .filter((d) => d.severity === 'error')
        .map((d) => [d.code, d.owner])
    ).toEqual([['LINK_TO_DRAFT', { kind: 'entry', id: 'en_spring' }]]);
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_nope', title: 'X' }])).toThrow(/no entry "en_nope"/);
  });

  it('names same-title entries apart in a picker by address and date (#1440)', () => {
    const s = run(
      blog(),
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_mon', title: 'Open house', publishedAt: '2027-04-05' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_fri', title: 'Open house', publishedAt: '2027-04-09' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_mon', slug: 'open-house-monday' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_fri', slug: 'open-house-friday' }
    );
    const posts = s.collections.posts;
    expect(entryPickerLabel(posts, posts.entries.en_mon)).toBe('Open house (/blog/open-house-monday/, 2027-04-05)');
    expect(entryPickerLabel(posts, posts.entries.en_fri)).toBe('Open house (/blog/open-house-friday/, 2027-04-09)');
    // A title that is its own needs only its address.
    expect(entryPickerLabel(posts, posts.entries.en_winter)).toBe(`Winter hours (/blog/${posts.entries.en_winter.slug}/)`);
  });

  it('orders a collection holding a damaged entry as it always has', () => {
    const s = blog();
    const posts = s.collections.posts;
    // One entry: never compared, so kept whatever it is. Two: the damaged one cannot be compared.
    expect(orderedEntries({ ...posts, entries: { en_bad: null as never } })).toEqual([null]);
    expect(() => orderedEntries({ ...posts, entries: { ...posts.entries, en_bad: null as never } })).toThrow(TypeError);
    // Text where an entry should be has no date: it is compared as one without, as the sort always did.
    const entries: Record<string, EntryDoc> = { ...posts.entries, en_odd: 'odd' as never };
    const before = Object.values(entries).sort((a, b) =>
      a.publishedAt !== b.publishedAt ? (a.publishedAt < b.publishedAt ? 1 : -1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    );
    expect(orderedEntries({ ...posts, entries })).toEqual(before);
  });

  it('orders entries newest first, or in a chosen order that new entries join at the end', () => {
    let s = blog();
    const ids = (st: ProjectState) => orderedEntries(st.collections.posts).map((e) => e.id);
    expect(ids(s)).toEqual(['en_spring', 'en_winter']);
    // Backdating reorders.
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', publishedAt: '2020-01-01' });
    expect(ids(s)).toEqual(['en_winter', 'en_spring']);
    s = run(s, { type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_winter'] });
    expect(s.collections.posts.settings.entryOrder).toEqual(['en_spring', 'en_winter']);
    s = run(s, { type: 'entry.create', collectionId: 'posts', entryId: 'en_third', title: 'Third', publishedAt: '2030-01-01' });
    expect(ids(s)).toEqual(['en_spring', 'en_winter', 'en_third']);
    expect(() => apply(s, [{ type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_winter'] }])).toThrow(
      /exactly once/
    );
    expect(() => apply(s, [{ type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_spring', 'en_third'] }])).toThrow(
      /exactly once/
    );
    expect(() => apply(s, [{ type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_spring', 'en_winter', 'en_missing'] }])).toThrow(
      /exactly once/
    );
    // Entries of the same day go by ID, whatever order they were added in.
    const sameDay = run(
      site(),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_zzzz', title: 'Z', publishedAt: '2026-05-05' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_aaaa', title: 'A', publishedAt: '2026-05-05' }
    );
    expect(ids(sameDay)).toEqual(['en_aaaa', 'en_zzzz']);
    // Entries made in sequence on one day read in their titles' natural order, not their random IDs' (#2848).
    const ids12 = ['en_q7', 'en_b2', 'en_x9', 'en_a1', 'en_m4', 'en_c3', 'en_z0', 'en_k5', 'en_d6', 'en_y8', 'en_f1', 'en_r2'];
    const studies = run(
      site(),
      { type: 'collection.create', collectionId: 'studies', name: 'Studies' },
      // Added out of sequence, so only the order itself puts them in it.
      ...ids12
        .map((entryId, i): EditOperation => ({
          type: 'entry.create',
          collectionId: 'studies',
          entryId,
          title: `Study ${i + 1}`,
          publishedAt: '2026-12-01'
        }))
        .reverse()
    );
    const titles = (c: ProjectState['collections'][string]) => orderedEntries(c).map((e) => e.title);
    const inSequence = ids12.map((_, i) => `Study ${i + 1}`);
    expect(titles(studies.collections.studies)).toEqual(inSequence);
    // The website's feeds list them the same way.
    expect(
      Object.values(studies.collections.studies.entries)
        .sort(byPublication)
        .map((e) => e.title)
    ).toEqual(inSequence);
    // Undated entries too, after every dated one, a missing date and a blank one alike.
    const mixed = structuredClone(studies.collections.studies);
    mixed.entries.en_b2.publishedAt = '';
    delete (mixed.entries.en_q7 as Partial<EntryDoc>).publishedAt;
    expect(titles(mixed)).toEqual([...inSequence.filter((t) => t !== 'Study 1' && t !== 'Study 2'), 'Study 1', 'Study 2']);
    // The same title: by ID.
    const twins = structuredClone(studies.collections.studies);
    twins.entries.en_r2.title = twins.entries.en_a1.title = 'Study';
    expect(
      orderedEntries(twins)
        .slice(0, 2)
        .map((e) => e.id)
    ).toEqual(['en_a1', 'en_r2']);
    const undated = structuredClone(studies.collections.studies);
    for (const e of Object.values(undated.entries)) delete (e as Partial<EntryDoc>).publishedAt;
    expect(titles(undated)).toEqual(inSequence);
    // A later date still comes first; a chosen order still wins.
    const later = run(studies, { type: 'entry.update', collectionId: 'studies', entryId: 'en_r2', publishedAt: '2026-12-02' });
    expect(titles(later.collections.studies)).toEqual(['Study 12', ...inSequence.slice(0, 11)]);
    const chosen = run(studies, { type: 'entry.reorder', collectionId: 'studies', entryIds: [...ids12].reverse() });
    expect(titles(chosen.collections.studies)).toEqual([...inSequence].reverse());
    s = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter' });
    expect(s.collections.posts.settings.entryOrder).toEqual(['en_spring', 'en_third']);
    s = run(s, { type: 'entry.reorder', collectionId: 'posts', entryIds: null });
    expect(s.collections.posts.settings).not.toHaveProperty('entryOrder');
    expect(ids(s)).toEqual(['en_third', 'en_spring']);
  });

  it('assigns terms and custom field values, and settles entries when groupings and fields change', () => {
    let s = run(
      site(),
      {
        type: 'collection.create',
        collectionId: 'projects',
        taxonomies: { sector: { label: 'Sector', terms: { housing: { label: 'Housing' }, civic: { label: 'Civic' } } } },
        fields: {
          client: { type: 'string', label: 'Client' },
          status: { type: 'enum', label: 'Status', options: ['open', 'closed', 'withdrawn'] },
          size: { type: 'number', label: 'Size' }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Town hall',
        terms: { sector: ['civic', 'housing'] },
        values: { client: 'City', status: 'withdrawn', size: 3 }
      }
    );
    expect(s.collections.projects.entries.en_hall).toMatchObject({
      terms: { sector: ['civic', 'housing'] },
      values: { client: 'City', status: 'withdrawn', size: 3 }
    });
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', terms: { sector: ['parks'] } }])).toThrow(
      /Sector has no term "parks"/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', terms: { colour: [] } }])).toThrow(
      /no grouping "colour"/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { status: 'maybe' } }])).toThrow(
      /must be one of/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { colour: 'red' } }])).toThrow(
      /no field "colour"/
    );
    // null goes back to the default.
    expect(
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { client: null } }).collections.projects.entries
        .en_hall.values
    ).toEqual({ status: 'withdrawn', size: 3 });
    // A term and a field that are gone take their assignments and values with them; renaming a term keeps them.
    const settled = run(s, {
      type: 'collection.update',
      collectionId: 'projects',
      taxonomies: { sector: { label: 'Sector', terms: { civic: { label: 'Civic buildings' } } } },
      fields: {
        status: { type: 'enum', label: 'Status', options: ['open', 'closed', 'withdrawn'] },
        size: { type: 'number', label: 'Size' }
      }
    });
    expect(settled.collections.projects.entries.en_hall.terms).toEqual({ sector: ['civic'] });
    expect(settled.collections.projects.entries.en_hall.values).toEqual({ status: 'withdrawn', size: 3 });
    // A whole grouping that goes takes every assignment to it.
    expect(
      run(s, { type: 'collection.update', collectionId: 'projects', taxonomies: {} }).collections.projects.entries.en_hall.terms
    ).toEqual({});
    // An empty list clears a grouping; a term given twice is refused.
    expect(
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', terms: { sector: [] } }).collections.projects.entries
        .en_hall.terms
    ).toEqual({});
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', terms: { sector: ['civic', 'civic'] } }])
    ).toThrow(/given twice/);
    expect(settled.collections.projects.settings.taxonomies.sector.terms.civic.label).toBe('Civic buildings');
    // A field that stays never changes an entry's value on its own: an option still chosen cannot be removed.
    expect(() =>
      apply(s, [
        {
          type: 'collection.update',
          collectionId: 'projects',
          fields: { status: { type: 'enum', label: 'Status', options: ['open', 'closed'] } }
        }
      ])
    ).toThrow(/“Town hall” has a value for Status/);
    // Nor one that would be read differently: a number as a picture, or text whose lines would run together.
    expect(() =>
      apply(s, [{ type: 'collection.update', collectionId: 'projects', fields: { size: { type: 'image', label: 'Size' } } }])
    ).toThrow(/value for Size/);
    expect(() =>
      apply(s, [{ type: 'collection.update', collectionId: 'projects', fields: { size: { type: 'string', label: 'Size' } } }])
    ).toThrow(/value for Size/);
    const lines = run(
      site(),
      { type: 'collection.create', collectionId: 'notes', fields: { text: { type: 'string', label: 'Text', multiline: true } } },
      { type: 'entry.create', collectionId: 'notes', entryId: 'en_note', title: 'Note', values: { text: 'one\ntwo' } }
    );
    expect(() =>
      apply(lines, [{ type: 'collection.update', collectionId: 'notes', fields: { text: { type: 'string', label: 'Text' } } }])
    ).toThrow(/value for Text/);
  });

  it('never reads custom fields as links, whatever they are named', () => {
    let s = run(site(), {
      type: 'collection.create',
      collectionId: 'posts',
      fields: {
        type: { type: 'string', label: 'Type' },
        target: { type: 'string', label: 'Target' },
        anchor: { type: 'string', label: 'Anchor' }
      }
    });
    const contact = pageAt(s, '/contact/');
    s = run(s, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_odd',
      title: 'Odd',
      values: { type: 'page', target: contact.id, anchor: 'original' }
    });
    expect(pageLinkUses(s, contact.id).filter((u) => u.owner.kind === 'entry')).toEqual([]);
    const next = run(s, { type: 'page.remove', pageId: contact.id, replacementPageId: pageAt(s, '/about/').id });
    expect(next.collections.posts.entries.en_odd.values).toEqual({ type: 'page', target: contact.id, anchor: 'original' });
  });

  it('keeps links in an entry’s text to pages and entries, and in link fields outside text (#2764)', () => {
    let s = blog();
    const about = pageAt(s, '/about/');
    s = run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      body: ['See [our studio](/about/), the [spring post](entry:en_spring) and [this](/blog/spring-open-studio/).']
    });
    const links = s.collections.posts.entries.en_winter.body
      .flatMap((b) => ('spans' in b ? b.spans : []))
      .flatMap((sp) => (sp.link ? [sp.link] : []));
    expect(links).toEqual([
      { type: 'page', target: about.id },
      { type: 'entry', target: 'en_spring' },
      { type: 'entry', target: 'en_spring' }
    ]);
    expect(linkToTarget(links[1], s.pages)).toBe('entry:en_spring');
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['[gone](entry:en_nothing)'] }])
    ).toThrow(/entry "en_nothing" does not exist/);
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['[gone](/blog/nothing/)'] }])
    ).toThrow(/no page or entry has the route/);
    // A link field outside an entry (a button's) holds one too, by its ID, and only to an entry still there.
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const linked = run(s, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: header.id,
      prop: 'ctaLink',
      value: { type: 'entry', target: 'en_spring', query: '?ref=nav' }
    });
    expect((linked.site.shell.header.nodes[header.id] as InstanceNode).props.ctaLink).toEqual({
      type: 'entry',
      target: 'en_spring',
      query: '?ref=nav'
    });
    expect(normalizeLink('entry:en_spring', s, 'Link')).toEqual({ type: 'entry', target: 'en_spring' });
    expect(() =>
      apply(s, [
        { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header.id, prop: 'ctaLink', value: 'entry:en_nothing' }
      ])
    ).toThrow(/entry "en_nothing" does not exist/);
    // The website sends such a link to the entry's page, at its current address (#393).
    expect(resolveLink({ type: 'entry', target: 'en_spring' }, { state: s } as never)).toEqual({ href: '/blog/spring-open-studio/' });
    // Structured blocks, list items included, are held to the same rule as text: any text can hold one (#2278).
    const list = [{ type: 'ul', items: [[{ text: 'Spring', link: { type: 'entry', target: 'en_spring' } }]] }];
    expect(normalizeRichText(list, s, 'Text', undefined, { article: true })).toEqual(list);
    expect(normalizeRichText(list, s, 'Text')).toEqual(list);
    expect(normalizeRichText('[Read](entry:en_spring?ref=home)', s, 'Text')).toEqual([
      { type: 'p', spans: [{ text: 'Read', link: { type: 'entry', target: 'en_spring', query: '?ref=home' } }] }
    ]);
    expect(() => normalizeRichText('[Read](entry:en_nothing)', s, 'Text')).toThrow(/entry "en_nothing" does not exist/);
    // A //host path is not an address of this site.
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['[x](//blog/spring-open-studio/)'] }])
    ).toThrow();
    // An entry can link to its own new address in the change that gives it.
    const own = apply(s, [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_launch',
        title: 'Launch',
        slug: 'launch',
        body: ['[Permalink](/blog/launch/)']
      }
    ]);
    expect(JSON.stringify(own.state.collections.posts.entries.en_launch.body)).toContain('{"type":"entry","target":"en_launch"}');
    const moved = run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      slug: 'hours',
      body: ['[Here](/blog/hours/)']
    });
    expect(JSON.stringify(moved.collections.posts.entries.en_winter.body)).toContain('{"type":"entry","target":"en_winter"}');
    // A link to an entry hand-written into a page is kept while the entry is there, and reported once it is gone.
    const hand = structuredClone(s);
    const handHeader = hand.site.shell.header.nodes[hand.site.shell.header.rootIds[0]] as InstanceNode;
    handHeader.props.ctaLink = { type: 'entry', target: 'en_spring' };
    expect(validateState(hand).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    handHeader.props.ctaLink = { type: 'entry', target: 'en_nothing' };
    expect(validateState(hand).find((d) => d.code === 'LINK_BROKEN')?.message).toMatch(/a collection entry that no longer exists/);
  });

  it('keeps a page’s text links to entries and terms’ archives, reads them back from the page, and keeps them to the terms (#2278)', () => {
    let s = run(
      blog(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Soil' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['soil'] } }
    );
    const about = pageAt(s, '/about/');
    s = run(s, {
      type: 'node.insert',
      owner: { kind: 'page', id: about.id },
      componentId: 'content.text',
      props: {
        body: [
          'See [spring](entry:en_spring?ref=about), [winter](/blog/winter-hours/), [soil](collection:posts/categories/soil) and [soil again](/blog/category/soil/).'
        ]
      }
    });
    const textOf = (state: ProjectState) => {
      const page = state.pages[about.id];
      // The text section just added, the page's last.
      const node = page.nodes[page.rootIds[page.rootIds.length - 1]] as InstanceNode;
      return { node, body: node.props.body as RichText };
    };
    const linksOf = (state: ProjectState) =>
      textOf(state)
        .body.flatMap((b) => ('spans' in b ? b.spans : []))
        .flatMap((sp) => (sp.link ? [sp.link] : []));
    const soil = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil' } };
    expect(linksOf(s)).toEqual([
      { type: 'entry', target: 'en_spring', query: '?ref=about' },
      { type: 'entry', target: 'en_winter' },
      soil,
      soil
    ]);
    // Nothing to report: page text can hold them, and the website sends them to the entry's page and the term's archive.
    expect(validateState(s).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    expect(resolveLink(soil as LinkValue, { state: s } as never)).toEqual({ href: '/blog/category/soil/' });
    expect(linkToTarget(soil as LinkValue, s.pages)).toBe('collection:posts/categories/soil');
    // Edited on the page, where each link is only its address, they are read back as they were stored.
    const shown = [
      {
        tag: 'p',
        children: [
          { tag: 'a', href: '/blog/spring-open-studio/?ref=about', children: ['spring'] },
          ' and ',
          { tag: 'a', href: '/blog/category/soil/', children: ['soil'] }
        ]
      }
    ];
    expect(blocksFromDom(shown, s.pages, undefined, collectionIndexRoutes(s), linkRoutes(s))).toEqual({
      blocks: [
        {
          type: 'p',
          spans: [
            { text: 'spring', link: { type: 'entry', target: 'en_spring', query: '?ref=about' } },
            { text: ' and ' },
            { text: 'soil', link: soil }
          ]
        }
      ],
      droppedLinks: 0
    });
    // Edited as text in the Inspector, they are written and read as they were stored too.
    const md = richTextToMarkdown(textOf(s).body, s.pages);
    expect(md).toContain('(entry:en_spring?ref=about)');
    expect(md).toContain('(collection:posts/categories/soil)');
    expect(normalizeRichText(md, s, 'Text')).toEqual(textOf(s).body);
    expect(parseRichText(md, { markdown: true, link: (to, n, r) => linkFromTarget(to, s.pages, n, r) })).toEqual(textOf(s).body);
    // A link the page shows as words alone (a term with no published entry has no archive) is kept through an edit of
    // the text on the page, which could not carry it.
    const quiet = run(s, { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Clay' });
    const clay = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'clay' } } as LinkValue;
    const stored: RichText = [
      {
        type: 'p',
        spans: [
          { text: 'Read ' },
          { text: 'clay', link: clay },
          { text: ' and ' },
          { text: 'soil', link: soil as LinkValue },
          { text: '.' }
        ]
      }
    ];
    expect([linkShown(quiet)(clay), linkShown(quiet)(soil as LinkValue), linkShown(quiet)({ type: 'entry', target: 'en_spring' })]).toEqual(
      [false, true, true]
    );
    const edited: RichText = [
      { type: 'p', spans: [{ text: 'Now read clay and ' }, { text: 'soil', link: soil as LinkValue }, { text: '.' }] }
    ];
    expect(keepUnshownLinks(stored, edited, linkShown(quiet))).toEqual([
      {
        type: 'p',
        spans: [{ text: 'Now read ' }, { text: 'clay', link: clay }, { text: ' and ' }, { text: 'soil', link: soil }, { text: '.' }]
      }
    ]);
    // The same occurrence of its words keeps it, words marked otherwise since included, and one kept is never doubled.
    const twice: RichText = [{ type: 'p', spans: [{ text: 'clay and ' }, { text: 'clay', link: clay }] }];
    expect(keepUnshownLinks(twice, [{ type: 'p', spans: [{ text: 'clay and clay.' }] }], linkShown(quiet))).toEqual([
      { type: 'p', spans: [{ text: 'clay and ' }, { text: 'clay', link: clay }, { text: '.' }] }
    ]);
    const words: RichText = [{ type: 'p', spans: [{ text: 'See ' }, { text: 'clay pots', link: clay }] }];
    expect(
      keepUnshownLinks(
        words,
        [{ type: 'p', spans: [{ text: 'See ' }, { text: 'clay', strong: true }, { text: ' pots' }] }],
        linkShown(quiet)
      )
    ).toEqual([{ type: 'p', spans: [{ text: 'See ' }, { text: 'clay', strong: true, link: clay }, { text: ' pots', link: clay }] }]);
    expect(
      keepUnshownLinks(twice, [{ type: 'p', spans: [{ text: 'clay and ' }, { text: 'clay', link: clay }] }], linkShown(quiet))
    ).toEqual(twice);
    // Words over a line break are still its words; a part of a longer word is not.
    const broken: RichText = [{ type: 'p', spans: [{ text: 'See ' }, { text: 'clay\npots', link: clay }] }];
    expect(keepUnshownLinks(broken, [{ type: 'p', spans: [{ text: 'Now see clay\npots' }] }], linkShown(quiet))).toEqual([
      { type: 'p', spans: [{ text: 'Now see ' }, { text: 'clay\npots', link: clay }] }
    ]);
    expect(keepUnshownLinks(twice, [{ type: 'p', spans: [{ text: 'claymore' }] }], linkShown(quiet))).toEqual([
      { type: 'p', spans: [{ text: 'claymore' }] }
    ]);
    // A link on part of a word stays on it; two links on overlapping words each keep their own once moved about.
    expect(
      keepUnshownLinks(
        [{ type: 'p', spans: [{ text: 'pre' }, { text: 'order', link: clay }] }],
        [{ type: 'p', spans: [{ text: 'A preorder' }] }],
        linkShown(quiet)
      )
    ).toEqual([{ type: 'p', spans: [{ text: 'A pre' }, { text: 'order', link: clay }] }]);
    const red = { ...clay, newTab: true } as LinkValue;
    const pair: RichText = [{ type: 'p', spans: [{ text: 'red clay', link: red }, { text: ' and ' }, { text: 'clay', link: clay }] }];
    expect(keepUnshownLinks(pair, [{ type: 'p', spans: [{ text: 'clay and red clay' }] }], linkShown(quiet))).toEqual([
      { type: 'p', spans: [{ text: 'clay', link: clay }, { text: ' and ' }, { text: 'red clay', link: red }] }
    ]);
    // A link on part of a word never moves onto a word of its own; a moved link never takes another's own place.
    expect(
      keepUnshownLinks(
        [{ type: 'p', spans: [{ text: 'pre' }, { text: 'order', link: clay }, { text: ' and order' }] }],
        [{ type: 'p', spans: [{ text: 'and order' }] }],
        linkShown(quiet)
      )
    ).toEqual([{ type: 'p', spans: [{ text: 'and order' }] }]);
    const b = { ...clay, term: { taxonomy: 'categories', id: 'b' } } as LinkValue;
    const c = { ...clay, term: { taxonomy: 'categories', id: 'c' } } as LinkValue;
    const three: RichText = [
      {
        type: 'p',
        spans: [
          { text: 'red ' },
          { text: 'clay', link: red },
          { text: ' and ' },
          { text: 'clay', link: b },
          { text: ' and ' },
          { text: 'clay', link: c }
        ]
      }
    ];
    const kept3 = keepUnshownLinks(three, [{ type: 'p', spans: [{ text: 'clay red clay and and clay' }] }], linkShown(quiet));
    expect(
      kept3
        .flatMap((x) => ('spans' in x ? x.spans : []))
        .filter((sp) => sp.link)
        .at(-1)!.link
    ).toEqual(c);
    // Words the edit linked elsewhere keep the new link: the old one never moves onto other words.
    const relinked: RichText = [
      { type: 'p', spans: [{ text: 'clay', link: { type: 'url', target: 'https://example.com/' } }, { text: ' and clay' }] }
    ];
    const first: RichText = [{ type: 'p', spans: [{ text: 'clay', link: clay }, { text: ' and clay' }] }];
    expect(keepUnshownLinks(first, relinked, linkShown(quiet))).toEqual(relinked);
    // Its words gone, it goes with them.
    expect(keepUnshownLinks(stored, [{ type: 'p', spans: [{ text: 'Nothing.' }] }], linkShown(quiet))).toEqual([
      { type: 'p', spans: [{ text: 'Nothing.' }] }
    ]);
    // A term the collection has not got (renamed or removed while a copy of the text was elsewhere) goes to the index, as
    // the live links to it went: the text is never refused for it.
    expect(normalizeRichText('[x](collection:posts/categories/clay)', s, 'Text')).toEqual([
      { type: 'p', spans: [{ text: 'x', link: { type: 'collection', target: 'posts' } }] }
    ]);
    // Renamed, the term's links follow it; deleted, they go to the collection's index.
    const renamed = run(s, {
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'soil',
      label: 'Soils'
    });
    expect(linksOf(renamed).slice(2)).toEqual([
      { ...soil, term: { taxonomy: 'categories', id: 'soils' } },
      { ...soil, term: { taxonomy: 'categories', id: 'soils' } }
    ]);
    const removed = run(renamed, { type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'soils' });
    expect(linksOf(removed).slice(2)).toEqual([
      { type: 'collection', target: 'posts' },
      { type: 'collection', target: 'posts' }
    ]);
    const regrouped = run(s, { type: 'collection.update', collectionId: 'posts', taxonomies: { tags: { label: 'Tags', terms: {} } } });
    expect(linksOf(regrouped).slice(2)).toEqual([
      { type: 'collection', target: 'posts' },
      { type: 'collection', target: 'posts' }
    ]);
    // A copy pasted after its term was renamed goes to the collection's index, as the live links went; one pasted after
    // its entry was removed is refused.
    const clip = captureClipboard(s, about.id, textOf(s).node.id);
    const pasted = applyOperations(renamed, [{ type: 'node.paste', clipboardId: clip.id, toOwner: { kind: 'page', id: about.id } }], {
      clipboards: [clip]
    }).state;
    const copy = pasted.pages[about.id].nodes[pasted.pages[about.id].rootIds.at(-1)!] as InstanceNode;
    expect(
      (copy.props.body as RichText)
        .flatMap((b) => ('spans' in b ? b.spans : []))
        .flatMap((sp) => (sp.link ? [sp.link] : []))
        .slice(2)
    ).toEqual([
      { type: 'collection', target: 'posts' },
      { type: 'collection', target: 'posts' }
    ]);
    const gone = run(
      s,
      { type: 'node.remove', owner: { kind: 'page', id: about.id }, nodeId: textOf(s).node.id },
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter' }
    );
    expect(() =>
      applyOperations(gone, [{ type: 'node.paste', clipboardId: clip.id, toOwner: { kind: 'page', id: about.id } }], { clipboards: [clip] })
    ).toThrow(/links to the "Winter hours" entry/);
    // An entry the text links to is guarded like any other link to it.
    expect(entryLinkUses(s, 'en_spring').map((u) => u.owner)).toEqual([{ kind: 'page', id: about.id }]);
  });

  it('keeps a link field’s term archive (a button’s, a header’s), resolves it, and keeps it to the term (#3140)', () => {
    let s = run(
      blog(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Soil' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Tools' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['soil'], tags: ['tools'] } }
    );
    const soil = { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil' } } as LinkValue;
    const tools = { type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'tools' } } as LinkValue;
    // As an object, as the address shorthand text writes, and with a new tab.
    expect(normalizeLink(soil, s, 'Link')).toEqual(soil);
    expect(normalizeLink('collection:posts/tags/tools', s, 'Link')).toEqual(tools);
    expect(normalizeLink({ ...soil, newTab: true }, s, 'Link')).toEqual({ ...soil, newTab: true });
    // A term the collection has not got goes to the index, as text's does; a malformed one is refused.
    expect(normalizeLink({ ...soil, term: { taxonomy: 'categories', id: 'clay' } }, s, 'Link')).toEqual({
      type: 'collection',
      target: 'posts'
    });
    expect(normalizeLink('collection:posts/categories/clay', s, 'Link')).toEqual({ type: 'collection', target: 'posts' });
    expect(() => normalizeLink({ ...soil, term: 'soil' }, s, 'Link')).toThrow(/\{ taxonomy, id \}/);
    expect(() => normalizeLink('collection:nothing/categories/soil', s, 'Link')).toThrow(/collection "nothing" does not exist/);
    expect(() => normalizeLink('collection:posts/categories/', s, 'Link')).toThrow(/collection:<ID>\/<grouping>\/<term>/);
    expect(() => normalizeLink('collection:posts/categories/ ', s, 'Link')).toThrow(/collection:<ID>\/<grouping>\/<term>/);
    // The index by its address is still the index.
    expect(normalizeLink('/blog/', s, 'Link')).toEqual({ type: 'collection', target: 'posts' });
    // By the archive's address too, as a browser copies it.
    expect(normalizeLink('/blog/category/soil/', s, 'Link')).toEqual(soil);
    expect(normalizeLink('/blog/tag/tools', s, 'Link')).toEqual(tools);
    // The assistant's section writes take the archive's address too, never as a page still to come.
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const issues: Array<{ field: string; message: string }> = [];
    const ctaOf = (state: ProjectState) => (state.site.shell.header.nodes[header.id] as InstanceNode).props.ctaLink;
    const checked = checkProps(s.components[header.definitionId], { ctaLink: '/blog/category/soil/' }, s, 'props', issues);
    expect([checked.props.ctaLink, checked.deferred, issues]).toEqual([soil, [], []]);
    // Written without its slashes, as a model may, it is the same archive.
    expect(checkProps(s.components[header.definitionId], { ctaLink: 'blog/tag/tools' }, s, 'props', issues).props.ctaLink).toEqual(tools);
    expect(issues).toEqual([]);
    // Sent as a page with a new tab it keeps the tab; with a section, which an archive has not got, it is refused, never
    // saved as a link to a page still to come.
    expect(
      checkProps(
        s.components[header.definitionId],
        { ctaLink: { type: 'page', target: '/blog/category/soil/', newTab: true } },
        s,
        'props',
        issues
      ).props.ctaLink
    ).toEqual({ ...soil, newTab: true });
    expect(issues).toEqual([]);
    const sectioned = checkProps(
      s.components[header.definitionId],
      { ctaLink: { type: 'page', target: '/blog/category/soil/', anchor: 'details' } },
      s,
      'props',
      issues
    );
    expect([sectioned.deferred, issues.length]).toEqual([[], 1]);
    s = run(s, { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: header.id, prop: 'ctaLink', value: soil });
    expect(ctaOf(s)).toEqual(soil);
    expect(validateState(s).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    // The website sends it to the term's archive at its current address.
    expect(resolveLink(soil, { state: s } as never)).toEqual({ href: '/blog/category/soil/' });
    expect(resolveLink(tools, { state: s } as never)).toEqual({ href: '/blog/tag/tools/' });
    const moved = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    expect(resolveLink(ctaOf(moved) as LinkValue, { state: moved } as never)).toEqual({ href: '/journal/category/soil/' });
    // Renamed, the button follows the term; removed, it goes to the collection's index.
    const renamed = run(s, {
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'soil',
      label: 'Soils'
    });
    expect(ctaOf(renamed)).toEqual({ ...soil, term: { taxonomy: 'categories', id: 'soils' } });
    expect(resolveLink(ctaOf(renamed) as LinkValue, { state: renamed } as never)).toEqual({ href: '/blog/category/soils/' });
    const removed = run(renamed, { type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'soils' });
    expect(ctaOf(removed)).toEqual({ type: 'collection', target: 'posts' });
    // A button placed on a page holds one too; a copy pasted after its term was renamed goes to the index, as the
    // live links went.
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    const placed = run(
      s,
      { type: 'node.insert', owner, parentId: null, primitive: 'button', newNodeId: 'n_soil' },
      { type: 'node.setContent', owner, nodeId: 'n_soil', field: 'link', value: soil }
    );
    expect(placed.pages[about.id].nodes.n_soil).toMatchObject({ kind: 'link', link: soil });
    const clip = captureClipboard(placed, about.id, 'n_soil');
    const later = run(placed, {
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'soil',
      label: 'Soils'
    });
    expect(later.pages[about.id].nodes.n_soil).toMatchObject({
      kind: 'link',
      link: { ...soil, term: { taxonomy: 'categories', id: 'soils' } }
    });
    const pasted = applyOperations(later, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner }], { clipboards: [clip] }).state
      .pages[about.id];
    expect((pasted.nodes[pasted.rootIds.at(-1)!] as { link?: LinkValue }).link).toEqual({ type: 'collection', target: 'posts' });
  });

  it('refuses to paste a copied button whose entry was removed since it was copied (#2764)', () => {
    let s = blog();
    const about = pageAt(s, '/about/');
    const owner = { kind: 'page' as const, id: about.id };
    s = run(
      s,
      { type: 'node.insert', owner, parentId: null, primitive: 'button', newNodeId: 'n_read' },
      { type: 'node.setContent', owner, nodeId: 'n_read', field: 'link', value: { type: 'entry', target: 'en_winter' } }
    );
    const clip = captureClipboard(s, about.id, 'n_read');
    s = run(s, {
      type: 'node.setContent',
      owner,
      nodeId: 'n_read',
      field: 'link',
      value: { type: 'entry', target: 'en_winter', query: '?ref=about', newTab: true }
    });
    const copied = captureClipboard(s, about.id, 'n_read');
    const pasted = applyOperations(s, [{ type: 'node.paste', clipboardId: copied.id, toOwner: owner }], { clipboards: [copied] }).state
      .pages[about.id];
    expect(pasted.nodes[pasted.rootIds.at(-1)!]).toMatchObject({
      kind: 'link',
      link: { type: 'entry', target: 'en_winter', query: '?ref=about', newTab: true }
    });
    const gone = run(
      s,
      { type: 'node.remove', owner, nodeId: 'n_read' },
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_winter' }
    );
    expect(() => applyOperations(gone, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner }], { clipboards: [clip] })).toThrow(
      /links to the "Winter hours" entry/
    );
  });

  it('guards links to an entry it removes, or points them at a replacement entry or page', () => {
    const s = run(
      blog(),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['Read [the spring post](entry:en_spring).'] },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: ['A link to [itself](entry:en_spring).'] },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_other', title: 'Other' }
    );
    expect(entryLinkUses(s, 'en_spring')).toHaveLength(1);
    expect(entryLinkUses(s, 'en_spring')[0]).toMatchObject({
      owner: { kind: 'entry', id: 'en_winter', collectionId: 'posts' },
      where: 'Winter hours (Posts)',
      label: 'the spring post'
    });
    expect(() => apply(s, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' }])).toThrow(
      /1 link points to “Spring open studio”/
    );
    const two = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_other', body: ['Also [spring](entry:en_spring).'] });
    expect(() => apply(two, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' }])).toThrow(
      /2 links point to “Spring open studio”/
    );
    const toEntry = apply(s, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementEntryId: 'en_other' }]);
    expect(toEntry.results[0]).toMatchObject({ referencesRepointed: 1 });
    expect(toEntry.state.collections.posts.entries).not.toHaveProperty('en_spring');
    expect(() =>
      apply(s, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementEntryId: 'en_missing' }])
    ).toThrow(/replacement entry "en_missing" does not exist/);
    expect(() =>
      apply(s, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementPageId: 'pg_missing' }])
    ).toThrow(/replacement page does not exist/);
    expect(JSON.stringify(toEntry.state.collections.posts.entries.en_winter.body)).toContain('{"type":"entry","target":"en_other"}');
    const about = pageAt(s, '/about/');
    const toPage = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementPageId: about.id });
    expect(JSON.stringify(toPage.collections.posts.entries.en_winter.body)).toContain(`{"type":"page","target":"${about.id}"}`);
    expect(toPage.collections.posts.entries).not.toHaveProperty('en_spring');
    expect(validateState(toPage).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    expect(() =>
      apply(s, [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementEntryId: 'en_spring' }])
    ).toThrow(/different entry/);
    expect(() =>
      apply(s, [
        { type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring', replacementEntryId: 'en_other', replacementPageId: about.id }
      ])
    ).toThrow(/not both/);
  });

  it('removes a collection with links only among its own entries, and refuses one linked from outside', () => {
    const s = run(
      blog(),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['Read [the spring post](entry:en_spring).'] },
      { type: 'collection.create', collectionId: 'projects' },
      { type: 'entry.create', collectionId: 'projects', entryId: 'en_hall', title: 'Town hall' }
    );
    const r = apply(s, [{ type: 'collection.remove', collectionId: 'posts' }]);
    expect(r.results[0]).toEqual({ collectionId: 'posts', removedEntries: 2 });
    expect(r.state.collections).not.toHaveProperty('posts');
    expect(r.state.collections.projects.entries).toHaveProperty('en_hall');
    const linked = run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', body: ['See [winter](entry:en_winter).'] });
    expect(() => apply(linked, [{ type: 'collection.remove', collectionId: 'posts' }])).toThrow(
      /1 link outside the Posts collection points to its entries: “[^”]+” in Town hall \(Projects\)\./
    );
  });

  it('points page links inside entries at the replacement when a page is removed', () => {
    let s = blog();
    const contact = pageAt(s, '/contact/');
    const about = pageAt(s, '/about/');
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['Questions? [Contact us](/contact/).'] });
    expect(pageLinkUses(s, contact.id).filter((u) => u.owner.kind === 'entry')).toHaveLength(1);
    // The entry's link counts like any other: removing the page without a replacement is refused.
    const refsWithout = pageLinkUses(s, contact.id).filter((u) => !u.card).length;
    expect(refsWithout).toBeGreaterThan(0);
    const next = run(s, { type: 'page.remove', pageId: contact.id, replacementPageId: about.id });
    expect(JSON.stringify(next.collections.posts.entries.en_winter.body)).toContain(`{"type":"page","target":"${about.id}"}`);
    // A page only an entry links to is guarded like any other.
    const lonely = apply(s, [{ type: 'page.create', pageId: 'pg_lonely', title: 'Lonely' }]).state;
    const linked = run(lonely, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body: ['[Lonely](/lonely/)'] });
    expect(() => apply(lonely, [{ type: 'page.remove', pageId: 'pg_lonely' }])).not.toThrow();
    let refused: unknown;
    try {
      apply(linked, [{ type: 'page.remove', pageId: 'pg_lonely' }]);
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(EngineError);
    expect((refused as EngineError).details).toEqual({ references: 1 });
    expect(validateState(next).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
  });

  it('counts featured images, picture fields and their defaults as uses, and follows an image replacement', () => {
    let s = run(
      site(),
      {
        type: 'collection.create',
        collectionId: 'projects',
        fields: {
          hero: { type: 'image', label: 'Hero', default: { assetId: 'img_b', alt: 'Default' } },
          client: { type: 'string', label: 'Client' }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Town hall',
        featuredImage: 'img_a',
        values: { hero: { assetId: 'img_a', alt: 'Hall' }, client: 'img_b' }
      },
      { type: 'entry.create', collectionId: 'projects', entryId: 'en_park', title: 'Park', featuredImage: 'img_a' }
    );
    const before = assetUsages(site());
    const used = assetUsages(s);
    // Two featured images and one picture field use img_a; img_b only as the field's default, never as a client's name.
    expect((used.img_a ?? 0) - (before.img_a ?? 0)).toBe(3);
    expect((used.img_b ?? 0) - (before.img_b ?? 0)).toBe(1);
    expect(() => apply(s, [{ type: 'asset.remove', assetId: 'img_a' }])).toThrow(/used 3 times/);
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImage: 'doc_a' }])).toThrow(
      /not a picture/
    );
    expect(() => apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImage: 'img_missing' }])).toThrow(
      /not in the library/
    );
    s = run(s, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' }, { type: 'asset.remove', assetId: 'img_a' });
    expect(s.collections.projects.entries.en_hall).toMatchObject({ featuredImage: 'img_b', values: { hero: { assetId: 'img_b' } } });
    expect(s.collections.projects.entries.en_park.featuredImage).toBe('img_b');
    // Removing the entries frees the image.
    s = run(
      s,
      { type: 'collection.update', collectionId: 'projects', fields: {} },
      { type: 'collection.remove', collectionId: 'projects' }
    );
    expect(assetUsages(s).img_b ?? 0).toBe(before.img_b ?? 0);
    expect(run(s, { type: 'asset.remove', assetId: 'img_b' }).assets.assets).not.toHaveProperty('img_b');
  });

  it('moves picture field defaults and values to a replacement image, their suggested descriptions with them', () => {
    const base = site();
    base.assets.assets.img_a.altSuggestion = 'Old view';
    base.assets.assets.img_b.altSuggestion = 'New view';
    let s = run(
      base,
      {
        type: 'collection.create',
        collectionId: 'projects',
        fields: { hero: { type: 'image', label: 'Hero', default: { assetId: 'img_a', alt: 'Old view' } } }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Hall',
        values: { hero: { assetId: 'img_a', alt: 'Old view' } }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_park',
        title: 'Park',
        values: { hero: { assetId: 'img_a', alt: 'The park at dusk' } },
        featuredImage: 'img_a'
      }
    );
    s = run(s, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' }, { type: 'asset.remove', assetId: 'img_a' });
    expect(s.collections.projects.settings.fields.hero.default).toEqual({ assetId: 'img_b', alt: 'New view' });
    expect(s.collections.projects.entries.en_hall.values.hero).toEqual({ assetId: 'img_b', alt: 'New view' });
    expect(s.collections.projects.entries.en_park.values.hero).toEqual({ assetId: 'img_b', alt: 'The park at dusk' });
    expect(s.assets.assets).not.toHaveProperty('img_a');
    // A copy of the same picture keeps every description.
    const copy = run(
      base,
      {
        type: 'collection.create',
        collectionId: 'projects',
        fields: { hero: { type: 'image', label: 'Hero', default: { assetId: 'img_a', alt: 'Old view' } } }
      },
      { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', keepAlt: true }
    );
    expect(copy.collections.projects.settings.fields.hero.default).toEqual({ assetId: 'img_b', alt: 'Old view' });
    // Removing a featured image is one use fewer.
    const before = assetUsages(s).img_b;
    expect(assetUsages(run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_park', featuredImage: null })).img_b).toBe(
      before - 1
    );
    // An image is an asset ID or nothing.
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { hero: { assetId: ['img_b'], alt: 'x' } } }])
    ).toThrow(/assetId must be an asset ID or null/);
    expect(
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', values: { hero: { assetId: '', alt: '' } } }).collections
        .projects.entries.en_hall.values.hero
    ).toEqual({ assetId: null, alt: '' });
  });

  it("keeps an entry's own description of its featured image with that picture alone (#1419)", () => {
    const at = (s: ProjectState) => s.collections.projects.entries.en_hall;
    const update = (s: ProjectState, fields: Partial<Extract<EditOperation, { type: 'entry.update' }>>) =>
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', ...fields } as EditOperation);
    let s = run(
      site(),
      { type: 'collection.create', collectionId: 'projects' },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Hall',
        featuredImage: 'img_a',
        featuredImageAlt: '  The hall\n at  dusk '
      }
    );
    // Kept on one line, as a picture's description is.
    expect(at(s)).toMatchObject({ featuredImage: 'img_a', featuredImageAlt: 'The hall at dusk' });
    // Another detail, or the same picture again, leaves it.
    s = update(s, { title: 'Town hall', featuredImage: 'img_a' });
    expect(at(s).featuredImageAlt).toBe('The hall at dusk');
    // It describes alone what is there now.
    s = update(s, { featuredImageAlt: 'The hall at night' });
    expect(at(s).featuredImageAlt).toBe('The hall at night');
    // Another picture without words of its own starts with none: the old ones were of the old picture.
    const other = at(update(s, { featuredImage: 'img_b' }));
    expect(other.featuredImage).toBe('img_b');
    expect(other).not.toHaveProperty('featuredImageAlt');
    expect(at(update(s, { featuredImage: 'img_b', featuredImageAlt: 'The park' }))).toMatchObject({
      featuredImage: 'img_b',
      featuredImageAlt: 'The park'
    });
    // Cleared, it goes back to the library's suggestion; removing the picture removes its words with it.
    expect(at(update(s, { featuredImageAlt: '' }))).not.toHaveProperty('featuredImageAlt');
    expect(at(update(s, { featuredImageAlt: null }))).not.toHaveProperty('featuredImageAlt');
    for (const featuredImage of [null, '']) {
      const removed = at(update(s, { featuredImage }));
      expect(removed).not.toHaveProperty('featuredImage');
      expect(removed).not.toHaveProperty('featuredImageAlt');
    }
    // Words with no picture to describe are refused, whether the picture goes with them or was never there.
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImage: null, featuredImageAlt: 'The hall' }])
    ).toThrow(/needs a featured image/);
    expect(() =>
      apply(update(s, { featuredImage: null }), [
        { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImageAlt: 'The hall' }
      ])
    ).toThrow(/no featured image to describe/);
    expect(update(update(s, { featuredImage: null }), { featuredImageAlt: '' })).toBeDefined();
    // Within a picture description's limit.
    expect(
      validateOperation({ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImageAlt: 'x'.repeat(300) }).ok
    ).toBe(true);
    expect(
      validateOperation({ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImageAlt: 'x'.repeat(301) }).ok
    ).toBe(false);
  });

  it('keeps whether an entry’s featured image is decorative with that picture alone, and its words for when it is turned off (#2786)', () => {
    const at = (s: ProjectState) => s.collections.projects.entries.en_hall;
    const update = (s: ProjectState, fields: Partial<Extract<EditOperation, { type: 'entry.update' }>>) =>
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', ...fields } as EditOperation);
    let s = run(
      site(),
      { type: 'collection.create', collectionId: 'projects' },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Hall',
        featuredImage: 'img_a',
        featuredImageAlt: 'The hall',
        featuredImageDecorative: true
      }
    );
    expect(at(s)).toMatchObject({ featuredImage: 'img_a', featuredImageAlt: 'The hall', featuredImageDecorative: true });
    expect(featuredPicture(s, at(s))).toEqual({ assetId: 'img_a', alt: '', decorative: true });
    // The same picture again, or its words changed, leaves it decorative.
    expect(at(update(s, { featuredImageAlt: 'The great hall' }))).toMatchObject({
      featuredImageAlt: 'The great hall',
      featuredImageDecorative: true
    });
    s = update(s, { featuredImage: 'img_a', featuredImageAlt: 'The town hall' });
    expect(at(s)).toMatchObject({ featuredImageAlt: 'The town hall', featuredImageDecorative: true });
    // Turned off, its own words are said again.
    const off = at(update(s, { featuredImageDecorative: false }));
    expect(off).not.toHaveProperty('featuredImageDecorative');
    expect(featuredPicture(s, off)).toEqual({ assetId: 'img_a', alt: 'The town hall' });
    // Another picture starts without it, unless it is said with the picture; removing the picture removes it.
    expect(at(update(s, { featuredImage: 'img_b' }))).not.toHaveProperty('featuredImageDecorative');
    expect(at(update(s, { featuredImage: 'img_b', featuredImageDecorative: true }))).toMatchObject({
      featuredImage: 'img_b',
      featuredImageDecorative: true
    });
    expect(at(update(s, { featuredImage: null }))).not.toHaveProperty('featuredImageDecorative');
    // A picture that is not there is never decorative.
    expect(() =>
      apply(s, [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImage: null, featuredImageDecorative: true }])
    ).toThrow(/decorative needs a featured image/);
    expect(() =>
      apply(update(s, { featuredImage: null }), [
        { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImageDecorative: true }
      ])
    ).toThrow(/no featured image to mark decorative/);
    expect(update(update(s, { featuredImage: null }), { featuredImageDecorative: false })).toBeDefined();
  });

  it('changes one picture of an entry’s text alone, every other block as stored (#2786)', () => {
    const at = (s: ProjectState) => s.collections.projects.entries.en_hall;
    const picture = (s: ProjectState, bodyPicture: Record<string, unknown>) =>
      run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', bodyPicture } as EditOperation);
    const s = run(site(), { type: 'collection.create', collectionId: 'projects' }, {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_hall',
      title: 'Hall',
      body: [
        'Before **it**.',
        { type: 'image', assetId: 'img_a', alt: 'The hall', caption: 'Dusk' },
        { type: 'image', assetId: 'img_a', alt: 'The hall again' },
        'After.'
      ]
    } as EditOperation);
    // A block kept in a form the engine would write more simply (two spans with the same marks) stays as it is.
    s.collections.projects.entries.en_hall.body[3] = { type: 'p', spans: [{ text: 'Af' }, { text: 'ter.' }] };
    const body = structuredClone(at(s).body);
    const quiet = picture(s, { block: 2, decorative: true });
    expect(at(quiet).body).toEqual([body[0], body[1], { ...body[2], decorative: true }, body[3]]);
    expect(at(picture(quiet, { block: 2, decorative: false })).body).toEqual(body);
    expect(at(picture(s, { block: 1, alt: '  The hall\n at night ', caption: '  Night  ' })).body[1]).toEqual({
      type: 'image',
      assetId: 'img_a',
      alt: 'The hall at night',
      caption: 'Night'
    });
    expect(at(picture(s, { block: 1, caption: '' })).body[1]).toEqual({ type: 'image', assetId: 'img_a', alt: 'The hall' });
    expect(() => picture(s, { block: 0, decorative: true })).toThrow(/block 0 of its text is not a picture/);
    expect(() => picture(s, { block: 9, decorative: true })).toThrow(/block 9 of its text is not a picture/);
    expect(() => picture(s, { block: 1 })).toThrow(/say what changes about the picture/);
    expect(() => picture(s, { block: 1, alt: ' ' })).toThrow(/picture 1 in its text needs a description, or mark it decorative/);
    expect(() => picture(s, { block: 1, caption: 'x'.repeat(301) })).toThrow(/caption/);
    // Its words still keep the whole text within an article's length.
    const full = structuredClone(s);
    full.collections.projects.entries.en_hall.body[0] = {
      type: 'p',
      spans: [{ text: 'x'.repeat(150_000 - 'The hall'.length - 'Dusk'.length - 'The hall again'.length - 'Af'.length - 'ter.'.length) }]
    };
    expect(at(picture(full, { block: 1, alt: 'The hall' })).body[1]).toMatchObject({ alt: 'The hall' });
    expect(() => picture(full, { block: 1, caption: 'Dusk!' })).toThrow(/longer than 150000 characters/);
    // Another picture stored without words (written by hand) is counted as having none, and never stops the edit.
    const handmade = structuredClone(s);
    delete (handmade.collections.projects.entries.en_hall.body[2] as { alt?: string }).alt;
    expect(at(picture(handmade, { block: 1, decorative: true })).body[1]).toMatchObject({ decorative: true });
    expect(() =>
      apply(s, [
        {
          type: 'entry.update',
          collectionId: 'projects',
          entryId: 'en_hall',
          body: [],
          bodyPicture: { block: 1, decorative: true }
        } as EditOperation
      ])
    ).toThrow(/not both/);
    expect(
      validateOperation({
        type: 'entry.update',
        collectionId: 'projects',
        entryId: 'en_hall',
        bodyPicture: { block: 1, decorative: true, other: 1 }
      }).ok
    ).toBe(false);
  });

  it("keeps an entry's own featured image description through an image replacement, as a picture field's (#1419)", () => {
    const base = site();
    base.assets.assets.img_a.altSuggestion = 'Old view';
    base.assets.assets.img_b.altSuggestion = 'New view';
    const s = run(
      base,
      {
        type: 'collection.create',
        collectionId: 'projects',
        fields: { hero: { type: 'image', label: 'Hero', default: { assetId: null, alt: '' } } }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Hall',
        featuredImage: 'img_a',
        featuredImageAlt: 'The hall at dusk',
        values: { hero: { assetId: 'img_a', alt: 'The hall at dusk' } }
      },
      // The entry's own words, even the same as the old picture's suggestion: they are still its own.
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_park',
        title: 'Park',
        featuredImage: 'img_a',
        featuredImageAlt: 'Old view'
      },
      { type: 'entry.create', collectionId: 'projects', entryId: 'en_yard', title: 'Yard', featuredImage: 'img_a' },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_shed',
        title: 'Shed',
        featuredImage: 'img_b',
        featuredImageAlt: 'The hall at dusk'
      }
    );
    for (const replace of [{}, { keepAlt: true }]) {
      const e = run(s, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', ...replace }).collections.projects.entries;
      // Kept with the picture, as the picture field's own description on the same entry is.
      expect(e.en_hall).toMatchObject({
        featuredImage: 'img_b',
        featuredImageAlt: 'The hall at dusk',
        values: { hero: { assetId: 'img_b', alt: 'The hall at dusk' } }
      });
      expect(e.en_park).toMatchObject({ featuredImage: 'img_b', featuredImageAlt: 'Old view' });
      expect(e.en_yard.featuredImage).toBe('img_b');
      expect(e.en_yard).not.toHaveProperty('featuredImageAlt');
      expect(e.en_shed).toEqual(s.collections.projects.entries.en_shed);
    }
  });

  it('leaves collections showing the old image when only chosen places are replaced', () => {
    const s = run(
      site(),
      { type: 'site.update', favicon: 'img_a' },
      {
        type: 'collection.create',
        collectionId: 'projects',
        fields: { hero: { type: 'image', label: 'Hero', default: { assetId: 'img_a', alt: '' } } }
      },
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_hall',
        title: 'Hall',
        featuredImage: 'img_a',
        values: { hero: { assetId: 'img_a', alt: '' } }
      }
    );
    // Collections' uses have no place a replacement can name, so they change only with every other use.
    const some = run(s, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b', uses: [{ kind: 'site', field: 'favicon' }] });
    expect(some.site.favicon).toBe('img_b');
    expect(some.collections.projects.entries.en_hall).toMatchObject({ featuredImage: 'img_a', values: { hero: { assetId: 'img_a' } } });
    expect(some.collections.projects.settings.fields.hero.default).toMatchObject({ assetId: 'img_a' });
    const all = run(s, { type: 'asset.replace', assetId: 'img_a', withAssetId: 'img_b' });
    expect(all.site.favicon).toBe('img_b');
    expect(all.collections.projects.entries.en_hall).toMatchObject({ featuredImage: 'img_b', values: { hero: { assetId: 'img_b' } } });
    expect(all.collections.projects.settings.fields.hero.default).toMatchObject({ assetId: 'img_b' });
  });

  it('reports what hand edits break: shared addresses, damaged entries, missing pictures and broken links', () => {
    const s = run(blog(), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_winter',
      featuredImage: 'img_a',
      body: ['[About](/about/)']
    });
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const broken = structuredClone(s);
    broken.collections.posts.entries.en_winter.slug = pageAt(s, '/about/').route.slice(1, -1);
    broken.collections.posts.settings.route = '/';
    const codes = (st: ProjectState) => validateState(st).map((d) => d.code);
    expect(codes(broken)).toContain('ROUTE_INVALID');
    const clash = structuredClone(s);
    clash.pages[pageAt(s, '/about/').id].route = '/blog/winter-hours/';
    expect(validateState(clash).find((d) => d.code === 'ROUTE_DUPLICATE')?.message).toMatch(
      /About and the entry “Winter hours” share \/blog\/winter-hours\//
    );
    const kept = structuredClone(s);
    kept.site.redirects = [{ from: '/blog/', pageId: pageAt(s, '/about/').id }];
    expect(validateState(kept).find((d) => d.code === 'ROUTE_DUPLICATE')?.message).toMatch(
      /The old address \/blog\/ and the Posts collection share \/blog\//
    );
    const gone = structuredClone(s);
    delete gone.assets.assets.img_a;
    delete gone.pages[pageAt(s, '/about/').id];
    gone.site.pageOrder = gone.site.pageOrder.filter((id) => gone.pages[id]);
    gone.collections.posts.entries.en_winter.terms = { tags: ['nope'] };
    gone.collections.posts.entries.en_winter.publishedAt = 'soon';
    expect(codes(gone)).toEqual(expect.arrayContaining(['ASSET_MISSING', 'LINK_BROKEN', 'TERM_UNKNOWN', 'ENTRY_DATE_INVALID']));
    const damaged = structuredClone(s);
    (damaged.collections.posts.entries.en_winter as { body: unknown }).body = 'text';
    expect(codes(damaged)).toContain('ENTRY_INVALID');
    // Each check on its own, named on its entry.
    const only = (mutate: (st: ProjectState) => void, code: string, message: RegExp) => {
      const st = structuredClone(s);
      mutate(st);
      const found = validateState(st).filter((d) => d.code === code && d.owner?.kind === 'entry');
      expect(found.map((d) => d.message).join('\n'), code).toMatch(message);
    };
    only(
      (st) =>
        (st.collections.posts.entries.en_winter.body = [{ type: 'p', spans: [{ text: 'x', link: { type: 'page', target: 'pg_gone' } }] }]),
      'LINK_BROKEN',
      /a page that no longer exists/
    );
    only(
      (st) =>
        (st.collections.posts.entries.en_winter.body = [{ type: 'p', spans: [{ text: 'x', link: { type: 'entry', target: 'en_gone' } }] }]),
      'LINK_BROKEN',
      /an entry that no longer exists/
    );
    only((st) => (st.collections.posts.entries.en_winter.slug = 'bad/slug'), 'ROUTE_INVALID', /its slug is not one lowercase part/);
    only((st) => ((st.collections.posts.entries.en_winter as { body: unknown }).body = [{}]), 'ENTRY_INVALID', /is damaged/);
    only((st) => (st.collections.posts.entries.en_winter.featuredImage = 'doc_a'), 'ASSET_NOT_IMAGE', /“Guide doc_a”, which is a document/);
    // An old page address on an entry's own address.
    const kept2 = structuredClone(s);
    kept2.site.redirects = [{ from: '/blog/winter-hours/', pageId: pageAt(s, '/about/').id }];
    expect(validateState(kept2).find((d) => d.code === 'ROUTE_DUPLICATE')?.owner).toEqual({ kind: 'entry', id: 'en_winter' });
    // A damaged choice field is reported, never thrown on.
    const choice = run(
      s,
      { type: 'collection.update', collectionId: 'posts', fields: { mood: { type: 'enum', label: 'Mood', options: ['calm'] } } },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', values: { mood: 'calm' } }
    );
    (choice.collections.posts.settings.fields.mood as { options: unknown }).options = 'calm';
    expect(codes(choice)).toContain('COLLECTION_INVALID');
    for (const options of [[], [{}]]) {
      (choice.collections.posts.settings.fields.mood as { options: unknown }).options = options;
      expect(codes(choice), JSON.stringify(options)).toContain('COLLECTION_INVALID');
    }
  });

  it('accepts every operation through the shared validator', () => {
    const ops: unknown[] = [
      { type: 'collection.create', collectionId: 'posts', route: '/blog/' },
      { type: 'collection.update', collectionId: 'posts', taxonomies: { tags: { label: 'Tags', terms: { a: { label: 'A' } } } } },
      { type: 'collection.remove', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', title: 'Hi', body: 'Text' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_abcd', updatedAt: null },
      { type: 'entry.reorder', collectionId: 'posts', entryIds: null },
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_abcd', replacementEntryId: 'en_efgh' }
    ];
    for (const op of ops) expect(validateOperation(op).ok, JSON.stringify(op)).toBe(true);
    for (const op of [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_abcd', draft: 'false' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'wrong', title: 'Hi' },
      { type: 'entry.reorder', collectionId: 'posts', entryIds: 'en_abcd' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_abcd', publishedAt: '1 May 2026' }
    ])
      expect(validateOperation(op).ok, JSON.stringify(op)).toBe(false);
    // Object-prototype names are never keys or IDs.
    expect(
      validateOperation({ type: 'entry.update', collectionId: 'posts', entryId: 'en_abcd', terms: JSON.parse('{"__proto__": ["x"]}') }).ok
    ).toBe(false);
    expect(validateOperation({ type: 'entry.update', collectionId: 'posts', entryId: '__proto__' }).ok).toBe(false);
  });

  it('is never offered to the assistant', () => {
    const offered = JSON.stringify([
      toolDefinitions(),
      toolDefinitions({ codeEnabled: false }),
      toolDefinitions({ codeEnabled: false, definitionOps: true }),
      toolDefinitions({ codeEnabled: true, definitionOps: true })
    ]);
    expect(offered).toContain('"page.create"');
    for (const t of [
      'collection.create',
      'collection.update',
      'collection.remove',
      'entry.create',
      'entry.update',
      'entry.reorder',
      'entry.remove'
    ])
      expect(offered).not.toContain(`"${t}"`);
  });
});

describe('an imported post keeps its old address (#399)', () => {
  const create = (s: ProjectState, from: string, extra: Partial<EditOperation & { type: 'entry.create' }> = {}) =>
    apply(s, [
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_import',
        title: 'Winter workshop',
        slug: 'winter-workshop',
        publishedAt: '2019-03-01',
        draft: false,
        redirectFrom: from,
        ...extra
      } as EditOperation
    ]);

  it('keeps the old permalink working for the new entry', () => {
    const s = create(blog(), '/2019/03/winter-workshop/').state;
    expect(s.site.redirects).toEqual([{ from: '/2019/03/winter-workshop/', entryId: 'en_import' }]);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    expect(routeOwners(s).find((o) => o.route === '/2019/03/winter-workshop/')).toMatchObject({ kind: 'redirect', entryId: 'en_import' });
  });

  it('refuses an old address the site cannot have, Home, its own, or one something holds', () => {
    expect(() => create(blog(), '/?p=12')).toThrow(EngineError);
    expect(() => create(blog(), '/?p=12/')).toThrow(
      /can’t be part of an old address: use only letters, numbers, spaces, hyphens, underscores and tildes/
    );
    expect(() => create(blog(), '/')).toThrow(/the Home page keeps its own address/);
    // Deeper than an address of the website's own can be, as a dated permalink in a folder is (#5961), but never past any old one's.
    expect(create(blog(), '/2019/03/01/a/b/').state.site.redirects).toEqual([{ from: '/2019/03/01/a/b/', entryId: 'en_import' }]);
    expect(create(blog(), '/2019/03/01/a/b/c/d/').state.site.redirects).toHaveLength(1);
    expect(() => create(blog(), '/2019/03/01/a/b/c/d/e/')).toThrow(/levels/);
    expect(() => create(blog(), '/blog/winter-workshop/')).toThrow(/its own address/);
    expect(() => create(blog(), '/about/')).toThrow(/already the address of the page/);
    expect(() => create(blog(), '/blog/spring-open-studio/')).toThrow(/already the address of the entry/);
    expect(() => create(blog(), '/blog/page/2/')).toThrow(/archive pages/);
    const s = blog();
    s.site.redirects = [{ from: '/old/', pageId: pageAt(s, '/about/').id }];
    expect(() => create(s, '/old/')).toThrow(/already the address/);
  });

  it('is kept for a draft too, and the website sends visitors there once it is published (#1501)', () => {
    const s = create(blog(), '/2019/03/winter-workshop/', { draft: true }).state;
    expect(s.site.redirects).toEqual([{ from: '/2019/03/winter-workshop/', entryId: 'en_import' }]);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    expect(publishedState(s).site.redirects ?? []).not.toContainEqual(expect.objectContaining({ entryId: 'en_import' }));
    const live = apply(s, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_import', draft: false }]).state;
    expect(publishedState(live).site.redirects).toContainEqual({ from: '/2019/03/winter-workshop/', entryId: 'en_import' });
    // An entry created without saying is a draft, and keeps its old address the same way.
    const untold = apply(blog(), [
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_untold', title: 'Untold', redirectFrom: '/old/' } as EditOperation
    ]).state;
    expect(untold.collections.posts.entries.en_untold.draft).toBe(true);
    expect(untold.site.redirects).toContainEqual({ from: '/old/', entryId: 'en_untold' });
  });

  it('is part of the batch: an entry created later cannot take the address it keeps', () => {
    expect(() =>
      apply(blog(), [
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_one',
          title: 'One',
          draft: false,
          redirectFrom: '/blog/two/'
        } as EditOperation,
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_two', title: 'Two', slug: 'two' }
      ])
    ).toThrow(/already the address/);
  });
});
