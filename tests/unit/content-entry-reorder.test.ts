/**
 * Reordering a collection's entries in Content (#6718): Move to first, up and down plan the collection's whole order
 * for `entry.reorder`, whatever the list shows, and the site's feeds follow it.
 */
import { describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { orderedEntries } from '@shared/collections';
import { publishedEntries } from '@shared/entry-feed';
import { movedEntryOrder, postRows } from '../../src/renderer/src/lib/posts';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Four ready articles, newest first: Delta, Gamma, Beta, Alpha. */
function articles(): ProjectState {
  const s = createStarterState('business', 'Riverside Studio', false);
  return run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    ...[
      ['en_alpha', 'Alpha', '2026-01-01'],
      ['en_beta', 'Beta', '2026-02-01'],
      ['en_gamma', 'Gamma', '2026-03-01'],
      ['en_delta', 'Delta', '2026-04-01']
    ].map(([entryId, title, publishedAt]): EditOperation => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId,
      title,
      publishedAt,
      draft: false
    }))
  );
}

const reorder = (s: ProjectState, entryIds: string[] | null) => run(s, { type: 'entry.reorder', collectionId: 'posts', entryIds });

describe('moving an entry in its collection order (#6718)', () => {
  it('moves an older entry to first from date order, every other entry keeping its place', () => {
    const s = articles();
    const ids = movedEntryOrder(s.collections.posts, 'en_beta', 'first');
    expect(ids).toEqual(['en_beta', 'en_delta', 'en_gamma', 'en_alpha']);
    const moved = reorder(s, ids!);
    expect(moved.collections.posts.settings.entryOrder).toEqual(ids);
    expect(postRows(moved.collections.posts, '', 'order').map((r) => r.id)).toEqual(ids);
    // The site's feeds lead with it too.
    expect(publishedEntries(moved, moved.collections.posts).map((e) => e.id)).toEqual(ids);
  });

  it('moves one place up or down in a chosen order', () => {
    const s = reorder(articles(), ['en_alpha', 'en_beta', 'en_gamma', 'en_delta']);
    const c = s.collections.posts;
    expect(movedEntryOrder(c, 'en_gamma', 'up')).toEqual(['en_alpha', 'en_gamma', 'en_beta', 'en_delta']);
    expect(movedEntryOrder(c, 'en_gamma', 'down')).toEqual(['en_alpha', 'en_beta', 'en_delta', 'en_gamma']);
    expect(movedEntryOrder(c, 'en_beta', 'down')).toEqual(['en_alpha', 'en_gamma', 'en_beta', 'en_delta']);
    expect(movedEntryOrder(c, 'en_delta', 'first')).toEqual(['en_delta', 'en_alpha', 'en_beta', 'en_gamma']);
  });

  it('offers no move that changes nothing, nor one of an entry the collection lacks', () => {
    const c = reorder(articles(), ['en_alpha', 'en_beta', 'en_gamma', 'en_delta']).collections.posts;
    expect(movedEntryOrder(c, 'en_alpha', 'first')).toBeUndefined();
    expect(movedEntryOrder(c, 'en_alpha', 'up')).toBeUndefined();
    expect(movedEntryOrder(c, 'en_delta', 'down')).toBeUndefined();
    expect(movedEntryOrder(c, 'en_missing', 'first')).toBeUndefined();
    // An inherited name is no entry either.
    expect(movedEntryOrder(c, 'toString', 'first')).toBeUndefined();
  });

  it('plans over the whole collection, never only the entries a find shows', () => {
    const c = articles().collections.posts;
    // A find shows Alpha alone; the move still lists every entry, the hidden ones where they were.
    expect(postRows(c, 'alpha', 'newest').map((r) => r.id)).toEqual(['en_alpha']);
    expect(movedEntryOrder(c, 'en_alpha', 'first')).toEqual(['en_alpha', 'en_delta', 'en_gamma', 'en_beta']);
  });

  it('lists every entry once from a hand-edited order that repeats, misses or names gone entries', () => {
    const s = articles();
    const c = structuredClone(s.collections.posts);
    c.settings.entryOrder = ['en_gamma', 'en_gone', 'en_gamma', 'en_alpha'];
    // The order as shown: Gamma, Alpha, then the rest newest first.
    expect(orderedEntries(c).map((e) => e.id)).toEqual(['en_gamma', 'en_alpha', 'en_delta', 'en_beta']);
    const ids = movedEntryOrder(c, 'en_beta', 'first')!;
    expect(ids).toEqual(['en_beta', 'en_gamma', 'en_alpha', 'en_delta']);
    // A valid order for the operation, which refuses any that misses or repeats an entry.
    expect(reorder(s, ids).collections.posts.settings.entryOrder).toEqual(ids);
  });

  it('moves nothing in a collection with a damaged entry, which no order can list', () => {
    const c = structuredClone(articles().collections.posts);
    (c.entries as Record<string, unknown>).en_broken = null;
    expect(movedEntryOrder(c, 'en_beta', 'first')).toBeUndefined();
    const renamed = structuredClone(articles().collections.posts);
    (renamed.entries.en_alpha as EntryDoc).id = 'en_other';
    expect(movedEntryOrder(renamed, 'en_beta', 'first')).toBeUndefined();
  });

  it('goes back to date order when the order is reset', () => {
    const moved = reorder(articles(), ['en_alpha', 'en_beta', 'en_gamma', 'en_delta']);
    const reset = reorder(moved, null);
    expect(reset.collections.posts.settings.entryOrder).toBeUndefined();
    expect(postRows(reset.collections.posts, '', 'order').map((r) => r.id)).toEqual(['en_delta', 'en_gamma', 'en_beta', 'en_alpha']);
  });
});
