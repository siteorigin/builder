/**
 * A feed's entry addresses (#4557): a record's slug is only the stem of a new entry's address, numbered past every
 * address held when the entry is made, and never changed after, so a feed's window moving on never hands one entry's
 * address to another or stops a sync on one that is taken.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, SourceDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { planSourceSync, syncedEntryId, syncOperations } from '../../src/main/sources/reconcile';
import type { NormalizedRecord } from '../../src/main/sources/protocol';

const AT = '2026-11-20T10:00:00.000Z';

function project(mapping?: SourceDoc['mapping']): ProjectState {
  const s = createStarterState('business', 'Feeds', false);
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', route: '/posts/' },
    {
      type: 'source.upsert',
      sourceId: 'blog',
      name: 'Blog feed',
      adapter: 'feed',
      collectionId: 'posts',
      config: { url: 'https://blog.example.com/feed/' },
      ...(mapping ? { mapping } : {})
    }
  ] as EditOperation[]).state;
}

const rec = (id: string, slug: string, title = `Post ${id}`): NormalizedRecord => ({
  externalId: id,
  title,
  slug,
  publishedAt: '2026-01-01'
});

function sync(s: ProjectState, records: NormalizedRecord[]) {
  const source = s.sources!.blog;
  const plan = planSourceSync(s, source, records, AT);
  const ops = syncOperations(plan, s, new Map());
  return {
    plan,
    ops,
    next: applyOperations(s, ops, { sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance } })
      .state
  };
}

const slugOf = (s: ProjectState, id: string) => s.collections.posts.entries[syncedEntryId('blog', id, () => false)]?.slug;

describe('a feed’s entry addresses (#4557)', () => {
  it('numbers alike stems when entries are made, and keeps each address as the window moves on', () => {
    let s = project();
    s = sync(s, [rec('b', 'weekly', 'Weekly 2'), rec('a', 'weekly', 'Weekly 1')]).next;
    expect([slugOf(s, 'a'), slugOf(s, 'b')]).toEqual(['weekly', 'weekly-2']);
    // The older post leaves the window: the newer keeps its address, and the sync goes through.
    const rolled = sync(s, [rec('b', 'weekly', 'Weekly 2, edited')]);
    expect(rolled.ops.find((o) => o.type === 'entry.update' && 'slug' in o)).toBeUndefined();
    s = rolled.next;
    expect(slugOf(s, 'b')).toBe('weekly-2');
    // It comes back, and a third post alike is numbered past both.
    s = sync(s, [rec('c', 'weekly'), rec('b', 'weekly', 'Weekly 2, edited'), rec('a', 'weekly', 'Weekly 1, edited')]).next;
    expect([slugOf(s, 'a'), slugOf(s, 'b'), slugOf(s, 'c')]).toEqual(['weekly', 'weekly-2', 'weekly-3']);
  });

  it('leaves an entry unchanged when only its stem changes', () => {
    let s = project();
    s = sync(s, [rec('a', 'from-link', 'Same')]).next;
    const again = sync(s, [rec('a', 'same', 'Same')]);
    expect(again.plan.updates).toEqual([]);
    expect(slugOf(again.next, 'a')).toBe('from-link');
  });

  it('numbers a stem past an address something else holds', () => {
    let s = project();
    s = applyOperations(s, [{ type: 'page.create', title: 'Hello', route: '/posts/hello/' }] as EditOperation[]).state;
    s = sync(s, [rec('a', 'hello')]).next;
    expect(slugOf(s, 'a')).toBe('hello-2');
  });

  it('leaves a slug the author maps themselves as any source’s', () => {
    let s = project({ slug: 'guid' });
    const { plan, ops } = sync(s, [rec('a', 'first')]);
    expect(plan.slugStems).toBeUndefined();
    expect(ops.find((o) => o.type === 'entry.create')).toMatchObject({ slug: 'first' });
    s = sync(s, [rec('a', 'first')]).next;
    expect(sync(s, [rec('a', 'renamed', 'Post a, renamed')]).ops.find((o) => o.type === 'entry.update')).toMatchObject({ slug: 'renamed' });
  });
});
