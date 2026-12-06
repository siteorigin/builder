/**
 * A collection named by an AI result card opens its entries in Content (#1963): the entry open in the writer, which
 * the list would otherwise show the collection of, is let go first, and a click overtaken by a newer one does nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined, apply: () => new Promise(() => undefined) } },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface EditorState {
  snapshot: ProjectSnapshot | null;
  leftTab: string | null;
  contentCollection: string | null;
  post: { collectionId: string; entryId: string } | null;
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState> & Record<string, unknown>) => void;
};
const { openCollectionList, openFromChat } = (await load('../../src/renderer/src/lib/actions')) as {
  openCollectionList: (id: string, still: () => boolean) => Promise<void>;
  openFromChat: (o: { kind: 'entry'; collectionId: string; entryId: string }, still: () => boolean) => void;
};

/** A Journal collection and a Notes collection, with an entry in Notes. */
function project(): ProjectState {
  return applyOperations(createStarterState('business', 'Test', false), [
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      kind: 'editorial',
      route: '/journal/',
      pages: { detail: true, archive: true }
    },
    {
      type: 'collection.create',
      collectionId: 'notes',
      name: 'Notes',
      kind: 'editorial',
      route: '/notes/',
      pages: { detail: true, archive: true }
    },
    { type: 'entry.create', collectionId: 'notes', entryId: 'en_note', title: 'A note' }
  ]).state;
}

describe('a collection opened from an AI result card', () => {
  beforeEach(() =>
    store.setState({
      snapshot: { state: project(), revision: 1, workspaceKey: 'w#1' } as unknown as ProjectSnapshot,
      leftTab: 'layers',
      contentCollection: null,
      post: null,
      toasts: [],
      modal: null
    })
  );

  it('lists its entries in Content, letting go of an entry open in another collection', async () => {
    store.setState({ leftTab: 'posts', post: { collectionId: 'notes', entryId: 'en_note' } });
    await openCollectionList('journal', () => true);
    expect(store.getState()).toMatchObject({ leftTab: 'posts', contentCollection: 'journal', post: null });
  });

  it('does nothing once a newer click has taken over', async () => {
    await openCollectionList('journal', () => false);
    expect(store.getState()).toMatchObject({ leftTab: 'layers', contentCollection: null });
  });

  it('never opens an entry removed by the time the open one has saved', async () => {
    store.setState({ leftTab: 'posts', post: { collectionId: 'notes', entryId: 'en_note' } });
    openFromChat({ kind: 'entry', collectionId: 'journal', entryId: 'en_gone' }, () => true);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState()).toMatchObject({ post: { collectionId: 'notes', entryId: 'en_note' } });
    expect(store.getState().toasts.at(-1)?.text).toBe('That entry is no longer in the site.');
  });

  it('says a collection removed since is gone, and stays where it is', async () => {
    await openCollectionList('gone', () => true);
    expect(store.getState()).toMatchObject({ leftTab: 'layers', contentCollection: null });
    expect(store.getState().toasts.at(-1)?.text).toBe('That collection is no longer in the site.');
  });
});
