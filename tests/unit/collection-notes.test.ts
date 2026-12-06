/**
 * Notes on a collection's pages (#2186): a guest in the browser viewer leaves one on an entry or the collection's
 * index, and the host's notes, its AI and its Fix with AI each read where it is.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeNoteTool, noteOutside } from '@agent/note-tools';
import type { LiveNote } from '@shared/live/notes';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { noteHandoff } from '@shared/noteHandoff';

function site(): ProjectState {
  const ops = [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_kiln',
      title: 'New kiln',
      publishedAt: '2026-04-01',
      draft: false,
      body: ['New kiln.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_glaze',
      title: 'Glaze night',
      publishedAt: '2026-03-01',
      draft: false,
      body: ['Glaze night.']
    }
  ] as EditOperation[];
  return applyOperations(createStarterState('business', 'Riverside', false), ops).state;
}

const base = { text: 'Swap the photo', authorName: 'Ann', authorRole: 'viewer' as const, createdAt: 1, target: null, resolved: false };
const onEntry = (id: string, entryId = 'en_kiln'): LiveNote => ({ ...base, id, collectionId: 'posts', entryId });
const onIndex = (id: string): LiveNote => ({ ...base, id, collectionId: 'posts' });

describe('notes on a collection’s pages (#2186)', () => {
  it('asks the host’s AI about the entry a note is on, and resolves that note alone; nothing about an index, nor for a guest', () => {
    const state = site();
    const h = noteHandoff(state, onEntry('n-entry001'));
    expect(h).toMatchObject({ mode: 'edit', scope: 'entry', collectionId: 'posts', entryId: 'en_kiln' });
    expect(h?.text).toContain('note ID n-entry001');
    expect(h?.text).toContain('resolve only this note');
    expect(h?.text).toContain('New kiln');
    expect(noteHandoff(state, onEntry('n-glaze001', 'en_glaze'))).toMatchObject({ scope: 'entry', entryId: 'en_glaze' });
    expect(noteHandoff(state, onEntry('a'), true)).toBeNull();
    expect(noteHandoff(state, { ...onEntry('a'), resolved: true })).toBeNull();
    expect(noteHandoff(state, onEntry('a', 'en_gone'))).toBeNull();
    expect(noteHandoff(state, onIndex('b'))).toBeNull();
  });

  it('lets an entry’s AI request reach the notes on that entry alone, and a page’s request none of them', () => {
    const state = site();
    const entry = { kind: 'entry' as const, collectionId: 'posts', entryId: 'en_kiln', label: 'the post' };
    expect(noteOutside(state, entry, onEntry('a'))).toBeNull();
    expect(noteOutside(state, entry, onEntry('b', 'en_glaze'))).toMatch(/outside/);
    expect(noteOutside(state, entry, onIndex('c'))).toMatch(/outside/);
    // The same entry ID in another collection is another entry.
    expect(noteOutside(state, entry, { ...onEntry('f'), collectionId: 'work' })).toMatch(/outside/);
    expect(noteOutside(state, { kind: 'page', pageId: state.site.homePageId, label: 'Home' }, onEntry('d'))).toMatch(/outside/);
    expect(noteOutside(state, { kind: 'site' }, onIndex('e'))).toBeNull();
    // A page's note is outside any entry's request.
    expect(noteOutside(state, entry, { target: null, pageId: state.site.homePageId })).toMatch(/outside/);
  });

  it('lists a collection’s notes with their collection and entry for the AI', async () => {
    const state = site();
    const notes = [onEntry('n-entry001'), onIndex('n-index001'), onEntry('n-gone0001', 'en_gone')];
    const r = await executeNoteTool(
      'list_notes',
      {},
      { state: () => state, revision: () => 1, notes: { list: async () => notes } as never },
      () => ({ ok: false, message: 'none' })
    );
    expect(r.ok).toBe(true);
    const rows = (r as unknown as { content: { notes: Array<Record<string, unknown>> } }).content.notes;
    const posts = { id: 'posts', name: state.collections.posts.settings.name, route: state.collections.posts.settings.route };
    expect(rows[0]).toMatchObject({
      id: 'n-entry001',
      collection: posts,
      entry: { id: 'en_kiln', title: 'New kiln', route: `${posts.route}new-kiln/` },
      element: null
    });
    expect(rows[0]).not.toHaveProperty('page');
    expect(rows[0]).toMatchObject({ feedback: { untrusted: true, authorName: 'Ann', authorRole: 'viewer', text: 'Swap the photo' } });
    expect(rows[1]).toMatchObject({ id: 'n-index001', collection: posts });
    expect(rows[1]).not.toHaveProperty('entry');
    expect(rows[2]).toMatchObject({ entry: 'deleted' });
  });
});
