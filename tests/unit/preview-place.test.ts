/**
 * Where the site's preview is named while a visitor's link took it somewhere with no page of the editor's (#3102): a
 * collection's index (ready-made or designed), a later index page or an old address is named for itself, and a page,
 * an entry or the view already shown leaves the editor naming its own view.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { collectionIndexRoutes } from '@shared/archives';
import { entryRoute } from '@shared/collections';
import { arrivedPreviewAt, previewAddress, previewPlace } from '../../src/renderer/src/lib/preview-place';

const state = applyOperations(createStarterState('business', 'Test Studio', false), [
  { type: 'collection.create', collectionId: 'posts' },
  {
    type: 'entry.create',
    collectionId: 'posts',
    entryId: 'en_one',
    title: 'First post',
    publishedAt: '2026-01-12',
    draft: false,
    body: ['Hello.']
  }
]).state;
const designed = applyOperations(state, [{ type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' }]).state;
const home = state.site.homePageId;
const other = state.site.pageOrder.find((id) => id !== home)!;
const index = collectionIndexRoutes(state).posts;
const bare = index.replace(/\/$/, '');
const name = state.collections.posts.settings.name;
const entry = entryRoute(state.collections.posts, state.collections.posts.entries.en_one)!;
const previewing = { pageId: home, templateMode: null, mode: 'preview' as const };

describe('arrivedPreviewAt', () => {
  it('names a ready-made collection index the preview went to, with or without its trailing slash', () => {
    expect(index).toMatch(/\/$/);
    expect(arrivedPreviewAt(state, previewing, index)).toBe(index);
    expect(arrivedPreviewAt(state, previewing, bare)).toBe(bare);
  });

  it('names a designed index, a later index page and an unknown address the same way', () => {
    expect(arrivedPreviewAt(designed, previewing, index)).toBe(index);
    expect(arrivedPreviewAt(state, previewing, `${index}page/2/`)).toBe(`${index}page/2/`);
    expect(arrivedPreviewAt(state, previewing, '/gone/')).toBe('/gone/');
  });

  it('leaves the editor naming its own view for a page, an entry, or the index layout already open on its index', () => {
    expect(arrivedPreviewAt(state, previewing, state.pages[other].route)).toBeNull();
    expect(arrivedPreviewAt(state, previewing, state.pages[home].route)).toBeNull();
    expect(arrivedPreviewAt(state, previewing, entry)).toBeNull();
    expect(
      arrivedPreviewAt(designed, { ...previewing, templateMode: { collectionId: 'posts', entryId: null, archive: true } }, index)
    ).toBeNull();
    expect(
      arrivedPreviewAt(designed, { ...previewing, templateMode: { collectionId: 'posts', entryId: null, archive: true } }, bare)
    ).toBeNull();
  });

  it('names nothing while editing', () => {
    expect(arrivedPreviewAt(state, { ...previewing, mode: 'edit' }, index)).toBeNull();
  });
});

describe('previewPlace', () => {
  it('names a collection index by its collection, and anything else by its address', () => {
    expect(previewPlace(state, index)).toEqual({ kind: 'index', collectionId: 'posts', name: `${name} index`, path: index });
    expect(previewPlace(state, bare)).toMatchObject({ kind: 'index', collectionId: 'posts' });
    expect(previewPlace(state, `${index}page/2/`)).toEqual({ kind: 'address', path: `${index}page/2/` });
  });
});

describe('previewAddress', () => {
  const s = {
    sitePreviewAt: index,
    mode: 'preview' as const,
    workspace: null,
    postView: 'write' as const,
    post: null,
    definitionMode: null
  };
  it('is the address while the site itself is previewed on the canvas', () => {
    expect(previewAddress(s)).toBe(index);
    // A component edited everywhere, outside Component Studio, still shows the page in the frame.
    expect(previewAddress({ ...s, definitionMode: {} })).toBe(index);
  });
  it('names the listing just chosen while leaving another index and while the frame is between addresses', () => {
    const openingIndex = { route: '/people/' };
    expect(previewAddress({ ...s, openingIndex })).toBe('/people/');
    expect(previewAddress({ ...s, sitePreviewAt: null, openingIndex })).toBe('/people/');
    expect(previewAddress({ ...s, openingIndex, mode: 'edit' })).toBeNull();
    expect(previewAddress({ ...s, openingIndex, workspace: 'posts' })).toBeNull();
    expect(previewAddress({ ...s, openingIndex: null })).toBe(index);
  });
  it('is nothing while editing, in Component Studio, or under a workspace', () => {
    expect(previewAddress({ ...s, mode: 'edit' })).toBeNull();
    expect(previewAddress({ ...s, definitionMode: { studio: { variants: {}, sample: 'defaults' } } })).toBeNull();
    expect(previewAddress({ ...s, workspace: 'seo' })).toBeNull();
    expect(previewAddress({ ...s, sitePreviewAt: null })).toBeNull();
  });
});
