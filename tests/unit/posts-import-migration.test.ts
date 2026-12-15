/**
 * The batch a WordPress import records in the migration record (#5770, main/posts-import/wordpress-migration), from a
 * plan made by hand: what each address row says, and that the record never stops an import, however long what the
 * review says. A real import through the controller is tested in posts-import-controller.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { WORDPRESS_MIGRATION_BATCH, type WordpressMigrationBatch } from '@shared/wordpress-migration';
import { createStarterState } from '@catalogue/starters';
import { migrationBatch } from '../../src/main/posts-import/wordpress-migration';
import type { PlannedPage, PlannedPost, PostImportPlan } from '../../src/main/posts-import/plan';

const before = (): ProjectState => createStarterState('business', 'Harbour Pottery', false);

const post = (over: Partial<PlannedPost>): PlannedPost =>
  ({ key: 'wp:10', entryId: 'e_one', route: '/blog/one/', body: [], ...over }) as PlannedPost;
const page = (over: Partial<PlannedPage>): PlannedPage =>
  ({ key: 'wp:2', pageId: 'p_about', route: '/about/', sections: [], ...over }) as PlannedPage;

/** A plan with the posts and pages given and nothing else. */
const plan = (posts: PlannedPost[], pages: PlannedPage[] = [], over: Partial<PostImportPlan> = {}): PostImportPlan =>
  ({
    source: { kind: 'wordpress', siteKey: 'https://old.example' },
    collection: { id: 'blog' },
    mount: '',
    media: [],
    missing: [],
    posts,
    pages,
    postAddresses: {},
    archiveRedirects: [],
    archiveSeen: [],
    ...over
  }) as unknown as PostImportPlan;

const batchOf = (p: PostImportPlan, state = before(), assetIds = new Map<string, string>()) =>
  migrationBatch({
    id: 'wm_test1234',
    importedAt: '2026-12-01T10:00:00.000Z',
    plan: p,
    reviewed: p,
    assetIds,
    refused: [],
    before: state
  });

describe('the batch a WordPress import records (#5770)', () => {
  it('keeps no record for an import from anything but WordPress', () => {
    expect(batchOf({ ...plan([post({ oldPath: '/one/' })]), source: { kind: 'markdown' } } as unknown as PostImportPlan)).toBeNull();
  });

  it('clips a long reason and leaves out what the record can’t keep, rather than stopping the import', () => {
    const long = `it already sends visitors to /offers/?${'q'.repeat(900)}`;
    const b = batchOf(
      plan([
        post({ oldPath: '/2019/one/', lostAddress: '/2019/one/', lostReason: long }),
        // A key no record keeps: its post comes, but the record does not name it.
        post({ key: `wp:${'9'.repeat(300)}`, entryId: 'e_two', route: '/blog/two/', oldPath: `/${'x'.repeat(5000)}/` })
      ])
    )!;
    expect(WORDPRESS_MIGRATION_BATCH.safeParse(b).success).toBe(true);
    expect(b.items.map((i) => i.key)).toEqual(['wp:10']);
    expect(b.urls).toHaveLength(1);
    const [row] = b.urls;
    expect(row).toMatchObject({ kind: 'post', from: '/2019/one/', status: 'unmapped' });
    expect(row.reason).toHaveLength(500);
    expect(row.reason!.startsWith(long.slice(0, 499))).toBe(true);
    expect(row.reason!.endsWith('…')).toBe(true);
  });

  it('says the old front page’s address stays with Home when it became a page of its own', () => {
    const state = before();
    const into = batchOf(plan([], [page({ pageId: state.site.homePageId, route: '/', oldPath: '/' })]), state)!;
    expect(into.urls).toEqual([
      { kind: 'page', from: '/', status: 'matched', target: { kind: 'page', pageId: state.site.homePageId }, to: '/' }
    ]);
    const own = batchOf(plan([], [page({ pageId: 'p_welcome', route: '/welcome/', oldPath: '/', frontPage: true })]), state)!;
    expect(own.urls).toEqual([
      {
        kind: 'page',
        from: '/',
        status: 'unmapped',
        target: { kind: 'page', pageId: 'p_welcome' },
        reason: 'it was the old website’s front page, whose address stays with the Home page'
      }
    ]);
  });

  it('counts an address an export delivered for the page as kept only while the website still keeps it', () => {
    const state = before();
    const about = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;
    // Moved since an export delivered it at /about/.
    about.route = '/about-us/';
    state.published = { schemaVersion: 1, pages: { '/about/': about.id } } as unknown as ProjectState['published'];
    const p = plan([], [page({ pageId: about.id, route: about.route, oldPath: '/about/' })]);
    expect(batchOf(p, state)!.urls).toEqual([
      { kind: 'page', from: '/about/', status: 'existing', target: { kind: 'page', pageId: about.id }, to: about.route }
    ]);
    // Let go of by the author: no longer kept, whatever the export record says.
    state.site.droppedAddresses = [{ from: '/about/', pageId: about.id }];
    expect(batchOf(p, state)!.urls).toEqual([
      { kind: 'page', from: '/about/', status: 'unmapped', target: { kind: 'page', pageId: about.id } }
    ]);
  });

  it('keeps each search setting’s plugin and the value it was given, and none for one that named the old page itself (#5796)', () => {
    const seo = { title: 'yoast', description: 'rank-math', canonical: 'aioseo' } as const;
    const b = batchOf(
      plan([
        post({
          seo: { title: 'Wood firing', description: 'A night at the kiln.', canonical: 'https://clay.example/firing' },
          socialImage: 'm1',
          migration: { seo, social: { m1: 'yoast' } }
        }),
        // Its canonical address was the old page's own (""), its title the author's, and its picture never came.
        post({
          key: 'wp:11',
          entryId: 'e_two',
          seo: { title: '', canonical: '' },
          socialImage: 'm2',
          migration: { seo, social: { m2: 'yoast' } }
        })
      ]),
      before(),
      new Map([['m1', 'img_kiln']])
    )!;
    expect(b.items.map((i) => i.seo)).toEqual([
      {
        title: { plugin: 'yoast', value: 'Wood firing' },
        description: { plugin: 'rank-math', value: 'A night at the kiln.' },
        canonical: { plugin: 'aioseo', value: 'https://clay.example/firing' },
        socialImage: { plugin: 'yoast', value: 'img_kiln' }
      },
      {}
    ]);
  });

  it('names a featured picture whose attachment the export left out', () => {
    const b = batchOf(plan([post({ migration: { missingFeatured: '999' } })]))!;
    expect(b.items).toEqual([
      {
        key: 'wp:10',
        target: { kind: 'entry', collectionId: 'blog', entryId: 'e_one' },
        seo: {},
        missing: [{ ref: 'attachment:999', reason: 'missing' }]
      }
    ]);
  });

  it('carries on what a page already here still lacks, which updating its text does not look for (#5797)', () => {
    const state = before();
    const target = { kind: 'page' as const, pageId: 'p_about' };
    const lost = {
      shortcodes: ['gallery'],
      missing: [
        { ref: 'kiln.jpg', reason: 'download-failed' as const },
        { ref: 'prices.pdf', reason: 'missing' as const, file: true as const }
      ]
    };
    const recorded = (...batches: WordpressMigrationBatch[]): ProjectState => ({
      ...state,
      wordpressMigration: { schemaVersion: 1, batches }
    });
    const first = (over: object = {}, site = 'https://old.example'): WordpressMigrationBatch => ({
      id: 'wm_first111',
      importedAt: '2026-11-01T10:00:00.000Z',
      site,
      items: [{ key: 'wp:2', target, seo: {}, ...lost, ...over }],
      urls: []
    });
    const updated = page({ existing: { draft: false } as PlannedPage['existing'], migration: { shortcodes: ['map'] } });
    const items = (p: PlannedPage, s: ProjectState) => batchOf(plan([], [p]), s)!.items;
    const bare = { key: 'wp:2', target, seo: {} };
    // A widget's section keeps what it lacked: the update says nothing of it, nor does the one after.
    const second = batchOf(plan([], [updated]), recorded(first()))!;
    expect(second.items).toEqual([{ ...bare, shortcodes: ['map', 'gallery'], missing: lost.missing }]);
    expect(items(updated, recorded(first(), { ...second, id: 'wm_second22' }))).toEqual(second.items);
    // What its author put right stays so, each apart; and another site's page is another page.
    expect(items(updated, recorded(first({ resolved: ['missing'] })))).toEqual([{ ...bare, shortcodes: ['map', 'gallery'] }]);
    expect(items(updated, recorded(first({ resolved: ['shortcodes'] })))).toEqual([
      { ...bare, shortcodes: ['map'], missing: lost.missing }
    ]);
    expect(items(updated, recorded(first({}, 'https://other.example')))).toEqual([{ ...bare, shortcodes: ['map'] }]);
    // A file that came this time is no longer missing, and as many shortcodes as both imports lost are kept.
    const linked = page({
      existing: { draft: false } as PlannedPage['existing'],
      sections: [[{ type: 'p', spans: [{ text: 'Prices', link: { type: 'document', target: 'm_pdf' } }] }]] as PlannedPage['sections'],
      migration: { shortcodes: Array.from({ length: 20 }, (_, i) => `new${i}`) }
    });
    const brought = migrationBatch({
      id: 'wm_test1234',
      importedAt: '2026-12-01T10:00:00.000Z',
      plan: plan([], [linked], { media: [{ key: 'm_pdf', ref: 'prices.pdf', file: true }] as unknown as PostImportPlan['media'] }),
      reviewed: plan([], [linked]),
      assetIds: new Map([['m_pdf', 'as_pdf']]),
      refused: [],
      // The same address was a picture it could not be shared with: the file that came is not that.
      before: recorded(first({ missing: [...lost.missing, { ref: 'prices.pdf', reason: 'missing' }] }))
    })!.items[0];
    expect(brought.missing).toEqual([lost.missing[0], { ref: 'prices.pdf', reason: 'missing' }]);
    expect(brought.shortcodes).toHaveLength(21);
    // Made anew, it is looked through whole.
    expect(items(page({}), recorded(first()))).toEqual([bare]);
  });

  it('keeps a row for each spelling the old site had, capitals included, and one for a repeat (#6120)', () => {
    const tag = (address: string, status: 'redirect' | 'unmapped') => ({
      address,
      route: address,
      kind: 'tag' as const,
      status,
      to: '/blog/tag/cafe/',
      taxonomy: 'tags' as const,
      termId: 'cafe',
      keys: ['wp:10']
    });
    const b = batchOf(
      plan([post({})], [], {
        archiveSeen: [tag('/tag/cafe/', 'unmapped'), tag('/tag/Cafe/', 'unmapped'), tag('/tag/cafe/', 'unmapped')]
      })
    )!;
    expect(b.urls.filter((u) => u.kind === 'tag').map((u) => u.from)).toEqual(['/tag/cafe/', '/tag/Cafe/']);
  });

  it('marks an address two items had, whose second leaves no row of its own (#5795)', () => {
    const two = (entryId: string) =>
      batchOf(
        plan([
          post({ oldPath: '/shared/', redirectFrom: '/shared/' }),
          post({ key: 'wp:11', entryId, route: '/blog/two/', oldPath: '/shared/', lostAddress: '/shared/', lostReason: 'another had it' })
        ])
      )!.urls;
    expect(two('e_two')).toHaveLength(1);
    expect(two('e_two')[0]).toMatchObject({ from: '/shared/', target: { entryId: 'e_one' }, contested: true });
    expect(WORDPRESS_MIGRATION_BATCH.shape.urls.safeParse(two('e_two')).success).toBe(true);
    // The same item twice is one claim.
    expect(two('e_one')[0].contested).toBeUndefined();
  });

  it('says a matched archive waits for a published post', () => {
    const b = batchOf(
      plan([post({})], [], {
        archiveSeen: [
          {
            address: '/blog/category/news/',
            route: '/blog/category/news/',
            kind: 'category',
            status: 'matched',
            to: '/blog/category/news/',
            taxonomy: 'categories',
            termId: 'news',
            keys: ['wp:10'],
            pending: true
          },
          {
            address: '/blog/tag/bread/',
            route: '/blog/tag/bread/',
            kind: 'tag',
            status: 'matched',
            to: '/blog/tag/bread/',
            taxonomy: 'tags',
            termId: 'bread',
            keys: ['wp:10']
          }
        ]
      })
    )!;
    expect(b.urls.map((u) => [u.from, u.status, !!u.pending])).toEqual([
      ['/blog/category/news/', 'matched', true],
      ['/blog/tag/bread/', 'matched', false]
    ]);
  });
});
