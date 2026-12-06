/**
 * Changing one entry's Publication date from the Content list (#3031): the date only, checked against the date the
 * dialog showed, refused cleanly for an entry deleted, synced or dated otherwise meanwhile, leaving every other entry
 * (the one open in the writer too) as it was, and one Undo step.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { changeDatePlan, futureDateWarning, futureDraftNote, postRows } from '../../src/renderer/src/lib/posts';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_a', title: 'Spring open studio', publishedAt: '2026-03-02', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_b', title: 'Winter hours', publishedAt: '2026-11-14' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_c', title: 'Summer fair', publishedAt: '2027-06-01', draft: false }
  );
}
const ref = (entryId: string) => ({ collectionId: 'posts', entryId });
const order = (s: ProjectState) => postRows(s.collections.posts, '', 'newest', { status: 'all' }, s.collections).map((r) => r.id);

describe('changing an entry’s date from the list', () => {
  it('updates a draft’s date with an entry.update for publishedAt only', () => {
    const s = blog();
    const plan = changeDatePlan(s, ref('en_b'), '2026-11-14', '2026-01-05', 'post');
    expect(plan).toEqual({
      ok: true,
      unchanged: false,
      ops: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_b', publishedAt: '2026-01-05' }]
    });
    if (!plan.ok) return;
    const next = run(s, ...plan.ops);
    expect(next.collections.posts.entries.en_b.publishedAt).toBe('2026-01-05');
    expect(next.collections.posts.entries.en_b.draft).not.toBe(false);
  });

  it('updates a published entry’s date and leaves it published', () => {
    const s = blog();
    const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', '2025-12-31', 'post');
    expect(plan.ok && plan.ops).toHaveLength(1);
    const next = run(s, ...(plan.ok ? plan.ops : []));
    expect(next.collections.posts.entries.en_a.publishedAt).toBe('2025-12-31');
    expect(next.collections.posts.entries.en_a.draft).toBe(false);
  });

  it('re-sorts the list when the new date moves the entry', () => {
    const s = blog();
    expect(order(s)).toEqual(['en_c', 'en_b', 'en_a']);
    const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', '2026-12-01', 'post');
    expect(order(run(s, ...(plan.ok ? plan.ops : [])))).toEqual(['en_c', 'en_a', 'en_b']);
  });

  it('touches no other entry, so the one open in the writer keeps its text', () => {
    const s = run(blog(), {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_c',
      body: ['Open and unsaved elsewhere.']
    } as EditOperation);
    const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', '2026-06-01', 'post');
    expect(plan.ok && plan.ops.every((o) => (o as { entryId?: string }).entryId === 'en_a')).toBe(true);
    const next = run(s, ...(plan.ok ? plan.ops : []));
    expect(next.collections.posts.entries.en_c).toEqual(s.collections.posts.entries.en_c);
  });

  it('rejects a date that is not a real day, and plans nothing for the date it already has', () => {
    const s = blog();
    for (const bad of ['', '2026-02-30', '2026-13-01', 'tomorrow', '26-01-01', undefined, 20260101]) {
      const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', bad, 'post');
      expect(plan.ok).toBe(false);
      expect(!plan.ok && plan.kind).toBe('invalid');
    }
    expect(changeDatePlan(s, ref('en_a'), '2026-03-02', '2026-03-02', 'post')).toEqual({ ok: true, unchanged: true, ops: [] });
  });

  it('refuses an entry whose collection is synced (read-only) now', () => {
    const s = blog();
    s.collections.posts.settings.sourceId = 'src_cms';
    const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', '2026-06-01', 'post');
    expect(plan.ok).toBe(false);
    expect(!plan.ok && plan.kind).toBe('gone');
  });

  it('refuses an entry or collection deleted while the dialog was open', () => {
    const s = blog();
    const noEntry = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_a' } as EditOperation);
    const a = changeDatePlan(noEntry, ref('en_a'), '2026-03-02', '2026-06-01', 'post');
    expect(!a.ok && a.reason).toContain('deleted');
    const b = changeDatePlan(s, { collectionId: 'nope', entryId: 'en_a' }, '2026-03-02', '2026-06-01', 'post');
    expect(b.ok).toBe(false);
  });

  it('refuses when the stored date changed since the dialog showed it, never overwriting the newer one', () => {
    const s = run(blog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_a', publishedAt: '2026-04-04' } as EditOperation);
    const plan = changeDatePlan(s, ref('en_a'), '2026-03-02', '2026-06-01', 'post');
    expect(plan.ok).toBe(false);
    expect(!plan.ok && plan.reason).toContain('date changed meanwhile');
    expect(s.collections.posts.entries.en_a.publishedAt).toBe('2026-04-04');
  });

  it('warns the same way as the writer for a published entry moved ahead, and notes a draft stays a draft', () => {
    const today = '2026-11-27';
    expect(futureDateWarning({ draft: false, publishedAt: '2026-12-25' }, 'post', 'en-GB', today)).toContain(
      'still in the next site publish'
    );
    expect(futureDraftNote({ draft: true, publishedAt: '2026-12-25' }, 'post', today)).toContain('stays a draft');
  });
});
