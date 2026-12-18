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
import { keepTemplateValid, shownView, templateOwner } from '@shared/template-view';
import { layerLists } from '../../src/renderer/src/lib/layer-rows';
import { arrivedPreviewAt, movedAddress, pageAddress, previewAddress, previewPlace } from '../../src/renderer/src/lib/preview-place';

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

describe('choosing an index as a page', () => {
  const templateMode = { collectionId: 'posts', archive: true, entryId: null, asPage: true } as const;
  const editing = {
    templateMode,
    snapshot: { state },
    mode: 'edit' as const,
    definitionMode: null,
    workspace: null,
    post: null,
    postView: 'write' as const,
    sitePreviewAt: null
  };

  it('keeps the same address and page choice as the author starts or undoes a design', () => {
    for (const project of [state, designed, state]) {
      const s = { ...editing, snapshot: { state: project } };
      expect(keepTemplateValid(project, templateMode)).toBe(templateMode);
      expect(shownView(project, home, templateMode)?.route).toBe(index);
      expect(pageAddress(s)).toBe(index);
      expect(previewAddress(s)).toBe(project === designed ? null : index);
      const lists = layerLists(project, home, { kind: 'page', id: home }, null, templateMode, templateOwner(templateMode));
      expect(lists.map((list) => list.key)).toEqual(project === designed ? ['header', 'layout', 'footer'] : []);
    }
    const off = applyOperations(state, [
      { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } }
    ]).state;
    expect(keepTemplateValid(off, templateMode)).toBeNull();
    expect(keepTemplateValid(state, { ...templateMode, collectionId: 'missing' })).toBeNull();
  });

  it('defers to a visitor’s destination or a workspace, and names the listing again on return', () => {
    const visitor = { ...editing, mode: 'preview' as const, sitePreviewAt: '/other/' };
    expect(pageAddress(visitor)).toBe('/other/');
    expect(previewAddress(visitor)).toBe('/other/');
    expect(pageAddress({ ...editing, workspace: 'seo' })).toBeNull();
    expect(previewAddress({ ...editing, workspace: 'posts' })).toBeNull();
    expect(pageAddress({ ...visitor, mode: 'edit' })).toBe(index);
    expect(pageAddress({ ...editing, templateMode: null })).toBeNull();
  });
});

describe('movedAddress (#6937)', () => {
  const after = (...ops: Parameters<typeof applyOperations>[1]) => applyOperations(state, ops).state;
  it('follows an entry whose own address changed, and a page', () => {
    const renamed = after({ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'renamed' });
    expect(movedAddress(state, renamed, entry)).toBe(`${index}renamed/`);
    expect(movedAddress(state, renamed, entry.replace(/\/$/, ''))).toBe(`${index}renamed/`);
    expect(movedAddress(renamed, state, `${index}renamed/`)).toBe(entry);
    const moved = after({ type: 'page.update', pageId: other, route: '/moved/' });
    expect(movedAddress(state, moved, state.pages[other].route)).toBe('/moved/');
  });

  it('follows everything under a collection whose address changed: its entries, its index and its archives', () => {
    const journal = after({ type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    expect(movedAddress(state, journal, entry)).toBe(entryRoute(journal.collections.posts, journal.collections.posts.entries.en_one));
    expect(movedAddress(state, journal, index)).toBe('/journal/');
    expect(movedAddress(state, journal, `${index}category/news/`)).toBe('/journal/category/news/');
  });

  it('follows the collection an address is under, not one whose own address holds that collection', () => {
    const nested = applyOperations(state, [
      { type: 'collection.create', collectionId: 'projects' },
      { type: 'collection.update', collectionId: 'projects', route: `${index}projects/` }
    ]).state;
    const inner = applyOperations(nested, [{ type: 'collection.update', collectionId: 'projects', route: '/work/' }]).state;
    expect(movedAddress(nested, inner, `${index}projects/category/pots/`)).toBe('/work/category/pots/');
    const outer = applyOperations(nested, [{ type: 'collection.update', collectionId: 'posts', route: '/journal/' }]).state;
    expect(movedAddress(nested, outer, `${index}projects/category/pots/`)).toBeUndefined();
  });

  it('has nothing to follow for an address that is where it was, is gone, or is no one’s', () => {
    // Its address chosen (as the author's, an import's or the assistant's is), a new title does not move it (#6936).
    const slug = entry.split('/').filter(Boolean).at(-1);
    const retitled = after({ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', title: 'Another title', slug });
    expect(movedAddress(state, retitled, entry)).toBeUndefined();
    expect(movedAddress(state, after({ type: 'entry.remove', collectionId: 'posts', entryId: 'en_one' }), entry)).toBeNull();
    expect(movedAddress(state, after({ type: 'collection.remove', collectionId: 'posts' }), index)).toBeNull();
    expect(
      movedAddress(state, after({ type: 'collection.update', collectionId: 'posts', route: '/journal/' }), '/nowhere/')
    ).toBeUndefined();
  });
});
