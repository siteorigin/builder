/**
 * Blog feeds, archives and pagination (#397): sections that list a collection's published entries anywhere on the
 * site, newest first by publication date, and the static pages of a collection's index and category archives, a page
 * size at a time, with Previous and Next links between them.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { AssetRecord, ComponentDefinition, InstanceNode, ListProp, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizePropSchema } from '@engine/schema';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateLayout, generateProject, pageFile, resolveInstanceProps, routeId } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { pageLinks } from '@generator/archive';
import { browseIndexFile } from '@generator/collection-browse';
import { GenerationCache } from '@generator/cache';
import { archivePages, deliveredArchives } from '@shared/archives';
import { deliveredEntries, orderedEntries } from '@shared/collections';
import { scheduledMoment } from '@shared/dates';
import { withPublished } from '@shared/published';
import { codeEntryQueries, entryQuery, entryQueryKey, entryRows, pinState, publishedEntries, termsNamed } from '@shared/entry-feed';
import { propsJsonSchema } from '@agent/propschema';
import { readFileSync } from 'node:fs';
import { withheldRoutes } from '../../src/main/export';
import { upsertToolSchema } from '@agent/macros';
import { retrieveExamples } from '@agent/examples';
import { P, TreeBuilder, prop } from '@catalogue/dsl';
import { makeInstance } from '@engine/install';
import { projectDesign } from './fixtures/packs';
import { publicationPlan, sharedPageIds } from '@generator/checks';
import { thumbKey } from '../../src/main/runtime/component-thumbs';
import { projectSummary, propSchemaSummary } from '@agent/context';
import { placedFeedRows } from '@shared/model';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** The project once the website has been exported as it is now: only addresses it delivered are kept when they move (#3093). */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
const page = (id: string): OwnerRef => ({ kind: 'page', id });
const POSTS: OwnerRef = { kind: 'template', id: 'posts' };

const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01',
  description: 'The studio kiln',
  variants: [
    { width: 480, file: 'static/assets/kiln-1a2b3c4d-480w.jpg' },
    { width: 960, file: 'static/assets/kiln-1a2b3c4d-960w.jpg' }
  ]
} as AssetRecord;

const post = (entryId: string, title: string, publishedAt: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title}.`],
    ...extra
  }) as EditOperation;

/**
 * A studio blog: five published posts across two categories (one with a picture, one backdated before the rest) and a
 * newer draft, with no manual entry order so default chronology applies.
 */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = 'en-GB';
  start.assets.assets[PHOTO.id] = PHOTO;
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' },
    {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' }, events: { label: 'Events' } } },
        tags: { label: 'Tags', terms: { glaze: { label: 'Glaze' } } }
      }
    },
    post('en_kiln', 'New kiln', '2026-04-01', {
      authors: [{ credit: 'Ana Ruiz' }],
      excerpt: 'A bigger kiln for bigger pots.',
      featuredImage: PHOTO.id,
      terms: { categories: ['news'] }
    }),
    post('en_glaze', 'Glaze night', '2026-03-10', { excerpt: 'Mix your own.', terms: { categories: ['craft'], tags: ['glaze'] } }),
    post('en_open', 'Open studio', '2026-02-20', { terms: { categories: ['news'] } }),
    post('en_wheel', 'Wheel basics', '2026-02-01', { terms: { categories: ['craft'] } }),
    post('en_first', 'Hello', '2026-01-05', { terms: { categories: ['news'] } }),
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_secret',
      title: 'Secret plans',
      publishedAt: '2026-05-01',
      body: ['Not yet.'],
      terms: { categories: ['events'] }
    } as EditOperation
  );
}

/** A feed placed on Home, with its node ID. */
function onHome(s: ProjectState, componentId: string, props: Record<string, unknown> = {}) {
  const home = s.site.homePageId;
  const r = applyOperations(s, [{ type: 'node.insert', owner: page(home), componentId, props }]);
  return { s: r.state, home, nodeId: r.results[0].nodeId as string };
}

/** The feed's items as the website resolves them where it is placed. */
function items(s: ProjectState, pageId: string, nodeId: string) {
  const n = s.pages[pageId].nodes[nodeId] as InstanceNode;
  return resolveInstanceProps(s.components[n.definitionId], n, { state: s }).items as Array<Record<string, unknown>>;
}

const titles = (rows: Array<Record<string, unknown>>) => rows.map((r) => r.title);
const route = (f: string) => `src/routes/${f.replace(/^\/|\/$/g, '')}/+page.svelte`;

describe('a blog feed on a page', () => {
  it('lists the newest published posts when no entry order is set, and never a draft', () => {
    const { s, home, nodeId } = onHome(blog(), 'blog.posts');
    expect(titles(items(s, home, nodeId))).toEqual(['New kiln', 'Glaze night', 'Open studio']);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const source = generateProject(publishedState(s)).get(pageFile(s.pages[home]))!;
    // Each card: its date in a <time>, its picture's sizes, its category, its excerpt and its entry's address.
    expect(source).toContain('"date":"2026-04-01"');
    expect(source).toContain('"dateLabel":"1 April 2026"');
    expect(source).toContain('kiln-1a2b3c4d-480w.jpg 480w');
    expect(source).toContain('"category":"News"');
    expect(source).toContain('"excerpt":"A bigger kiln for bigger pots."');
    expect(source).toContain('"href":"/blog/new-kiln/"');
    expect(source).not.toContain('Secret plans');
  });

  it('moves a backdated post down the list', () => {
    let { s, home, nodeId } = onHome(blog(), 'blog.posts', { count: 3 });
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', publishedAt: '2025-12-31' } as EditOperation);
    expect(titles(items(s, home, nodeId))).toEqual(['Glaze night', 'Open studio', 'Wheel basics']);
    // And a draft published moves in at its date.
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_secret', draft: false } as EditOperation);
    expect(titles(items(s, home, nodeId))).toEqual(['Secret plans', 'Glaze night', 'Open studio']);
  });

  it('shows one category or tag, named by its ID or its label, and nothing for a term the collection lacks', () => {
    const s = blog();
    const q = (props: Record<string, unknown>) => titles(entryRows(s, { collection: '', category: '', tag: '', ...props }) as never);
    expect(q({ category: 'craft' })).toEqual(['Glaze night', 'Wheel basics']);
    expect(q({ category: 'News', count: 2 })).toEqual(['New kiln', 'Open studio']);
    expect(q({ tag: 'glaze' })).toEqual(['Glaze night']);
    expect(q({ category: 'craft', tag: 'Glaze' })).toEqual(['Glaze night']);
    expect(q({ category: 'pottery' })).toEqual([]);
    expect(q({ collection: 'events' })).toEqual([]);
    // A count of 0 shows nothing; the featured post shows one.
    expect(q({ count: 0 })).toEqual([]);
    const featured = onHome(s, 'blog.featured', { category: 'craft' });
    expect(titles(items(featured.s, featured.home, featured.nodeId))).toEqual(['Glaze night']);
  });

  it('reads what a placement chose from its own properties, or their defaults', () => {
    const s = onHome(blog(), 'blog.posts', { category: 'news' }).s;
    const def = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    expect(entryQuery(def.properties, { category: 'news' })).toEqual({ collection: '', category: 'news', tag: '', count: 3 });
    // A value bound from further out counts as unset.
    expect(entryQuery(def.properties, { count: { $prop: 'n' } })).toEqual({ collection: '', category: '', tag: '', count: 3 });
  });

  it('works inside a design that places it, as on the page', () => {
    const { s: placed } = onHome(blog(), 'blog.posts');
    const s = structuredClone(placed);
    const grid = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    const wrapper: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.wrapper',
      componentId: 'project.wrapper',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Craft strip',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['inner'] },
          inner: { id: 'inner', kind: 'instance', definitionId: grid.id, props: { category: 'craft', heading: 'Craft notes' } }
        }
      }
    };
    s.components[wrapper.id] = wrapper;
    const home = s.site.homePageId;
    s.pages[home].nodes.n_wrapper = { id: 'n_wrapper', kind: 'instance', definitionId: wrapper.id, props: {} };
    s.pages[home].rootIds.push('n_wrapper');
    const files = generateProject(publishedState(s));
    const source = files.get(pageFile(s.pages[home]))!;
    expect(source).toMatch(/so_pages=\{\{"entries":\{"\[\\"\\",\\"craft\\",\\"\\",\\"\\",3,24\]":\[\{"id":"en_glaze"/);
    expect(source).toContain('"href":"/blog/wheel-basics/"');
    const design = [...files.values()].find((f) => f.includes('so_pages?.entries?.['))!;
    expect(design).toContain('so_pages?.entries?.["[\\"\\",\\"craft\\",\\"\\",\\"\\",3,24]"] ?? []');
    expect(design).not.toContain('Glaze night');
  });
});

describe('related posts in a collection’s layout', () => {
  it('lists the collection’s other posts on each post’s page, never the post itself', () => {
    const s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.posts',
      props: { heading: 'More from the studio' }
    } as EditOperation);
    const files = generateProject(publishedState(s));
    const kiln = files.get(route('/blog/new-kiln/'))!;
    const glaze = files.get(route('/blog/glaze-night/'))!;
    expect(kiln).toContain('More from the studio');
    expect(kiln).not.toContain('"title":"New kiln"');
    expect(kiln).toContain('"title":"Glaze night"');
    expect(glaze).toContain('"title":"New kiln"');
    expect(glaze).not.toContain('"title":"Glaze night"');
  });
});

describe('a collection’s index and category archives', () => {
  const sized = (n: number) => run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: n } as EditOperation);

  it('splits the index into pages of the page size, newest first, with Previous and Next between them', () => {
    const s = sized(2);
    const pages = archivePages(publishedState(s)).filter((p) => !p.term);
    expect(pages.map((p) => [p.route, p.entryIds])).toEqual([
      ['/blog/', ['en_kiln', 'en_glaze']],
      ['/blog/page/2/', ['en_open', 'en_wheel']],
      ['/blog/page/3/', ['en_first']]
    ]);
    const files = generateProject(publishedState(s));
    expect(files.has(route('/blog/page/1/'))).toBe(false);
    const first = files.get(route('/blog/'))!;
    const second = files.get(route('/blog/page/2/'))!;
    const last = files.get(route('/blog/page/3/'))!;
    expect(first).toContain(`<link rel="next" href={resolve("/blog/page/2/")} />`);
    expect(first).not.toContain('rel="prev"');
    expect(second).toContain(`<link rel="prev" href={resolve("/blog/")} />`);
    expect(second).toContain(`<link rel="next" href={resolve("/blog/page/3/")} />`);
    expect(last).not.toContain('<link rel="next"');
    // The page links: labelled, the current one marked, each to its page.
    expect(second).toContain('<nav class="so-archive__pages" aria-label={"Pages"}>');
    expect(second).toContain(`<a href={resolve("/blog/page/2/")} aria-label={"Page 2"} aria-current="page">2</a>`);
    expect(second).toContain(`<a class="so-archive__step" rel="prev" href={resolve("/blog/")}>{"Previous page"}</a>`);
    expect(second).toContain('<link rel="canonical" href={"https://example.com/blog/page/2/"} />');
    // Each card: its date, its title linking to its address, its category linking to that category's archive.
    expect(first).toContain('<time datetime="2026-04-01">{"1 April 2026"}</time>');
    expect(first).toContain(`<a href={resolve("/blog/new-kiln/")}>{"New kiln"}</a>`);
    expect(first).toContain(`<a href={resolve("/blog/category/news/")}>{"News"}</a>`);
    expect(first).toContain('kiln-1a2b3c4d-960w.jpg 960w');
    for (const t of [first, second, last]) expect(t).not.toContain('Secret plans');
    // Every page is in the sitemap.
    const sitemap = files.get('static/sitemap.xml')!;
    for (const r of ['/blog/', '/blog/page/2/', '/blog/page/3/', '/blog/category/news/', '/blog/category/craft/'])
      expect(sitemap).toContain(`<loc>https://example.com${r}</loc>`);
    expect(sitemap).not.toContain('/blog/category/events/');
  });

  it('gives each category with a published post an archive of its posts alone', () => {
    const s = sized(2);
    const files = generateProject(publishedState(s));
    const news = files.get(route('/blog/category/news/'))!;
    expect(news).toContain('{"News"}</h1>');
    expect(news).toContain('New kiln');
    expect(news).toContain('Open studio');
    expect(news).not.toContain('Glaze night');
    expect(news).toContain(`<link rel="next" href={resolve("/blog/category/news/page/2/")} />`);
    expect(files.get(route('/blog/category/news/page/2/'))).toContain('Hello');
    expect(files.get(route('/blog/category/craft/'))).toContain('Wheel basics');
    // Only a draft in it: no archive.
    expect(files.has(route('/blog/category/events/'))).toBe(false);
    // Turned off, the collection has its index alone.
    const off = run(s, { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation);
    expect(archivePages(publishedState(off)).filter((p) => p.term)).toEqual([]);
    expect(generateProject(publishedState(off)).get(route('/blog/'))).not.toContain('/blog/category/');
  });

  it('has an index before anything is published, saying so', () => {
    const s = run(createStarterState('business', 'Riverside Studio', false), {
      type: 'collection.create',
      collectionId: 'posts'
    } as EditOperation);
    expect(archivePages(s).map((p) => p.route)).toEqual(['/blog/']);
    expect(generateProject(s).get(route('/blog/'))).toContain('Nothing has been published here yet.');
  });

  it('keeps the page links short on a long blog', () => {
    expect(pageLinks(1, 3)).toEqual([1, 2, 3]);
    expect(pageLinks(6, 12)).toEqual([1, null, 4, 5, 6, 7, 8, null, 12]);
    expect(pageLinks(1, 12)).toEqual([1, 2, 3, null, 12]);
  });

  it('takes a page size from 1 to 100, and refuses anything else', () => {
    expect(validateOperation({ type: 'collection.update', collectionId: 'posts', pageSize: 0 }).ok).toBe(false);
    expect(() => run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2.5 } as EditOperation)).toThrow();
    expect(sized(100).collections.posts.settings.pageSize).toBe(100);
  });

  it('makes the right pages again in a cached run when a post is backdated across a page', () => {
    const cache = new GenerationCache();
    let s = sized(2);
    generateProject(publishedState(s), {}, cache);
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', publishedAt: '2025-12-31' } as EditOperation);
    const warm = generateProject(publishedState(s), {}, cache);
    const cold = generateProject(publishedState(s));
    expect([...warm.keys()].sort()).toEqual([...cold.keys()].sort());
    for (const [f, t] of cold) expect(warm.get(f), f).toBe(t);
    expect(warm.get(route('/blog/page/3/'))).toContain('New kiln');
    // A draft published, and a smaller page size, the same.
    s = run(
      s,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_secret', draft: false } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', pageSize: 1 } as EditOperation
    );
    const again = generateProject(publishedState(s), {}, cache);
    const fresh = generateProject(publishedState(s));
    expect([...again.keys()].sort()).toEqual([...fresh.keys()].sort());
    for (const [f, t] of fresh) expect(again.get(f), f).toBe(t);
    expect(fresh.has(route('/blog/page/6/'))).toBe(true);
    expect(fresh.has(route('/blog/page/7/'))).toBe(false);
    expect(fresh.has(route('/blog/category/events/'))).toBe(true);
  });
});

describe('an archive page’s styles', () => {
  const sized = (s: ProjectState, n: number) => run(s, { type: 'collection.update', collectionId: 'posts', pageSize: n } as EditOperation);
  const bare = () =>
    run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' } as EditOperation);
  const archiveSources = (s: ProjectState) => {
    const files = generateProject(publishedState(s));
    return archivePages(publishedState(s)).map((p) => ({ route: p.route, source: files.get(route(p.route))! }));
  };

  const has = (name: string) => new RegExp(`class="so-archive__${name}[ "]`);
  const PAGER = /<nav class="so-archive__pages"/;
  const CARD = /<article class="so-archive__card[ "]/;
  const TITLE = has('title');
  /** Every selector an archive page can be styled with, and what its markup holds when the selector is used. */
  const SELECTORS: Array<[string, RegExp]> = [
    ['.so-archive', /<section class="so-archive">/],
    ['.so-archive__inner', /so-archive__inner"/],
    ['.so-archive__header', has('header')],
    ['.so-archive__heading', has('heading')],
    ['.so-archive__eyebrow', has('eyebrow')],
    // A category's pages lead back to the index from their eyebrow.
    ['.so-archive__eyebrow a', /<p class="so-archive__eyebrow"><a /],
    ['.so-archive__eyebrow span', /<p class="so-archive__eyebrow"><a /],
    ['.so-archive__category', has('category')],
    ['.so-archive__category a', /<p class="so-archive__category">(?:(?!<\/p>).)*<a /],
    ['.so-archive__category a:hover', /<p class="so-archive__category">(?:(?!<\/p>).)*<a /],
    ['.so-archive__count', has('count')],
    ['.so-archive__meta', has('meta')],
    ['.so-archive__facts', has('facts')],
    ['.so-archive__facts dt', has('facts')],
    ['.so-archive__facts dd', has('facts')],
    ['.so-archive__excerpt', has('excerpt')],
    ['.so-archive__empty', has('empty')],
    ['.so-archive__grid', has('grid')],
    ['.so-archive__grid .so-archive__card', has('grid')],
    ['.so-archive__card', CARD],
    ['.so-archive__text', has('text')],
    ['.so-archive__card :global(.so-archive__image)', /class="so-archive__image"/],
    ['.so-archive__title', TITLE],
    ['.so-archive__title a', TITLE],
    ['.so-archive__title a:hover', TITLE],
    ['.so-archive__title a:focus-visible', TITLE],
    // The title's link reaches over its whole card, and its focus rings the card.
    ['.so-archive__title a::after', TITLE],
    ['.so-archive__card:has(.so-archive__title a:focus-visible)', TITLE],
    ['.so-archive__card--lead', /so-archive__card--lead[" ]/],
    ['.so-archive__card--lead .so-archive__text', /so-archive__card--lead[" ]/],
    ['.so-archive__card--lead .so-archive__title', /so-archive__card--lead[" ]/],
    ['.so-archive__card--lead :global(.so-archive__image)', /so-archive__card--lead[^"]*">\s*<SoImage /],
    // Only a lead with a picture sets it beside its text.
    ['.so-archive__card--split', /so-archive__card--split">\s*<SoImage /],
    ['.so-archive__pages', PAGER],
    ['.so-archive__pages ol', PAGER],
    ['.so-archive__pages a', PAGER],
    ['.so-archive__pages a:hover', PAGER],
    [".so-archive__pages a[aria-current='page']", / aria-current="page">/],
    [".so-archive__pages li[aria-hidden='true']", /<li aria-hidden="true">/]
  ];
  const styled = (source: string) =>
    [
      ...source
        .slice(source.indexOf('<style>') + 7, source.indexOf('</style>'))
        .replace(/@media[^{]*\{/g, '')
        .matchAll(/([^{}]+)\{/g)
    ].flatMap((m) => m[1].split(',').map((x) => x.trim()));

  it.each([
    ['one page', () => sized(blog(), 100)],
    ['several pages', () => sized(blog(), 2)],
    ['enough pages to leave a gap in the page links', () => sized(blog(), 1)],
    [
      'no category archives to link to',
      () => run(blog(), { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation)
    ],
    // The newest post, which leads, has no picture; one in the grid does.
    ['a lead with no picture above a card with one', () => run(sized(blog(), 100), post('en_text', 'Words only', '2026-04-20'))],
    ['nothing published', bare],
    [
      'posts with no picture, category, author or excerpt',
      () =>
        run(bare(), {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_plain',
          title: 'Plain',
          draft: false,
          body: ['Plain.']
        } as EditOperation)
    ],
    // Records list their facts in place of a date line (#1857); one with no facts has neither.
    [
      'records, one with facts and one without',
      () =>
        run(
          bare(),
          {
            type: 'collection.create',
            collectionId: 'team',
            name: 'Team',
            kind: 'structured',
            route: '/team/',
            fields: { role: { type: 'string', label: 'Role', default: '' } }
          } as EditOperation,
          {
            type: 'entry.create',
            collectionId: 'team',
            entryId: 'en_ana',
            title: 'Ana',
            draft: false,
            values: { role: 'Potter' }
          } as EditOperation,
          { type: 'entry.create', collectionId: 'team', entryId: 'en_ben', title: 'Ben', draft: false } as EditOperation
        )
    ]
  ])('has the selectors its markup uses and no other: %s', (_, state) => {
    const pages = archiveSources(state());
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) {
      const markup = p.source.slice(0, p.source.indexOf('<style>'));
      expect([...new Set(styled(p.source))].sort(), p.route).toEqual(
        SELECTORS.filter(([, used]) => used.test(markup))
          .map(([selector]) => selector)
          .sort()
      );
      // What the build of the exported project says, as the compiler does (it never reports an unused `:global(…)`).
      expect(
        compile(p.source, { generate: 'server' })
          .warnings.filter((w) => w.code === 'css_unused_selector')
          .map((w) => w.message),
        p.route
      ).toEqual([]);
    }
  });
});

describe('the addresses archives use', () => {
  it('keeps the archive folders for the collection: no page can take an address in them', () => {
    const s = blog();
    expect(() => run(s, { type: 'page.create', pageId: 'pg_p2', title: 'Two', route: '/blog/page/2/' } as EditOperation)).toThrow(
      /archive pages/
    );
    expect(() => run(s, { type: 'page.create', pageId: 'pg_cat', title: 'Cat', route: '/blog/category/news/' } as EditOperation)).toThrow(
      /archive pages/
    );
    // A post may still be called "page", and a page may sit beside the folders.
    expect(() => run(s, post('en_page', 'Page', '2026-01-01', { slug: 'page' }))).not.toThrow();
    expect(() =>
      run(s, { type: 'page.create', pageId: 'pg_about', title: 'About the blog', route: '/blog-about/' } as EditOperation)
    ).not.toThrow();
  });

  it('refuses a collection address whose archive folders something else uses', () => {
    const s = run(createStarterState('business', 'Riverside Studio', false), {
      type: 'page.create',
      pageId: 'pg_two',
      title: 'Two',
      route: '/news/page/2/'
    } as EditOperation);
    expect(() => run(s, { type: 'collection.create', collectionId: 'posts', route: '/news/' } as EditOperation)).toThrow(/archive pages/);
    const blogged = run(s, { type: 'collection.create', collectionId: 'posts', route: '/blog/' } as EditOperation);
    expect(() => run(blogged, { type: 'collection.create', collectionId: 'projects', route: '/blog/category/' } as EditOperation)).toThrow(
      /archive pages/
    );
    expect(() => run(blogged, { type: 'collection.update', collectionId: 'posts', route: '/news/' } as EditOperation)).toThrow(
      /archive pages/
    );
  });

  it('stops a series before an address a hand-edited project already uses, so no link leads elsewhere', () => {
    const s = structuredClone(run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 } as EditOperation));
    const pg = structuredClone(Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!);
    pg.id = 'pg_legacy';
    pg.route = '/blog/page/3/';
    s.pages[pg.id] = pg;
    s.site.pageOrder.push(pg.id);
    const index = archivePages(s).filter((p) => !p.term);
    expect(index.map((p) => p.route)).toEqual(['/blog/', '/blog/page/2/']);
    expect(index[1].next).toBeUndefined();
  });
});

describe('the entry feed in a definition', () => {
  it('needs fields of the types its rows fill', () => {
    const s = blog();
    expect(() =>
      normalizePropSchema(
        { type: 'list', itemLabel: 'Post', fields: { image: { type: 'string', label: 'Image' } }, feed: 'entries' },
        s,
        'posts'
      )
    ).toThrow(/must be a image field/);
    expect(
      normalizePropSchema(
        {
          type: 'list',
          itemLabel: 'Post',
          fields: { title: { type: 'string', label: 'Title' }, image: { type: 'image', label: 'Picture' } },
          feed: 'entries'
        },
        s,
        'posts'
      )
    ).toMatchObject({ feed: 'entries', default: [] });
  });
});

describe('the AI and the editor', () => {
  it('offers the post sections to the page tool once the project has a collection', () => {
    const sections = (s: ProjectState) => JSON.stringify(upsertToolSchema(s));
    expect(sections(createStarterState('business', 'Riverside Studio', false))).not.toContain('"blog.posts"');
    expect(sections(blog())).toContain('"blog.posts"');
    expect(sections(blog())).toContain('"blog.featured"');
  });

  it('describes an entry feed as filled from a collection, chosen by the placement', () => {
    const def = Object.values(onHome(blog(), 'blog.posts').s.components).find((d) => d.componentId === 'blog.posts')!;
    const summary = JSON.stringify(propSchemaSummary(def.properties).items);
    expect(summary).toContain("a collection's published entries");
    expect(summary).toContain("collection's order when set");
  });

  it('gives a feed in a collection’s layout every row any entry’s page can show it with', () => {
    const s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.posts',
      props: { count: 2 }
    } as EditOperation);
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.posts'
    ) as InstanceNode;
    const def = s.components[n.definitionId];
    const rows = placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, n.props);
    // Two on each entry's page, never that entry: the newest three between them.
    expect(rows.map((r) => r.id)).toEqual(['en_kiln', 'en_glaze', 'en_open']);
    // On a page, what the page shows.
    const placed = onHome(s, 'blog.posts', { count: 2 });
    const home = placed.s.pages[placed.home].nodes[placed.nodeId] as InstanceNode;
    expect(
      placedFeedRows(placed.s, def.properties.items as ListProp, page(placed.home), def.properties, home.props).map((r) => r.id)
    ).toEqual(['en_kiln', 'en_glaze']);
  });
});

describe('after the review', () => {
  const sized = (n: number) => run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: n } as EditOperation);
  /** A hand-edited project: a page at `route`, made before archive pages. */
  const legacyPage = (s: ProjectState, route: string, draft = false) => {
    const out = structuredClone(s);
    const pg = structuredClone(Object.values(out.pages).find((p) => p.id !== out.site.homePageId)!);
    Object.assign(pg, { id: 'pg_legacy', title: 'Legacy', route, ...(draft ? { draft: true } : {}) });
    out.pages[pg.id] = pg;
    out.site.pageOrder.push(pg.id);
    return out;
  };

  it('shows the author, and matches every filter at once', () => {
    const { s, home } = onHome(blog(), 'blog.posts');
    expect(generateProject(publishedState(s)).get(pageFile(s.pages[home]))).toContain('"byline":"Ana Ruiz"');
    const q = (props: Record<string, unknown>) => titles(entryRows(blog(), { collection: '', category: '', tag: '', ...props }) as never);
    expect(q({ category: 'News', tag: 'Glaze' })).toEqual([]);
    // Several categories, as a layout reads an entry's: any of them.
    expect(q({ category: 'News, Craft' })).toEqual(['New kiln', 'Glaze night', 'Open studio', 'Wheel basics', 'Hello']);
    const def = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    expect(entryQuery(def.properties, { tag: ' glaze ', count: 7 })).toEqual({ collection: '', category: '', tag: 'glaze', count: 7 });
  });

  it('lists the posts in the same categories under each post, through the layout’s binding', () => {
    let s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.posts',
      props: { heading: 'More like this' }
    } as EditOperation);
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.posts'
    )!;
    s = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: n.id,
      field: 'prop',
      prop: 'category',
      binding: { $entry: 'categories' }
    } as EditOperation);
    const kiln = generateProject(publishedState(s)).get(route('/blog/new-kiln/'))!;
    expect(kiln).toContain('"title":"Open studio"');
    expect(kiln).toContain('"title":"Hello"');
    expect(kiln).not.toContain('"title":"Glaze night"');
    expect(kiln).not.toContain('"title":"New kiln"');
    // The editor shows the rows of the entry the canvas has the layout on, and its selection keeps every row any entry's page can show.
    const def = s.components[(n as InstanceNode).definitionId];
    const props = (s.collections.posts.settings.template.nodes[n.id] as InstanceNode).props;
    expect(
      placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, props, { entryId: 'en_kiln', nodeId: n.id }).map(
        (r) => r.id
      )
    ).toEqual(['en_open', 'en_first']);
    expect(placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, props).map((r) => r.id)).toEqual([
      'en_kiln',
      'en_glaze',
      'en_open',
      'en_wheel',
      'en_first'
    ]);
  });

  it('says so on a populated index, names each page link apart in any wording, and ends the links at the last page', () => {
    const s = sized(2);
    expect(generateProject(publishedState(s)).get(route('/blog/'))).not.toContain('Nothing has been published');
    const worded = run(s, { type: 'site.update', visitorText: { language: 'en', text: { archivePage: 'Page' } } } as EditOperation);
    const second = generateProject(publishedState(worded)).get(route('/blog/page/2/'))!;
    expect(second).toContain('aria-label={"Page 1"}');
    expect(second).toContain('aria-label={"Page 3"}');
    expect(pageLinks(12, 12)).toEqual([1, null, 10, 11, 12]);
  });

  it('refuses a page size over 100', () => {
    expect(validateOperation({ type: 'collection.update', collectionId: 'posts', pageSize: 101 }).ok).toBe(false);
    expect(() => run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 101 } as EditOperation)).toThrow(/1 to 100/);
  });

  it('keeps every address deeper in the archive folders, and refuses a collection whose folders hold an old address', () => {
    expect(() =>
      run(blog(), { type: 'page.create', pageId: 'pg_deep', title: 'Deep', route: '/blog/category/news/more/' } as EditOperation)
    ).toThrow(/archive pages/);
    const s = structuredClone(createStarterState('business', 'Riverside Studio', false));
    s.site.redirects = [{ from: '/news/page/2/', pageId: s.site.homePageId }];
    expect(() => run(s, { type: 'collection.create', collectionId: 'posts', route: '/news/' } as EditOperation)).toThrow(/archive pages/);
  });

  it('refuses a collection at another’s archive folder, whichever is made first', () => {
    const child = run(createStarterState('business', 'Riverside Studio', false), {
      type: 'collection.create',
      collectionId: 'projects',
      route: '/blog/category/'
    } as EditOperation);
    expect(() => run(child, { type: 'collection.create', collectionId: 'posts', route: '/blog/' } as EditOperation)).toThrow(
      /archive pages/
    );
  });

  it('refuses a move that would keep a published entry’s old address inside its own archive folders', () => {
    const s = exported(
      run(
        createStarterState('business', 'Riverside Studio', false),
        { type: 'collection.create', collectionId: 'posts', route: '/blog/page/' } as EditOperation,
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_two',
          title: 'Two',
          slug: '2',
          publishedAt: '2026-01-01',
          draft: false,
          body: ['Two.']
        } as EditOperation
      )
    );
    expect(() => run(s, { type: 'collection.update', collectionId: 'posts', route: '/blog/' } as EditOperation)).toThrow(/archive pages/);
  });

  it('never gives a collection’s index to another collection’s archive', () => {
    const s = structuredClone(blog());
    s.collections.child = structuredClone(s.collections.posts);
    s.collections.child.settings = {
      ...s.collections.child.settings,
      id: 'child',
      name: 'Child',
      route: '/blog/category/news/',
      entryOrder: undefined
    };
    s.collections.child.entries = {};
    const pages = archivePages(s);
    expect(pages.filter((p) => p.route === '/blog/category/news/').map((p) => p.collectionId)).toEqual(['child']);
    expect(pages.some((p) => p.collectionId === 'posts' && p.term?.taxonomy === 'categories' && p.term.id === 'news')).toBe(false);
  });

  it('refuses to number a duplicate inside an archive folder, rather than trying forever', () => {
    const s = legacyPage(blog(), '/blog/page/2/');
    expect(() => run(s, { type: 'page.duplicate', pageId: 'pg_legacy' } as EditOperation)).toThrow(/archive pages/);
  });

  it('warns about a page made before archive pages inside their folders', () => {
    const s = legacyPage(sized(2), '/blog/page/3/', true);
    const found = validateState(s).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', owner: { kind: 'collection', id: 'posts' } });
    expect(found[0].message).toMatch(/\/blog\/page\/3\/.*archive pages/);
  });

  it('hands the rows on to code converted from a design', () => {
    const { s: placed } = onHome(blog(), 'blog.posts');
    const s = structuredClone(placed);
    const grid = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    s.components['project.wrapper'] = {
      schemaVersion: 1,
      id: 'project.wrapper',
      componentId: 'project.wrapper',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Craft strip',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['inner'] },
          inner: { id: 'inner', kind: 'instance', definitionId: grid.id, props: { category: 'craft' } }
        }
      }
    } as ComponentDefinition;
    const home = s.site.homePageId;
    s.pages[home].nodes.n_wrapper = { id: 'n_wrapper', kind: 'instance', definitionId: 'project.wrapper', props: {} };
    s.pages[home].rootIds.push('n_wrapper');
    const code = run(s, { type: 'component.convertToCode', owner: page(home), nodeId: 'n_wrapper' } as EditOperation);
    const source = generateProject(publishedState(code)).get(pageFile(code.pages[home]))!;
    expect(source).toMatch(/so_pages=\{\{[^\n]*"entries":\{[^\n]*"title":"Glaze night"/);
    expect(source).toMatch(/so_pages=\{\{[^\n]*"title":"Wheel basics"/);
  });

  it('cannot detach a post list into fixed links', () => {
    const { s, home, nodeId } = onHome(blog(), 'blog.posts');
    expect(() => run(s, { type: 'component.detachInstance', owner: page(home), nodeId } as EditOperation)).toThrow(/cannot be detached/);
  });

  it('works out a layout’s post list as each entry’s page has it when checking links to drafts', () => {
    // A related list whose cards also link to a page kept as a draft: with one published post, its page lists no other.
    let s = run(
      createStarterState('business', 'Riverside Studio', false),
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      post('en_only', 'Only post', '2026-01-01'),
      { type: 'page.create', pageId: 'pg_plans', title: 'Plans' } as EditOperation,
      { type: 'page.update', pageId: 'pg_plans', draft: true } as EditOperation
    );
    expect(s.pages.pg_plans.draft).toBe(true);
    const b = new TreeBuilder();
    const root = b.el('root', 'div', {}, [
      b.repeat('cards', 'items', [b.link('more', { type: 'page', target: 'pg_plans' }, { $item: 'title' }, 'plain')])
    ]);
    s = structuredClone(s);
    s.components['project.related'] = {
      schemaVersion: 1,
      id: 'project.related',
      componentId: 'project.related',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Related',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        items: {
          type: 'list',
          label: 'Posts',
          itemLabel: 'Post',
          fields: {
            pageLink: { type: 'link', label: 'Post', default: { type: 'none', target: '' } },
            title: { type: 'string', label: 'Title', default: '' }
          },
          default: [],
          feed: 'entries'
        }
      },
      parts: { root: { nodeId: root, label: 'Root' } },
      tree: { rootIds: [root], nodes: b.nodes }
    } as ComponentDefinition;
    s = run(s, { type: 'node.insert', owner: POSTS, parentId: null, definitionId: 'project.related' } as EditOperation);
    expect(publicationPlan(s).draftLinks).toEqual([]);
    // A second post: each page now lists the other, whose card links to the draft.
    s = run(s, post('en_next', 'Next post', '2026-02-01'));
    expect(publicationPlan(s).draftLinks.length).toBeGreaterThan(0);
  });

  it('offers a header jump only to sections a collection’s index has too', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    const home = s.pages[s.site.homePageId];
    // A section built in the editor, which places its anchor on its root (Foundation's sections are code components).
    const intro = projectDesign(s, {
      componentId: 'project.intro',
      name: 'Intro',
      properties: { heading: P.str('Heading', 'Hello') },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) => b.el('root', 'section', { name: 'Section' }, [b.text('heading', 'h2', prop('heading'), { name: 'Heading' })])
    });
    const placed = makeInstance(intro, {});
    home.nodes[placed.id] = placed;
    home.rootIds.splice(1, 0, placed.id);
    s = run(s, { type: 'node.setContent', owner: page(home.id), nodeId: placed.id, field: 'anchor', value: 'intro' } as EditOperation);
    s = structuredClone(s);
    for (const id of s.site.pageOrder) if (id !== home.id) s.pages[id].showHeader = false;
    expect(sharedPageIds(s, 'header').has('intro')).toBe(true);
    expect(sharedPageIds(run(s, { type: 'collection.create', collectionId: 'posts' } as EditOperation), 'header').has('intro')).toBe(false);
  });

  it('suggests and offers post sections only with a collection, of any name, and says what each collection can filter by', () => {
    const fresh = createStarterState('business', 'Riverside Studio', false);
    expect(retrieveExamples(fresh, 'latest blog posts').some((e) => e.componentId.startsWith('blog.'))).toBe(false);
    expect(retrieveExamples(blog(), 'latest blog posts').some((e) => e.componentId.startsWith('blog.'))).toBe(true);
    const projects = run(fresh, { type: 'collection.create', collectionId: 'projects' } as EditOperation);
    for (const id of ['blog.featured', 'blog.posts']) expect(JSON.stringify(upsertToolSchema(projects))).toContain(`"${id}"`);
    // What it holds, its pages and address, and every grouping with its terms (#679).
    const orderedBlog = run(blog(), {
      type: 'entry.reorder',
      collectionId: 'posts',
      entryIds: ['en_first', 'en_wheel', 'en_open', 'en_glaze', 'en_kiln', 'en_secret']
    } as EditOperation);
    expect(projectSummary(orderedBlog, 1).collections).toEqual([
      {
        id: 'posts',
        name: 'Posts',
        kind: 'editorial',
        pages: { detail: true, archive: true },
        route: '/blog/',
        inRss: true,
        rssContent: 'summary',
        entries: 6,
        published: 5,
        // Manual editorial order reported in project summary (#1953).
        order: 'manual',
        entryType: 'BlogPosting',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: 'News', craft: 'Craft', events: 'Events' } },
          tags: { label: 'Tags', terms: { glaze: 'Glaze' } }
        }
      }
    ]);
    expect(projectSummary(fresh, 1)).not.toHaveProperty('collections');
  });

  it('pictures a saved component with a post list again when a post’s tags change', () => {
    const { s: placed } = onHome(blog(), 'blog.posts');
    const s = structuredClone(placed);
    const grid = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    s.components['project.wrapper'] = {
      schemaVersion: 1,
      id: 'project.wrapper',
      componentId: 'project.wrapper',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Glaze strip',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['inner'] },
          inner: { id: 'inner', kind: 'instance', definitionId: grid.id, props: { tag: 'glaze' } }
        }
      }
    } as ComponentDefinition;
    const before = thumbKey(s, 'project.wrapper');
    const after = thumbKey(
      run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_wheel', terms: { tags: ['glaze'] } } as EditOperation),
      'project.wrapper'
    );
    expect(before).not.toBeNull();
    expect(after).not.toBe(before);
  });
});

describe('after the focused review', () => {
  it('gives a draft made before archive pages no hold on their addresses, whether drafts are in the state or not', () => {
    const base = run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 } as EditOperation);
    const s = structuredClone(base);
    const pg = structuredClone(Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!);
    Object.assign(pg, { id: 'pg_legacy', title: 'Legacy', route: '/blog/page/2/', draft: true });
    s.pages[pg.id] = pg;
    s.site.pageOrder.push(pg.id);
    const live = publishedState(s);
    const routes = (st: ProjectState) =>
      archivePages(st)
        .filter((p) => !p.term)
        .map((p) => p.route);
    expect(routes(s)).toEqual(['/blog/', '/blog/page/2/', '/blog/page/3/']);
    expect(routes(live)).toEqual(routes(s));
    // The archive page is what the website and the preview have there, and the export does not count it as the draft's.
    expect(generateProject(s).get(route('/blog/page/2/'))).toContain('so-archive');
    // Only a file of its own at that address besides the archive's page (route.html) would show the draft.
    expect(withheldRoutes(s, live).find((r) => r.route === '/blog/page/2/')).toMatchObject({ answered: true });
    expect(validateState(s).find((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN')?.message).toMatch(/can show one of them there instead/);
  });

  it('refuses a move whose kept addresses land in the archive folders, judged as the batch keeps them', () => {
    const s = exported(
      run(
        createStarterState('business', 'Riverside Studio', false),
        { type: 'collection.create', collectionId: 'posts', route: '/blog/page/' } as EditOperation,
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_two',
          title: 'Two',
          slug: '2',
          publishedAt: '2026-01-01',
          draft: false,
          body: ['Two.']
        } as EditOperation
      )
    );
    // Turned into a draft and back within the move's batch, it was published at the start: its address is kept.
    expect(() =>
      run(
        s,
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: true } as EditOperation,
        { type: 'collection.update', collectionId: 'posts', route: '/blog/' } as EditOperation,
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: false } as EditOperation
      )
    ).toThrow(/archive pages/);
    // A draft at the start keeps no address: it may move, and be published in the same batch.
    const drafted = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: true } as EditOperation);
    const moved = run(
      drafted,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: false } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', route: '/blog/' } as EditOperation
    );
    expect(moved.collections.posts.settings.route).toBe('/blog/');
    // No entry's address is kept; the old index's is, sent to the new one (#1548).
    expect(moved.site.redirects ?? []).toEqual([{ from: '/blog/page/', to: '/blog/', archiveOf: 'posts' }]);
  });

  it('hands the rows on to code converted from a design that places another design with the feed', () => {
    const { s: placed } = onHome(blog(), 'blog.posts');
    const s = structuredClone(placed);
    const grid = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    const design = (id: string, inner: Record<string, unknown>): ComponentDefinition =>
      ({
        schemaVersion: 1,
        id,
        componentId: id,
        contractVersion: 1,
        kind: 'managed',
        owner: 'project',
        name: id,
        description: '',
        category: 'custom',
        tags: [],
        properties: {},
        parts: { root: { nodeId: 'root', label: 'Root' } },
        tree: {
          rootIds: ['root'],
          nodes: {
            root: { id: 'root', kind: 'element', tag: 'div', children: ['inner'] },
            inner: { id: 'inner', kind: 'instance', props: {}, ...inner }
          }
        }
      }) as unknown as ComponentDefinition;
    s.components['project.inner'] = design('project.inner', { definitionId: grid.id, props: { category: 'craft' } });
    s.components['project.outer'] = design('project.outer', { definitionId: 'project.inner' });
    const home = s.site.homePageId;
    s.pages[home].nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: 'project.outer', props: {} };
    s.pages[home].rootIds.push('n_outer');
    const code = run(s, { type: 'component.convertToCode', owner: page(home), nodeId: 'n_outer' } as EditOperation);
    const source = generateProject(publishedState(code)).get(pageFile(code.pages[home]))!;
    expect(source).toMatch(/so_pages=\{\{[^\n]*"entries":\{[^\n]*"title":"Glaze night"/);
  });

  it('matches a term whose label has a comma in it, among others', () => {
    const s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { arts: { label: 'Arts, Culture' }, news: { label: 'News' } } },
        tags: { label: 'Tags', terms: {} }
      }
    } as EditOperation);
    const c = s.collections.posts;
    expect(termsNamed(c, 'categories', 'Arts, Culture, News')).toEqual(['arts', 'news']);
    expect(termsNamed(c, 'categories', 'News, Arts, Culture')).toEqual(['news', 'arts']);
    expect(termsNamed(c, 'categories', 'Culture')).toEqual([]);
  });

  it('keeps every collection’s rows selectable in a layout whose feed reads its collection from the entry', () => {
    let s = run(
      blog(),
      { type: 'collection.create', collectionId: 'projects' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'projects',
        entryId: 'en_barn',
        title: 'Barn',
        publishedAt: '2026-01-01',
        draft: false,
        body: ['Barn.']
      } as EditOperation
    );
    s = run(s, { type: 'node.insert', owner: POSTS, parentId: null, componentId: 'blog.posts' } as EditOperation);
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.posts'
    )!;
    s = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: n.id,
      field: 'prop',
      prop: 'collection',
      binding: { $entry: 'excerpt' }
    } as EditOperation);
    const def = s.components[(n as InstanceNode).definitionId];
    const rows = placedFeedRows(
      s,
      def.properties.items as ListProp,
      POSTS,
      def.properties,
      (s.collections.posts.settings.template.nodes[n.id] as InstanceNode).props
    );
    expect(rows.map((r) => r.id)).toContain('en_barn');
    expect(rows.map((r) => r.id)).toContain('en_kiln');
  });
});

describe('after the last review', () => {
  const legacy = (s: ProjectState, extra: Record<string, unknown>) => {
    const out = structuredClone(s);
    const pg = structuredClone(Object.values(out.pages).find((p) => p.id !== out.site.homePageId)!);
    Object.assign(pg, { id: 'pg_legacy', title: 'Legacy', route: '/blog/page/2/', ...extra });
    out.pages[pg.id] = pg;
    out.site.pageOrder.push(pg.id);
    return out;
  };
  const sized = () => run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 } as EditOperation);

  it('gives an old address leading nowhere no hold on an archive page, with or without drafts', () => {
    const s = structuredClone(sized());
    s.site.redirects = [{ from: '/blog/page/2/', pageId: 'pg_gone' }];
    const index = (st: ProjectState) =>
      archivePages(st)
        .filter((p) => !p.term)
        .map((p) => p.route);
    expect(index(s)).toEqual(['/blog/', '/blog/page/2/', '/blog/page/3/']);
    expect(index(publishedState(s))).toEqual(index(s));
  });

  it('matches labels with commas however they are spaced, and stays quick on long lists of them', () => {
    const s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { arts: { label: 'Arts,Culture' }, news: { label: 'News' } } },
        tags: { label: 'Tags', terms: {} }
      }
    } as EditOperation);
    expect(termsNamed(s.collections.posts, 'categories', 'Arts,Culture, News')).toEqual(['arts', 'news']);
    expect(termsNamed(s.collections.posts, 'categories', 'Arts , Culture,News')).toEqual(['arts', 'news']);
    const terms = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`t${i}`, { label: `t${String(i).padStart(2, '0')}${','.repeat(77)}` }])
    );
    const many = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: { categories: { label: 'Categories', terms }, tags: { label: 'Tags', terms: {} } }
    } as EditOperation);
    const wanted = Object.values(terms)
      .map((t) => t.label)
      .join(', ');
    const started = Date.now();
    termsNamed(many.collections.posts, 'categories', wanted);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('takes a typed address an archive page answers at for the archive, not the draft it was', () => {
    let s = legacy(sized(), { draft: true });
    const home = s.pages[s.site.homePageId];
    const hero = home.nodes[home.rootIds[0]] as InstanceNode;
    s = run(s, {
      type: 'instance.setProp',
      owner: page(home.id),
      nodeId: hero.id,
      prop: 'primaryLink',
      value: { type: 'url', target: 'https://example.com/blog/page/2/' }
    } as EditOperation);
    expect(publicationPlan(s).draftLinks).toEqual([]);
  });

  it('shows the header, footer and site language on an archive page at a draft’s old address in the preview', () => {
    const s = legacy(sized(), { draft: true, showHeader: false, showFooter: false });
    const layout = generateLayout(s, { instrument: true });
    expect(layout).not.toContain(JSON.stringify(routeId('/blog/page/2/')));
  });

  it('hands rows on through code that places code made from a design', () => {
    const { s: placed } = onHome(blog(), 'blog.posts');
    const s = structuredClone(placed);
    const key = JSON.stringify(JSON.stringify(['', 'craft', '', '', 3, 24]));
    const code = (id: string, path: string, source: string) =>
      ({
        schemaVersion: 1,
        id,
        componentId: id,
        contractVersion: 1,
        kind: 'code',
        owner: 'project',
        name: id,
        description: '',
        category: 'custom',
        tags: [],
        properties: {},
        parts: { root: { nodeId: 'root', label: 'Root' } },
        source,
        sourcePath: path
      }) as unknown as ComponentDefinition;
    s.components['project.inner'] = code(
      'project.inner',
      'src/lib/siteorigin/custom/Inner-x.svelte',
      `<script>\n\tlet { so_pages } = $props();\n\tconst rows = so_pages?.entries?.[${key}] ?? [];\n</script>\n<p>{rows.length}</p>\n`
    );
    s.components['project.outer'] = code(
      'project.outer',
      'src/lib/siteorigin/custom/Outer-x.svelte',
      `<script>\n\timport Inner from './Inner-x.svelte';\n\tlet { so_pages } = $props();\n</script>\n<Inner {so_pages} />\n`
    );
    const home = s.site.homePageId;
    s.pages[home].nodes.n_outer = { id: 'n_outer', kind: 'instance', definitionId: 'project.outer', props: {} };
    s.pages[home].rootIds.push('n_outer');
    const source = generateProject(publishedState(s)).get(pageFile(s.pages[home]))!;
    expect(source).toMatch(/so_pages=\{\{[^\n]*"entries":\{[^\n]*"title":"Glaze night"/);
  });

  it('reads several terms as one term is read, the first in order whose ID or label it is', () => {
    const s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: {
        categories: {
          label: 'Categories',
          terms: { workshops: { label: 'News' }, news: { label: 'Announcements' }, craft: { label: 'Craft' } }
        },
        tags: { label: 'Tags', terms: {} }
      }
    } as EditOperation);
    expect(termsNamed(s.collections.posts, 'categories', 'News, Craft')).toEqual(['workshops', 'craft']);
    expect(termsNamed(s.collections.posts, 'categories', 'news, Craft')).toEqual(['news', 'craft']);
  });

  it('writes an archive page’s public address percent-encoded, as a page’s is', () => {
    const s = run(
      createStarterState('business', 'Riverside Studio', false),
      { type: 'site.update', baseUrl: 'https://example.com' } as EditOperation,
      { type: 'collection.create', collectionId: 'posts', route: '/ブログ/' } as EditOperation
    );
    const files = generateProject(s);
    const encoded = `https://example.com${encodeURI('/ブログ/')}`;
    expect(files.get('static/sitemap.xml')).toContain(`<loc>${encoded}</loc>`);
    expect(files.get('src/routes/ブログ/+page.svelte')).toContain(`<link rel="canonical" href={"${encoded}"} />`);
  });
});

describe('manual entry order (#2835)', () => {
  /**
   * Six published structured objects + one draft:
   * - insertion order, ascending ID order, and publication-date order all differ from the saved entryOrder;
   * - `en_60paper` (`paper`) sits before the second `ceramic` entry so category filtering + count cannot pass by slicing first;
   * - `ceramic` has 4 published entries at pageSize 3 so its term archive spans 2 pages;
   * - `en_10oak` has a newer publication date so chronological first (`Oak line`) differs from editorial first (`Blue bowl`).
   */
  function objects(): ProjectState {
    const start = createStarterState('business', 'Studio Objects', false);
    const s = run(
      start,
      {
        type: 'collection.create',
        collectionId: 'objects',
        name: 'Objects',
        kind: 'structured',
        route: '/objects/',
        pageSize: 3,
        taxonomies: { categories: { label: 'Categories', terms: { ceramic: { label: 'Ceramic' }, paper: { label: 'Paper' } } } },
        browse: { search: true, filters: ['terms.categories'], sort: ['title'] }
      } as EditOperation,
      // Insertion order: Quiet frame, Paper moon, Oak line (newest date), Tall vessel, Élan study, Blue bowl.
      // Ascending ID order: en_10oak, en_20elan, en_30blue, en_40tall, en_50quiet, en_60paper.
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_50quiet',
        title: 'Quiet frame',
        publishedAt: '2026-05-01',
        draft: false,
        terms: { categories: ['ceramic'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_60paper',
        title: 'Paper moon',
        publishedAt: '2026-05-01',
        draft: false,
        terms: { categories: ['paper'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_10oak',
        title: 'Oak line',
        publishedAt: '2026-05-05',
        draft: false,
        terms: { categories: ['ceramic'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_40tall',
        title: 'Tall vessel',
        publishedAt: '2026-05-01',
        draft: false,
        terms: { categories: ['ceramic'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_20elan',
        title: 'Élan study',
        publishedAt: '2026-05-01',
        draft: false,
        terms: { categories: ['paper'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_30blue',
        title: 'Blue bowl',
        publishedAt: '2026-05-01',
        draft: false,
        terms: { categories: ['ceramic'] }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_00draft',
        title: 'Hidden draft',
        publishedAt: '2026-05-09',
        draft: true,
        terms: { categories: ['ceramic'] }
      } as EditOperation
    );
    return run(s, {
      type: 'entry.reorder',
      collectionId: 'objects',
      entryIds: ['en_30blue', 'en_60paper', 'en_40tall', 'en_00draft', 'en_20elan', 'en_10oak', 'en_50quiet']
    } as EditOperation);
  }

  const cardTitles = (source: string) => [...source.matchAll(/class="so-archive__title"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
  const leadTitles = (source: string) =>
    [
      ...source.matchAll(
        /<article class="so-archive__card so-archive__card--lead[^"]*">[\s\S]*?<h2 class="so-archive__title"><a [^>]*>\{"([^"]+)"\}<\/a><\/h2>[\s\S]*?<\/article>/g
      )
    ].map((m) => m[1]);
  const parseBrowseIds = (source: string) =>
    (JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1)) as Array<{ id: string }>).map((r) => r.id);

  it('keeps saved entryOrder in publishedEntries, entry feeds, archive pages, lead card, and multi-page term archives, and falls back to newest first when cleared', () => {
    const s = objects();
    expect(publishedEntries(s, s.collections.objects).map((e) => e.id)).toEqual([
      'en_30blue',
      'en_60paper',
      'en_40tall',
      'en_20elan',
      'en_10oak',
      'en_50quiet'
    ]);

    // Entry feeds (and filtered feeds with a count where a non-matching entry sits at index 1) preserve entryOrder, skipping drafts.
    expect(titles(entryRows(s, { collection: 'objects', category: '', tag: '' }) as never)).toEqual([
      'Blue bowl',
      'Paper moon',
      'Tall vessel',
      'Élan study',
      'Oak line',
      'Quiet frame'
    ]);
    expect(titles(entryRows(s, { collection: 'objects', category: 'ceramic', tag: '', count: 2 }) as never)).toEqual([
      'Blue bowl',
      'Tall vessel'
    ]);

    // Index pages and multi-page category archives preserve entryOrder across page boundaries.
    const indexPages = archivePages(publishedState(s)).filter((p) => p.collectionId === 'objects' && !p.term);
    expect(indexPages.map((p) => [p.route, p.entryIds])).toEqual([
      ['/objects/', ['en_30blue', 'en_60paper', 'en_40tall']],
      ['/objects/page/2/', ['en_20elan', 'en_10oak', 'en_50quiet']]
    ]);
    const ceramicPages = archivePages(publishedState(s)).filter((p) => p.collectionId === 'objects' && p.term?.id === 'ceramic');
    expect(ceramicPages.map((p) => [p.route, p.entryIds])).toEqual([
      ['/objects/category/ceramic/', ['en_30blue', 'en_40tall', 'en_10oak']],
      ['/objects/category/ceramic/page/2/', ['en_50quiet']]
    ]);

    // Generated archive markup renders cards in entryOrder and features the editorial first entry as the sole lead card.
    const files = generateProject(publishedState(s));
    const page1 = files.get(route('/objects/'))!;
    expect(cardTitles(page1)).toEqual(['Blue bowl', 'Paper moon', 'Tall vessel']);
    expect(leadTitles(page1)).toEqual(['Blue bowl']);
    expect(cardTitles(files.get(route('/objects/page/2/'))!)).toEqual(['Élan study', 'Oak line', 'Quiet frame']);
    expect(cardTitles(files.get(route('/objects/category/ceramic/'))!)).toEqual(['Blue bowl', 'Tall vessel', 'Oak line']);
    expect(cardTitles(files.get(route('/objects/category/ceramic/page/2/'))!)).toEqual(['Quiet frame']);

    // Editor placedFeedRows (on page and in collection layout) and component thumbKey respond to entry.reorder alone.
    const placed = onHome(s, 'blog.posts', { collection: 'objects', count: 3 });
    const gridNode = placed.s.pages[placed.home].nodes[placed.nodeId] as InstanceNode;
    const gridDef = placed.s.components[gridNode.definitionId];
    expect(
      placedFeedRows(placed.s, gridDef.properties.items as ListProp, page(placed.home), gridDef.properties, gridNode.props).map((r) => r.id)
    ).toEqual(['en_30blue', 'en_60paper', 'en_40tall']);
    const beforeThumb = thumbKey(placed.s, gridDef.id);
    const reorderedPlaced = run(placed.s, {
      type: 'entry.reorder',
      collectionId: 'objects',
      entryIds: ['en_50quiet', 'en_10oak', 'en_30blue', 'en_60paper', 'en_40tall', 'en_20elan', 'en_00draft']
    } as EditOperation);
    expect(
      placedFeedRows(reorderedPlaced, gridDef.properties.items as ListProp, page(placed.home), gridDef.properties, gridNode.props).map(
        (r) => r.id
      )
    ).toEqual(['en_50quiet', 'en_10oak', 'en_30blue']);
    expect(thumbKey(reorderedPlaced, gridDef.id)).not.toBe(beforeThumb);

    // Clearing entryOrder restores newest-first by publishedAt (Oak line first), same-day entries by natural title (#2857), across index, lead card, and term pages.
    const reset = run(s, { type: 'entry.reorder', collectionId: 'objects', entryIds: null } as EditOperation);
    expect(publishedEntries(reset, reset.collections.objects).map((e) => e.id)).toEqual([
      'en_10oak',
      'en_30blue',
      'en_20elan',
      'en_60paper',
      'en_50quiet',
      'en_40tall'
    ]);
    const resetFiles = generateProject(publishedState(reset));
    expect(cardTitles(resetFiles.get(route('/objects/'))!)).toEqual(['Oak line', 'Blue bowl', 'Élan study']);
    expect(leadTitles(resetFiles.get(route('/objects/'))!)).toEqual(['Oak line']);
    expect(cardTitles(resetFiles.get(route('/objects/category/ceramic/'))!)).toEqual(['Oak line', 'Blue bowl', 'Quiet frame']);
    expect(cardTitles(resetFiles.get(route('/objects/category/ceramic/page/2/'))!)).toEqual(['Tall vessel']);
  });

  it('updates cached archive pages, browse index, and feeds when entry.reorder moves entries across pages', () => {
    const cleanCache = new GenerationCache();
    const previewCache = new GenerationCache();
    const browsePath = `${RUNTIME_DIR}/${browseIndexFile('objects')}`;
    const feedIds = (source: string) => [...source.matchAll(/"id":"(en_[^"]+)","pageLink":/g)].map((m) => m[1]);
    let { s, home } = onHome(objects(), 'blog.posts', { collection: 'objects', count: 3 });

    const initialClean = generateProject(publishedState(s), {}, cleanCache);
    const initialPreview = generateProject(s, { instrument: true }, previewCache);
    expect(parseBrowseIds(initialClean.get(browsePath)!)).toEqual([
      'en_30blue',
      'en_60paper',
      'en_40tall',
      'en_20elan',
      'en_10oak',
      'en_50quiet'
    ]);
    expect(feedIds(initialClean.get(pageFile(s.pages[home]))!)).toEqual(['en_30blue', 'en_60paper', 'en_40tall']);
    expect(parseBrowseIds(initialPreview.get(browsePath)!)).toEqual([
      'en_30blue',
      'en_60paper',
      'en_40tall',
      'en_20elan',
      'en_10oak',
      'en_50quiet'
    ]);
    expect(feedIds(initialPreview.get(pageFile(s.pages[home]))!)).toEqual(['en_30blue', 'en_60paper', 'en_40tall']);

    // Repeat run on the same state reuses cached files.
    generateProject(publishedState(s), {}, cleanCache);
    expect(cleanCache.made).toEqual([]);

    // Move Quiet frame and Oak line from page 2 to the front of page 1.
    s = run(s, {
      type: 'entry.reorder',
      collectionId: 'objects',
      entryIds: ['en_50quiet', 'en_10oak', 'en_30blue', 'en_40tall', 'en_60paper', 'en_20elan', 'en_00draft']
    } as EditOperation);

    for (const [label, state, opts, cache] of [
      ['clean', publishedState(s), {}, cleanCache],
      ['instrumented', s, { instrument: true }, previewCache]
    ] as const) {
      const warm = generateProject(state, opts, cache);
      const cold = generateProject(state, opts);
      expect([...warm.keys()].sort(), label).toEqual([...cold.keys()].sort());
      for (const [f, content] of cold) expect(warm.get(f), `${label}:${f}`).toBe(content);
      expect(cardTitles(warm.get(route('/objects/'))!), label).toEqual(['Quiet frame', 'Oak line', 'Blue bowl']);
      expect(cardTitles(warm.get(route('/objects/page/2/'))!), label).toEqual(['Tall vessel', 'Paper moon', 'Élan study']);
      expect(parseBrowseIds(warm.get(browsePath)!), label).toEqual([
        'en_50quiet',
        'en_10oak',
        'en_30blue',
        'en_40tall',
        'en_60paper',
        'en_20elan'
      ]);
      expect(feedIds(warm.get(pageFile(state.pages[home]))!), label).toEqual(['en_50quiet', 'en_10oak', 'en_30blue']);
    }
  });

  it('handles partial, empty, duplicate, non-string, and stale entryOrder alongside missing, non-string, and mixed-damaged entries', () => {
    const base = run(
      createStarterState('business', 'Studio Objects', false),
      { type: 'page.create', pageId: 'pg_taken', title: 'Taken', route: '/objects/taken/' } as EditOperation,
      { type: 'collection.create', collectionId: 'objects', name: 'Objects', kind: 'structured', route: '/objects/' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_pin01',
        title: 'Pinned',
        publishedAt: '2026-01-01',
        draft: false
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_new01',
        title: 'Newer',
        publishedAt: '2026-04-01',
        draft: false
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_none1',
        title: 'No date',
        publishedAt: '2026-02-01',
        draft: false
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_none2',
        title: 'Numeric date',
        publishedAt: '2026-02-01',
        draft: false
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'objects',
        entryId: 'en_draft',
        title: 'Draft',
        publishedAt: '2026-05-01',
        draft: true
      } as EditOperation
    );
    const damaged = structuredClone(base);
    delete (damaged.collections.objects.entries.en_none1 as unknown as Record<string, unknown>).publishedAt;
    (damaged.collections.objects.entries.en_none2 as unknown as Record<string, unknown>).publishedAt = 20260301;
    damaged.collections.objects.entries.en_taken = {
      ...structuredClone(damaged.collections.objects.entries.en_pin01),
      id: 'en_taken',
      slug: 'taken',
      title: 'Colliding'
    };
    // Insert tied undated entries in reverse order (en_none2 before en_none1) to verify deterministic tie-breaking (title, then ID).
    const e = damaged.collections.objects.entries;
    damaged.collections.objects.entries = {
      en_none2: e.en_none2,
      en_none1: e.en_none1,
      en_pin01: e.en_pin01,
      en_new01: e.en_new01,
      en_draft: e.en_draft,
      en_taken: e.en_taken
    };

    // Non-string coercible values and null-prototype-like objects in entryOrder are ignored safely everywhere.
    damaged.collections.objects.settings.entryOrder = [
      ['en_new01'],
      { toString: null },
      'en_pin01',
      'en_stale',
      'en_draft',
      'en_taken',
      'en_pin01'
    ] as unknown as string[];
    expect(orderedEntries(damaged.collections.objects).map((x) => x.id)).toEqual([
      'en_pin01',
      'en_draft',
      'en_taken',
      'en_new01',
      'en_none1',
      'en_none2'
    ]);
    expect(publishedEntries(damaged, damaged.collections.objects).map((x) => x.id)).toEqual([
      'en_pin01',
      'en_new01',
      'en_none1',
      'en_none2'
    ]);
    expect(validateState(damaged).some((d) => d.code === 'ENTRY_ORDER_INVALID')).toBe(true);
    expect(publishedState(damaged).collections.objects.settings.entryOrder).toEqual(['en_pin01', 'en_taken', 'en_pin01']);

    // Empty entryOrder and absent entryOrder both fall back deterministically to date desc, then title.
    damaged.collections.objects.settings.entryOrder = [];
    expect(publishedEntries(damaged, damaged.collections.objects).map((x) => x.id)).toEqual([
      'en_new01',
      'en_pin01',
      'en_none1',
      'en_none2'
    ]);
    delete damaged.collections.objects.settings.entryOrder;
    expect(publishedEntries(damaged, damaged.collections.objects).map((x) => x.id)).toEqual([
      'en_new01',
      'en_pin01',
      'en_none1',
      'en_none2'
    ]);

    // Mixed damage: a non-object entry alongside a numeric-date entry does not corrupt surviving entries in publishedEntries.
    const mixed = structuredClone(damaged);
    (mixed.collections.objects.entries as Record<string, unknown>).en_prim = 7;
    const m = mixed.collections.objects.entries as Record<string, unknown>;
    mixed.collections.objects.entries = {
      en_pin01: m.en_pin01,
      en_new01: m.en_new01,
      en_prim: m.en_prim,
      en_none2: m.en_none2
    } as typeof mixed.collections.objects.entries;
    expect(publishedEntries(mixed, mixed.collections.objects).map((x) => x.id)).toEqual(['en_new01', 'en_pin01', 'en_none2']);
  });
});

describe('a Featured post pinned to one entry (#3142)', () => {
  const featured = (s: ProjectState, props: Record<string, unknown>) => onHome(s, 'blog.featured', props);
  // Glaze night is the only post in Craft tagged Glaze: the automatic choice. Every other post fails both filters.
  const pinned = (s: ProjectState, entry: string) => featured(s, { category: 'craft', tag: 'glaze', entry });
  const homeSource = (s: ProjectState) => generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))!;

  it('declares the pin in both of the theme’s releases, empty for the automatic choice', () => {
    for (const file of ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json']) {
      const pack = JSON.parse(readFileSync(file, 'utf8')) as { components: ComponentDefinition[] };
      const def = pack.components.find((c) => c.componentId === 'blog.featured')!;
      expect(def.properties.entry, file).toMatchObject({ type: 'string', default: '', group: 'Entries shown' });
      expect((def.properties.items as ListProp).max, file).toBe(1);
    }
  });

  it('leads with the pinned entry whatever its date, category and tag, and with the newest again once unpinned', () => {
    const { s, home, nodeId } = pinned(blog(), 'en_open');
    // Open studio is older than Glaze night and is not in Craft: pinned, it leads anyway.
    expect(titles(items(s, home, nodeId))).toEqual(['Open studio']);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const source = homeSource(s);
    expect(source).toContain('"title":"Open studio"');
    expect(source).toContain('"href":"/blog/open-studio/"');
    expect(source).not.toContain('Glaze night');
    // Cleared, the category chooses again.
    const cleared = run(s, { type: 'instance.setProp', owner: page(home), nodeId, prop: 'entry', value: '' } as EditOperation);
    expect(titles(items(cleared, home, nodeId))).toEqual(['Glaze night']);
  });

  it('follows the pinned entry’s title, excerpt, picture and address', () => {
    let { s, home, nodeId } = pinned(blog(), 'en_open');
    s = run(s, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_open',
      title: 'Open studio weekend',
      excerpt: 'Two days of open doors.',
      featuredImage: PHOTO.id,
      slug: 'open-weekend'
    } as EditOperation);
    expect(items(s, home, nodeId)).toMatchObject([{ id: 'en_open', title: 'Open studio weekend', excerpt: 'Two days of open doors.' }]);
    const source = homeSource(s);
    expect(source).toContain('"title":"Open studio weekend"');
    expect(source).toContain('"excerpt":"Two days of open doors."');
    expect(source).toContain('kiln-1a2b3c4d-480w.jpg 480w');
    expect(source).toContain('"href":"/blog/open-weekend/"');
    expect(source).not.toContain('"href":"/blog/open-studio/"');
  });

  it('shows nothing in its place while the pinned entry cannot show, keeps the pin, and leads with it again once it can', () => {
    const base = pinned(blog(), 'en_open');
    const { home, nodeId } = base;
    const place = { query: { collection: '', category: 'craft', tag: 'glaze', entry: 'en_open' } };
    expect(pinState(base.s, place.query)).toBe('shown');
    // A draft: no other entry takes the lead in its place.
    const draft = run(base.s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: true } as EditOperation);
    expect(titles(items(draft, home, nodeId))).toEqual([]);
    expect(pinState(draft, place.query)).toBe('draft');
    expect((draft.pages[home].nodes[nodeId] as InstanceNode).props.entry).toBe('en_open');
    // Project health says why the section is empty, and what brings it back.
    const finding = validateState(draft).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId);
    expect(finding?.message).toContain('Its pinned entry, “Open studio”, is a draft: publish it, pin another or set it back to Automatic');
    // Published again, it leads again.
    const back = run(draft, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: false } as EditOperation);
    expect(titles(items(back, home, nodeId))).toEqual(['Open studio']);
    // Removed, the pin names nothing.
    const removed = run(base.s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_open' } as EditOperation);
    expect(titles(items(removed, home, nodeId))).toEqual([]);
    expect(pinState(removed, place.query)).toBe('missing');
    expect(validateState(removed).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)?.message).toContain(
      'Its pinned entry no longer exists'
    );
    // An entry of another collection is never shown by this one's feed.
    const other = run(
      base.s,
      { type: 'collection.create', collectionId: 'notes' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'notes',
        entryId: 'en_note',
        title: 'A note',
        publishedAt: '2026-04-02',
        draft: false,
        body: ['Note.']
      } as EditOperation
    );
    const elsewhere = run(other, { type: 'instance.setProp', owner: page(home), nodeId, prop: 'entry', value: 'en_note' } as EditOperation);
    expect(titles(items(elsewhere, home, nodeId))).toEqual([]);
    expect(pinState(elsewhere, { ...place.query, entry: 'en_note' })).toBe('elsewhere');
    expect(validateState(elsewhere).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)?.message).toContain(
      'Its pinned entry, “A note”, is in another collection'
    );
    // Choosing that collection shows it.
    const there = run(elsewhere, {
      type: 'instance.setProp',
      owner: page(home),
      nodeId,
      prop: 'collection',
      value: 'notes'
    } as EditOperation);
    expect(titles(items(there, home, nodeId))).toEqual(['A note']);
  });

  it('says when a scheduled pin is due instead of calling it a draft', () => {
    const base = pinned(blog(), 'en_open');
    const { home, nodeId } = base;
    const query = { collection: '', entry: 'en_open' };
    const publishAt = '2999-03-03T09:00:00+00:00';
    const waiting = run(base.s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', publishAt } as EditOperation);
    expect(titles(items(waiting, home, nodeId))).toEqual([]);
    expect(pinState(waiting, query)).toBe('scheduled');
    const message = validateState(waiting).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)?.message;
    expect(message).toContain(
      `Its pinned entry, “Open studio”, is scheduled for ${scheduledMoment(publishAt, 'en-GB')}, and the first publish after that includes it: to fill the section sooner, pin another or set it back to Automatic`
    );
    expect(message).not.toContain('draft');
    // Held as a draft, it waits for more than its time.
    const held = run(waiting, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: true } as EditOperation);
    expect(pinState(held, query)).toBe('draft');
    // Neither waiting nor publishing brings the pin to its own page, and a time that names no moment never comes.
    expect(pinState(waiting, query, { entry: { collectionId: 'posts', entryId: 'en_open' } })).toBe('here');
    const unreadable = structuredClone(waiting);
    unreadable.collections.posts.entries.en_open.publishAt = 'next spring';
    expect(pinState(unreadable, query)).toBe('draft');
    const unaddressed = structuredClone(waiting);
    unaddressed.collections.posts.entries.en_open.slug = 'not/an address';
    expect(pinState(unaddressed, query)).toBe('unlisted');
    // Its time come, it leads.
    const due = run(waiting, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_open',
      publishAt: '2000-01-01T09:00:00+00:00'
    } as EditOperation);
    expect(pinState(due, query)).toBe('shown');
    expect(titles(items(due, home, nodeId))).toEqual(['Open studio']);
  });

  it('promises a layout’s section nothing for a scheduled pin that is its collection’s only entry', () => {
    const publishAt = '2999-03-03T09:00:00+00:00';
    const s = run(
      blog(),
      { type: 'collection.create', collectionId: 'notes' } as EditOperation,
      { type: 'entry.create', collectionId: 'notes', entryId: 'en_note', title: 'A note', draft: false, body: ['Note.'] } as EditOperation,
      { type: 'entry.update', collectionId: 'notes', entryId: 'en_note', publishAt } as EditOperation,
      {
        type: 'node.insert',
        owner: { kind: 'template', id: 'notes' },
        parentId: null,
        componentId: 'blog.featured',
        props: { entry: 'en_note' }
      } as EditOperation
    );
    const found = (state: ProjectState) =>
      validateState(state).find((d) => d.code === 'SECTION_EMPTY' && d.owner?.kind === 'template')?.message;
    expect(found(s)).toContain(
      `scheduled for ${scheduledMoment(publishAt, 'en-GB')}, but no other entry will have a page to show it on by then, and its own page leaves it out: publish another entry`
    );
    expect(found(s)).not.toContain('first publish');
    const two = run(s, {
      type: 'entry.create',
      collectionId: 'notes',
      entryId: 'en_other',
      title: 'Another',
      draft: false,
      body: ['More.']
    } as EditOperation);
    expect(found(two)).toContain('the first publish after that includes it');
    // One due only after the pin has no page yet when the pin is due.
    const later = run(two, {
      type: 'entry.update',
      collectionId: 'notes',
      entryId: 'en_other',
      publishAt: '2999-04-04T09:00:00+00:00'
    } as EditOperation);
    expect(found(later)).toContain('no other entry will have a page');
  });

  it('is left out on the pinned entry’s own page in the collection’s layout, and leads on every other', () => {
    // Wheel basics is neither the newest nor the newest but one: only the pin puts it in the lead.
    const s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.featured',
      props: { heading: 'Our pick', entry: 'en_wheel' }
    } as EditOperation);
    const files = generateProject(publishedState(s));
    const kiln = files.get(route('/blog/new-kiln/'))!;
    expect(kiln).toContain('"title":"Wheel basics"');
    expect(kiln).not.toContain('"title":"Glaze night"');
    const wheel = files.get(route('/blog/wheel-basics/'))!;
    expect(wheel).toContain('Our pick');
    expect(wheel).not.toContain('"title":"New kiln"');
    expect(wheel).not.toContain('"title":"Wheel basics"');
    expect(pinState(s, { collection: '', entry: 'en_wheel' }, { entry: { collectionId: 'posts', entryId: 'en_wheel' } })).toBe('here');
    expect(
      entryRows(s, { collection: '', category: '', tag: '', entry: 'en_wheel' }, { entry: { collectionId: 'posts', entryId: 'en_wheel' } })
    ).toEqual([]);
    // In the editor, the layout's rows: the pin, on any entry's page but its own.
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.featured'
    ) as InstanceNode;
    const def = s.components[n.definitionId];
    expect(placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, n.props).map((r) => r.id)).toEqual(['en_wheel']);
    // Shown on one entry's page: nothing on the pinned entry's own, the pin on another's.
    expect(
      placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, n.props, { entryId: 'en_wheel', nodeId: n.id })
    ).toEqual([]);
    expect(
      placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, n.props, { entryId: 'en_kiln', nodeId: n.id }).map(
        (r) => r.id
      )
    ).toEqual(['en_wheel']);
    expect(pinState(s, { collection: '', entry: 'en_wheel' }, { entry: { collectionId: 'posts', entryId: 'en_kiln' } })).toBe('shown');
    // Drafted, it is missing from every entry's page: Project health names the layout's section and why.
    expect(validateState(s).filter((d) => d.code === 'SECTION_EMPTY' && d.owner?.kind === 'template')).toEqual([]);
    const drafted = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_wheel', draft: true } as EditOperation);
    const finding = validateState(drafted).find((d) => d.code === 'SECTION_EMPTY' && d.owner?.kind === 'template' && d.nodeId === n.id);
    expect(finding?.message).toContain('“Our pick”');
    expect(finding?.message).toContain('Its pinned entry, “Wheel basics”, is a draft');
    const layoutFindings = (state: ProjectState) =>
      validateState(state).filter((d) => d.code === 'SECTION_EMPTY' && d.owner?.kind === 'template');
    // Hidden at every size, or reading what it shows from each entry, it is not reported.
    const hidden = structuredClone(drafted);
    hidden.collections.posts.settings.template.nodes[n.id].styles = { base: { hidden: true } } as never;
    expect(layoutFindings(hidden)).toEqual([]);
    const bound = structuredClone(drafted);
    (bound.collections.posts.settings.template.nodes[n.id] as InstanceNode).props.collection = { $entry: 'title' } as never;
    expect(layoutFindings(bound)).toEqual([]);
  });

  it('is named by Project health in an archive layout whose pin cannot show', () => {
    const archive: OwnerRef = { kind: 'archive', id: 'posts' };
    let s = run(blog(), { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    s = run(s, {
      type: 'node.insert',
      owner: archive,
      parentId: null,
      componentId: 'blog.featured',
      props: { heading: 'Editor’s pick', entry: 'en_open' }
    } as EditOperation);
    const archived = (state: ProjectState) => validateState(state).filter((d) => d.code === 'SECTION_EMPTY' && d.owner?.kind === 'archive');
    expect(archived(s)).toEqual([]);
    s = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_open' } as EditOperation);
    expect(archived(s).map((d) => d.message)).toEqual([expect.stringContaining('Its pinned entry no longer exists')]);
  });

  it('respects a count of none, and a list of several shows the pinned entry alone', () => {
    const s = blog();
    expect(entryRows(s, { collection: '', category: '', tag: '', entry: 'en_open', count: 0 })).toEqual([]);
    expect(titles(entryRows(s, { collection: '', category: '', tag: '', entry: 'en_open' }) as never)).toEqual(['Open studio']);
    const grid = onHome(s, 'blog.posts', { count: 3 });
    const def = Object.values(grid.s.components).find((d) => d.componentId === 'blog.posts')!;
    // A feed whose definition declares no pin reads none.
    expect(entryQuery(def.properties, { entry: 'en_open' })).toEqual({ collection: '', category: '', tag: '', count: 3 });
  });

  it('hands two pins of one design their own rows, under keys that name the pin', () => {
    const { s: placed } = featured(blog(), {});
    const s = structuredClone(placed);
    const def = Object.values(s.components).find((d) => d.componentId === 'blog.featured')!;
    const wrapper: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.leads',
      componentId: 'project.leads',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Two leads',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['a', 'b'] },
          a: { id: 'a', kind: 'instance', definitionId: def.id, props: { entry: 'en_wheel' } },
          b: { id: 'b', kind: 'instance', definitionId: def.id, props: { entry: 'en_first' } }
        }
      }
    };
    s.components[wrapper.id] = wrapper;
    const home = s.site.homePageId;
    s.pages[home].nodes.n_leads = { id: 'n_leads', kind: 'instance', definitionId: wrapper.id, props: {} };
    s.pages[home].rootIds.push('n_leads');
    const keyA = entryQueryKey({ collection: '', category: '', tag: '', entry: 'en_wheel' }, 1);
    const keyB = entryQueryKey({ collection: '', category: '', tag: '', entry: 'en_first' }, 1);
    expect(keyA).not.toBe(keyB);
    const files = generateProject(publishedState(s));
    const source = files.get(pageFile(s.pages[home]))!;
    expect(source).toContain(`${JSON.stringify(keyA)}:[{"id":"en_wheel"`);
    expect(source).toContain(`${JSON.stringify(keyB)}:[{"id":"en_first"`);
    // Code that reads them by those keys gets each pin back; a key in the old shape, without a pin, is none of this version's.
    const code = `so_pages?.entries?.[${JSON.stringify(keyA)}] so_pages?.entries?.[${JSON.stringify(JSON.stringify(['', '', '', null, 1]))}]`;
    expect(codeEntryQueries(code).map((q) => q.query)).toEqual([{ collection: '', category: '', tag: '', entry: 'en_wheel' }]);
  });

  it('tells the AI to pin by entry ID', () => {
    const def = Object.values(featured(blog(), {}).s.components).find((d) => d.componentId === 'blog.featured')!;
    const schema = propsJsonSchema(def) as { properties: Record<string, { description?: string }> };
    expect(schema.properties.entry.description).toContain('entryId (en_…, from list_collection_entries)');
    expect(schema.properties).not.toHaveProperty('items');
  });
});
