/**
 * Retired pagination (#6384): once a collection lists more entries a page, the later pages of its index and of an
 * author's archive an export delivered are gone. The owner can keep such an address working by hand, leading to the
 * collection's own live archive, and a real archive page takes the address back whenever the series reaches it again.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { liveRedirects, resolveRedirects, traceRedirect } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { withPublished } from '@shared/published';
import { deliveredEntries } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** The project once the website has been exported as it is now. */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
const move = (route: string) => ({ type: 'collection.update', collectionId: 'posts', route }) as EditOperation;
const sent = (s: ProjectState) => Object.fromEntries(liveRedirects(publishedState(s)).map((r) => [r.from, r.to]));
const add = (from: string, to: string, extra: Record<string, unknown> = {}) =>
  ({ type: 'redirect.add', from, to, ...extra }) as EditOperation;
const perPage = (pageSize: number) => ({ type: 'collection.update', collectionId: 'posts', pageSize }) as EditOperation;
const post = (entryId: string, publishedAt: string, authorId: string) =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title: `Post ${entryId}`,
    slug: entryId.slice(3),
    publishedAt,
    draft: false,
    authors: [{ authorId }]
  }) as EditOperation;

/** A journal of one entry a page: Ana writes two posts and Sam one, so the index has three pages and Ana's archive two. */
function journal(): ProjectState {
  return run(
    createStarterState('business', 'Fold & Field', false),
    { type: 'site.update', baseUrl: 'https://example.com' } as EditOperation,
    { type: 'author.create', authorId: 'au_ana1', name: 'Ana Ruiz', slug: 'ana' } as EditOperation,
    { type: 'author.create', authorId: 'au_sam1', name: 'Sam Lee', slug: 'sam' } as EditOperation,
    { type: 'collection.create', collectionId: 'posts', route: '/journal/', pageSize: 1 } as EditOperation,
    post('en_one', '2026-11-01', 'au_ana1'),
    post('en_two', '2026-11-02', 'au_ana1'),
    post('en_three', '2026-11-03', 'au_sam1')
  );
}

describe('a later page the archive no longer has', () => {
  it('can lead to the collection’s live archive, for the index and an author’s archive alike', () => {
    const s = run(
      journal(),
      perPage(12),
      add('/journal/page/2/', '/journal/'),
      add('/journal/page/3/', '/journal/'),
      add('/journal/author/ana/page/2/', '/journal/author/ana/')
    );
    expect(s.site.redirects).toEqual([
      { from: '/journal/page/2/', custom: true, to: '/journal/', archiveOf: 'posts' },
      { from: '/journal/page/3/', custom: true, to: '/journal/', archiveOf: 'posts' },
      { from: '/journal/author/ana/page/2/', custom: true, to: '/journal/author/ana/', archiveOf: 'posts' }
    ]);
    expect(sent(s)).toEqual({
      '/journal/page/2/': '/journal/',
      '/journal/page/3/': '/journal/',
      '/journal/author/ana/page/2/': '/journal/author/ana/'
    });
    expect(traceRedirect(s, '/journal/page/2/')?.end).toMatchObject({ kind: 'archive', to: '/journal/' });
    expect(traceRedirect(s, '/journal/author/ana/page/2/')?.end).toMatchObject({ kind: 'archive', to: '/journal/author/ana/' });
    expect(validateState(s).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN' || d.code.startsWith('REDIRECT'))).toEqual([]);
    expect(resolveRedirects(s, 'website').problems).toEqual([]);
  });

  it('gives way to the real page when the series reaches it again, and works again once it does not', () => {
    const kept = run(
      journal(),
      perPage(12),
      add('/journal/page/2/', '/journal/'),
      add('/journal/author/ana/page/2/', '/journal/author/ana/')
    );
    const back = run(kept, perPage(1));
    expect(sent(back)).toEqual({});
    expect(traceRedirect(back, '/journal/page/2/')?.end).toMatchObject({ kind: 'archive', to: '/journal/page/2/' });
    expect(back.site.redirects).toHaveLength(2);
    const again = run(back, perPage(12));
    expect(sent(again)).toEqual({ '/journal/page/2/': '/journal/', '/journal/author/ana/page/2/': '/journal/author/ana/' });
  });

  it('follows the collection when it moves, and stays the collection’s when it moves back', () => {
    const s = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'));
    const moved = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/journal/page/2/': '/notes/' });
    const back = run(moved, { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as EditOperation);
    expect(sent(back)).toMatchObject({ '/journal/page/2/': '/journal/' });
    expect(validateState(back).filter((d) => d.code === 'ARCHIVE_ADDRESS_TAKEN')).toEqual([]);
  });

  it('is refused where the archive still has the page, at the index and an author’s first page, and anywhere but the collection’s archive', () => {
    const s = run(journal(), perPage(2));
    // The index has two pages at two a page, and Ana's archive one.
    expect(() => run(s, add('/journal/page/2/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(() => run(s, add('/journal/page/1/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(() => run(s, add('/journal/author/nobody/', '/journal/'))).toThrow(/archive pages\. Choose another address/);
    expect(() => run(s, add('/journal/page/3/', '/about/'))).toThrow(/can only lead to one of them, such as \/journal\//);
    expect(() => run(s, add('/journal/page/3/', 'https://elsewhere.example/'))).toThrow(/can only lead to one of them/);
    expect(() => run(s, add('/journal/page/3/', '/journal/page/4/'))).toThrow(/can only lead to one of them/);
    expect(() => run(s, add('/journal/author/ana/page/2/', '/about/'))).toThrow(/can only lead to one of them/);
    // Sent somewhere new, it still leads to one of the archive's pages.
    const kept = run(s, add('/journal/page/3/', '/journal/page/2/'));
    const update = (to: string) => ({ type: 'redirect.update', from: '/journal/page/3/', to }) as EditOperation;
    expect(() => run(kept, update('/about/'))).toThrow(/inside the collection's archive folders/);
    expect(() => run(kept, update('/journal/page/5/'))).toThrow(/Choose one of its archive pages/);
    expect(sent(run(kept, update('/journal/')))).toEqual({ '/journal/page/3/': '/journal/' });
  });

  it('ends at the page it leads to while that page is gone, never on through another kept there', () => {
    const s = run(journal(), perPage(1), { type: 'entry.remove', collectionId: 'posts', entryId: 'en_three' } as EditOperation);
    // Page 3 leads to page 2 while only two pages are left; then both go.
    const kept = run(s, add('/journal/page/3/', '/journal/page/2/'));
    expect(sent(kept)).toEqual({ '/journal/page/3/': '/journal/page/2/' });
    const fewer = run(kept, perPage(12), add('/journal/page/2/', '/journal/'));
    expect(resolveRedirects(fewer, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
    expect(traceRedirect(fewer, '/journal/page/3/')?.end.kind).toBe('missing');
    expect(sent(fewer)).toEqual({ '/journal/page/2/': '/journal/' });
  });

  it('never loops when two lead to each other and both pages go', () => {
    // Kept at two pages the index gave up, then each sent to the other while both are back.
    const s = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'), add('/journal/page/3/', '/journal/'), perPage(1));
    const crossed = run(
      s,
      { type: 'redirect.update', from: '/journal/page/2/', to: '/journal/page/3/' } as EditOperation,
      { type: 'redirect.update', from: '/journal/page/3/', to: '/journal/page/2/' } as EditOperation
    );
    expect(sent(crossed)).toEqual({});
    const gone = run(crossed, perPage(12));
    expect(resolveRedirects(gone, 'website').problems.filter((p) => p.kind === 'loop' || p.kind === 'self')).toEqual([]);
    expect(sent(gone)).toEqual({});
  });

  it('keeps an author’s later page leading where it was sent when the collection moves with author pages off', () => {
    const kept = run(exported(journal()), perPage(12), add('/journal/author/ana/page/2/', '/journal/author/ana/'));
    const moved = run(kept, { type: 'collection.update', collectionId: 'posts', authorArchives: false } as EditOperation, move('/notes/'));
    const on = run(moved, { type: 'collection.update', collectionId: 'posts', authorArchives: true } as EditOperation);
    expect(sent(on)).toMatchObject({ '/journal/author/ana/page/2/': '/notes/author/ana/' });
    expect(traceRedirect(on, '/journal/author/ana/page/2/')?.end).toMatchObject({ kind: 'archive', to: '/notes/author/ana/' });
  });

  it('gives way to the page itself when an export delivered it again before the collection moves', () => {
    const kept = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'));
    const moved = run(exported(run(kept, perPage(1))), move('/notes/'));
    expect(sent(moved)).toMatchObject({ '/journal/page/2/': '/notes/page/2/' });
  });

  it('leaves an author’s old addresses leading on through each other, as before', () => {
    // An old address elsewhere leading to Ana's page 2, where one the collection keeps leads to her first page.
    const s = run(
      journal(),
      perPage(12),
      add('/journal/author/ana/page/2/', '/journal/author/ana/'),
      add('/old/ana/', '/journal/author/ana/page/2/', { archiveOf: 'posts' })
    );
    expect(traceRedirect(s, '/old/ana/')?.end).toMatchObject({ kind: 'archive', to: '/journal/author/ana/' });
  });

  it('gives way to an author’s page delivered again when the collection moves with author pages on', () => {
    const kept = run(journal(), perPage(12), add('/journal/author/ana/page/2/', '/journal/author/ana/'));
    const moved = run(exported(run(kept, perPage(1))), move('/notes/'));
    expect(sent(moved)).toMatchObject({ '/journal/author/ana/page/2/': '/notes/author/ana/page/2/' });
  });

  it('keeps leading to the index when the same change moves the collection and gives the page up again', () => {
    const kept = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'));
    const restored = exported(run(kept, perPage(1)));
    const both = run(restored, { type: 'collection.update', collectionId: 'posts', route: '/notes/', pageSize: 12 } as EditOperation);
    expect(sent(both)).toMatchObject({ '/journal/page/2/': '/notes/' });
  });

  it('ends at an author’s later page it was sent to once that page is gone, never on to another author', () => {
    const s = run(journal(), perPage(1), add('/journal/page/9/', '/journal/author/ana/page/2/'));
    const gone = run(s, perPage(12), add('/journal/author/ana/page/2/', '/journal/author/sam/'));
    expect(traceRedirect(gone, '/journal/page/9/')?.end.kind).toBe('missing');
  });

  it('stays the collection’s when sent elsewhere in its archive after a move, so the collection can move back', () => {
    const moved = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'), move('/notes/'));
    const retargeted = run(moved, { type: 'redirect.update', from: '/journal/page/2/', to: '/notes/author/ana/' } as EditOperation);
    expect(retargeted.site.redirects).toEqual([{ from: '/journal/page/2/', custom: true, to: '/notes/author/ana/', archiveOf: 'posts' }]);
    const back = run(retargeted, move('/journal/'));
    expect(sent(back)).toMatchObject({ '/journal/page/2/': '/journal/author/ana/' });
  });

  it('stays the collection’s through a move to an address ending in the same page and back', () => {
    const moved = run(journal(), perPage(12), add('/journal/page/2/', '/journal/'), move('/notes/page/2/'));
    expect(sent(moved)).toMatchObject({ '/journal/page/2/': '/notes/page/2/' });
    const back = run(moved, move('/journal/'));
    expect(sent(back)).toMatchObject({ '/journal/page/2/': '/journal/' });
  });
});
