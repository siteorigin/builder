/**
 * A term's archive's old addresses (#5734): renaming a category or tag whose archive an export delivered keeps that
 * archive's old addresses working, leading to the term's archive at its new address, through later renames too, and
 * an author can keep one working by hand where no archive page is.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { liveRedirects, resolveRedirects, traceRedirect } from '@shared/redirects';
import { validateState } from '@pipeline/validate';
import { generateHostRedirects } from '@generator/host-redirects';
import { parseRedirectImport } from '@shared/redirect-import';
import { planRedirectImport } from '@pipeline/redirect-import';
import { publishedState } from '@engine/published-state';
import { withPublished } from '@shared/published';
import { deliveredEntries } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** The project once the website has been exported as it is now: only addresses it delivered are kept when they move. */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
const post = (entryId: string, title: string, publishedAt: string, terms: Record<string, string[]>, extra: Record<string, unknown> = {}) =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title}.`],
    terms,
    ...extra
  }) as EditOperation;

/** A journal a post a page: two posts filed under the tag Reading and the category News, one draft under the tag Plans. */
function journal(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' } as EditOperation,
    {
      type: 'collection.create',
      collectionId: 'posts',
      route: '/journal/',
      pageSize: 1,
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' } } },
        tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } }
      }
    } as EditOperation,
    post('en_one', 'One', '2026-04-01', { categories: ['news'], tags: ['reading'] }),
    post('en_two', 'Two', '2026-04-02', { categories: ['news'], tags: ['reading'] }),
    post('en_plan', 'Plan', '2026-04-03', { tags: ['plans'] }, { draft: true })
  );
}
const renameTerm = (taxonomyId: string, termId: string, label: string): EditOperation =>
  ({ type: 'collection.renameTerm', collectionId: 'posts', taxonomyId, termId, label }) as EditOperation;
const sent = (s: ProjectState) => Object.fromEntries(liveRedirects(publishedState(s)).map((r) => [r.from, r.to]));
const page = (f: string) => `src/routes/${f.replace(/^\/|\/$/g, '')}/+page.svelte`;

describe("a renamed term's archive", () => {
  it('keeps the addresses an export delivered, every page of them, leading to the new archive', () => {
    const renamed = run(exported(journal()), renameTerm('tags', 'reading', 'Book reviews'));
    expect(Object.keys(renamed.collections.posts.settings.taxonomies!.tags.terms)).toContain('book-reviews');
    expect(renamed.site.redirects).toEqual([
      { from: '/journal/tag/reading/', to: '/journal/tag/book-reviews/', archiveOf: 'posts', grouping: 'tags' },
      { from: '/journal/tag/reading/page/2/', to: '/journal/tag/book-reviews/page/2/', archiveOf: 'posts', grouping: 'tags' }
    ]);
    expect(sent(renamed)).toEqual({
      '/journal/tag/reading/': '/journal/tag/book-reviews/',
      '/journal/tag/reading/page/2/': '/journal/tag/book-reviews/page/2/'
    });
    // Test an address follows it to the new archive, and the website has a page there sending visitors on.
    expect(traceRedirect(renamed, '/journal/tag/reading/')?.end).toMatchObject({ kind: 'archive', to: '/journal/tag/book-reviews/' });
    const out = generateProject(publishedState(renamed));
    expect(out.has(page('/journal/tag/book-reviews/'))).toBe(true);
    expect(out.get(page('/journal/tag/reading/'))).toContain('/journal/tag/book-reviews/');
    expect(out.get(page('/journal/tag/reading/page/2/'))).toContain('/journal/tag/book-reviews/page/2/');
    const rules = generateHostRedirects(publishedState(renamed))!;
    // Forced ahead of the page the website keeps there for Netlify, and plain for Cloudflare Pages.
    expect(rules.split('\n').filter((l) => l.startsWith('/journal/tag/reading'))).toEqual([
      '/journal/tag/reading/ /journal/tag/book-reviews/ 301!',
      '/journal/tag/reading/page/2/ /journal/tag/book-reviews/page/2/ 301!',
      '/journal/tag/reading/ /journal/tag/book-reviews/ 301',
      '/journal/tag/reading /journal/tag/book-reviews/ 301',
      '/journal/tag/reading/page/2/ /journal/tag/book-reviews/page/2/ 301',
      '/journal/tag/reading/page/2 /journal/tag/book-reviews/page/2/ 301'
    ]);
    // The collection's own old address in its archive folders is no clash.
    expect(validateState(renamed).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN' || d.code.startsWith('REDIRECT'))).toEqual([]);
  });

  it('keeps none when no export delivered the archive, and none for a term without one', () => {
    const unexported = run(journal(), renameTerm('tags', 'reading', 'Book reviews'));
    expect(unexported.collections.posts.settings.taxonomies!.tags.terms['book-reviews']).toEqual({
      label: 'Book reviews',
      formerIds: ['reading']
    });
    expect(unexported.site.redirects).toBeUndefined();
    const roadmap = run(exported(journal()), renameTerm('tags', 'plans', 'Roadmap'));
    expect(roadmap.collections.posts.settings.taxonomies!.tags.terms.roadmap).toEqual({ label: 'Roadmap', formerIds: ['plans'] });
    expect(roadmap.site.redirects).toBeUndefined();
    // A new name keeping the ID moves nothing.
    const books = run(exported(journal()), { ...renameTerm('tags', 'reading', 'Books'), newTermId: 'reading' } as EditOperation);
    expect(books.collections.posts.settings.taxonomies!.tags.terms.reading).toEqual({ label: 'Books' });
    expect(books.site.redirects).toBeUndefined();
  });

  it('sends the oldest address straight to the newest through a second rename, and gives the address back when renamed back', () => {
    const first = run(exported(journal()), renameTerm('tags', 'reading', 'Book reviews'));
    // Renamed again without an export between: the first address leads straight to the newest.
    expect(sent(run(first, renameTerm('tags', 'book-reviews', 'Reviews')))).toEqual({
      '/journal/tag/reading/': '/journal/tag/reviews/',
      '/journal/tag/reading/page/2/': '/journal/tag/reviews/page/2/'
    });
    // With one, the address between is kept too, and neither leads through the other.
    const again = run(exported(first), renameTerm('tags', 'book-reviews', 'Reviews'));
    expect(sent(again)).toEqual({
      '/journal/tag/reading/': '/journal/tag/reviews/',
      '/journal/tag/reading/page/2/': '/journal/tag/reviews/page/2/',
      '/journal/tag/book-reviews/': '/journal/tag/reviews/',
      '/journal/tag/book-reviews/page/2/': '/journal/tag/reviews/page/2/'
    });
    expect(traceRedirect(again, '/journal/tag/reading/')?.hops).toHaveLength(1);
    // Back to its first name, the archive has its address again; the one between leads to it.
    const back = run(exported(again), renameTerm('tags', 'reviews', 'Reading'));
    expect((back.site.redirects ?? []).some((r) => r.from.startsWith('/journal/tag/reading/'))).toBe(false);
    expect(sent(back)).toEqual({
      '/journal/tag/book-reviews/': '/journal/tag/reading/',
      '/journal/tag/book-reviews/page/2/': '/journal/tag/reading/page/2/',
      '/journal/tag/reviews/': '/journal/tag/reading/',
      '/journal/tag/reviews/page/2/': '/journal/tag/reading/page/2/'
    });
  });

  it('works for categories and a grouping of the collection’s own', () => {
    const s = run(
      journal(),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' }, events: { label: 'Events' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } },
          topics: { label: 'Topics', terms: { craft: { label: 'Craft' } } }
        }
      } as EditOperation,
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_one',
        terms: { categories: ['news'], topics: ['craft'] }
      } as EditOperation,
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_two',
        terms: { categories: ['events'], tags: ['reading'] }
      } as EditOperation
    );
    const renamed = run(exported(s), renameTerm('categories', 'news', 'Studio news'), renameTerm('topics', 'craft', 'Making'));
    // Only the renamed terms' addresses: Events, delivered beside News, keeps its archive.
    expect(sent(renamed)).toEqual({
      '/journal/category/news/': '/journal/category/studio-news/',
      '/journal/topics/craft/': '/journal/topics/making/'
    });
  });

  it('waits, every page, while only drafts are filed under it, and works again once they are published', () => {
    const draft = (entryId: string, d: boolean) => ({ type: 'entry.update', collectionId: 'posts', entryId, draft: d }) as EditOperation;
    const drafted = run(exported(journal()), draft('en_one', true), draft('en_two', true), renameTerm('tags', 'reading', 'Book reviews'));
    expect(drafted.site.redirects).toEqual([
      { from: '/journal/tag/reading/', to: '/journal/tag/book-reviews/', archiveOf: 'posts', grouping: 'tags' },
      { from: '/journal/tag/reading/page/2/', to: '/journal/tag/book-reviews/page/2/', archiveOf: 'posts', grouping: 'tags' }
    ]);
    // Left out of the website meanwhile, with no warning.
    expect(sent(drafted)).toEqual({});
    expect(resolveRedirects(drafted, 'website').problems.map((p) => p.kind)).toEqual(['pending', 'pending']);
    expect(validateState(drafted).filter((d) => d.code.startsWith('REDIRECT'))).toEqual([]);
    const back = run(drafted, draft('en_one', false), draft('en_two', false));
    expect(sent(back)).toEqual({
      '/journal/tag/reading/': '/journal/tag/book-reviews/',
      '/journal/tag/reading/page/2/': '/journal/tag/book-reviews/page/2/'
    });
    // With one of them published, the archive has one page: its later page's old address is left.
    const one = run(exported(journal()), draft('en_two', true), renameTerm('tags', 'reading', 'Book reviews'));
    expect(one.site.redirects).toEqual([
      { from: '/journal/tag/reading/', to: '/journal/tag/book-reviews/', archiveOf: 'posts', grouping: 'tags' }
    ]);
  });

  it('stays with the term that had it when the old name is used again, and gives way to a live archive there', () => {
    const renamed = run(exported(journal()), renameTerm('tags', 'reading', 'Book reviews'));
    // A new Reading with no published post: the old address still leads to Book reviews.
    const reused = run(renamed, {
      type: 'collection.createTerm',
      collectionId: 'posts',
      taxonomyId: 'tags',
      label: 'Reading'
    } as EditOperation);
    expect(reused.collections.posts.settings.taxonomies!.tags.terms.reading).toEqual({ label: 'Reading' });
    expect(sent(reused)['/journal/tag/reading/']).toBe('/journal/tag/book-reviews/');
    // Once a post filed under it is published, its archive is what the website has there.
    const live = run(reused, post('en_three', 'Three', '2026-04-04', { tags: ['reading'] }));
    expect(sent(live)['/journal/tag/reading/']).toBeUndefined();
    expect(traceRedirect(live, '/journal/tag/reading/')?.end).toMatchObject({ kind: 'archive', to: '/journal/tag/reading/' });
    expect(generateProject(publishedState(live)).get(page('/journal/tag/reading/'))).toContain('Three');
    expect(validateState(live).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN')).toEqual([]);
    // Renaming the new Reading leaves the address with the term visitors were first given it for.
    const moved = run(live, renameTerm('tags', 'reading', 'Novels'));
    expect(sent(moved)['/journal/tag/reading/']).toBe('/journal/tag/book-reviews/');
    expect(moved.site.redirects!.filter((r) => r.from === '/journal/tag/reading/')).toEqual([
      { from: '/journal/tag/reading/', to: '/journal/tag/book-reviews/', archiveOf: 'posts', grouping: 'tags' }
    ]);
  });

  it('never leads two terms that swap IDs into each other', () => {
    const swapped = run(
      exported(journal()),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_plan', draft: false } as EditOperation,
      renameTerm('tags', 'reading', 'Spare')
    );
    const s = run(exported(swapped), renameTerm('tags', 'plans', 'Reading'), renameTerm('tags', 'spare', 'Plans'));
    // Each first page has a live archive again, so only what the archive there no longer has is sent on: the
    // original Reading's second page, and the address it had in between, lead to it as Plans.
    expect(sent(s)).toEqual({
      '/journal/tag/reading/page/2/': '/journal/tag/plans/page/2/',
      '/journal/tag/spare/': '/journal/tag/plans/',
      '/journal/tag/spare/page/2/': '/journal/tag/plans/page/2/'
    });
    expect(resolveRedirects(s, 'website').problems.filter((p) => p.kind === 'loop')).toEqual([]);
    // The first pages' old addresses all stay, each for the visitors it was kept for: Reading's leads to the original
    // Reading, now Plans, and Plans's to the original Plans, now Reading. Neither leads on through the other.
    expect(s.site.redirects!.filter((r) => !r.from.includes('/page/')).map((r) => [r.from, r.to])).toEqual([
      ['/journal/tag/reading/', '/journal/tag/plans/'],
      ['/journal/tag/plans/', '/journal/tag/reading/'],
      ['/journal/tag/spare/', '/journal/tag/plans/']
    ]);
    // Nor once every post is a draft and no archive is there to hide a loop.
    const drafted = run(
      s,
      ...['en_one', 'en_two', 'en_plan'].map(
        (id) => ({ type: 'entry.update', collectionId: 'posts', entryId: id, draft: true }) as EditOperation
      )
    );
    expect(resolveRedirects(drafted, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
  });

  it('follows the collection when it moves, and stays when it moves back', () => {
    const renamed = run(exported(journal()), renameTerm('tags', 'reading', 'Book reviews'));
    const moved = run(renamed, { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/journal/tag/reading/': '/notes/tag/book-reviews/' });
    const back = run(moved, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(back)).toMatchObject({ '/journal/tag/reading/': '/journal/tag/book-reviews/' });
    // Moved back with its archive off, an old address the move kept for the same page is taken back once the archive
    // is on again, never left leading to the address it had away; a renamed term's stays.
    const away = run(exported(journal()), { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    const home = run(
      run(away, renameTerm('tags', 'reading', 'Book reviews')),
      { type: 'collection.update', collectionId: 'posts', route: '/journal/', pages: { detail: true, archive: false } } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: true } } as EditOperation
    );
    expect(home.site.redirects!.filter((r) => r.to?.startsWith('/notes/'))).toEqual([]);
    // Turning its term archives off keeps it, leading nowhere meanwhile; on again, it works.
    const off = run(back, { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation);
    expect(off.site.redirects).toEqual(back.site.redirects);
    expect(sent(off)['/journal/tag/reading/']).toBeUndefined();
    const on = run(off, { type: 'collection.update', collectionId: 'posts', termArchives: true } as EditOperation);
    expect(sent(on)).toMatchObject({ '/journal/tag/reading/': '/journal/tag/book-reviews/' });
  });

  it('keeps the addresses of a term called Page', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Page', termId: 'page' } as EditOperation,
      ...['en_one', 'en_two'].map(
        (id) => ({ type: 'entry.update', collectionId: 'posts', entryId: id, terms: { tags: ['page'] } }) as EditOperation
      )
    );
    expect(sent(run(exported(s), renameTerm('tags', 'page', 'Pages')))).toEqual({
      '/journal/tag/page/': '/journal/tag/pages/',
      '/journal/tag/page/page/2/': '/journal/tag/pages/page/2/'
    });
  });

  it('waits for its own archive at the new address, never leading on through another term’s old address there', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['art'] } } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { tags: ['books'] } } as EditOperation
    );
    const painting = run(exported(s), renameTerm('tags', 'art', 'Painting'));
    // Books, its only post now a draft, takes the ID Art had: its old address waits for its archive at /tag/art/.
    const books = run(
      painting,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: true } as EditOperation,
      renameTerm('tags', 'books', 'Art')
    );
    // The old address kept at /tag/art/ for Art, now Painting, stays for its visitors; Books's never goes on through it.
    expect(sent(books)).toEqual({ '/journal/tag/art/': '/journal/tag/painting/' });
    expect(resolveRedirects(books, 'website').problems).toContainEqual({
      kind: 'pending',
      from: '/journal/tag/books/',
      to: '/journal/tag/art/'
    });
    expect(traceRedirect(books, '/journal/tag/books/')?.end.kind).toBe('pending');
    // Published, its archive is there.
    const live = run(books, { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: false } as EditOperation);
    expect(sent(live)).toEqual({ '/journal/tag/books/': '/journal/tag/art/' });
    // Removed, the new Art's old address leads nowhere, never on to Painting; the original Art's still leads there.
    const removed = run(
      live,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { categories: ['news'] } } as EditOperation,
      { type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'tags', termId: 'art' } as EditOperation
    );
    expect(sent(removed)).toEqual({ '/journal/tag/art/': '/journal/tag/painting/' });
    expect(traceRedirect(removed, '/journal/tag/books/')?.end.kind).toBe('missing');
  });

  it('never gives an address kept for one term to another that took its ID and moved on', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['art'] } } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { tags: ['books'] } } as EditOperation
    );
    const moved = run(
      exported(s),
      renameTerm('tags', 'books', 'Painting'),
      renameTerm('tags', 'art', 'Books'),
      renameTerm('tags', 'books', 'Drawing')
    );
    // Books's address leads to the original Books, now Painting; Art's to the original Art, now Drawing.
    expect(sent(moved)).toEqual({ '/journal/tag/books/': '/journal/tag/painting/', '/journal/tag/art/': '/journal/tag/drawing/' });
  });

  it('never gives a swapped term’s old address to the other when it is renamed again', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['art'] } } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { tags: ['books'] } } as EditOperation
    );
    const moved = run(
      exported(s),
      renameTerm('tags', 'art', 'Spare'),
      renameTerm('tags', 'books', 'Art'),
      renameTerm('tags', 'spare', 'Books'),
      renameTerm('tags', 'books', 'Drawing')
    );
    // The original Art is Drawing and the original Books is Art: each old address leads to its own term.
    expect(sent(moved)).toEqual({ '/journal/tag/books/': '/journal/tag/art/' });
    // Art's, behind the original Books's archive page now, waits there for the original Art, now Drawing.
    expect(moved.site.redirects).toEqual(
      expect.arrayContaining([{ from: '/journal/tag/art/', to: '/journal/tag/drawing/', archiveOf: 'posts', grouping: 'tags' }])
    );
  });

  it('sends an address the archive of a term reusing the name has at a move to that archive, as any archive page there', () => {
    const art = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['art'] } } as EditOperation
    );
    // Art renamed Drawing, then a new Art with the other post, exported there.
    const reused = run(
      exported(art),
      renameTerm('tags', 'art', 'Drawing'),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { tags: ['art'] } } as EditOperation
    );
    const moved = run(exported(reused), { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(sent(moved)['/journal/tag/art/']).toBe('/notes/tag/art/');
    expect(sent(moved)['/journal/tag/drawing/']).toBe('/notes/tag/drawing/');
  });

  it('never loops once the grouping of two swapped terms is removed', () => {
    const s = run(
      journal(),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } },
          topics: { label: 'Topics', terms: { craft: { label: 'Craft' }, tools: { label: 'Tools' } } }
        }
      } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { topics: ['craft'] } } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { topics: ['tools'] } } as EditOperation
    );
    const swapped = run(
      exported(s),
      renameTerm('topics', 'craft', 'Spare'),
      renameTerm('topics', 'tools', 'Craft'),
      renameTerm('topics', 'spare', 'Tools')
    );
    expect(swapped.site.redirects!.map((r) => [r.from, r.to])).toEqual(
      expect.arrayContaining([
        ['/journal/topics/craft/', '/journal/topics/tools/'],
        ['/journal/topics/tools/', '/journal/topics/craft/']
      ])
    );
    const removed = run(swapped, {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' } } },
        tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } }
      }
    } as EditOperation);
    // Their archives went with the grouping, and so did the old addresses kept from one to the other.
    expect((removed.site.redirects ?? []).filter((r) => r.from.startsWith('/journal/topics/'))).toEqual([]);
    expect(resolveRedirects(removed, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
    expect(validateState(removed).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
    // Nor once the collection moves after.
    const moved = run(removed, { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(validateState(moved).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
  });

  it('follows an old address kept in the folder of a grouping since removed on, as any other', () => {
    const s = run(
      journal(),
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } },
          topics: { label: 'Topics', terms: { craft: { label: 'Craft' } } }
        }
      } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { topics: ['craft'] } } as EditOperation
    );
    const moved = run(
      exported(s),
      { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation,
      {
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } }
        }
      } as EditOperation
    );
    expect(moved.site.redirects).toEqual(
      expect.arrayContaining([{ from: '/journal/topics/craft/', to: '/notes/topics/craft/', archiveOf: 'posts' }])
    );
    // One the collection keeps there now (as an import of old addresses adds) is followed on.
    const chained = structuredClone(moved);
    chained.site.redirects = [...chained.site.redirects!, { from: '/notes/topics/craft/', to: '/notes/', archiveOf: 'posts' }];
    expect(sent(chained)['/journal/topics/craft/']).toBe('/notes/');
  });

  it('keeps an old address kept by hand where a new term’s archive is when the collection moves, until an export delivers it', () => {
    const books = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['books'] } } as EditOperation
    );
    const repaired = run(exported(books), {
      type: 'redirect.add',
      from: '/journal/tag/retired/',
      to: '/journal/tag/books/'
    } as EditOperation);
    // Retired then made with a published post, and the collection moved before any export has its archive there.
    const moved = run(
      exported(repaired),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Retired' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { tags: ['retired'] } } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation
    );
    expect(sent(moved)['/journal/tag/retired/']).toBe('/notes/tag/books/');
  });

  it('keeps any other old address kept in a removed grouping’s folder, and breaks a loop across two as each goes', () => {
    const groupings = (more: Record<string, unknown>) =>
      ({
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } },
          ...more
        }
      }) as EditOperation;
    const topics = { topics: { label: 'Topics', terms: { craft: { label: 'Craft' } } } };
    const subjects = { subjects: { label: 'Subjects', terms: { making: { label: 'Making' } } } };
    const s = run(journal(), groupings({ ...topics, ...subjects }), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_one',
      terms: { topics: ['craft'], subjects: ['making'] }
    } as EditOperation);
    // One leading from a parent folder there to Craft's archive, as an import of old addresses adds: no loop, so it stays.
    const imported = structuredClone(s);
    imported.site.redirects = [{ from: '/journal/topics/parent/craft/', to: '/journal/topics/craft/', archiveOf: 'posts' }];
    expect(run(imported, groupings(subjects)).site.redirects).toEqual(imported.site.redirects);
    // Two kept by hand across the groupings, leading round into each other once each term is called Old.
    const crossed = run(
      s,
      { type: 'redirect.add', from: '/journal/topics/old/', to: '/journal/subjects/making/' } as EditOperation,
      { type: 'redirect.add', from: '/journal/subjects/old/', to: '/journal/topics/craft/' } as EditOperation,
      renameTerm('topics', 'craft', 'Old'),
      renameTerm('subjects', 'making', 'Old')
    );
    const gone = run(crossed, groupings(subjects), groupings({}));
    expect(validateState(gone).filter((d) => d.code === 'REDIRECT_LOOP')).toEqual([]);
    expect(resolveRedirects(gone, 'website').problems.filter((p) => p.kind === 'loop')).toEqual([]);
  });

  it('lets a removed grouping take its renamed terms’ old addresses with it, so the folder is free again', () => {
    const topics = (terms: Record<string, { label: string }>) =>
      ({
        type: 'collection.update',
        collectionId: 'posts',
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' } } },
          tags: { label: 'Tags', terms: { reading: { label: 'Reading' }, plans: { label: 'Plans' } } },
          ...(Object.keys(terms).length ? { topics: { label: 'Topics', terms } } : {})
        }
      }) as EditOperation;
    const s = run(journal(), topics({ art: { label: 'Art' } }), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_one',
      terms: { topics: ['art'] }
    } as EditOperation);
    const renamed = run(exported(s), renameTerm('topics', 'art', 'Books'));
    expect(sent(renamed)['/journal/topics/art/']).toBe('/journal/topics/books/');
    const removed = run(renamed, topics({}));
    expect(removed.site.redirects ?? []).toEqual([]);
    // Something else made at Books's old address later is never where Art's sends visitors.
    const elsewhere = run(removed, {
      type: 'redirect.add',
      from: '/journal/topics/books/',
      to: 'https://unrelated.example/'
    } as EditOperation);
    expect(sent(elsewhere)).toEqual({ '/journal/topics/books/': 'https://unrelated.example/' });
    // And the grouping can come back.
    expect(run(removed, topics({ books: { label: 'Books' } })).collections.posts.settings.taxonomies!.topics).toBeDefined();
    // The same with the collection moved in between: the old address it kept, at the address it had, goes too.
    const moved = run(renamed, { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(sent(moved)['/journal/topics/art/']).toBe('/notes/topics/books/');
    const away = run(moved, topics({}), {
      type: 'redirect.add',
      from: '/notes/topics/books/',
      to: 'https://unrelated.example/'
    } as EditOperation);
    expect(sent(away)['/journal/topics/art/']).toBeUndefined();
    // Or moved before the rename: the old address the move kept goes with the grouping once the rename leads it there.
    const first = run(exported(s), { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    const later = run(first, renameTerm('topics', 'art', 'Books'), topics({}), {
      type: 'redirect.add',
      from: '/notes/topics/books/',
      to: 'https://unrelated.example/'
    } as EditOperation);
    expect(sent(later)['/journal/topics/art/']).toBeUndefined();
    // Made temporary and permanent again, it is still the grouping's.
    const toggled = run(
      renamed,
      { type: 'redirect.update', from: '/journal/topics/art/', to: '/journal/topics/books/', temporary: true } as EditOperation,
      { type: 'redirect.update', from: '/journal/topics/art/', to: '/journal/topics/books/', temporary: false } as EditOperation
    );
    expect(toggled.site.redirects).toEqual([
      { from: '/journal/topics/art/', to: '/journal/topics/books/', archiveOf: 'posts', grouping: 'topics' }
    ]);
    expect(run(toggled, topics({})).site.redirects ?? []).toEqual([]);
    // And in the published project an editable copy is made from, drafts left out.
    expect(publishedState(renamed).site.redirects).toEqual([
      { from: '/journal/topics/art/', to: '/journal/topics/books/', archiveOf: 'posts', grouping: 'topics' }
    ]);
  });

  it('never sends an old address kept for a renamed term on to anything else at its new address', () => {
    const art = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { tags: ['art'] } } as EditOperation
    );
    const imported = structuredClone(art);
    imported.site.redirects = [{ from: '/legacy-tags/art/', to: '/journal/tag/art/', archiveOf: 'posts' }];
    const s = run(
      exported(imported),
      { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } } as EditOperation,
      { type: 'page.create', pageId: 'pg_art', title: 'Art', route: '/journal/tag/art/' } as EditOperation,
      { type: 'redirect.add', from: '/journal/tag/sketch/', to: 'https://unrelated.example/' } as EditOperation
    );
    const renamed = run(exported(s), renameTerm('tags', 'art', 'Sketch'));
    expect(renamed.site.redirects!.find((r) => r.from === '/legacy-tags/art/')?.to).toBe('/journal/tag/art/');
    expect(sent(renamed)['/legacy-tags/art/']).toBe('/journal/tag/art/');
  });

  it('keeps the addresses when renamed while the term archives are off, working once they are on', () => {
    const off = run(exported(journal()), { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation);
    const renamed = run(off, renameTerm('tags', 'reading', 'Book reviews'));
    const on = run(renamed, { type: 'collection.update', collectionId: 'posts', termArchives: true } as EditOperation);
    expect(sent(on)).toEqual({
      '/journal/tag/reading/': '/journal/tag/book-reviews/',
      '/journal/tag/reading/page/2/': '/journal/tag/book-reviews/page/2/'
    });
    // With the archive pages off and a page made at the new address meanwhile, nothing is sent there.
    const pagesOff = run(exported(journal()), {
      type: 'collection.update',
      collectionId: 'posts',
      pages: { detail: true, archive: false }
    } as EditOperation);
    const held = run(
      pagesOff,
      { type: 'page.create', pageId: 'pg_drawing', title: 'Drawing', route: '/journal/tag/book-reviews/' } as EditOperation,
      renameTerm('tags', 'reading', 'Book reviews')
    );
    expect((held.site.redirects ?? []).filter((r) => r.from === '/journal/tag/reading/')).toEqual([]);
    expect(sent(held)).toEqual({});
  });

  it('never leads a later page on through another term’s old address at the page the archive no longer has', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Art' } as EditOperation,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      post('en_a1', 'A1', '2026-05-01', { tags: ['art'] }),
      post('en_a2', 'A2', '2026-05-02', { tags: ['art'] }),
      post('en_b1', 'B1', '2026-05-03', { tags: ['books'] }),
      post('en_b2', 'B2', '2026-05-04', { tags: ['books'] })
    );
    const renamed = run(exported(s), renameTerm('tags', 'books', 'Painting'), renameTerm('tags', 'art', 'Drawing'));
    // Drawing, with one page left, takes Books's old ID: its second page's old address leads nowhere for now, never
    // on to Painting's second page through the old address Books left there.
    const back = run(
      renamed,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_a2', draft: true } as EditOperation,
      renameTerm('tags', 'drawing', 'Books')
    );
    expect(sent(back)['/journal/tag/art/page/2/']).toBeUndefined();
    expect(sent(back)['/journal/tag/art/']).toBe('/journal/tag/books/');
    expect(traceRedirect(back, '/journal/tag/art/page/2/')?.end.kind).toBe('missing');
    // With its post published again, the page is there.
    const again = run(back, { type: 'entry.update', collectionId: 'posts', entryId: 'en_a2', draft: false } as EditOperation);
    expect(sent(again)['/journal/tag/art/page/2/']).toBe('/journal/tag/books/page/2/');
  });

  it('never leaves two groupings’ old addresses leading round into each other', () => {
    const s = run(
      journal(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Books' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { categories: ['news'], tags: ['books'] } } as EditOperation,
      // Kept by hand: one in each grouping's folder, leading to the other grouping's archive.
      { type: 'redirect.add', from: '/journal/tag/old/', to: '/journal/category/news/' } as EditOperation,
      { type: 'redirect.add', from: '/journal/category/old/', to: '/journal/tag/books/' } as EditOperation
    );
    const renamed = run(s, renameTerm('categories', 'news', 'Old'), renameTerm('tags', 'books', 'Old'));
    const off = run(renamed, { type: 'collection.update', collectionId: 'posts', termArchives: false } as EditOperation);
    expect(resolveRedirects(off, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
  });

  it('leads to the new archive under a base path in Test an address', () => {
    const s = run(exported(journal()), { type: 'site.update', baseUrl: 'https://example.com/studio' } as EditOperation);
    const renamed = run(exported(s), renameTerm('tags', 'reading', 'Book reviews'));
    const trace = traceRedirect(renamed, 'https://example.com/studio/journal/tag/reading/');
    expect(trace?.end).toMatchObject({ kind: 'archive', to: '/journal/tag/book-reviews/' });
  });
});

describe("an old address in a collection's archive folders, kept by hand", () => {
  const add = (from: string, to: string, extra: Record<string, unknown> = {}) =>
    ({ type: 'redirect.add', from, to, ...extra }) as EditOperation;
  // Renamed before the first export: nothing kept it, so the author does.
  const renamed = () => run(journal(), renameTerm('tags', 'reading', 'Book reviews'));

  it('can lead from where no archive page is to one of the collection’s archive pages, which it then keeps', () => {
    const s = run(renamed(), add('/journal/tag/reading/', '/journal/tag/book-reviews/'));
    expect(s.site.redirects).toEqual([
      { from: '/journal/tag/reading/', custom: true, to: '/journal/tag/book-reviews/', archiveOf: 'posts' }
    ]);
    expect(sent(s)).toEqual({ '/journal/tag/reading/': '/journal/tag/book-reviews/' });
    expect(traceRedirect(s, '/journal/tag/reading/')?.end).toMatchObject({ kind: 'archive', to: '/journal/tag/book-reviews/' });
    expect(validateState(s).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN' || d.code.startsWith('REDIRECT'))).toEqual([]);
    // A later page, and the collection's index.
    const more = run(s, add('/journal/tag/reading/page/2/', '/journal/tag/book-reviews/page/2/'), add('/journal/tag/gone/', '/journal/'));
    expect(sent(more)).toMatchObject({
      '/journal/tag/reading/page/2/': '/journal/tag/book-reviews/page/2/',
      '/journal/tag/gone/': '/journal/'
    });
    // It follows the collection when it moves.
    const moved = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/journal/tag/reading/': '/notes/tag/book-reviews/' });
  });

  it('is refused where an archive page is, or will be, and anywhere but the collection’s archive', () => {
    const s = renamed();
    expect(() => run(s, add('/journal/tag/book-reviews/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(() => run(s, add('/journal/tag/book-reviews/page/2/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    // A term only drafts are filed under will have its archive there.
    expect(() => run(s, add('/journal/tag/plans/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(() => run(s, add('/journal/tag/reading/', '/about/'))).toThrow(/can only lead to one of them, such as \/journal\//);
    expect(() => run(s, add('/journal/tag/reading/', '/journal/tag/nothing/'))).toThrow(/can only lead to one of them/);
    expect(() => run(s, add('/journal/tag/reading/', 'https://elsewhere.example/'))).toThrow(/can only lead to one of them/);
    // An author's first page is the archive's alone; a later page of the index it has not is not (#6384).
    expect(() => run(s, add('/journal/author/nobody/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(sent(run(s, add('/journal/page/9/', '/journal/')))).toMatchObject({ '/journal/page/9/': '/journal/' });
    // Sent somewhere new, it still leads to an archive page.
    const kept = run(s, add('/journal/tag/reading/', '/journal/tag/book-reviews/'));
    const update = (to: string) => ({ type: 'redirect.update', from: '/journal/tag/reading/', to }) as EditOperation;
    expect(() => run(kept, update('/journal/tag/nothing/'))).toThrow(/Choose one of its archive pages/);
    expect(run(kept, update('/journal/')).site.redirects).toEqual([
      { from: '/journal/tag/reading/', custom: true, to: '/journal/', archiveOf: 'posts' }
    ]);
  });

  it('never loops, added or sent somewhere new, once an archive page on the way is gone', () => {
    const two = run(
      renamed(),
      add('/journal/tag/old/', '/journal/'),
      add('/journal/tag/older/', '/journal/'),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Old' } as EditOperation,
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Older' } as EditOperation,
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_one',
        terms: { categories: ['news'], tags: ['old', 'older'] }
      } as EditOperation
    );
    const once = run(two, { type: 'redirect.update', from: '/journal/tag/old/', to: '/journal/tag/older/' } as EditOperation);
    const both = run(once, { type: 'redirect.update', from: '/journal/tag/older/', to: '/journal/tag/old/' } as EditOperation);
    // Each ends at the other's archive page while it is there, and waits for it once it has no post, never round a loop.
    const gone = run(both, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_one',
      terms: { categories: ['news'], tags: [] }
    } as EditOperation);
    expect(resolveRedirects(gone, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
    expect(traceRedirect(gone, '/journal/tag/old/')?.end.kind).toBe('pending');
    expect(traceRedirect(gone, '/journal/tag/older/')?.end.kind).toBe('pending');
  });

  it('never loops back round through an old address kept at its destination', () => {
    // Old kept by hand leading to Book reviews; then a new Old with a published post, and Book reviews gone.
    const s = run(
      renamed(),
      add('/journal/tag/old/', '/journal/tag/book-reviews/'),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Old' } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', terms: { categories: ['news'], tags: ['old'] } } as EditOperation,
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { categories: ['news'] } } as EditOperation,
      { type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'tags', termId: 'book-reviews' } as EditOperation
    );
    const back = run(s, add('/journal/tag/book-reviews/', '/journal/tag/old/'));
    expect(sent(back)).toMatchObject({ '/journal/tag/book-reviews/': '/journal/tag/old/' });
    // With Old's post moved away too, each waits for the archive it leads to, never round a loop.
    const gone = run(back, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_one',
      terms: { categories: ['news'], tags: [] }
    } as EditOperation);
    expect(resolveRedirects(gone, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
    expect(traceRedirect(gone, '/journal/tag/book-reviews/')?.end.kind).toBe('pending');
  });

  it('can be pasted into Import redirects, and is added as the preview says', () => {
    const s = renamed();
    const plan = planRedirectImport(
      s,
      parseRedirectImport('/journal/tag/reading/ /journal/tag/book-reviews/\n/journal/tag/book-reviews/ /journal/')
    );
    expect(plan.rows.map((r) => ('problem' in r ? r.problem : undefined))).toEqual([
      undefined,
      expect.stringMatching(/archive pages\. Choose another address/)
    ]);
    expect(plan.rows[0]).toMatchObject({ from: '/journal/tag/reading/' });
    const added = run(s, ...(plan.ops as EditOperation[]));
    expect(added.site.redirects).toEqual([
      { from: '/journal/tag/reading/', custom: true, to: '/journal/tag/book-reviews/', archiveOf: 'posts' }
    ]);
    expect(sent(added)).toEqual({ '/journal/tag/reading/': '/journal/tag/book-reviews/' });
  });
});
