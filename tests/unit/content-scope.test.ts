/**
 * Content's working set (#5910, lib/content-scope): the words, status and category or tag both panes share, held in the
 * store. It follows what Content lists whichever pane is on screen, so a hidden or never-shown sidebar changes nothing:
 * another collection listed starts whole and lets go of the last one's, an entry opened while the set hides it lets go
 * of just what hides it, a section's jump to drafts asks for nothing else, and Scheduled keeps an order of its own.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const STORE = '../../src/renderer/src/store';
const SCOPE = '../../src/renderer/src/lib/content-scope';

type Scope = { query: string; status: string; terms: string[] };
let getState: () => Record<string, unknown> & { contentScope: unknown; contentPicked: unknown };
let setState: (patch: Record<string, unknown>) => void;
let scope: {
  scopeOf(s: unknown): Scope;
  setScopeQuery(q: string): void;
  setScopeStatus(s: string): void;
  setScopeTerm(taxonomyId: string, termId: string): void;
  setPicked(ids: Set<string> | null): void;
  showScopeOnly(status: 'drafts' | 'scheduled'): void;
  contentListSort(s: unknown): string;
  setContentSort(s: string): void;
  contentSorts(status: string): Array<{ id: string; label: string }>;
  contentSortNote(status: string, sort: string): string;
};

const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

/** A blog of three posts (one a draft, one filed under News) and an Events collection. */
function site(): ProjectState {
  const s = run(createStarterState('business', 'Riverside Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'Kiln notes', draft: false, publishedAt: '2026-01-02' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_news', title: 'Open studio', draft: false, publishedAt: '2026-02-02' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: 'Glaze trials', draft: true, publishedAt: '2026-03-02' },
    { type: 'collection.create', collectionId: 'events', name: 'Events', kind: 'structured', route: '/events/', fields: {} },
    { type: 'entry.create', collectionId: 'events', entryId: 'en_fair', title: 'Spring fair', draft: false }
  ] as EditOperation[]);
  s.collections.posts.entries.en_news.terms = { categories: ['news'] };
  return s;
}

const now = () => scope.scopeOf(getState());
function show(collection: string, post: { collectionId: string; entryId: string } | null = null, workspaceKey = 'w') {
  const state = site();
  const was = getState().snapshot as { workspaceKey: string; state: ProjectState } | null;
  setState({
    snapshot: { workspaceKey, dir: '/project', state: was?.workspaceKey === workspaceKey ? was.state : state, revision: 1 },
    contentCollection: collection,
    post,
    contentIndex: false
  });
}

describe('Content’s working set (#5910)', () => {
  beforeAll(async () => {
    const store = await import(/* @vite-ignore */ STORE);
    getState = store.getState;
    setState = store.setState;
    scope = await import(/* @vite-ignore */ SCOPE);
  });
  beforeEach(() => {
    setState({
      snapshot: null,
      contentScope: null,
      contentPicked: null,
      contentSort: 'newest',
      contentScheduledSort: 'newest',
      post: null
    });
  });

  it('starts whole for another collection, and again for the first one shown again, picks and all', () => {
    show('posts');
    scope.setScopeQuery('kiln');
    scope.setScopeStatus('drafts');
    scope.setPicked(new Set(['en_kiln']));
    expect(now()).toEqual({ key: 'w:posts', query: 'kiln', status: 'drafts', terms: [] });
    show('events');
    expect(now()).toEqual({ query: '', status: 'all', terms: [] });
    expect(getState().contentScope).toBeNull();
    expect(getState().contentPicked).toBeNull();
    show('posts');
    expect(now()).toEqual({ query: '', status: 'all', terms: [] });
  });

  it('keeps the set while the project changes under it, the collections are shown, or an entry of it opens and closes', () => {
    show('posts');
    scope.setScopeStatus('published');
    scope.setScopeTerm('categories', 'news');
    const kept = { key: 'w:posts', query: '', status: 'published', terms: ['categories/news'] };
    // An edit: the same opening, a new snapshot.
    const s = getState().snapshot as Record<string, unknown>;
    setState({ snapshot: { ...s, revision: 2 } });
    expect(now()).toEqual(kept);
    setState({ contentIndex: true });
    setState({ contentIndex: false });
    expect(now()).toEqual(kept);
    // Opened from the list, so among what it shows: nothing is let go of, and nothing when it closes.
    setState({ post: { collectionId: 'posts', entryId: 'en_news' } });
    expect(now()).toEqual(kept);
    setState({ post: null });
    expect(now()).toEqual(kept);
  });

  it('lets go of just what hides an entry opened from elsewhere, and nothing chosen while it is open', () => {
    show('posts');
    scope.setScopeStatus('published');
    scope.setScopeTerm('categories', 'news');
    scope.setScopeQuery('glaze');
    // A draft filed under nothing, which the words find: the status and the term go, the words stay.
    setState({ post: { collectionId: 'posts', entryId: 'en_draft' } });
    expect(now()).toEqual({ key: 'w:posts', query: 'glaze', status: 'all', terms: [] });
    // Words that do not find the one opened go, and only they.
    scope.setScopeTerm('categories', 'news');
    scope.setScopeQuery('kiln');
    setState({ post: { collectionId: 'posts', entryId: 'en_news' } });
    expect(now()).toEqual({ key: 'w:posts', query: '', status: 'all', terms: ['categories/news'] });
    // Chosen while it is open: left alone.
    scope.setScopeStatus('drafts');
    expect(now().status).toBe('drafts');
  });

  it('asks a jump’s drafts with no words and no category or tag left from before', () => {
    show('posts');
    scope.setScopeQuery('kiln');
    scope.setScopeTerm('categories', 'news');
    scope.showScopeOnly('drafts');
    expect(now()).toEqual({ key: 'w:posts', query: '', status: 'drafts', terms: [] });
    scope.setScopeQuery('kiln');
    scope.setScopeTerm('categories', 'news');
    scope.showScopeOnly('scheduled');
    expect(now()).toEqual({ key: 'w:posts', query: '', status: 'scheduled', terms: [] });
  });

  it('keeps a term of each grouping, one in place of the last, and lets go of one grouping alone (#6199)', () => {
    show('posts');
    scope.setScopeTerm('categories', 'news');
    scope.setScopeTerm('tags', 'glaze');
    expect(now().terms).toEqual(['categories/news', 'tags/glaze']);
    scope.setScopeTerm('categories', 'craft');
    expect(now().terms).toEqual(['tags/glaze', 'categories/craft']);
    scope.setScopeTerm('categories', '');
    expect(now().terms).toEqual(['tags/glaze']);
  });

  it('follows a chosen term’s rename and lets go of a deleted one, whichever pane made the change (#6199)', () => {
    show('posts');
    const change = (...ops: EditOperation[]) => {
      const s = getState().snapshot as { state: ProjectState };
      setState({ snapshot: { ...s, state: run(s.state, ops) } });
    };
    const term = (taxonomyId: string, label: string, termId: string) =>
      ({ type: 'collection.createTerm', collectionId: 'posts', taxonomyId, label, termId }) as EditOperation;
    change(term('categories', 'Craft', 'craft'), term('tags', 'Glaze', 'glaze'));
    scope.setScopeTerm('categories', 'craft');
    scope.setScopeTerm('tags', 'glaze');
    change({
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      termId: 'craft',
      label: 'Notices'
    } as EditOperation);
    expect(now().terms).toEqual(['categories/notices', 'tags/glaze']);
    change({ type: 'collection.removeTerm', collectionId: 'posts', taxonomyId: 'tags', termId: 'glaze' } as EditOperation);
    expect(now().terms).toEqual(['categories/notices']);
    // Made again under its name, it is not chosen on its own.
    change(term('tags', 'Glaze', 'glaze'));
    expect(now().terms).toEqual(['categories/notices']);
  });

  it('lets go of only the terms an opened entry is not filed under (#6199)', () => {
    show('posts');
    scope.setScopeTerm('categories', 'news');
    scope.setScopeTerm('tags', 'glaze');
    // Filed under News, and no tag.
    setState({ post: { collectionId: 'posts', entryId: 'en_news' } });
    expect(now().terms).toEqual(['categories/news']);
    // Filed under both: both stay.
    setState({ post: null });
    const s = getState().snapshot as { state: ProjectState };
    s.state.collections.posts.entries.en_kiln.terms = { categories: ['news'], tags: ['glaze'] };
    scope.setScopeTerm('tags', 'glaze');
    setState({ post: { collectionId: 'posts', entryId: 'en_kiln' } });
    expect(now().terms).toEqual(['categories/news', 'tags/glaze']);
  });

  it('keeps an order of its own under Scheduled, the next release first, that a whole-list sort never changes (#6009)', () => {
    show('posts');
    expect(scope.contentSorts('scheduled').map((s) => s.label)).toEqual(['Next release first', 'Title', 'Collection order']);
    expect(scope.contentSorts('all').map((s) => s.id)).toEqual(['newest', 'oldest', 'title', 'order']);
    scope.setContentSort('title');
    expect(scope.contentListSort(getState())).toBe('title');
    scope.setScopeStatus('scheduled');
    expect(scope.contentListSort(getState())).toBe('newest');
    expect(scope.contentSortNote('scheduled', 'newest')).toBe('next release first');
    scope.setContentSort('order');
    expect(scope.contentListSort(getState())).toBe('order');
    scope.setScopeStatus('all');
    expect(scope.contentListSort(getState())).toBe('title');
    expect(scope.contentSortNote('all', 'newest')).toBe('');
    expect(scope.contentSortNote('all', 'title')).toBe('title');
  });
});
